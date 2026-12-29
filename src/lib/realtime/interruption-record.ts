// The stored shape, shared by the recorder and the read-only lesson report. Keep it free of server imports.
import type { PresentedTarget } from '@/lib/realtime-protocol';

/** Rows of these kinds in `realtime_responses` are bookkeeping, not provider responses. The log row marks a call that records interruptions, so "none" differs from "not recorded". */
export const INTERRUPTION_KIND = 'interruption';
export const INTERRUPTION_LOG_KIND = 'interruption_log';
/** A reply that came too late: the app had already answered the child itself, or no longer wanted the answer it had asked for. The app cancels it; nobody interrupted it. */
export const LATE_REPLY_KIND = 'late-reply';

export type InterruptionTrigger = 'speech_detected' | 'pause' | 'unknown';
export type TeacherStopped = 'yes' | 'no' | 'unknown';
export type ChildAnswered = 'yes' | 'partial' | 'no' | 'not_applicable' | 'unknown';
/** Stored as JSON. Never holds what the child said; `unknown` means the provider events do not settle it. */
export interface InterruptionRecord {
  n: number; at: string; mode: 'auto' | 'manual';
  /** What the browser had on screen, null if it had not reported anything yet. */
  target: PresentedTarget | null;
  /** Was the child hearing the teacher, or was a response still being prepared? */
  teacher: 'speaking' | 'preparing';
  /** `realtime_responses` ids of the teacher responses in progress or playing; null until (or unless) that row is saved. */
  responses: Array<number | null>;
  /** speech_detected is the detector's view: it can also be echo or noise. */
  trigger: InterruptionTrigger;
  /** Manual mode only: what the app decided about the overlap. */
  decision?: 'interrupt' | 'below_threshold' | 'teacher_finished' | 'turn_dropped';
  speechMs: number | null;
  teacherStopped: TeacherStopped;
  /** yes: a spoken response bound to this speech played to its end; partial: it started but was cut off or never confirmed finished. */
  answered: ChildAnswered;
  answerNote?: 'child_spoke_again' | 'not_committed' | 'turn_dropped' | 'audio_not_confirmed';
}
