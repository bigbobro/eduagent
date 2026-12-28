/** Starting values, not measured on real lessons yet: tune from the `answer rescued` log. */
export const ANSWER = {
  /** How long the provider may take to start (or restart) a reply before the app asks for one itself. */
  graceMs: 2500,
  /** `speech_started` without an end for this long no longer holds back the app. */
  stuckSpeechMs: 30_000,
};
export type DropReason = 'target-changed' | 'phase-changed' | 'paused' | 'ended' | 'child-acted' | 'app-spoke' | 'no-quota' | 'gave-up';
export type Rescue = { kind: 'answer' } | { kind: 'followup'; parent: string; noTools: boolean };
export type Debt = Rescue & { since: number; response: string | null; failed: boolean };

/**
 * Which child utterance still waits for the teacher. One owner for three facts that must agree: the input the next reply
 * belongs to, whether the teacher still owes a reply (or the spoken follow-up of a tool), and whether the one rescue of this
 * utterance was used. Holds state only: the conversation owns the clock and sends the requests.
 */
export class AnswerLedger {
  /** Latest committed input no response has claimed yet. It outlives a dropped debt: a reply already on its way is still its feedback. */
  private input: string | null = null;
  /** The input the current debt is about. */
  private item: string | null = null;
  private stopping = false;
  private rescued = false;
  /** The app answered an input the provider had not reacted to; a provider reply showing up later would be a second answer. */
  private lateReply = false;
  /** A provider reply created after `speech_stopped` but before its commit was reported: it already answers that commit. */
  private early: { response: string; outcome: 'open' | 'settled' | 'failed' } | null = null;
  debt: Debt | null = null;

  /** Speech ended, its commit is due: the reply slot belongs to the child. */
  stopped(): void { this.stopping = true; this.lateReply = false; this.early = null; }
  /** Speech ended but no commit followed. */
  uncommitted(): boolean { const was = this.stopping; this.stopping = false; return was; }
  /** A new utterance replaces an unanswered one: both are in the conversation, one reply covers them. `owed` false: bind only.
   *  Returns the reply that was created ahead of this commit, if any; the caller binds it to the input. */
  committed(item: string, owed: boolean, now: number): string | null {
    const early = this.early; this.early = null;
    this.stopping = false; this.lateReply = false; this.rescued = false;
    this.item = item; this.input = early ? null : item;
    // Its tools already ran: what is still due is their follow-up, not another answer.
    const followup = early?.outcome === 'settled' && this.debt?.kind === 'followup' && this.debt.parent === early.response ? this.debt : null;
    if (!owed) this.debt = null;
    else if (early?.outcome === 'settled') this.debt = followup;
    else this.debt = { kind: 'answer', since: now, response: early?.response ?? null, failed: early?.outcome === 'failed' };
    return early?.response ?? null;
  }
  /** A reply to child speech was created; returns the input it answers. `late` means the app already answered it. */
  claimed(response: string, by: 'provider' | 'app' | 'rescue'): { input: string | null; late: boolean } {
    const late = by === 'provider' && !this.input && this.lateReply;
    if (late) return { input: null, late };
    if (by === 'provider' && this.stopping) this.early = { response, outcome: 'open' };
    const unseen = this.input !== null;
    const input = by === 'rescue' ? this.item : this.input;
    this.input = null;
    if (this.debt?.kind === 'answer' && input === this.item) this.assign(response);
    if (by === 'rescue') this.lateReply = unseen;
    return { input, late };
  }
  /** The follow-up of a tool was created. */
  followed(response: string): void { if (this.debt?.kind === 'followup') this.assign(response); }
  /** The tools of `parent` ran and the teacher still has to speak about them. */
  chained(parent: string, noTools: boolean, now: number): void { this.debt = { kind: 'followup', parent, noTools, since: now, response: null, failed: false }; }
  /** This response was heard, or was silent on purpose. */
  settled(response: string | undefined): void { if (response && this.early?.response === response) this.early.outcome = 'settled'; if (response && this.debt?.response === response) this.debt = null; }
  /** This response ended and nothing was heard so far. It stays linked: its audio start can still arrive after `response.done`. */
  failed(response: string): void { if (this.early?.response === response && this.early.outcome === 'open') this.early.outcome = 'failed'; if (this.debt?.response === response) { this.debt.failed = true; this.lateReply = false; } }
  drop(): Debt | null { const debt = this.debt; this.debt = null; return debt; }
  /** Takes the single rescue of this utterance; null when it is already used. */
  rescue(): Debt | null { if (!this.debt || this.rescued) return null; this.rescued = true; return this.debt; }

  /** App speech has to wait: the child's reply comes first. */
  get blocksAppSpeech(): boolean { return this.stopping || this.debt?.kind === 'answer'; }
  /** Something is due and nothing is producing it. */
  get waiting(): boolean { return this.stopping || Boolean(this.debt && (!this.debt.response || this.debt.failed)); }
  private assign(response: string): void { this.debt!.response = response; this.debt!.failed = false; }
}
