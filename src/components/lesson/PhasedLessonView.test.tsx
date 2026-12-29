import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourseProgress } from '@/types/progress';
import { foodCourse } from '@/data/courses/food';
import { animalsCourse } from '@/data/courses/animals';
import { PhasedLessonView } from './PhasedLessonView';

const routerPush = vi.hoisted(() => vi.fn());
const lessonInstances = vi.hoisted(() => [] as any[]);
const phasedInstances = vi.hoisted(() => [] as any[]);
const phasedStartQueue = vi.hoisted(() => [] as Array<() => Promise<boolean | void>>);
// R1 (2026-07-20 session persistence): when set, the next mocked PhasedLessonController's
// startLesson() applies this resume phase/info instead of the default fresh intro→interactive
// path — mirrors what the real PhasedLessonController does after LessonController.getResumeInfo().
const phasedResumeQueue = vi.hoisted(() => [] as Array<{
  phase: string;
  resumeCardId: string;
  clearedCardIds: string[];
  passedQuizIds: string[];
}>);

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: routerPush }),
}));

vi.mock('@/lib/voice/lesson-controller', () => {
  class LessonController {
    private state = 'idle';
    private listeners = new Map<string, Set<Function>>();

    constructor() {
      lessonInstances.push(this);
    }

    on(event: string, fn: Function) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event)!.add(fn);
    }

    off(event: string, fn: Function) {
      this.listeners.get(event)?.delete(fn);
    }

    getState() {
      return this.state;
    }

    getSessionId() {
      return 'mock-session';
    }

    async startLesson() {
      this.state = 'greeting';
      this.emit('state', 'greeting');
      this.state = 'awaiting';
      this.emit('state', 'awaiting');
    }

    async sendCustomAction() {}
    async speakStatic() {}
    async endLesson() {}
    async startListening() {}
    async stopListening() {}

    emitProgress(clearedCardIds: string[]) {
      this.emit('progress', {
        clearedCardIds,
        totalAttempts: clearedCardIds.length,
        currentPhase: 'interactive',
      });
    }

    private emit(event: string, data: unknown) {
      this.listeners.get(event)?.forEach((fn) => fn(data));
    }
  }

  return { LessonController };
});

vi.mock('@/lib/voice/phased-lesson-controller', () => {
  class PhasedLessonController {
    private listeners = new Map<string, Set<Function>>();
    private resumeInfo: {
      resumed: true;
      phase: string;
      resumeCardId: string;
      clearedCardIds: string[];
      passedQuizIds: string[];
    } | null = null;

    constructor(private v2: any) {
      phasedInstances.push(this);
    }

    on(event: string, fn: Function) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event)!.add(fn);
    }

    off(event: string, fn: Function) {
      this.listeners.get(event)?.delete(fn);
    }

    async startLesson() {
      const queued = phasedStartQueue.shift();
      if (queued) return queued();
      await this.v2.startLesson();
      const resume = phasedResumeQueue.shift();
      if (resume) {
        this.resumeInfo = { resumed: true, ...resume };
        this.emit('phase-change', resume.phase);
        return true;
      }
      this.emit('phase-change', 'interactive');
      return true;
    }

    getResumeInfo() {
      return this.resumeInfo;
    }

    async endLesson() {}
    async retryTransition() { this.emit('transition-retry-change', false); }
    async requestIntroCard() { return true; }

    async completeReinforcement() {
      this.emit('phase-change', 'done');
    }

    private emit(event: string, data: unknown) {
      this.listeners.get(event)?.forEach((fn) => fn(data));
    }
  }

  return { PhasedLessonController };
});

