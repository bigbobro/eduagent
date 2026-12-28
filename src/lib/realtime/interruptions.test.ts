// Fictional calls only: provider events -> realtime_responses rows -> lesson report, so the report is checked against the events that caused it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { foodCourse } from '@/data/courses/food';
import { createSession } from '@/lib/agent/session';
import { sessionStore, type Session } from '@/lib/agent/session-store';
import { getDb } from '@/lib/db';
import * as queries from '@/lib/db/queries';
import { buildReport } from '../../../scripts/lesson-report-data';
import { ANSWER } from './answer-ledger';
import { changePhase } from './teaching';
import { MANUAL_TURN, NaturalConversation, SITTING, type ProviderMessage } from './conversation';

let session: Session; let sent: Array<Record<string, any>>; let conversation: NaturalConversation;
beforeEach(() => {
  vi.useFakeTimers();
  session = createSession(foodCourse, 'test-learner', 'realtime');
  session.tokenUsage.realtime = { model: 'gpt-realtime-2.1', usage: [], complete: true };
  changePhase(session, 'interactive'); session.memory.currentCardId = 'apple';
});
afterEach(() => { conversation.close(); session.lifetime.abort(); sessionStore.delete(session.id); vi.restoreAllMocks(); vi.useRealTimers(); });

const feed = (...events: ProviderMessage[]) => events.forEach((event) => conversation.handle(event));
const created = (id: string, metadata: Record<string, string> | null = null) => feed({ type: 'response.created', response: { id, status: 'in_progress', metadata } });
const says = (id: string, delta: string) => feed({ type: 'response.output_audio_transcript.delta', response_id: id, delta });
const done = (id: string, status = 'completed', reason?: string, output: object[] = []) => feed({ type: 'response.done', response: { id, status, metadata: null, output: output as never, ...(reason ? { status_details: { reason } } : {}) } });
const audio = (state: 'started' | 'stopped' | 'cleared', id?: string) => feed({ type: `output_audio_buffer.${state}`, response_id: id });
const childStarts = (item: string) => feed({ type: 'input_audio_buffer.speech_started', item_id: item, audio_start_ms: 1000 });
const childStops = (item: string) => feed({ type: 'input_audio_buffer.speech_stopped', item_id: item, audio_end_ms: 1800 }, { type: 'input_audio_buffer.committed', item_id: item });
const lastRequest = () => sent.filter((e) => e.type === 'response.create' && e.response.conversation !== 'none').at(-1)!.response.metadata as Record<string, string>;
const report = async () => (await buildReport(getDb(), session.id, async () => null));
const interruptions = async () => (await report()).interruptions!;
/** Starts the call and lets the teacher finish the opening. */
function begin(manualTurn = false): void {
  sent = [];
  conversation = new NaturalConversation(session, { send: (event) => sent.push(event as Record<string, any>), publish: () => {}, sittingEnded: () => {} }, SITTING,
    { manualTurn, silence: { nudgeAfterMs: 10_000, maxNudges: 0 } });
  conversation.setPresented({ kind: 'card', id: 'apple' });
  conversation.start(false);
  created('open', lastRequest()); audio('started', 'open'); says('open', '开场。'); done('open'); audio('stopped', 'open');
}
const speaks = (id: string, text = '苹果是红色的。') => { created(id); audio('started', id); says(id, text); };
/** Provider auto-interruption, in the order of the real sideband. */
const interrupt = (id: string, item: string) => { childStarts(item); audio('cleared', id); done(id, 'cancelled', 'turn_detected'); };
const replies = (id: string) => { speaks(id, '对，苹果。'); done(id); audio('stopped', id); };

