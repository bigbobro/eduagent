import { describe, expect, it } from 'vitest';
import { judge, SegmentRecorder, summarizeQuiet, summarizeTrials, type RoundChecks, type Segment } from './analysis';

const seg = (startAt: number, spanMs: number, confirmed = true): Segment => ({ startAt, endAt: startAt + spanMs, spanMs, voicedMs: spanMs, confirmed });
const good: RoundChecks = { micHeardBeforeTest: true, echoCancellation: true, frameCoverage: 1, teacherLevel: 0.05, outputVolume: 50, outputMuted: false, outputChanged: false };
const hits = (detected: number) => ({ trials: 10, detected, outsideWindow: 0, spanMs: [] });
const quiet = (...segments: Segment[]) => summarizeQuiet(segments, 1000, 181_000);

describe('SegmentRecorder', () => {
  it('measures voiced time without the trailing silence and keeps an unfinished segment', () => {
    const r = new SegmentRecorder(); let now = 0;
    const frame = (p: number) => r.frame(p, now += 32);
    frame(0.1); frame(0.9); r.start(now); frame(0.3); frame(0.8); r.confirm(); frame(0.1); frame(0.1); r.end();
    frame(0.9); r.start(now);
    expect(r.segments).toEqual([
      { startAt: 32, endAt: 128, spanMs: 96, voicedMs: 64, confirmed: true },
      { startAt: 192, endAt: 224, spanMs: 32, voicedMs: 32, confirmed: false },
    ]);
    expect(r.speaking).toBe(true);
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
    { micHeardBeforeTest: false }, { echoCancellation: false }, { frameCoverage: 0.5 }, { teacherLevel: 0 }, { outputVolume: 0 }, { outputMuted: true }, { outputChanged: true },
  ])('never passes an untrustworthy run: %o', (bad) => {
    expect(judge(quiet(), hits(10), { ...good, ...bad }).status).toBe('invalid');
  });
  it('accepts an output device that has no software volume', () => {
    expect(judge(quiet(), hits(10), { ...good, outputVolume: null }).status).toBe('pass');
  });
});