describe('PhasedLessonView', () => {
  beforeEach(() => {
    const course: CourseProgress = { courseId:'food',courseTitle:'食物 Food',courseTone:'peach',totalWords:12,masteredWords:0,timesStarted:1,progressPercent:100,completed:true,hasResume:false,words:foodCourse.cards.filter(c=>c.kind==='word').map((c,i)=>({word:c.english,zh:c.chinese,imageUrl:c.imageUrl,attempts:1,correct:1,masteryStars:i===0?2:0,lastPracticed:null})) };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/api/learners') ? [{id:'test-learner',name:'宝宝'}] : url.includes('/api/progress') ? {courses:[course]} : url.includes('/api/sessions') ? [] : {totalSessions:1,totalMinutes:1,last7Days:[]}))));
    // A saved mode lets these lesson-flow tests start right away; the default is covered in its own block below.
    const saved = new Map([['eduagent.classroomMode', 'legacy']]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
    lessonInstances.length = 0;
    phasedInstances.length = 0;
    phasedStartQueue.length = 0;
    phasedResumeQueue.length = 0;
    routerPush.mockClear();
  });

  describe('classroom mode default and preview instructions', () => {
    const LEGACY = '按住空格键或屏幕上的按钮说话，说完松开。等麻吉说完再按。';
    const SPEAKER = '不用按键，直接说。等麻吉说完再开口，说完停一下，麻吉就会接话。';
    const HEADSET = '不用按键，直接说，也可以插话。说完停一下，麻吉就会接话。';
    const realtimeOnly = { configured: false, realtimeConfigured: true };
    const setup = (settings: () => Promise<Response>, saved: Record<string, string> = {}) => {
      const values = new Map(Object.entries(saved));
      vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
      vi.stubGlobal('fetch', vi.fn(settings));
      render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
      return values;
    };
    const reply = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });
    const startButton = () => screen.getByRole('button', { name: '我们开始吧' }) as HTMLButtonElement;
    const checked = () => screen.getAllByRole('radio').find((radio) => radio.getAttribute('aria-checked') === 'true')?.textContent;

    it.each([
      ['only Realtime is configured', reply(realtimeOnly), {}, 'Realtime', SPEAKER],
      ['only the original classroom is configured', reply({ configured: true, realtimeConfigured: false }), {}, '原有课堂', LEGACY],
      ['both are configured', reply({ configured: true, realtimeConfigured: true }), {}, '原有课堂', LEGACY],
      ['the settings response is an error', reply(realtimeOnly, 500), {}, '原有课堂', LEGACY],
      ['the settings request fails', async () => { throw new Error('offline'); }, {}, '原有课堂', LEGACY],
      ['the original classroom was saved', reply(realtimeOnly), { 'eduagent.classroomMode': 'legacy' }, '原有课堂', LEGACY],
      ['Realtime was saved', reply({ configured: true, realtimeConfigured: false }), { 'eduagent.classroomMode': 'realtime' }, 'Realtime', SPEAKER],
    ])('when %s', async (_name, settings, saved, mode, hint) => {
      const values = setup(settings, saved);
      await waitFor(() => expect(startButton().disabled).toBe(false));
      expect(checked()).toContain(mode);
      expect(screen.getByText(hint)).toBeTruthy();
      // A default is not a choice: it must not be stored as one.
      expect(values.get('eduagent.classroomMode')).toBe((saved as Record<string, string>)['eduagent.classroomMode']);
    });

    it('cannot start before the default is known', async () => {
      let finish: (value: Response) => void = () => {};
      setup(() => new Promise((resolve) => { finish = resolve; }));
      await act(async () => {});
      expect(startButton().disabled).toBe(true);
      fireEvent.click(startButton());
      expect(startButton()).toBeTruthy();
      await act(async () => { finish(new Response(JSON.stringify(realtimeOnly))); });
      expect(startButton().disabled).toBe(false);
      expect(checked()).toContain('Realtime');
    });

    it('keeps a choice made while the settings are still loading', async () => {
      let finish: (value: Response) => void = () => {};
      setup(() => new Promise((resolve) => { finish = resolve; }));
      await act(async () => {});
      fireEvent.click(screen.getByRole('radio', { name: /原有课堂/ }));
      expect(startButton().disabled).toBe(false);
      await act(async () => { finish(new Response(JSON.stringify(realtimeOnly))); });
      expect(checked()).toContain('原有课堂');
    });

    it('changes the instructions with the mode and the speaker setting', async () => {
      setup(reply({ configured: true, realtimeConfigured: true }), { 'eduagent.speakerMode': 'off' });
      expect(await screen.findByText(LEGACY)).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: /Realtime/ }));
      expect(screen.getByText(HEADSET)).toBeTruthy();
      expect(screen.queryByText(LEGACY)).toBeNull();
    });
  });

  it('initial render shows IntroFrame and start button', () => {
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
    expect(screen.getByText(/餐桌上摆着各种食物/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /我们开始吧/ })).toBeTruthy();
  });

  it('chooses the classroom mode with a two-option segmented control and remembers it', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
    const group = screen.getByRole('radiogroup', { name: '课堂模式' });
    const [legacy, realtime] = within(group).getAllByRole('radio');
    expect(legacy.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(realtime);
    expect(realtime.getAttribute('aria-checked')).toBe('true');
    expect(legacy.getAttribute('aria-checked')).toBe('false');
    expect(values.get('eduagent.classroomMode')).toBe('realtime');
    vi.unstubAllGlobals();
  });

  it('supports roving tabindex and wrapping arrow key navigation on classroom mode radios', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
    try {
      render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
      const group = screen.getByRole('radiogroup', { name: '课堂模式' });
      const [legacy, realtime] = within(group).getAllByRole('radio');

      expect(legacy.tabIndex).toBe(0);
      expect(realtime.tabIndex).toBe(-1);

      legacy.focus();
      const rightAllowed = fireEvent.keyDown(legacy, { key: 'ArrowRight' });
      expect(rightAllowed).toBe(false);
      expect(document.activeElement).toBe(realtime);
      expect(realtime.getAttribute('aria-checked')).toBe('true');
      expect(legacy.getAttribute('aria-checked')).toBe('false');
      expect(realtime.tabIndex).toBe(0);
      expect(legacy.tabIndex).toBe(-1);
      expect(values.get('eduagent.classroomMode')).toBe('realtime');

      // Wraps from last to first on ArrowRight
      fireEvent.keyDown(realtime, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(legacy);
      expect(legacy.getAttribute('aria-checked')).toBe('true');
      expect(values.get('eduagent.classroomMode')).toBe('legacy');

      // Wraps from first to last on ArrowLeft
      fireEvent.keyDown(legacy, { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(realtime);
      expect(realtime.getAttribute('aria-checked')).toBe('true');
      expect(values.get('eduagent.classroomMode')).toBe('realtime');

      // ArrowUp / ArrowDown mirror Left / Right
      fireEvent.keyDown(realtime, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(legacy);
      expect(legacy.getAttribute('aria-checked')).toBe('true');

      fireEvent.keyDown(legacy, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(realtime);
      expect(realtime.getAttribute('aria-checked')).toBe('true');

      // Unrelated keys do not move selection or prevent default
      const tabAllowed = fireEvent.keyDown(realtime, { key: 'Tab' });
      expect(tabAllowed).toBe(true);
      expect(realtime.getAttribute('aria-checked')).toBe('true');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('moves from intro to interactive after the opening greeting finishes', async () => {
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);

    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /按住空格说话/ })).toBeTruthy();
    });
  });

  it('keeps the running lesson when a server re-render delivers an equal but new course object', async () => {
    const { rerender } = render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));
    await screen.findByRole('button', { name: /按住空格说话/ });
    const running = phasedInstances[0];
    const endLesson = vi.spyOn(running, 'endLesson');
    // An RSC re-render (e.g. dropping ?fresh=1 from the URL) deserializes the same course into a new object.
    rerender(<PhasedLessonView learnerId="test-learner" course={JSON.parse(JSON.stringify(foodCourse))} />);
    await act(async () => {});
    expect(endLesson).not.toHaveBeenCalled();
    expect(phasedInstances).toHaveLength(1);
    expect(screen.getByRole('button', { name: /按住空格说话/ })).toBeTruthy();
    // A different course is a different lesson: the running one ends.
    rerender(<PhasedLessonView learnerId="test-learner" course={animalsCourse} />);
    await waitFor(() => expect(endLesson).toHaveBeenCalledTimes(1));
    expect(phasedInstances).toHaveLength(2);
  });

  it('offers a working retry control when the phase controller reports a failed transition', async () => {
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));
    await screen.findByRole('button', { name: /按住空格说话/ });
    act(() => phasedInstances[0].emit('transition-retry-change', true));
    expect(screen.queryByRole('button', { name: /按住空格说话/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '再试一次' }));
    expect(await screen.findByRole('button', { name: /按住空格说话/ })).toBeTruthy();
  });

  it('returns to the start screen when lesson startup fails', async () => {
    phasedStartQueue.push(async () => false);
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);

    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /我们开始吧/ })).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: /按住空格说话/ })).toBeNull();
  });

  it('restarts the current course from the in-lesson done frame', async () => {
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);

    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));

    await waitFor(() => expect(phasedInstances[0]).toBeTruthy());
    await act(async () => {
      await phasedInstances[0].completeReinforcement();
    });

    fireEvent.click(await screen.findByRole('button', { name: '再上一遍' }));
    expect(screen.getByRole('button', { name: /我们开始吧/ })).toBeTruthy();
    expect(routerPush).not.toHaveBeenCalledWith('/lesson/food');
    await waitFor(() => expect(lessonInstances.length).toBe(2));
  });

  it('uses durable mastery instead of session cleared count on the done frame', async () => {
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);

    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));

    await waitFor(() => expect(phasedInstances[0]).toBeTruthy());
    act(() => {
      lessonInstances[0].emitProgress(['apple', 'milk']);
    });
    await act(async () => {
      await phasedInstances[0].completeReinforcement();
    });

    expect(await screen.findByRole('heading', { name: '食物课,过关 1 个词' })).toBeTruthy();
  });

  it('R1 (2026-07-20): resumed interactive session skips IntroFrame and positions on the breakpoint card', async () => {
    phasedResumeQueue.push({
      phase: 'interactive',
      resumeCardId: 'milk',
      clearedCardIds: ['apple'],
      passedQuizIds: [],
    });
    const { container } = render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);

    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /按住空格说话/ })).toBeTruthy();
    });
    expect(screen.queryByText(/餐桌上摆着各种食物/)).toBeNull();
    const hero = container.querySelector('[data-picture-card-size="hero"]');
    expect(hero).toBeTruthy();
    expect(within(hero as HTMLElement).getByText('milk')).toBeTruthy();
  });

  it('R1 (2026-07-20): resumed reinforcement session renders quizzes directly, skipping passed ones', async () => {
    const passedQuizId = foodCourse.phases.reinforcement.quizzes[0].id;
    phasedResumeQueue.push({
      phase: 'reinforcement',
      resumeCardId: '',
      clearedCardIds: foodCourse.cards.filter((c) => c.kind === 'word').map((c) => c.id),
      passedQuizIds: [passedQuizId],
    });
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);

    fireEvent.click(screen.getByRole('button', { name: /我们开始吧/ }));

    expect(await screen.findByText(/Find the milk/)).toBeTruthy();
    expect(screen.queryByText(/Where is the apple/)).toBeNull();
  });
  it.each(['LLM_INSUFFICIENT_BALANCE', 'LLM_AUTH_FAILED', 'LLM_MODEL_UNAVAILABLE'])('renders a specific reason and settings link for %s', (code) => {
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
    act(() => lessonInstances[0].emit('error', { code, message: '余额不足:请到模型服务商控制台充值后再试' }));
    const notice = screen.getByRole('alert');
    expect(notice.textContent).toContain('余额不足');
    expect(within(notice).getByRole('link', { name: '去设置' }).getAttribute('href')).toBe('/settings');
  });

  it('keeps generic failures free of a configuration action', () => {
    render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
    act(() => lessonInstances[0].emit('error', { message: '课堂暂时没准备好,再试一次吧' }));
    expect(screen.getByRole('alert').textContent).toContain('课堂暂时没准备好');
    expect(screen.queryByRole('link', { name: '去设置' })).toBeNull();
  });

  it('keeps configuration errors actionable after four seconds and clears them after a successful turn', () => {
    vi.useFakeTimers();
    try {
      render(<PhasedLessonView learnerId="test-learner" course={foodCourse} />);
      act(() => lessonInstances[0].emit('error', { code: 'LLM_INSUFFICIENT_BALANCE', message: '余额不足:请到模型服务商控制台充值后再试' }));
      act(() => vi.advanceTimersByTime(5000));
      expect(screen.getByRole('link', { name: '去设置' })).toBeTruthy();
      act(() => lessonInstances[0].emitProgress(['apple']));
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

});
