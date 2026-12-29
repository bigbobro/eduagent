/** Natural Realtime classroom in a real page. Provider mode is explicit; --live spends real API tokens on a caller-owned test server. */
import { chromium, _electron as electron } from 'playwright-core';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getCourseById } from '../src/data/courses';
import { Database } from '../src/lib/db/sqlite';
import type { Course } from '../src/types/course';
const args = process.argv.slice(2);
function option(name: string, fallback: string) { const at = args.indexOf(name); return at < 0 ? fallback : args[at + 1]; }
const base = option('--base', 'http://localhost:3018');
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base)) throw new Error('Loopback test server required');
const live = args.includes('--live');
// Experimental: needs manual turn mode: a server started with REALTIME_TURN_MODE=manual, or EDUAGENT_APP=1 + EDUAGENT_SETTINGS_PATH pointing at a settings.json with realtimeTurnMode "manual". The page's own VAD turns the injected audio into speech start/end signals (offline too).
const manualTurn = args.includes('--manual-turn');
// Home 「从头复习」 entry: open the lesson with ?fresh=1, which the page drops from the URL once the lesson started.
const fresh = args.includes('--fresh');
// Offline only: the provider's automatic reply goes missing (never created, failed, empty) and the app must answer once.
const missedAnswer = args.includes('--missed-answer');
if (missedAnswer && (live || manualTurn)) throw new Error('--missed-answer is an offline auto-turn scenario');
// Offline only: a word spoken while speaker mode keeps the mic closed must stay out of the lesson's track and be counted once.
const unheard = args.includes('--unheard');
if (unheard && (live || manualTurn)) throw new Error('--unheard is an offline auto-turn scenario');
if (live === args.includes('--mock')) throw new Error('Choose --live or --mock explicitly');
const course = getCourseById(option('--course', 'animals')) as Course;
if (!course) throw new Error('Unknown course');
const out = path.resolve(option('--out', mkdtempSync(path.join(tmpdir(), 'eduagent-realtime-browser-')))); mkdirSync(out, { recursive: true });
const log = (message: string) => console.log(`[realtime browser ${new Date().toISOString().slice(11, 23)}] ${message}`);

/** Synthetic adult speech as 24 kHz mono WAV; not child pronunciation evidence. */
function clip(name: string, text: string, voice: 'Samantha' | 'Tingting'): string {
  const file = path.join(out, `${name}.wav`);
  if (!existsSync(file)) {
    const aiff = path.join(out, `${name}.aiff`);
    execFileSync('say', ['-v', voice, '-o', aiff, text]); execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', '-c', '1', aiff, file]);
  }
  return readFileSync(file).toString('base64');
}
function wordClip(cardId: string): string {
  // Manual turn: the page VAD must detect the clip. The Doubao fixtures (a bare ~0.3 s "dog") peak at speech probability 0.30,
  // below the VAD threshold, so use the macOS voice there.
  if (manualTurn) return clip(`word_${cardId}`, course.cards.find((c) => c.id === cardId)!.english, 'Samantha');
  const fixture = `tests/fixtures/audio/${course.id}_${cardId}.wav`;
  if (existsSync(fixture)) return readFileSync(fixture).toString('base64');
  const card = course.cards.find((c) => c.id === cardId)!;
  return clip(`word_${cardId}`, card.english, 'Samantha');
}

