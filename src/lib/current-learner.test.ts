import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateLearnerLoad, loadLearners, readCurrentLearnerId, saveCurrentLearnerId, selectedLearner, type LearnerProfile } from './current-learner';
const items = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] as LearnerProfile[];
afterEach(() => vi.unstubAllGlobals());
describe('learner list reads', () => {
  it('shares concurrent reads without caching a settled list', async () => {
    let profiles = items;
    const fetch = vi.fn(async () => new Response(JSON.stringify(profiles)));
    vi.stubGlobal('fetch', fetch);

    expect(await Promise.all([loadLearners(), loadLearners()])).toEqual([items, items]);
    expect(fetch).toHaveBeenCalledTimes(1);
    profiles = [items[1]];
    expect(await loadLearners()).toEqual([items[1]]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('shares a failure but lets the next read retry', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(items)));
    vi.stubGlobal('fetch', fetch);

    const results = await Promise.allSettled([loadLearners(), loadLearners()]);
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await loadLearners()).toEqual(items);
  });

  it('starts a fresh read after a write, even when an older read is pending', async () => {
    let finishOld!: (response: Response) => void;
    let finishNew!: (response: Response) => void;
    const fetch = vi.fn()
      .mockReturnValueOnce(new Promise<Response>(resolve => { finishOld = resolve; }))
      .mockReturnValueOnce(new Promise<Response>(resolve => { finishNew = resolve; }));
    vi.stubGlobal('fetch', fetch);

    const old = loadLearners();
    invalidateLearnerLoad();
    const fresh = loadLearners();
    finishOld(new Response(JSON.stringify(items)));
    await old;
    const concurrent = loadLearners();
    finishNew(new Response(JSON.stringify([items[1]])));
    expect(await Promise.all([fresh, concurrent])).toEqual([[items[1]], [items[1]]]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
describe('current learner selection', () => {
  it('auto-selects a single child and validates a stored selection against the live list', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
    expect(selectedLearner([items[0]])).toEqual(items[0]);
    expect(selectedLearner(items)).toBeUndefined();
    saveCurrentLearnerId('b'); expect(selectedLearner(items)).toEqual(items[1]);
    saveCurrentLearnerId('deleted'); expect(selectedLearner(items)).toBeUndefined();
    saveCurrentLearnerId(null); expect(readCurrentLearnerId()).toBeNull();
  });
  it('returns to selection and never throws when localStorage is unavailable', () => {
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } });
    expect(readCurrentLearnerId()).toBeNull();
    expect(() => saveCurrentLearnerId('a')).not.toThrow();
    expect(() => saveCurrentLearnerId(null)).not.toThrow();
    expect(selectedLearner(items)).toBeUndefined();
  });
});
