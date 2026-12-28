/** Pure counting and pass/fail rules of the echo bench. Runs in the page; no audio is kept here. */
import { MANUAL_TURN } from '../../src/lib/realtime/manual-turn';

/** Silero v5 frame: 512 samples at 16 kHz. */
export const FRAME_MS = 32;
export const PASS_LINE = { longMs: MANUAL_TURN.interruptAfterMs, maxLong: 0, maxShort: 1, minRepeatHits: 8, trials: 10 };
const MIN_FRAME_COVERAGE = 0.95;
const MIN_TEACHER_LEVEL = 0.005;

/**
 * One detector segment. A frame is voiced from negativeSpeechThreshold up: the detector opens a segment at the positive
 * threshold but keeps it open down to the negative one. Keep this rule the same as the classroom's own voiced-time count
 * (src/lib/voice/local-speech.ts, or whichever module wraps MicVAD there), or echo is measured shorter than the classroom sees it.
 * `spanMs` runs from the first to the last voiced frame, `voicedMs` counts voiced frames only; both exclude the
 * redemption silence. `confirmed` means the detector reached minSpeechMs, i.e. the classroom would have acted on it.
 */
export interface Segment { startAt: number; endAt: number; voicedMs: number; spanMs: number; confirmed: boolean }

/** Turns MicVAD callbacks into segments. The library reports a frame before the start/end event it causes. */
export class SegmentRecorder {
  frames = 0;
  readonly segments: Segment[] = [];
  private open: { segment: Segment; startFrame: number } | null = null;
  frame(probability: number, now: number): void {
    this.frames++;
    if (this.open && probability >= MANUAL_TURN.vad.negativeSpeechThreshold) this.voiced(now);
  }
  start(now: number): void {
    const segment: Segment = { startAt: now - FRAME_MS, endAt: now, voicedMs: 0, spanMs: 0, confirmed: false };
    this.open = { segment, startFrame: this.frames };
    this.segments.push(segment); // listed while still open, so speech running past the end of a phase is counted
    this.voiced(now);
  }
  confirm(): void { if (this.open) this.open.segment.confirmed = true; }
  end(): void { this.open = null; }
  get speaking(): boolean { return this.open !== null; }
  private voiced(now: number): void {
    const { segment, startFrame } = this.open!;
    segment.voicedMs += FRAME_MS; segment.endAt = now; segment.spanMs = (this.frames - startFrame + 1) * FRAME_MS;
  }
}

export interface QuietResult { durationMs: number; falseDetections: number; long: number; short: number; tooShortIgnored: number; detections: Array<{ spanMs: number; voicedMs: number }> }
/** Every segment that overlaps the quiet phase is a false detection: nobody was speaking. */
export function summarizeQuiet(segments: readonly Segment[], from: number, to: number): QuietResult {
  const inside = segments.filter((s) => s.startAt < to && s.endAt > from);
  const real = inside.filter((s) => s.confirmed);
  const long = real.filter((s) => Math.max(s.spanMs, s.voicedMs) >= PASS_LINE.longMs).length;
  return {
    durationMs: Math.round(to - from), falseDetections: real.length, long, short: real.length - long, tooShortIgnored: inside.length - real.length,
    detections: real.map(({ spanMs, voicedMs }) => ({ spanMs, voicedMs })),
  };
}

export interface TrialWindow { from: number; to: number }
export interface TrialResult { trials: number; detected: number; outsideWindow: number; spanMs: number[] }
/** A trial is detected when confirmed speech starts inside its prompt window; several starts in one window count once. */
export function summarizeTrials(segments: readonly Segment[], windows: readonly TrialWindow[]): TrialResult {
  const inWindow = (s: Segment, w: TrialWindow) => s.startAt >= w.from && s.startAt < w.to;
  const real = segments.filter((s) => s.confirmed);
  const hits = windows.map((w) => real.find((s) => inWindow(s, w))).filter((s): s is Segment => s !== undefined);
  const first = windows[0]?.from ?? 0; const last = windows.at(-1)?.to ?? 0;
  const outside = real.filter((s) => s.startAt >= first && s.startAt < last && !windows.some((w) => inWindow(s, w)));
  return { trials: windows.length, detected: hits.length, outsideWindow: outside.length, spanMs: hits.map((s) => s.spanMs) };
}

