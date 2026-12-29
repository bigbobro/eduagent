import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Page from './page';
import { ONBOARDING_SKIP_CHILD } from '@/lib/onboarding-entry';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
const values = new Map<string, string>();
beforeEach(() => {
  push.mockClear();
  values.clear();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]')));
});
afterEach(() => vi.unstubAllGlobals());

it('adds the first child through onboarding step 3 even after that step was skipped', async () => {
  values.set(ONBOARDING_SKIP_CHILD, '1');
  render(<Page />);
  fireEvent.click(await screen.findByRole('button', { name: '添加第一个孩子' }));
  expect(push).toHaveBeenCalledWith('/onboarding?step=3');
  expect(values.has(ONBOARDING_SKIP_CHILD)).toBe(false);
});
