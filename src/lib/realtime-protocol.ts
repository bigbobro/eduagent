import { z } from 'zod';
import { lessonPhaseSchema } from './lesson-protocol';

export const realtimeAssessmentSchema = z.object({
  target_id: z.string().min(1),
  result: z.enum(['correct', 'close', 'wrong', 'off_topic', 'silence']),
  heard: z.string().max(1000), evidence: z.string().max(1000),
  mastered: z.boolean(), next_action: z.enum(['retry', 'review', 'advance', 'skip']),
  next_card_id: z.string().nullable(), next_phase: lessonPhaseSchema.nullable(),
});
export type RealtimeAssessment = z.infer<typeof realtimeAssessmentSchema>;
/** What the silent assessor response reports about one child utterance; the app adds the target bound at speech start. */
export const assessorReportSchema = z.object({
  result: z.enum(['correct', 'close', 'wrong', 'not_attempt']),
  heard: z.string().max(1000), evidence: z.string().max(1000),
  mastered: z.boolean(), next_action: z.enum(['retry', 'review', 'advance', 'skip']),
});
export const showCardSchema = z.object({ card_id: z.string().min(1) });
/** What the browser actually rendered; speech is bound to it when the provider detects speech start. */
const presentedTargetSchema = z.object({ kind: z.enum(['card', 'quiz']), id: z.string().min(1).max(200) });
export type PresentedTarget = z.infer<typeof presentedTargetSchema>;

const owner = { sessionId: z.string().min(1), learnerId: z.string().min(1) };
export const realtimeRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), learnerId: z.string().min(1), courseId: z.string().min(1), fresh: z.boolean().optional(), game: z.boolean().optional(), speaker: z.boolean().optional() }),
  z.object({ action: z.literal('end'), ...owner }),
  // WebRTC offer; the mock transport has no media peer and sends null.
  z.object({ action: z.literal('connect'), ...owner, sdp: z.string().min(1).max(64_000).nullable() }),
  z.object({ action: z.literal('presented'), ...owner, target: presentedTargetSchema }),
  z.object({ action: z.literal('present-quiz'), ...owner, quizId: z.string().min(1) }),
  z.object({ action: z.literal('repeat'), ...owner, cardId: z.string().min(1) }),
  z.object({ action: z.literal('pick'), ...owner, turnId: z.string().uuid(), quizId: z.string().min(1), cardId: z.string().min(1) }),
  z.object({ action: z.literal('phase'), ...owner, to: lessonPhaseSchema }),
  z.object({ action: z.literal('pause'), ...owner, paused: z.boolean() }),
  // Experimental manual-turn mode only: the child started/stopped speaking (browser-local VAD or the test script).
  z.object({ action: z.literal('speech'), ...owner, phase: z.enum(['start', 'end']), voicedMs: z.number().min(0).max(600_000).optional() }),
  // Speech the page noticed but never sent, because its microphone was closed. Counts and reasons only, no audio.
  z.object({ action: z.literal('overlap'), ...owner, outcome: z.literal('unheard'), reason: z.enum(['teacher', 'release', 'card-sound']),
    voicedMs: z.number().min(0).max(600_000), sinceTeacherMs: z.number().min(0).max(600_000).nullable(), reopened: z.boolean() }),
  // Offline transport only: the controlled provider double "hears" a labelled utterance. `reply` makes its automatic reply go missing, `rescue` also the app's own request for one.
  z.object({ action: z.literal('mock-speech'), ...owner, utterance: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('attempt'), reply: z.enum(['none', 'failed', 'empty']).optional(), rescue: z.literal('failed').optional() }), z.object({ kind: z.literal('request'), cardId: z.string().min(1) }), z.object({ kind: z.literal('chat'), playMs: z.number().int().min(100).max(10_000).optional() }),
  ]) }),
]);
type RealtimeRequest = z.infer<typeof realtimeRequestSchema>;
export type UnheardSpeech = Pick<Extract<RealtimeRequest, { action: 'overlap' }>, 'reason' | 'voicedMs' | 'sinceTeacherMs' | 'reopened'>;
export type MockUtterance = Extract<RealtimeRequest, { action: 'mock-speech' }>['utterance'];
export const realtimeUsageSchema = z.object({
  total_tokens: z.number().int().nonnegative().optional(),
  input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative(),
  input_token_details: z.object({ text_tokens: z.number().int().nonnegative(), audio_tokens: z.number().int().nonnegative(),
    image_tokens: z.literal(0).optional(), cached_tokens: z.number().int().nonnegative(), cached_tokens_details: z.object({ text_tokens: z.number().int().nonnegative(), audio_tokens: z.number().int().nonnegative() }).optional() }),
  output_token_details: z.object({ text_tokens: z.number().int().nonnegative(), audio_tokens: z.number().int().nonnegative() }),
});
export type RealtimeUsage = z.infer<typeof realtimeUsageSchema>;

export const receiptSchema = z.object({
  ok: z.boolean(), error: z.string().optional(), cardId: z.string(), revision: z.number().int().nonnegative(),
  progress: z.object({ clearedCardIds: z.array(z.string()), totalAttempts: z.number().int().nonnegative(), currentPhase: lessonPhaseSchema, collectedCardIds: z.array(z.string()).optional() }),
  quiz: z.object({ quizId: z.string(), ok: z.boolean(), correct: z.boolean(), source: z.enum(['legacy-asr', 'application', 'model']), next: z.enum(['retry', 'advance']) }).optional(),
  assessment: realtimeAssessmentSchema.optional(),
  /** Card receipts only: `sound` = play this card's own sound once as it appears (English visible); `sound-quiz` = a sound quiz (English hidden until answered). */
  cue: z.enum(['sound', 'sound-quiz']).optional(),
});
/** Provider events the browser uses for its conversation state. Mock transport forwards these over SSE. */
const providerEventSchema = z.object({
  type: z.string().max(100), response_id: z.string().max(200).optional(), item_id: z.string().max(200).optional(), delta: z.string().max(20_000).optional(),
  response: z.object({ id: z.string().max(200), status: z.string().max(40).optional(), metadata: z.record(z.string(), z.string().max(200)).nullable().optional() }).optional(),
});
export type ProviderEvent = z.infer<typeof providerEventSchema>;
const realtimeEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('answer'), sdp: z.string().max(64_000).nullable() }),
  z.object({ type: z.literal('receipt'), receipt: receiptSchema }),
  z.object({ type: z.literal('provider'), event: providerEventSchema }),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
  /** This sitting is over, the course is not complete: progress is saved; the goodbye is coming, then the browser ends the call. */
  z.object({ type: z.literal('sitting-ended') }),
  /** Word battle only: the sitting's closing recall game starts now; the browser switches to the battle scene. */
  z.object({ type: z.literal('sitting-wrap-up') }),
  /** Manual-turn fallback: the browser should send output_audio_buffer.clear over its data channel. */
  z.object({ type: z.literal('clear-output') }),
]);
export type RealtimeEvent = z.infer<typeof realtimeEventSchema>;
export function parseRealtimeEvent(json: string): RealtimeEvent { return realtimeEventSchema.parse(JSON.parse(json)); }
export function encodeRealtimeEvent(event: RealtimeEvent): string { return `data: ${JSON.stringify(event)}\n\n`; }
