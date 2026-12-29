import { createLogger } from '@/lib/logger';
import type { Session } from '@/lib/agent/session-store';
import type { PresentedTarget } from '@/lib/realtime-protocol';
import type { ProviderMessage } from './conversation';
import { INTERRUPTION_KIND, INTERRUPTION_LOG_KIND, type ChildAnswered, type InterruptionRecord, type InterruptionTrigger } from './interruption-record';
import { reviseResponse, saveResponse } from './teaching';

const log = createLogger('realtime-interruptions');

/** One interruption being followed. Conversation code only passes it back. */
export interface Interruption {
  readonly record: InterruptionRecord;
  readonly ids: Set<string>;
  /** The app or provider may stop the teacher because of this event (manual overlap: only once it is decided). */
  armed: boolean;
  /** Teacher audio this event could have cut off is still playing. */
  playing: boolean;
  input: string | null;
  readonly replies: Set<string>;
  replyHeard: boolean; replyComplete: boolean; answerSettled: boolean;
  rowId: number | null; written: string; logged: boolean;
}

/**
 * Passive record of every moment the teacher was talked over, paused or stopped. It only watches provider events and app
 * decisions: it sends nothing, decides nothing, and a failed write never reaches the lesson. Each record is inserted when it
 * happens and rewritten as its outcome becomes known, so a crash leaves `unknown`, not a missing row.
 */
export class InterruptionLog {
  private events: Interruption[] = [];
  /** Teacher responses still generating (false) or generated and possibly still playing (true). */
  private live = new Map<string, boolean>();
  private spoke = new Set<string>();
  private rows = new Map<string, number | null>();
  /** Replies the app cancelled because they came too late: stopping them is not an interruption. */
  private discarded = new Set<string>();
  private playing = false;
  /** Auto mode: the child speech in progress and the interruption it opened. */
  private speech: { item: string | null; startMs?: number; at: number; event: Interruption | null } | null = null;
  private inputs: string[] = [];
  private closed = false;
  constructor(private session: Session, private mode: 'auto' | 'manual', private target: () => PresentedTarget | null) {}

  start(): void { saveResponse(this.session, { kind: INTERRUPTION_LOG_KIND, status: 'started', text: JSON.stringify({ v: 1, mode: this.mode }), tools: '' }); }

  /** Every provider event except the silent assessor's, before the conversation acts on it. */
  observe(event: ProviderMessage): void {
    switch (event.type) {
      case 'input_audio_buffer.speech_started': {
        if (this.mode === 'manual') break;
        const item = event.item_id ?? null;
        this.speech = { item, startMs: event.audio_start_ms, at: Date.now(), event: this.busy() ? this.open('speech_detected', true, item) : null };
        break;
      }
      case 'input_audio_buffer.speech_stopped': {
        const speech = this.speech; this.speech = null;
        if (!speech?.event) break;
        speech.event.record.speechMs = typeof event.audio_end_ms === 'number' && typeof speech.startMs === 'number' ? event.audio_end_ms - speech.startMs : Date.now() - speech.at;
        this.save(speech.event);
        break;
      }
      case 'input_audio_buffer.committed': if (event.item_id) this.inputs.push(event.item_id); break;
      case 'response.output_audio_transcript.delta':
        if (!event.response_id || !event.delta?.trim()) break;
        this.spoke.add(event.response_id);
        if (this.playing) this.replyAudible(event.response_id);
        break;
      case 'output_audio_buffer.started': this.audioStarted(event.response_id); break;
      case 'output_audio_buffer.stopped': this.audioEnded(false); break;
      case 'output_audio_buffer.cleared': this.audioEnded(true); break;
      case 'response.done': if (event.response && !this.discarded.has(event.response.id)) this.responseDone(event.response.id, event.response.status, event.response.status_details?.reason); break;
    }
  }
  /** `input` is the child speech this response answers, as the conversation bound it. */
  responseCreated(id: string, input: string | null): void {
    if (!this.playing) this.forgetFinished();
    this.live.set(id, false);
    // Created while the child is still talking: the same speech is what cuts it off.
    this.speech?.event?.ids.add(id);
    if (input) this.responseBound(id, input);
  }
  /** Which child speech a response answers, once known: a reply can be created before the commit of the speech is reported. */
  responseBound(id: string, input: string): void {
    for (const event of this.events) {
      if (event.answerSettled || !event.input) continue;
      if (event.input === input) event.replies.add(id);
      // The teacher moved on to later speech. The model has heard both, so whether its answer covers this one cannot be told.
      else if (!event.replyHeard && this.inputs.indexOf(event.input) >= 0 && this.inputs.indexOf(input) > this.inputs.indexOf(event.input)) this.answer(event, 'unknown', 'child_spoke_again');
    }
  }
  /** Instead of `responseCreated`: a late answer the app cancels at once. */
  responseDiscarded(id: string): void { this.discarded.add(id); }
  responseSaved(id: string, rowId: number | null): void {
    this.rows.set(id, rowId);
    for (const event of this.events) if (event.ids.has(id)) this.save(event);
  }
  paused(): void { if (this.busy()) this.open('pause', true); }

