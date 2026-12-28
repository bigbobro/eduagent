import { describe, expect, it } from 'vitest';
import { audioChanges, judge, SegmentRecorder, summarizeQuiet, summarizeTrials, type AudioState, type RoundChecks, type Segment } from './analysis';

const seg = (startAt: number, spanMs: number, confirmed = true): Segment => ({ startAt, endAt: startAt + spanMs, spanMs, voicedMs: spanMs, confirmed });
const good: RoundChecks = { micHeardBeforeTest: true, echoCancellation: true, frameCoverage: 1, teacherLevel: 0.05, outputVolume: 50, outputMuted: false, changedDuring: [] };
const hits = (detected: number) => ({ trials: 10, detected, outsideWindow: 0, spanMs: [] });
const quiet = (...segments: Segment[]) => summarizeQuiet(segments, 1000, 181_000);

describe('SegmentRecorder', () => {
  it('measures voiced time without the trailing silence and keeps an unfinished segment', () => {
    const r = new SegmentRecorder(); let now = 0;
    const frame = (p: number) => r.frame(p, now += 32);
    frame(0.1); frame(0.9); r.start(now); frame(0.2); frame(0.3); r.confirm(); frame(0.1); frame(0.1); r.end();
    frame(0.9); r.start(now);
    expect(r.segments).toEqual([
      { startAt: 32, endAt: 128, spanMs: 96, voicedMs: 64, confirmed: true },
      { startAt: 192, endAt: 224, spanMs: 32, voicedMs: 32, confirmed: false },
    ]);
    expect(r.speaking).toBe(true);
  });
});

describe('echo that stays between the two thresholds', () => {
  it('fails 8 loud frames followed by 60 quieter ones: the detector holds the segment open for about 2 s', () => {
    const r = new SegmentRecorder(); let now = 1000;
    for (let i = 0; i < 68; i++) {
      r.frame(i < 8 ? 0.9 : 0.3, now += 32);
      if (i === 0) r.start(now);
      if (i === 5) r.confirm();
    }
    for (let i = 0; i < 15; i++) r.frame(0.1, now += 32);
    r.end();
    const result = summarizeQuiet(r.segments, 0, 180_000);
    expect(result.detections).toEqual([{ spanMs: 68 * 32, voicedMs: 68 * 32 }]);
    expect(result.long).toBe(1);
    expect(judge(result, hits(10), good).status).toBe('fail');
  });
});

describe('audioChanges', () => {
  const state: AudioState = { output: 'builtin-speaker', outputKey: 'a', input: 'usb', inputKey: 'm', volume: 40, muted: false };
  it('names what differs from the start of the test', () => {
    expect(audioChanges(state, { ...state })).toEqual([]);
    expect(audioChanges(state, { ...state, volume: 30, muted: true })).toEqual(['volume', 'muted']);
    expect(audioChanges(state, { ...state, outputKey: 'b', inputKey: 'n' })).toEqual(['output', 'input']);
  });
});

describe('summaries', () => {
  it('counts quiet-phase segments that cross either edge and splits them at 1.5 s', () => {
    const result = quiet(seg(0, 500), seg(900, 200), seg(5000, 1499), seg(180_900, 1500), seg(181_000, 900), seg(9000, 64, false));
    expect(result).toMatchObject({ falseDetections: 3, long: 1, short: 2, tooShortIgnored: 1 });
  });
  it('counts each prompt window once and reports speech outside the windows', () => {
    const result = summarizeTrials([seg(100, 300), seg(900, 300), seg(3500, 300), seg(5100, 300, false)], [{ from: 0, to: 3000 }, { from: 5000, to: 8000 }]);
    expect(result).toMatchObject({ trials: 2, detected: 1, outsideWindow: 1 });
  });
});

describe('judge', () => {
  it('applies the pass line at its edges', () => {
    expect(judge(quiet(seg(5000, 1499)), hits(8), good).status).toBe('pass');
    expect(judge(quiet(seg(5000, 1500)), hits(10), good).status).toBe('fail');
    expect(judge(quiet(seg(5000, 300), seg(9000, 300)), hits(10), good).status).toBe('fail');
    expect(judge(quiet(), hits(7), good).status).toBe('fail');
  });
  it.each<Partial<RoundChecks>>([
    { micHeardBeforeTest: false }, { echoCancellation: false }, { frameCoverage: 0.5 }, { teacherLevel: 0 }, { outputVolume: 0 }, { outputMuted: true }, { changedDuring: ['volume'] },
  ])('never passes an untrustworthy run: %o', (bad) => {
    expect(judge(quiet(), hits(10), { ...good, ...bad }).status).toBe('invalid');
  });
  it('accepts an output device that has no software volume', () => {
    expect(judge(quiet(), hits(10), { ...good, outputVolume: null }).status).toBe('pass');
  });
});