describe('interruption records, auto mode', () => {
  beforeEach(() => begin());

  it('records what the child cut off, that the teacher stopped and that the child was answered', async () => {
    speaks('r1');
    interrupt('r1', 'i1'); childStops('i1');
    replies('r2');
    const data = await report();
    expect(data.interruptions).toMatchObject({ recorded: true, unlinkedCancelled: [], missing: [],
      summary: { total: 1, trigger: { speech_detected: 1, pause: 0, unknown: 0 }, teacherStopped: { yes: 1, no: 0, unknown: 0 },
        answered: { yes: 1, partial: 0, no: 0, not_applicable: 0, unknown: 0 } } });
    const [event] = data.interruptions!.events;
    expect(event).toMatchObject({ n: 1, mode: 'auto', target: { kind: 'card', id: 'apple' }, teacher: 'speaking', trigger: 'speech_detected', speechMs: 800, teacherStopped: 'yes', answered: 'yes' });
    expect(event.responses).toEqual([expect.objectContaining({ kind: 'speech', status: 'cancelled', text: '苹果是红色的。' })]);
    expect(data.responses[event.responses[0].n! - 1].text).toBe('苹果是红色的。');
    // Bookkeeping rows are not teacher responses.
    expect(data.responses.map((r) => r.kind)).toEqual(['opening', 'speech', 'speech']);
    expect(data.responseStats).toMatchObject({ total: 3, cancelled: 1 });
  });
  it('records a teacher cut off before any sound, and audio cut off after generation finished', async () => {
    created('quiet'); childStarts('i1'); done('quiet', 'cancelled', 'turn_detected'); childStops('i1'); replies('r1');
    speaks('r2'); done('r2'); childStarts('i2'); audio('cleared', 'r2'); done('r2', 'cancelled', 'turn_detected'); childStops('i2'); replies('r3');
    const { events, summary, unlinkedCancelled } = await interruptions();
    expect(events.map((e) => [e.teacher, e.teacherStopped, e.answered])).toEqual([['preparing', 'yes', 'yes'], ['speaking', 'yes', 'yes']]);
    expect(summary!.total).toBe(2); expect(unlinkedCancelled).toEqual([]);
  });
  it('says the teacher did not stop when the audio ran to its end', async () => {
    speaks('r1'); done('r1'); childStarts('i1'); audio('stopped', 'r1'); childStops('i1'); replies('r2');
    expect((await interruptions()).events).toMatchObject([{ teacherStopped: 'no', answered: 'yes' }]);
  });
  it('separates a reply cut short, no reply, and a reply that went to a later utterance', async () => {
    speaks('r1'); interrupt('r1', 'i1'); childStops('i1');
    speaks('r2'); interrupt('r2', 'i2'); childStops('i2'); // i1's reply was heard in part
    created('r3'); childStarts('i3'); done('r3', 'cancelled', 'turn_detected'); childStops('i3'); // i2's reply was never heard
    replies('r4'); // the teacher answers after i3; whether that covers i2 cannot be told
    speaks('r5'); interrupt('r5', 'i4'); childStops('i4');
    conversation.close();
    const { events, summary } = await interruptions();
    expect(events.map((e) => [e.answered, e.answerNote])).toEqual([['partial', undefined], ['unknown', 'child_spoke_again'], ['yes', undefined], ['no', undefined]]);
    expect(summary!.answered).toEqual({ yes: 1, partial: 1, no: 1, not_applicable: 0, unknown: 1 });
  });
  it('counts the follow-up after a tool call as the answer', async () => {
    speaks('r1'); interrupt('r1', 'i1'); childStops('i1');
    created('r2'); done('r2', 'completed', undefined, [{ type: 'function_call', name: 'show_card', call_id: 'c1', arguments: '{"card_id":"milk"}' }]);
    expect((await interruptions()).events[0].answered).toBe('unknown');
    const followup = lastRequest(); expect(followup.kind).toBe('followup');
    created('r3', followup); audio('started', 'r3'); says('r3', '看，牛奶。'); done('r3'); audio('stopped', 'r3');
    expect((await interruptions()).events[0].answered).toBe('yes');
  });
  it.each(['missing', 'failed'])('counts the answer the app asked for itself when the reply was %s', async (reply) => {
    speaks('r1'); interrupt('r1', 'i1'); childStops('i1');
    if (reply === 'failed') { created('r2'); done('r2', 'failed'); }
    expect((await interruptions()).events[0].answered).toBe('unknown');
    vi.advanceTimersByTime(ANSWER.graceMs + 1);
    const rescue = lastRequest(); expect(rescue.kind).toBe('answer');
    created('r3', rescue); audio('started', 'r3'); says('r3', '对，苹果。');
    expect((await interruptions()).events[0].answered).toBe('unknown');
    done('r3'); audio('stopped', 'r3');
    expect((await interruptions()).events).toMatchObject([{ teacherStopped: 'yes', answered: 'yes' }]);
  });
  it('counts a reply created before the commit was reported', async () => {
    speaks('r1'); childStarts('i1'); audio('cleared', 'r1'); done('r1', 'cancelled', 'turn_detected');
    feed({ type: 'input_audio_buffer.speech_stopped', item_id: 'i1', audio_end_ms: 1800 }); created('r2');
    feed({ type: 'input_audio_buffer.committed', item_id: 'i1' });
    audio('started', 'r2'); says('r2', '对，苹果。'); done('r2'); audio('stopped', 'r2');
    expect((await interruptions()).events).toMatchObject([{ teacherStopped: 'yes', answered: 'yes' }]);
  });
  it('does not take the late reply the app cancels for an interruption', async () => {
    speaks('r1'); interrupt('r1', 'i1'); childStops('i1');
    vi.advanceTimersByTime(ANSWER.graceMs + 1);
    const rescue = lastRequest(); created('r2', rescue); audio('started', 'r2'); says('r2', '对，苹果。');
    created('late'); expect(sent.at(-1)).toEqual({ type: 'response.cancel', response_id: 'late' });
    done('late', 'cancelled', 'client_cancelled'); done('r2'); audio('stopped', 'r2');
    const { events, unlinkedCancelled } = await interruptions();
    expect(events).toMatchObject([{ trigger: 'speech_detected', teacherStopped: 'yes', answered: 'yes' }]);
    expect(unlinkedCancelled).toEqual([]);
    expect((await report()).responseStats).toMatchObject({ total: 3, cancelled: 1, emptyCancelled: 0 }); // opening, r1, r2
  });
  it('writes unknown for a stop with no known cause and does not guess an answer', async () => {
    speaks('r1'); audio('cleared', 'r1'); done('r1', 'cancelled');
    conversation.setPresented({ kind: 'card', id: 'milk' });
    speaks('r2'); done('r2', 'cancelled', 'client_cancelled'); audio('cleared', 'r2');
    const { events, summary, unlinkedCancelled, markdown } = await interruptions();
    expect(events).toMatchObject([{ trigger: 'unknown', teacherStopped: 'yes', answered: 'unknown', target: { id: 'apple' } }, { trigger: 'unknown', answered: 'unknown', target: { id: 'milk' } }]);
    expect(summary!.trigger).toEqual({ speech_detected: 0, pause: 0, unknown: 2 });
    expect(unlinkedCancelled).toEqual([]);
    expect(markdown.split('\n').filter((line) => /^\| \d/.test(line))).toHaveLength(2);
    expect(markdown).toContain('未知');
    expect(markdown.split('\n').at(-1)).toBe('口径：手动模式的总数含没有让老师停下的短重叠；「有回应」不判断答得对不对题；检测到的说话声可能是回声。');
  });
  it('trusts the provider reason when the cancellation is seen before the speech event', async () => {
    speaks('r1'); audio('cleared', 'r1'); done('r1', 'cancelled', 'turn_detected');
    expect((await interruptions()).events).toMatchObject([{ trigger: 'speech_detected', teacherStopped: 'yes', answered: 'unknown' }]);
  });
  it('records a pause as its own cause', async () => {
    speaks('r1'); conversation.setPaused(true); done('r1', 'cancelled', 'client_cancelled'); audio('cleared', 'r1');
    expect((await interruptions()).events).toMatchObject([{ trigger: 'pause', teacherStopped: 'yes', answered: 'not_applicable' }]);
  });
  it('keeps what is still open as unknown while the call runs', async () => {
    speaks('r1'); childStarts('i1');
    expect((await interruptions()).events).toMatchObject([{ teacherStopped: 'unknown', answered: 'unknown', speechMs: null }]);
  });
  it('reports a recorded call without interruptions as zero, not as missing records', async () => {
    childStarts('i1'); childStops('i1'); replies('r1'); conversation.close();
    const result = await interruptions();
    expect(result).toMatchObject({ recorded: true, events: [], summary: { total: 0 } });
    expect(result.markdown).toContain('没有打断');
  });
  it('stores no child words and never lets a failed write reach the lesson', async () => {
    vi.spyOn(queries, 'updateRealtimeResponse').mockImplementation(() => { throw new Error('disk full'); });
    speaks('r1'); expect(() => { interrupt('r1', 'i1'); childStops('i1'); }).not.toThrow();
    const rows = getDb().prepare("SELECT text FROM realtime_responses WHERE lesson_id = ? AND kind LIKE 'interruption%'").all(session.id) as Array<{ text: string }>;
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => /heard|苹果/.test(row.text))).toBe(false);
  });
});

