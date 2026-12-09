import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProgressSnapshot } from '@/types/progress';
import { LessonDoneClient } from './LessonDoneClient';

const routerPush = vi.hoisted(() => vi.fn());
let unavailableEndpoint: string | undefined;
let progressResponse: ProgressSnapshot;

vi.mock('next/navigation', () => ({
  usePathname: () => '/lesson/food/done',
  useRouter: () => ({ push: routerPush }),
}));

const progress: ProgressSnapshot = {
  courses: [
    {
      courseId: 'food',
      courseTitle: '食物 Food',
      courseTone: 'peach',
      totalWords: 12,
      masteredWords: 2,
      timesStarted: 1,
      progressPercent: 0,
      hasResume: false,
      completed: false,
      words: [
        { word: 'apple', zh: '苹果', attempts: 2, correct: 2, masteryStars: 2, lastPracticed: '2026-05-22T00:00:00.000Z' },
        { word: 'milk', zh: '牛奶', attempts: 2, correct: 2, masteryStars: 2, lastPracticed: '2026-05-22T00:00:00.000Z' },
      ],
    },
  ],
  totalWordsMastered: 2,
  generatedAt: '2026-05-22T00:00:00.000Z',
};

describe('LessonDoneClient', () => {
  beforeEach(() => {
    unavailableEndpoint = undefined;
    progressResponse = progress;
    routerPush.mockClear();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/learners') return Promise.resolve(new Response(JSON.stringify([{ id: 'test-learner', name: '宝宝' }])));
      if (url.startsWith(`/api/${unavailableEndpoint}?`)) return new Response(null, { status: 503 });
      if (url.startsWith('/api/sessions')) return new Response('[]');
      if (url.startsWith('/api/stats')) return new Response(JSON.stringify({ totalSessions:1,totalMinutes:15,last7Days:[] }));
      if (url !== '/api/progress?learnerId=test-learner') throw new Error(`unexpected fetch: ${url}`);
      return new Response(JSON.stringify(progressResponse), { status: 200 });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads progress without depending on the course catalog request', async () => {
    render(<LessonDoneClient courseId="food" />);

    expect(await screen.findByRole('heading', { name: '食物课,过关 2 个词' })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalledWith('/api/courses');
    expect(fetch).toHaveBeenCalledWith('/api/progress?learnerId=test-learner');
  });

  it('celebrates lesson completion without requesting aggregate stats', async () => {
    unavailableEndpoint = 'stats';
    render(<LessonDoneClient courseId="food" />);

    expect(await screen.findByRole('heading', { name: '食物课,过关 2 个词' })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringMatching(/^\/api\/stats\?/));
  });

  it('offers to start an unstarted course without celebrating it', async () => {
    progressResponse = {
      ...progress,
      totalWordsMastered: 0,
      courses: [{
        ...progress.courses[0],
        timesStarted: 0,
        masteredWords: 0,
        words: progress.courses[0].words.map(word => ({
          ...word, attempts: 0, correct: 0, masteryStars: 0, lastPracticed: null,
        })),
      }],
    };
    render(<LessonDoneClient courseId="food" />);

    expect(await screen.findByRole('heading', { name: '这门课还没开始' })).toBeTruthy();
    expect(screen.queryByText('课堂完成')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '开始上课' }));
    expect(routerPush).toHaveBeenCalledWith('/lesson/food?learnerId=test-learner');
  });

  it.each(['progress', 'sessions'])('shows an error if %s is unavailable', async endpoint => {
    unavailableEndpoint = endpoint;
    render(<LessonDoneClient courseId="food" />);

    expect(await screen.findByRole('heading', { name: '暂时读不到课堂记录' })).toBeTruthy();
  });
});