  // ---- Manual mode: the app detects the overlap and decides. ----
  overlap(): Interruption | null { return this.busy() ? this.open('speech_detected', false) : null; }
  decided(event: Interruption | null | undefined, decision: NonNullable<InterruptionRecord['decision']>, speechMs: number): void {
    if (!event) return;
    event.record.speechMs = speechMs;
    if (!event.record.decision) {
      event.record.decision = decision;
      if (decision === 'interrupt') {
        for (const id of this.liveIds()) event.ids.add(id);
        event.armed = true; event.playing = this.playing;
      } else event.record.teacherStopped = 'no';
    }
    this.save(event);
  }
  committed(events: Interruption[] | undefined, input: string): void { for (const event of events ?? []) event.input = input; }
  /** The app threw this child turn away before committing it (pause or end of the sitting). */
  dropped(event: Interruption): void {
    if (!event.record.decision) { event.record.decision = 'turn_dropped'; event.record.teacherStopped = 'no'; }
    this.answer(event, 'no', 'turn_dropped');
  }

  /** End of the call: what is still open gets the most the events support. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const event of this.events) {
      if (!event.answerSettled) {
        if (event.replyHeard) this.answer(event, 'partial');
        else if (!event.input || !this.inputs.includes(event.input)) this.answer(event, 'unknown', 'not_committed');
        else if (Array.from(event.replies).some((id) => this.spoke.has(id))) this.answer(event, 'unknown', 'audio_not_confirmed');
        else this.answer(event, 'no');
      }
      this.report(event);
    }
  }

  private forgetFinished(): void { this.live.forEach((done, id) => { if (done) this.live.delete(id); }); }
  private busy(): boolean { return this.playing || this.liveIds().length > 0; }
  /** Responses the child could be hearing or about to hear. */
  private liveIds(): string[] { return Array.from(this.live).filter(([, done]) => this.playing || !done).map(([id]) => id); }
  private open(trigger: InterruptionTrigger, armed: boolean, input: string | null = null): Interruption {
    const target = this.target();
    const event: Interruption = {
      record: { n: this.events.length + 1, at: new Date().toISOString(), mode: this.mode, target: target && { kind: target.kind, id: target.id }, teacher: this.playing ? 'speaking' : 'preparing',
        responses: [], trigger, speechMs: null, teacherStopped: 'unknown', answered: trigger === 'pause' ? 'not_applicable' : 'unknown' },
      ids: new Set(this.liveIds()), armed, playing: this.playing, input, replies: new Set(), replyHeard: false, replyComplete: false,
      answerSettled: trigger !== 'speech_detected', rowId: null, written: '', logged: false };
    this.events.push(event);
    this.save(event);
    return event;
  }
  private responseDone(id: string, status: string | undefined, reason: string | undefined): void {
    if (this.live.has(id)) { if (this.playing) this.live.set(id, true); else this.live.delete(id); }
    if (status === 'cancelled') this.cancelled(id, reason === 'turn_detected');
    else if (status === 'completed' && !this.spoke.has(id)) {
      // Tools only: nothing was left to stop.
      for (const event of this.events) if (event.ids.has(id)) this.ranToEnd(event);
    }
    for (const event of this.events) {
      if (event.answerSettled || !event.replies.has(id)) continue;
      if (status === 'completed' && this.spoke.has(id)) {
        event.replyComplete = true;
        if (event.replyHeard && !this.playing) this.answer(event, 'yes');
      } else if (status === 'cancelled' && event.replyHeard) this.answer(event, 'partial');
    }
  }
  /** A cancelled response belongs to the event that cut it off; without one the stop itself is recorded, cause unknown. */
  private cancelled(id: string, turnDetected: boolean): void {
    const owners = this.events.filter((event) => event.armed && event.ids.has(id));
    let event = owners.find((item) => item.record.teacherStopped === 'unknown') ?? owners[0];
    if (!event) { event = this.open('unknown', true); event.ids.add(id); }
    if (event.record.trigger === 'unknown' && turnDetected) {
      event.record.trigger = 'speech_detected'; event.answerSettled = false;
      if (this.speech && !this.speech.event) { this.speech.event = event; event.input = this.speech.item; }
    }
    if (event.record.teacherStopped === 'unknown') event.record.teacherStopped = 'yes';
    this.save(event);
  }
  private audioStarted(id: string | undefined): void {
    this.playing = true;
    if (!id) return;
    if (!this.live.has(id) && !this.discarded.has(id)) this.live.set(id, true); // generation finished before its audio began
    for (const event of this.events) if (event.ids.has(id) && event.record.teacherStopped === 'unknown') event.playing = true;
    this.replyAudible(id);
  }
  private audioEnded(cut: boolean): void {
    if (!this.playing) return;
    const hit = this.events.filter((event) => event.armed && event.playing);
    if (cut) {
      const event = hit.find((item) => item.record.teacherStopped === 'unknown') ?? hit[0] ?? this.open('unknown', true);
      if (event.record.teacherStopped === 'unknown') { event.record.teacherStopped = 'yes'; this.save(event); }
    }
    this.playing = false;
    this.forgetFinished();
    for (const event of this.events) {
      if (!event.playing) continue;
      event.playing = false;
      if (!cut) this.ranToEnd(event);
    }
    for (const event of this.events) {
      if (event.answerSettled || !event.replyHeard) continue;
      if (cut) this.answer(event, 'partial'); else if (event.replyComplete) this.answer(event, 'yes');
    }
  }
  private ranToEnd(event: Interruption): void {
    if (!event.armed || event.playing || event.record.teacherStopped !== 'unknown' || Array.from(event.ids).some((id) => this.live.has(id))) return;
    event.record.teacherStopped = 'no'; this.save(event);
  }
  private replyAudible(id: string): void { for (const event of this.events) if (!event.answerSettled && event.replies.has(id)) event.replyHeard = true; }
  private answer(event: Interruption, answered: ChildAnswered, note?: InterruptionRecord['answerNote']): void {
    if (event.answerSettled) return;
    event.answerSettled = true; event.record.answered = answered;
    if (note) event.record.answerNote = note;
    this.save(event);
  }
  private save(event: Interruption): void {
    event.record.responses = Array.from(event.ids, (id) => this.rows.get(id) ?? null);
    const text = JSON.stringify(event.record);
    if (text !== event.written) {
      if (event.rowId === null) {
        event.rowId = saveResponse(this.session, { kind: INTERRUPTION_KIND, status: 'recorded', text, tools: '' });
        if (event.rowId !== null) event.written = text;
      } else if (reviseResponse(this.session, event.rowId, text)) event.written = text;
    }
    if (event.answerSettled && event.record.teacherStopped !== 'unknown') this.report(event);
  }
  private report(event: Interruption): void {
    if (event.logged) return;
    event.logged = true;
    const { n, mode, target, teacher, trigger, decision, speechMs, teacherStopped, answered, answerNote } = event.record;
    log.info('interruption', { sessionId: this.session.id, n, mode, target: target?.id ?? null, teacher, trigger, decision, speechMs, teacherStopped, answered, answerNote });
  }
}