describe('interruption records, manual mode', () => {
  beforeEach(() => begin(true));
  const finishTurn = () => { conversation.childSpeech('end'); vi.advanceTimersByTime(MANUAL_TURN.commitAfterSilenceMs); };
  const answer = (item: string, id: string) => { feed({ type: 'input_audio_buffer.committed', item_id: item }); created(id, lastRequest()); audio('started', id); says(id, '好的。'); done(id); audio('stopped', id); };

  it('records speech past the threshold as a stop and the commit response as the answer', async () => {
    speaks('r1'); conversation.childSpeech('start'); vi.advanceTimersByTime(MANUAL_TURN.interruptAfterMs);
    done('r1', 'cancelled', 'client_cancelled'); audio('cleared', 'r1');
    finishTurn(); answer('i1', 'r2');
    const { events, summary, unlinkedCancelled } = await interruptions();
    expect(events).toMatchObject([{ mode: 'manual', trigger: 'speech_detected', decision: 'interrupt', speechMs: 1500, teacherStopped: 'yes', answered: 'yes', target: { id: 'apple' } }]);
    expect(summary!.total).toBe(1); expect(unlinkedCancelled).toEqual([]);
  });
  it('records a short echo as not stopping the teacher, answered once the teacher is done', async () => {
    speaks('r1'); conversation.childSpeech('start'); vi.advanceTimersByTime(400); finishTurn();
    done('r1'); audio('stopped', 'r1'); answer('i1', 'r2');
    expect((await interruptions()).events).toMatchObject([{ decision: 'below_threshold', speechMs: 400, teacherStopped: 'no', answered: 'yes' }]);
  });
  it('records a turn dropped by a pause as unanswered and the pause as what stopped the teacher', async () => {
    speaks('r1'); conversation.childSpeech('start'); vi.advanceTimersByTime(300); conversation.setPaused(true);
    done('r1', 'cancelled', 'client_cancelled'); audio('cleared', 'r1');
    expect((await interruptions()).events).toMatchObject([
      { trigger: 'speech_detected', decision: 'turn_dropped', teacherStopped: 'no', answered: 'no', answerNote: 'turn_dropped' },
      { trigger: 'pause', teacherStopped: 'yes', answered: 'not_applicable' }]);
  });
  it('leaves the outcome unknown when a sent stop is never confirmed', async () => {
    speaks('r1'); conversation.childSpeech('start'); vi.advanceTimersByTime(MANUAL_TURN.interruptAfterMs); conversation.close();
    expect((await interruptions()).events).toMatchObject([{ decision: 'interrupt', teacherStopped: 'unknown', answered: 'no' }]);
  });
});

describe('lessons without interruption records', () => {
  it('reports an old Realtime lesson as not recorded and still builds everything else', async () => {
    begin(); speaks('r1'); interrupt('r1', 'i1'); childStops('i1'); replies('r2'); conversation.close();
    getDb().prepare("DELETE FROM realtime_responses WHERE lesson_id = ? AND kind LIKE 'interruption%'").run(session.id);
    const data = await report();
    expect(data.interruptions).toMatchObject({ recorded: false, events: [], summary: null, unlinkedCancelled: null });
    expect(data.interruptions!.markdown).toBe('这节课没有打断记录，可能是旧课次或记录未写入，不能当作没有打断。');
    expect(data.responseStats).toMatchObject({ total: 3, cancelled: 1 });
  });
});