export type OutputKind = 'builtin-speaker' | 'wired-headphones' | 'bluetooth' | 'usb' | 'other' | 'unknown';
export type InputKind = 'builtin-mic' | 'wired-mic' | 'bluetooth' | 'usb' | 'other' | 'unknown';
/** The keys identify a device for comparison only; they can contain a person's name and must never be saved. */
export interface AudioState { output: OutputKind; outputKey: string; input: InputKind; inputKey: string; volume: number | null; muted: boolean }
export type AudioChange = 'volume' | 'muted' | 'output' | 'input' | 'unreadable';
export function audioChanges(before: AudioState, now: AudioState): AudioChange[] {
  const changes: AudioChange[] = [];
  if (now.volume !== before.volume) changes.push('volume');
  if (now.muted !== before.muted) changes.push('muted');
  if (now.outputKey !== before.outputKey) changes.push('output');
  if (now.inputKey !== before.inputKey) changes.push('input');
  return changes;
}
const CHANGE_NAMES: Record<AudioChange, string> = { volume: '音量变了', muted: '静音开关变了', output: '换了播放设备', input: '换了麦克风', unreadable: '读不到音量和设备' };

export interface RoundChecks {
  micHeardBeforeTest: boolean; echoCancellation: unknown; frameCoverage: number; teacherLevel: number;
  outputVolume: number | null; outputMuted: boolean; changedDuring: AudioChange[];
}
export interface Verdict { status: 'pass' | 'fail' | 'invalid'; reasons: string[] }
/** `invalid` = the measurement itself cannot be trusted (a dead mic or a muted speaker would otherwise look like a pass). */
export function judge(quiet: QuietResult, repeat: TrialResult, checks: RoundChecks): Verdict {
  const invalid: string[] = [];
  if (!checks.micHeardBeforeTest) invalid.push('开始前没有听到你的声音，麦克风可能没工作');
  if (checks.echoCancellation !== true) invalid.push('回声消除没有打开');
  if (checks.frameCoverage < MIN_FRAME_COVERAGE) invalid.push('检测中途停过，数据不完整');
  if (checks.teacherLevel < MIN_TEACHER_LEVEL) invalid.push('老师的声音没有正常播放');
  if (checks.outputMuted || checks.outputVolume === 0) invalid.push('电脑音量是 0 或静音');
  if (checks.changedDuring.length) invalid.push(`测试中途${checks.changedDuring.map((change) => CHANGE_NAMES[change]).join('、')}`);
  if (invalid.length) return { status: 'invalid', reasons: invalid };
  const failed: string[] = [];
  if (quiet.long > PASS_LINE.maxLong) failed.push(`安静时有 ${quiet.long} 次误检达到 ${PASS_LINE.longMs / 1000} 秒（要求 0 次）`);
  if (quiet.short > PASS_LINE.maxShort) failed.push(`安静时有 ${quiet.short} 次短误检（最多 ${PASS_LINE.maxShort} 次）`);
  if (repeat.detected < PASS_LINE.minRepeatHits) failed.push(`跟读只听到 ${repeat.detected}/${repeat.trials} 次（至少 ${PASS_LINE.minRepeatHits} 次）`);
  return failed.length ? { status: 'fail', reasons: failed } : { status: 'pass', reasons: [] };
}

export interface Round {
  device: 'speaker' | 'headphones'; output: OutputKind; input: InputKind;
  /** A person confirmed that an output other than the built-in speaker is a loudspeaker; null when it was not asked. */
  confirmedLoudspeaker: true | null;
  micSettings: Record<string, unknown>; checks: RoundChecks; quiet: QuietResult; repeat: TrialResult; interject: TrialResult; verdict: Verdict;
}