async function main() {
  const settings = await (await fetch(`${base}/api/settings`)).json();
  if (Boolean(settings.mock) !== !live) throw new Error('Server provider mode differs from requested smoke');
  if (manualTurn && settings.realtimeTurnMode !== 'manual') throw new Error('--manual-turn needs manual turn mode (saved setting 实验：示范时跟读不打断老师, or REALTIME_TURN_MODE=manual)');
  if ((manualTurn || unheard) && !(await fetch(`${base}/vad/silero_vad_v5.onnx`)).ok) throw new Error('VAD assets missing: run pnpm vad:assets before starting the server');
  if (manualTurn && (args.includes('--sitting') || args.includes('--resume-short'))) throw new Error('--manual-turn does not combine with --sitting/--resume-short');
  const learner = await (await fetch(`${base}/api/learners`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Realtime 自然对话验证' }) })).json();
  if (!learner.id) throw new Error('Could not create test child');
  if (args.includes('--resume-short')) seedShortResume(learner.id);
  const desktop = args.includes('--electron-dev') ? await electron.launch({ executablePath: createRequire(import.meta.url)('electron') as string, args: ['desktop'], env: { ...process.env, EDUAGENT_DEV_URL: base, EDUAGENT_USER_DATA: mkdtempSync(path.join(tmpdir(), 'eduagent-realtime-electron-')), EDUAGENT_TEST: '1', EDUAGENT_TEST_MIC_STATUS: 'granted' } }) : null;
  const browser = desktop ? null : await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
    // Timer-driven fake audio sink: some hosts' real output device never advances automated AudioContext clocks.
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-audio-output'] });
  const results: Record<string, unknown> = { provider: live ? 'live' : 'mock', course: course.id, learnerId: learner.id, scope: 'real page, synthetic adult speech; not child pronunciation or physical speaker/microphone acceptance' };
  const errors: string[] = []; const requests: object[] = [];
  // VAD evidence: when the page sent speech signals (server-visible), and when the script injected each clip.
  const speechSignals: Array<{ phase: string; t: number; voicedMs?: number }> = [];
  const unheardReports: Array<{ reason: string; voicedMs: number; sinceTeacherMs: number | null; reopened: boolean }> = [];
  const injections: Array<{ label: string; t0: number; t1: number }> = [];
  let sessionId = ''; let quizId = ''; let endStatus = 0;
  let guardDb: Database | undefined;
  let currentTarget = course.cards[0].id;
  let startSentFresh = false; let endRequested = false;
  let lessonStarted = 0;
  try {
    if (live && args.includes('--full')) {
      guardDb = new Database(option('--db', process.env.DATABASE_PATH || './db/eduagent.db'), { readonly: true });
      if (!guardDb.prepare('SELECT 1 FROM learners WHERE id = ?').get(learner.id)) throw new Error('Live full smoke needs --db pointing to the test server database');
    }
    const context = desktop ? desktop.context() : await browser!.newContext({ permissions: ['microphone'], viewport: { width: 1100, height: 720 } });
    const page = desktop ? await desktop.firstWindow() : await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (req) => {
      if (!req.url().includes('/api/')) return;
      if (/\/api\/(chat|voice\/)/.test(req.url())) errors.push('Realtime used a legacy voice/model endpoint');
      if (!req.url().endsWith('/api/realtime')) return;
      const body = req.postDataJSON();
      if (body.action === 'speech') { speechSignals.push({ phase: body.phase, t: Date.now(), voicedMs: body.voicedMs }); return; }
      if (body.action === 'overlap') { unheardReports.push({ reason: body.reason, voicedMs: body.voicedMs, sinceTeacherMs: body.sinceTeacherMs, reopened: body.reopened }); return; }
      if (body.action === 'start') { lessonStarted = Date.now(); startSentFresh = body.fresh === true; }
      if (body.action === 'end') endRequested = true;
      if (body.action === 'presented') currentTarget = body.target.id;
      if (body.action === 'present-quiz') quizId = body.quizId;
      if (body.action !== 'presented') requests.push({ action: body.action, quizId: body.quizId, target: body.target });
    });
    page.on('response', async (response) => {
      if (!response.url().endsWith('/api/realtime')) return;
      const body = response.request().postDataJSON();
      if (body.action === 'start') sessionId = (await response.json().catch(() => ({}))).sessionId ?? '';
      if (body.action === 'end') endStatus = response.status();
    });
    const soundFiles: Record<string, number> = {};
    page.on('response', (response) => { const url = new URL(response.url()); if (url.pathname.startsWith('/sounds/words/')) soundFiles[url.pathname] = response.status(); });
    await page.addInitScript(({ generator, speakerOff }) => {
      const w = window as unknown as Record<string, unknown>;
      // Live and manual-turn runs test barge-in with synthetic audio, so they need the mic open while the teacher speaks.
      if (speakerOff) localStorage.setItem('eduagent.speakerMode', 'off');
      // Mock runs keep speaker mode on (default): sample the mic track against the conversation state.
      const micSamples: Array<{ state: string; enabled: boolean; cue: string | null }> = []; w.__micSamples = micSamples;
      // The current card is the last hero (a leaving card may still animate out before it). No named helper functions in
      // this init script: tsx wraps them in a `__name` call that does not exist in the page.
      setInterval(() => {
        const state = document.querySelector('[data-conversation-state]')?.getAttribute('data-conversation-state');
        const track = (w.__smokeTracks as MediaStreamTrack[])[0];
        if (state && track) micSamples.push({ state, enabled: track.enabled, cue: Array.from(document.querySelectorAll('[data-picture-card-size="hero"]')).at(-1)?.getAttribute('data-sound-cue') ?? null });
      }, 50);
      // Word-card sounds: every change of the current card's sound cue and hidden-English flag.
      const cards: Array<{ t: number; cardId: string; cue: string | null; hidden: boolean }> = []; w.__cardTimeline = cards;
      new MutationObserver(() => {
        const card = Array.from(document.querySelectorAll('[data-picture-card-size="hero"]')).at(-1); const cardId = card?.getAttribute('data-card-id');
        if (!card || !cardId) return;
        const entry = { t: Date.now(), cardId, cue: card.getAttribute('data-sound-cue'), hidden: card.getAttribute('data-word-hidden') === 'true' };
        const last = cards.at(-1);
        if (!last || last.cardId !== entry.cardId || last.cue !== entry.cue || last.hidden !== entry.hidden) cards.push(entry);
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-sound-cue', 'data-word-hidden', 'data-card-id'] });
      const tracks: MediaStreamTrack[] = []; w.__smokeTracks = tracks;
      // Copies of the mic track (local speech detection) must be released too.
      const clones: MediaStreamTrack[] = []; w.__smokeClones = clones;
      const nativeClone = MediaStreamTrack.prototype.clone;
      MediaStreamTrack.prototype.clone = function () { const copy = nativeClone.call(this); clones.push(copy); return copy; };
      const timeline: Array<{ t: number; state: string }> = []; w.__timeline = timeline;
      new MutationObserver(() => {
        const state = document.querySelector('[data-conversation-state]')?.getAttribute('data-conversation-state');
        if (state && timeline.at(-1)?.state !== state) timeline.push({ t: Date.now(), state });
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-conversation-state'] });
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (options) => {
        if (!generator) { const stream = await original(options); tracks.push(...stream.getTracks()); return stream; }
        // Inject speech on demand by writing PCM frames straight into the WebRTC track; no audio device involved.
        const Generator = (window as unknown as { MediaStreamTrackGenerator: new (o: { kind: string }) => MediaStreamTrack & { writable: WritableStream } }).MediaStreamTrackGenerator;
        const AudioDataCtor = (window as unknown as { AudioData: new (o: object) => unknown }).AudioData;
        const track = new Generator({ kind: 'audio' }); const writer = track.writable.getWriter();
        let queue = new Float32Array(0); let timestamp = 0;
        const timer = setInterval(() => {
          if (track.readyState === 'ended') { clearInterval(timer); return; }
          for (let n = 0; n < 2; n++) {
            const frame = new Float32Array(480); frame.set(queue.subarray(0, 480)); queue = queue.subarray(Math.min(480, queue.length));
            void writer.write(new AudioDataCtor({ format: 'f32', sampleRate: 48000, numberOfFrames: 480, numberOfChannels: 1, timestamp, data: frame })).catch(() => {});
            timestamp += 10000;
          }
        }, 20);
        w.__speak = async (base64: string) => {
          const raw = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)); const view = new DataView(raw.buffer);
          const rate = view.getUint32(24, true); let offset = 12;
          while (view.getUint32(offset, false) !== 0x64617461) offset += 8 + view.getUint32(offset + 4, true);
          const count = view.getUint32(offset + 4, true) / 2; const samples = new Float32Array(Math.floor(count * 48000 / rate));
          for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(offset + 8 + 2 * Math.floor(i * rate / 48000), true) / 32768;
          const next = new Float32Array(queue.length + samples.length); next.set(queue); next.set(samples, queue.length); queue = next;
          await new Promise((resolve) => setTimeout(resolve, samples.length / 48 + 50));
        };
        tracks.push(track);
        return new MediaStream([track]);
      };
    }, { generator: live || manualTurn || unheard, speakerOff: live || manualTurn });
    // The desktop shell may still be finishing its own first navigation; retry once if it aborts ours.
    if (desktop) await page.waitForLoadState('load').catch(() => {});
    const lessonUrl = `${base}/lesson/${course.id}?learnerId=${learner.id}${fresh ? '&fresh=1' : ''}`;
    await page.goto(lessonUrl).catch(async (error) => {
      if (!desktop || !String(error).includes('ERR_ABORTED')) throw error;
      await page.waitForTimeout(1000); await page.goto(lessonUrl);
    });
    await page.getByRole('radio', { name: /Realtime/ }).click();
    await page.getByRole('button', { name: '我们开始吧' }).click();
    const dock = page.getByRole('status', { name: '对话状态' });
    await dock.waitFor({ timeout: 60000 });
    if (await page.getByRole('button', { name: '按住空格说话' }).count()) throw new Error('Conversation classroom still shows push-to-talk');
    if (fresh) {
      // Regression: dropping the flag used to re-render the page from the server and end the call right after it connected.
      if (!startSentFresh) throw new Error('--fresh: the start request did not ask for a fresh lesson');
      await page.waitForURL((url) => !url.searchParams.has('fresh'), { timeout: 10000 }).catch(() => { throw new Error('--fresh: the fresh flag is still in the URL after the lesson started'); });
      await page.waitForTimeout(2000);
      if (endRequested) throw new Error('--fresh: the page ended the lesson by itself right after it started');
      results.fresh = { startSentFresh, urlCleared: true, endedEarly: false };
      log('fresh start: flag dropped from the URL, call kept');
    }
    await page.screenshot({ path: path.join(out, 'interactive.png') });
    const state = async () => (await page.locator('[data-conversation-state]').first().getAttribute('data-conversation-state').catch(() => null)) ?? 'none';
    const until = async (label: string, check: () => Promise<boolean>, ms: number) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) { if (await check()) { log(label); return; } await page.waitForTimeout(100); }
      throw new Error(`Timed out: ${label}`);
    };
    const quiet = async (label: string, ms = 60000) => {
      let since = Date.now(); const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if (await page.getByText('课堂完成', { exact: true }).count() || await page.getByText('进度已保存，下次继续', { exact: true }).count()) return;
        // A word-card sound waiting or playing is not quiet: the mic is closed until it ends.
        if (await state() !== 'awaiting' || await page.locator('[data-sound-cue="waiting"], [data-sound-cue="playing"]').count()) since = Date.now();
        if (Date.now() - since > 1500) { log(`quiet: ${label}`); return; }
        await page.waitForTimeout(100);
      }
      throw new Error(`Never quiet: ${label}`);
    };
    const hero = async () => (await page.locator('[data-picture-card-size="hero"] .p2-word, [data-picture-card-size="hero"] .p2-sent').first().textContent({ timeout: 1000 }).catch(() => null))?.trim() ?? null;
    const words = async () => {
      const progress = await (await fetch(`${base}/api/progress?learnerId=${learner.id}`)).json();
      const entry = progress.courses.find((c: { courseId: string }) => c.courseId === course.id);
      return { completed: Boolean(entry?.completed), attempts: Object.fromEntries((entry?.words ?? []).map((w: { word: string; attempts: number }) => [w.word, w.attempts])) as Record<string, number> };
    };
    // Mock: tell the offline provider what kind of utterance this is, then inject the audio. Manual turn: the page's VAD
    // detects it and sends the speech signals itself, so the script sends none.
    const speak = async (utterance: { kind: 'attempt'; reply?: 'none' | 'failed' | 'empty'; rescue?: 'failed' } | { kind: 'request'; cardId: string } | { kind: 'chat'; playMs?: number }, audio: string, label: string = utterance.kind) => {
      if (!live) {
        const response = await fetch(`${base}/api/realtime`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'mock-speech', sessionId, learnerId: learner.id, utterance }) });
        if (!response.ok) throw new Error(`mock speech HTTP ${response.status}`);
      }
      if (live || manualTurn) {
        const t0 = Date.now();
        await page.evaluate((data) => (window as unknown as { __speak: (b: string) => Promise<void> }).__speak(data), audio);
        injections.push({ label, t0, t1: Date.now() - 50 });
      }
    };
    const cardOf = (english: string | null) => course.cards.find((c) => c.english === english);
    const soundCourse = course.cards.some((c) => c.soundUrl);
    const soundQuizzes: Array<{ cardId: string; englishVisible: boolean; pictureVisible: boolean; chineseVisible: boolean; revealed?: boolean }> = [];
    /** Sound quiz on screen: picture and Chinese visible, English not. Answered after this by the caller. */
    const checkSoundQuiz = async () => {
      const secret = page.locator('[data-picture-card-size="hero"][data-word-hidden="true"]').last();
      if (!(await secret.count())) return null;
      const cardId = (await secret.getAttribute('data-card-id')) ?? '';
      const check: (typeof soundQuizzes)[number] = { cardId, englishVisible: await secret.locator('.p2-word').isVisible(), pictureVisible: await secret.locator('.p2-pic img').isVisible(),
        chineseVisible: await secret.locator('.p2-zh').isVisible() };
      if (check.englishVisible || !check.pictureVisible || !check.chineseVisible) throw new Error(`Sound quiz screen wrong: ${JSON.stringify(check)}`);
      await page.screenshot({ path: path.join(out, `sound-quiz-${cardId}.png`) });
      soundQuizzes.push(check); log(`sound quiz on ${cardId}: picture shown, English hidden`);
      return check;
    };

    // Card switch on request, with no attempt counted for the interrupted card.
    if (live) {
      // The opening can finish before polling starts; then ask for a repeat so there is speech to interrupt.
      await until('teacher speaking', async () => await state() === 'speaking', 15000).catch(async () => {
        await quiet('opening finished early');
        await speak({ kind: 'chat' }, clip('again', '再讲一遍好吗', 'Tingting'));
        await until('teacher speaking again', async () => await state() === 'speaking', 20000);
      });
    } else await quiet('opening');
    const first = cardOf(await hero()); if (!first) throw new Error('No displayed card');
    const other = course.cards.find((c) => c.kind === 'word' && c.id !== first.id)!;
    // A card sound closes the mic in every mode: a request spoken over the opening card's sound would be lost.
    if (first.kind === 'word' && first.soundUrl) await quiet('opening sound');
    else if (live) await page.waitForTimeout(1200);
    const switchStart = Date.now();
    await speak({ kind: 'request', cardId: other.id }, clip(`request_${other.id}`, `${other.chinese}那个再讲一下`, 'Tingting'));
    await until(`card switched to ${other.english}`, async () => await hero() === other.english, 30000);
    results.requestSwitchMs = Date.now() - switchStart;
    if ((await words()).attempts[first.english]) throw new Error('A review request was counted as an attempt');
    await page.screenshot({ path: path.join(out, 'requested-card.png') });
    await quiet('after switch');

    if (missedAnswer) {
      const teacherLines = async () => page.locator('.p2-message:not(.p2-me)').count();
      const missed: Record<string, number> = {}; results.missedAnswerMs = missed;
      for (const reply of ['none', 'failed', 'empty'] as const) {
        const card = cardOf(await hero()); if (!card) throw new Error('No displayed card');
        const before = (await words()).attempts[card.english] ?? 0; const cardBefore = await hero(); const linesBefore = await teacherLines(); const at = Date.now();
        await speak({ kind: 'attempt', reply }, '');
        // Well before the 10 s silence nudge, which would be the wrong answer to a child who did speak.
        await until(`missed answer (${reply}) answered`, async () => await hero() !== cardBefore, 6000);
        missed[reply] = Date.now() - at;
        await quiet(`after missed answer (${reply})`);
        const saved = ((await words()).attempts[card.english] ?? 0) - before;
        if (saved !== 1) throw new Error(`A missed answer (${reply}) was recorded ${saved} times`);
        if (await teacherLines() !== linesBefore + 1) throw new Error(`The teacher answered a missed answer (${reply}) ${await teacherLines() - linesBefore} times`);
      }
      // The app's own request fails as well: the first nudge says so, the next one is the ordinary one.
      const lines = async () => page.locator('.p2-message:not(.p2-me)').allTextContents();
      const card = cardOf(await hero()); if (!card) throw new Error('No displayed card');
      const attemptsBefore = (await words()).attempts[card.english] ?? 0; const before = (await lines()).length; const at = Date.now();
      await speak({ kind: 'attempt', reply: 'none', rescue: 'failed' }, '');
      await until('lost reply owned up to', async () => (await lines()).length > before, 25_000);
      missed.nudgeAfterFailedRescue = Date.now() - at;
      await until('ordinary nudge after it', async () => (await lines()).length > before + 1, 20_000);
      const said = (await lines()).slice(before);
      if (!said[0].includes('刚才没接上') || said[1].includes('刚才没接上')) throw new Error(`Unexpected nudges: ${JSON.stringify(said)}`);
      if (missed.nudgeAfterFailedRescue < 10_000) throw new Error(`The nudge came after only ${missed.nudgeAfterFailedRescue} ms`);
      if (await hero() !== card.english) throw new Error('A lost reply moved the card');
      if (((await words()).attempts[card.english] ?? 0) - attemptsBefore !== 1) throw new Error('The attempt behind a lost reply was not saved once');
    }
    if (unheard) {
      const card = cardOf(await hero()); if (!card) throw new Error('No displayed card');
      const attempts = JSON.stringify((await words()).attempts);
      const micOpen = () => page.evaluate(() => (window as unknown as { __smokeTracks: MediaStreamTrack[] }).__smokeTracks[0].enabled);
      // Loudest sample on the lesson's own track (what a real provider would receive) while the clip is spoken into the room.
      const sayInRoom = (audio: string) => page.evaluate(async (data) => {
        const w = window as unknown as { __smokeTracks: MediaStreamTrack[]; __speak: (b: string) => Promise<void> };
        const context = new AudioContext(); const analyser = context.createAnalyser(); analyser.fftSize = 2048;
        context.createMediaStreamSource(new MediaStream([w.__smokeTracks[0]])).connect(analyser);
        const buffer = new Float32Array(analyser.fftSize); let peak = 0;
        const timer = setInterval(() => { analyser.getFloatTimeDomainData(buffer); buffer.forEach((sample) => { peak = Math.max(peak, Math.abs(sample)); }); }, 20);
        await w.__speak(data); clearInterval(timer); await context.close();
        return peak;
      }, audio);
      const word = clip(`word_${card.id}`, card.english, 'Samantha');
      const late = clip('late-start', 'elephant, elephant, elephant', 'Samantha');
      // a. the whole word falls inside the teacher's speech
      await page.waitForTimeout(3000); // the detector loads after the lesson starts
      unheardReports.length = 0;
      await speak({ kind: 'chat', playMs: 5000 }, '');
      await until('teacher speaking, mic closed', async () => await state() === 'speaking' && !(await micOpen()), 5000);
      const peakClosed = await sayInRoom(word);
      await until('missed word reported', async () => unheardReports.length > 0, 4000);
      if (unheardReports[0].reason !== 'teacher') throw new Error(`Unexpected report: ${JSON.stringify(unheardReports)}`);
      if (peakClosed > 0) throw new Error(`The closed mic track carried sound (peak ${peakClosed})`);
      await quiet('after the teacher');
      // b. the word starts just after the teacher finished, before the mic reopens
      await speak({ kind: 'chat', playMs: 1500 }, '');
      await until('teacher speaking again', async () => await state() === 'speaking', 5000);
      await page.waitForFunction(() => document.querySelector('[data-conversation-state]')?.getAttribute('data-conversation-state') === 'awaiting', undefined, { polling: 20, timeout: 10000 });
      const peakOpen = await sayInRoom(late);
      await until('early word reported', async () => unheardReports.length > 1, 4000);
      await quiet('after unheard speech');
      if (unheardReports.length !== 2 || unheardReports[1].reason !== 'release' || !unheardReports[1].reopened) throw new Error(`Unexpected reports: ${JSON.stringify(unheardReports)}`);
      // Control for the silence check above: the same tap does hear the track once it is open.
      if (!(peakOpen > 0.01)) throw new Error('The silence check cannot hear an open mic');
      if (JSON.stringify((await words()).attempts) !== attempts) throw new Error('Unheard speech was counted as an attempt');
      results.unheard = { reports: unheardReports, peakClosed, peakOpen };
    }
    if (manualTurn) {
      // Experimental manual-turn scenario: a short echo must not cut the teacher off and is answered afterwards; sustained speech stops the teacher.
      const marks = async () => (await page.locator('.p2-message:not(.p2-me)').allTextContents()).filter((text) => /\s…$/.test(text)).length;
      const teacherLines = async () => page.locator('.p2-message:not(.p2-me)').count();
      const teacherSpeaking = async (label: string, ask: string) => {
        await until(`${label}: teacher speaking`, async () => await state() === 'speaking', 15000).catch(async () => {
          await quiet(`${label}: teacher quiet`);
          await speak({ kind: 'chat' }, clip(label, ask, 'Tingting'));
          await until(`${label}: teacher speaking after ask`, async () => await state() === 'speaking', 30000);
        });
      };
      const manual: Record<string, unknown> = {}; results.manualTurn = manual;
      // a. short echo while the teacher demonstrates
      await teacherSpeaking('echo-long', '请把这个词讲长一点，多讲几句');
      await page.waitForTimeout(1200);
      const echoCard = cardOf(await hero());
      const marksA = await marks(); const linesA = await teacherLines(); const echoAt = Date.now();
      // A child's echo is one quick word (~0.5 s); the course fixtures carry padding (~1.3 s), so synthesize it bare.
      const echoDone = echoCard ? speak({ kind: 'attempt' }, clip(`echo_${echoCard.id}`, echoCard.english, 'Samantha'), 'echo') : speak({ kind: 'chat' }, clip('echo-fallback', '嗯', 'Tingting'), 'echo');
      while (Date.now() - echoAt < 4000) {
        if (await marks() > marksA) throw new Error('A short echo cut the teacher off');
        await page.waitForTimeout(150);
      }
      await echoDone;
      log('short echo did not cut the teacher off');
      await until('echo answered', async () => await teacherLines() > linesA, 30000);
      manual.echoAnsweredMs = Date.now() - echoAt;
      await quiet('after echo');
      if (echoCard) manual.echoAttempts = (await words()).attempts[echoCard.english] ?? 0;
      // b. sustained speech stops the teacher
      await teacherSpeaking('interrupt-long', '请把这个词讲得更详细一点，多讲几句');
      await page.waitForTimeout(live ? 1500 : 500);
      const marksB = await marks(); const linesB = await teacherLines(); const stopAt = Date.now();
      const stopDone = speak({ kind: 'chat' }, clip('stop-long', '等一下，停一下，我有话想说，请你先别讲了，我想问一个问题', 'Tingting'), 'interrupt');
      await until('long speech cut the teacher off', async () => await marks() > marksB, 4000);
      manual.interruptClearedMs = Date.now() - stopAt;
      await stopDone;
      await until('long speech answered', async () => await teacherLines() > linesB, 30000);
      manual.interruptAnsweredMs = Date.now() - stopAt;
      await quiet('after interruption');
      // c. a normal attempt while the teacher is quiet is saved
      const attemptCard = cardOf(await hero()); if (!attemptCard) throw new Error('No displayed card for the attempt');
      const before = (await words()).attempts[attemptCard.english] ?? 0; const attemptAt = Date.now();
      await speak({ kind: 'attempt' }, wordClip(attemptCard.id), 'attempt');
      await until('attempt saved', async () => ((await words()).attempts[attemptCard.english] ?? 0) > before, 30000);
      manual.attemptSavedMs = Date.now() - attemptAt;
      await quiet('after attempt');
      results.subtitles = await page.locator('.p2-message').allTextContents();
      // d. VAD timing: first `start` after each injection began, first `end` after it finished.
      results.vadTimings = injections.map((clipRun) => {
        const start = speechSignals.find((e) => e.phase === 'start' && e.t >= clipRun.t0);
        const end = speechSignals.find((e) => e.phase === 'end' && e.t >= clipRun.t0);
        return { label: clipRun.label, clipMs: clipRun.t1 - clipRun.t0, startLatencyMs: start ? start.t - clipRun.t0 : null,
          endLatencyMs: end ? end.t - clipRun.t1 : null, voicedMs: end?.voicedMs ?? null };
      });
      if ((results.vadTimings as Array<{ startLatencyMs: number | null }>).some((t) => t.startLatencyMs === null)) throw new Error('The page VAD never reported speech for an injected clip');
    }
    if (live && !manualTurn && !args.includes('--resume-short') && !args.includes('--sitting')) {
      // Real attempt at the displayed target is assessed and saved.
      await speak({ kind: 'attempt' }, wordClip(other.id));
      await until('attempt saved', async () => ((await words()).attempts[other.english] ?? 0) >= 1, 30000);
      await quiet('after attempt');
      // A cleared reply gets " …" appended to its subtitle; the model's own ellipses do not count.
      const marks = async () => (await page.locator('.p2-message:not(.p2-me)').allTextContents()).filter((text) => /\s…$/.test(text)).length;
      // A request for slower speech is answered but never counted.
      const attemptsBefore = (await words()).attempts;
      await speak({ kind: 'chat' }, clip('slower', '慢一点好吗', 'Tingting'));
      await until('reply to slower request', async () => ['thinking', 'speaking'].includes(await state()), 15000);
      await quiet('after slower');
      if (JSON.stringify((await words()).attempts) !== JSON.stringify(attemptsBefore)) throw new Error('A request was counted as an attempt');
      // Interrupt a long reply mid-playback.
      await speak({ kind: 'chat' }, clip('longer', '请把这个词讲长一点，多讲几句', 'Tingting'));
      await until('long reply playing', async () => await state() === 'speaking', 20000);
      await page.waitForTimeout(1500);
      const before = await marks();
      const interruptAt = Date.now();
      await speak({ kind: 'chat' }, clip('stop', '等一下，停一下，我有话想说，请你先别讲了', 'Tingting'));
      // The provider clears unplayed audio of the playing reply; its subtitle is marked as cut off.
      await until('long reply interrupted', async () => await marks() > before, 15000);
      results.interruptClearedMs = Date.now() - interruptAt;
      await quiet('after interruption');
      // Pause while the teacher speaks: playback is cleared, nothing new is said until resume.
      await speak({ kind: 'chat' }, clip('again', '再讲一遍好吗', 'Tingting'));
      await until('teacher speaking before pause', async () => await state() === 'speaking', 20000);
      const pausedMarks = await marks();
      await page.getByRole('button', { name: '暂停麦克风' }).click();
      await until('paused and playback cleared', async () => await state() === 'paused' && await marks() > pausedMarks, 10000);
      await page.waitForTimeout(3000);
      if (await state() !== 'paused') throw new Error('Teacher continued while paused');
      await page.getByRole('button', { name: '继续说话' }).click();
      await until('resumed listening', async () => ['awaiting', 'thinking', 'speaking'].includes(await state()), 5000);
      await quiet('after resume');
      results.timeline = await page.evaluate(() => (window as unknown as { __timeline: unknown }).__timeline);
    }
    const loops = Number(option('--attempt-loop', '0'));
    for (let i = 0; i < loops; i++) {
      // Experiment: repeated real attempts at whatever card is displayed, to observe tool-first order.
      const card = cardOf(await hero()); if (!card) break;
      await speak({ kind: 'attempt' }, wordClip(card.id));
      await page.waitForTimeout(800); await quiet(`attempt loop ${i + 1}`);
    }
    if (loops) results.subtitles = await page.locator('.p2-message').allTextContents();
    const finishCourse = async () => {
      let cursor = 0;
      let lastTarget = '';
      let correct = 0;
      const assessments = guardDb?.prepare(`SELECT id, tools, json_extract(text, '$.result') AS result
        FROM realtime_responses WHERE lesson_id = ? AND id > ? AND kind = 'assess' AND status = 'completed'
        AND json_valid(text) ORDER BY id`);
      for (let i = 0; i < 80; i++) {
        if (assessments) {
          for (const row of assessments.all(sessionId, cursor) as Array<{ id: number; tools: string; result: string }>) {
            cursor = row.id;
            const target = row.tools.match(/^record_assessment\(([^)]+)\)$/)?.[1];
            correct = target && row.result === 'correct' ? (target === lastTarget ? correct + 1 : 1) : 0;
            lastTarget = target ?? '';
            if (correct > 6) throw new Error(`Live full lesson stalled on ${target}: ${correct} consecutive correct assessments`);
          }
        }
        if (await page.getByText('课堂完成', { exact: true }).count()) break;
        const choices = page.locator('.p2-options button');
        if (await choices.count()) {
          await until('quiz prompt finished', async () => Boolean(quizId) && !(await choices.first().isDisabled()), 40000);
          const quiz = course.phases.reinforcement.quizzes.find((q) => q.id === quizId);
          if (!quiz || quiz.type !== 'pick-word') throw new Error('Displayed quiz did not match actual intent');
          const card = course.cards.find((c) => c.id === quiz.correctCardId)!;
          await page.getByRole('button', { name: `${card.english} ${card.chinese}`, exact: true }).click();
          await page.waitForTimeout(500); await quiet('after pick');
          continue;
        }
        const shown = await hero();
        const sentence = course.phases.reinforcement.quizzes.flatMap((q) => q.type === 'repeat-after-me' && q.targetText === shown ? [q] : [])[0];
        const card = cardOf(shown);
        if (!sentence && !card) { await page.waitForTimeout(300); continue; }
        await quiet('before answer');
        if (await hero() !== shown) continue;
        const quiz = await checkSoundQuiz();
        await speak({ kind: 'attempt' }, sentence ? clip(`sentence_${sentence.id}`, sentence.targetText, 'Samantha') : wordClip(card!.id));
        if (quiz && !live) {
          // The mock answers correctly: the English comes back on the same card.
          const revealed = page.locator(`[data-picture-card-size="hero"][data-card-id="${quiz.cardId}"]:not([data-word-hidden]) .p2-word`).last();
          await until(`sound quiz ${quiz.cardId} revealed`, async () => await revealed.isVisible().catch(() => false), 30000);
          quiz.revealed = true;
        }
        await page.waitForTimeout(800); await quiet('after answer');
      }
      await page.getByText('课堂完成', { exact: true }).waitFor({ timeout: 30000 });
      await page.screenshot({ path: path.join(out, 'done.png') });
      if (!(await words()).completed) throw new Error('Course not saved as completed');
      // The classroom ends its own call after the goodbye; the page keeps the done view.
      await until('call ended after completion', async () => endStatus === 200, 30000);
    };
    const micReleased = async () => {
      const count = await page.evaluate(() => (window as unknown as { __smokeTracks: MediaStreamTrack[] }).__smokeTracks.length);
      if (count !== 1) throw new Error(`Expected one microphone capture, got ${count}`);
      await page.waitForFunction(() => (window as unknown as { __smokeTracks: MediaStreamTrack[] }).__smokeTracks.every((track) => track.readyState === 'ended'), undefined, { timeout: 10000 });
    };
    if (args.includes('--sitting')) {
      // Needs a server started with REALTIME_TEST_SITTING_MS=<wrapUpMs>,<goodbyeMs>: the first sitting is short.
      const ended = async () => await page.getByText('进度已保存，下次继续', { exact: true }).count() > 0;
      if (live) {
        // Keep answering whatever is displayed until the app ends the sitting; the subtitles are the wrap-up evidence.
        const deadline = Date.now() + 8 * 60_000;
        while (!(await ended()) && Date.now() < deadline) {
          await quiet('before sitting answer', 90000);
          if (await ended()) break;
          const card = cardOf(await hero());
          await speak(card ? { kind: 'attempt' } : { kind: 'chat' }, card ? wordClip(card.id) : clip('again', '再讲一遍好吗', 'Tingting'));
          await page.waitForTimeout(1500);
        }
        results.sittingSubtitles = await page.locator('.p2-message').allTextContents();
      } else {
        await speak({ kind: 'attempt' }, '');
        await until('attempt saved', async () => ((await words()).attempts[other.english] ?? 0) >= 1, 30000);
        // Recall attempts after the time check show a card and start battle; a following chat ends the sitting.
        const battle = page.locator('.bt-stage');
        const deadline = Date.now() + 60_000;
        while (!(await battle.count()) && !(await ended()) && Date.now() < deadline) {
          await quiet('before battle card', 30000);
          if (await ended()) break;
          await speak({ kind: 'attempt' }, '');
          await page.waitForTimeout(100);
        }
        await battle.waitFor({ timeout: 10000 });
        if (await battle.getAttribute('data-battle-hp') !== '3') throw new Error('Pre-battle practice counted as a hit');
        await page.screenshot({ path: path.join(out, 'battle-started.png') });
        await quiet('before battle recall', 30000);
        await speak({ kind: 'attempt' }, '');
        await until('battle recall landed', async () => await battle.getAttribute('data-battle-hp') === '1', 3000);
        await page.screenshot({ path: path.join(out, 'battle-last-hit.png') });
        results.battle = { started: true, lastHitHp: 1 };
        await quiet('before sitting end', 30000);
        if (!(await ended())) await speak({ kind: 'chat' }, '');
      }
      await page.getByText('进度已保存，下次继续', { exact: true }).waitFor({ timeout: 90000 });
      log('sitting end page shown');
      if (!live) await page.getByRole('region', { name: '单词大战成果' }).waitFor({ timeout: 5000 });
      await page.screenshot({ path: path.join(out, 'sitting-ended.png') });
      if (await page.getByText('课堂完成', { exact: true }).count()) throw new Error('Sitting end page claims the course is complete');
      await until('call ended after sitting', async () => endStatus === 200, 30000);
      await micReleased();
      const afterFirst = await words();
      if (afterFirst.completed) throw new Error('Course completed in the first sitting');
      results.firstSitting = { attempts: afterFirst.attempts };
    }
    if (args.includes('--sitting') && !live) {
      // Come back: same course, same child, resumes from the checkpoint with the remaining work.
      endStatus = 0; sessionId = '';
      await page.goto(`${base}/lesson/${course.id}?learnerId=${learner.id}`);
      await page.getByRole('radio', { name: /Realtime/ }).click();
      await page.getByRole('button', { name: '我们开始吧' }).click();
      await dock.waitFor({ timeout: 60000 });
      await quiet('resumed opening');
      const resumedHero = await hero();
      if (resumedHero === other.english) throw new Error('Resumed on a word that was already passed');
      results.resumedAt = resumedHero;
      await page.screenshot({ path: path.join(out, 'resumed.png') });
    }
    if (args.includes('--full') || (args.includes('--sitting') && !live)) {
      if (guardDb) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([finishCourse(), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Live full lesson exceeded 12 minutes on ${currentTarget}`)), lessonStarted + 12 * 60_000 - Date.now());
          })]);
        } finally { clearTimeout(timer); }
      } else await finishCourse();
    } else if (!args.includes('--sitting')) {
      const end = page.waitForResponse((response) => response.url().endsWith('/api/realtime') && response.request().postDataJSON()?.action === 'end');
      await page.getByRole('button', { name: '下课', exact: true }).click();
      if (!(await end).ok()) throw new Error('Remote classroom did not close cleanly');
    }
    const trackCount = await page.evaluate(() => (window as unknown as { __smokeTracks: MediaStreamTrack[] }).__smokeTracks.length);
    if (trackCount !== 1) throw new Error(`Expected one microphone capture, got ${trackCount}`);
    if (!live && !manualTurn) {
      // Speaker mode (default on): the mic is closed whenever the teacher is speaking, and open again once the teacher is idle.
      const samples = await page.evaluate(() => (window as unknown as { __micSamples: Array<{ state: string; enabled: boolean }> }).__micSamples);
      const speaking = samples.filter((sample) => sample.state === 'speaking');
      if (!speaking.length) throw new Error('Speaker mode check: no speaking state was sampled');
      if (speaking.some((sample) => sample.enabled)) throw new Error('Speaker mode check: mic was open while the teacher was speaking');
      if (!samples.some((sample) => sample.state === 'awaiting' && sample.enabled)) throw new Error('Speaker mode check: mic never reopened once the teacher was idle');
      results.speakerMode = { speakingSamples: speaking.length, micOpenWhileSpeaking: 0 };
    }
    if (soundCourse) {
      const timeline = await page.evaluate(() => (window as unknown as { __cardTimeline: Array<{ t: number; cardId: string; cue: string | null; hidden: boolean }> }).__cardTimeline);
      const samples = await page.evaluate(() => (window as unknown as { __micSamples: Array<{ state: string; enabled: boolean; cue: string | null }> }).__micSamples);
      // Per card: the order its cue values appeared in.
      const cueOrder: Record<string, string[]> = {};
      for (const entry of timeline) if (entry.cue && cueOrder[entry.cardId]?.at(-1) !== entry.cue) (cueOrder[entry.cardId] ??= []).push(entry.cue);
      const playing = samples.filter((sample) => sample.cue === 'playing');
      results.sound = { cueOrder, playingSamples: playing.length, soundFiles, soundQuizzes };
      if (!live && !manualTurn && args.includes('--full')) {
        const full = Object.entries(cueOrder).filter(([, order]) => order.join(',').includes('waiting,playing,done'));
        if (!full.length) throw new Error(`Sound cue never went waiting, playing, done: ${JSON.stringify(cueOrder)}`);
        if (!playing.length) throw new Error('Sound cue check: no playing sample');
        if (playing.some((sample) => sample.enabled)) throw new Error('Sound cue check: mic was open while a card sound played');
        if (playing.some((sample) => sample.state === 'speaking')) throw new Error('Sound cue check: the teacher spoke over a card sound');
        if (!Object.values(soundFiles).length || Object.values(soundFiles).some((status) => status !== 200 && status !== 304)) throw new Error(`Sound files not served: ${JSON.stringify(soundFiles)}`);
        if (!soundQuizzes.length) throw new Error('No sound quiz was shown');
        if (soundQuizzes.some((quiz) => !quiz.revealed)) throw new Error('A sound quiz was not revealed after the correct answer');
        if (!timeline.some((entry) => entry.hidden) || !timeline.some((entry, i) => i > 0 && timeline[i - 1].hidden && !entry.hidden && entry.cardId === timeline[i - 1].cardId)) throw new Error('Sound quiz hide/reveal not seen on the card');
        log(`sound cues: ${full.map(([id]) => id).join(', ')}; ${playing.length} playing samples, mic closed; sound quiz ${soundQuizzes.map((q) => q.cardId).join(', ')} hidden then revealed`);
      }
    } else if (await page.locator('[data-sound-cue]').count()) throw new Error('A course without word sounds showed a sound cue');
    await page.waitForFunction(() => (window as unknown as { __smokeTracks: MediaStreamTrack[] }).__smokeTracks.every((track) => track.readyState === 'ended'), undefined, { timeout: 10000 });
    await page.waitForFunction(() => (window as unknown as { __smokeClones: MediaStreamTrack[] }).__smokeClones.every((track) => track.readyState === 'ended'), undefined, { timeout: 10000 });
    if (errors.length) throw new Error(`Page errors: ${errors.join('; ')}`);
    Object.assign(results, { sessionId, trackCount, microphoneStopped: true, requests, progress: await words() });
    log(`passed; evidence ${out}`);
  } finally {
    writeFileSync(path.join(out, 'results.json'), JSON.stringify({ ...results, errors, sessionId }, null, 2));
    await desktop?.close(); await browser?.close(); guardDb?.close();
  }
}

/** Short real lesson: checkpoint with all but two words and two questions done, written by the app's own persistence code. */
function seedShortResume(learnerId: string) {
  const db = option('--db', '');
  if (!db) throw new Error('--resume-short needs --db pointing at the test server database');
  execFileSync('pnpm', ['exec', 'tsx', 'scripts/realtime-seed-checkpoint.ts', course.id, learnerId], { env: { ...process.env, DATABASE_PATH: db }, stdio: 'inherit' });
}
main().catch((error) => { console.error(`[realtime browser] ${(error as Error).message}`); process.exitCode = 1; });
