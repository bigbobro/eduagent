/** Echo bench page: teacher audio arrives over a local WebRTC loopback, the classroom's VAD listens to the echo-cancelled mic. */
import { MicVAD } from '@ricky0123/vad-web';
import { MANUAL_TURN } from '../../src/lib/realtime/manual-turn';
import { audioChanges, FRAME_MS, judge, SegmentRecorder, summarizeQuiet, summarizeTrials, type AudioChange, type AudioState, type InputKind, type OutputKind, type Round, type TrialResult, type TrialWindow } from './analysis';

interface Config { fake: boolean; quietMs: number; fakeQuietAtMs: number }
type Device = Round['device'];

const WORDS = ['apple', 'dog', 'cat', 'banana', 'red', 'bird', 'milk', 'fish', 'blue', 'happy'];
const OUTPUT_NAMES: Record<OutputKind, string> = { 'builtin-speaker': '电脑内置音箱', 'wired-headphones': '耳机插孔上的设备', bluetooth: '蓝牙设备', usb: 'USB 设备', other: '其他设备', unknown: '没有认出的设备' };
const INPUT_NAMES: Record<InputKind, string> = { 'builtin-mic': '电脑内置麦克风', 'wired-mic': '耳机插孔上的麦克风', bluetooth: '蓝牙麦克风', usb: 'USB 麦克风', other: '其他麦克风', unknown: '没有认出的麦克风' };
const AUDIO_CHECK_MS = 3000; const LOW_VOLUME = 20;
const TRIAL_MS = 3000; const REST_MS = 2000;
const byId = (id: string) => document.getElementById(id)!;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let config: Config;

function show(step: string, title: string, text = '', mood = ''): void {
  byId('step').textContent = step; byId('title').textContent = title; byId('text').textContent = text;
  document.querySelector('main')!.className = mood; byId('buttons').replaceChildren(); big('');
}
function big(text: string, speak = false): void { byId('big').textContent = text; byId('big').className = speak ? 'speak' : ''; }
/** Waits for one of the buttons; a fake run always takes the first. */
function choose(...labels: string[]): Promise<number> {
  if (config.fake) return Promise.resolve(0);
  return new Promise((resolve) => byId('buttons').replaceChildren(...labels.map((label, index) => {
    const button = document.createElement('button'); button.textContent = label; if (index) button.className = 'second';
    button.onclick = () => { byId('buttons').replaceChildren(); resolve(index); };
    return button;
  })));
}
async function countdown(ms: number): Promise<void> {
  const end = performance.now() + ms;
  for (let left = ms; left > 0; left = end - performance.now()) {
    const s = Math.ceil(left / 1000); big(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
    await sleep(Math.min(200, left));
  }
  big('');
}
async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`结果没有存下来（${response.status}）`);
}
async function audioState(): Promise<AudioState> {
  const response = await fetch('/audio');
  if (!response.ok) throw new Error('读不到电脑的音量和播放设备');
  return response.json();
}
/** Compares volume and devices with the start of the test every few seconds; a change that is undone later still counts. */
function watchAudio(before: AudioState) {
  const seen = new Set<AudioChange>();
  const check = async () => {
    try { audioChanges(before, await audioState()).forEach((change) => seen.add(change)); } catch { seen.add('unreadable'); }
  };
  let pending = Promise.resolve();
  const timer = setInterval(() => { pending = pending.then(check); }, AUDIO_CHECK_MS);
  return { stop: () => clearInterval(timer), async finish() { clearInterval(timer); await pending; await check(); return Array.from(seen); } };
}

/** Step 2: returns the state the test starts from, once the output fits the round. */
async function prepareAudio(device: Device): Promise<{ before: AudioState; confirmedLoudspeaker: true | null }> {
  const step = '第 2 步，共 4 步';
  let confirmedKey: string | null = null;
  while (true) {
    const shown = await audioState();
    show(step, '把音量调到平时上课的大小', `现在应该能听到老师在说话，之后会一直说。\n播放设备：${OUTPUT_NAMES[shown.output]}　麦克风：${INPUT_NAMES[shown.input]}\n\n坐在平时上课的位置，用平时上课的麦克风。请不要为了过关特意调小音量。\n点按钮后就不要再调音量或换设备。3 分钟内请不要说话，也不要碰桌子和键盘。`);
    await choose('音量好了，开始安静测试');
    const before = await audioState();
    if (config.fake) return { before, confirmedLoudspeaker: null };
    const blocked = before.muted || before.volume === 0 ? '电脑现在是静音，请先调大音量。'
      : device === 'headphones' && before.output === 'builtin-speaker' ? '声音还在从电脑音箱放出来，请先连接耳机，并在系统设置的「声音 → 输出」里选中它。' : '';
    if (blocked) { show(step, '还不能开始', blocked); await choose('改好了'); continue; }
    if (device === 'headphones' || before.output === 'builtin-speaker') return { before, confirmedLoudspeaker: null };
    if (before.outputKey === confirmedKey) return { before, confirmedLoudspeaker: true };
    show(step, '声音是从音箱放出来的吗？', `检测到的播放设备是：${OUTPUT_NAMES[before.output]}。\n这一轮测的是外放。如果是耳机，请先断开，再点「已换成音箱」。`);
    confirmedKey = await choose('已换成音箱，重新检查', '确认是音箱，不是耳机') === 1 ? before.outputKey : null;
  }
}

/** Same capture constraints, playback element and connection shape as RealtimeClassroom; the far end is a second local connection. */
async function connect() {
  const cleanup: Array<() => unknown> = [];
  const close = () => { for (const step of cleanup.splice(0).reverse()) { try { void step(); } catch { /* already closed */ } } };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    const openedAt = performance.now();
    cleanup.push(() => stream.getTracks().forEach((track) => track.stop()));
    const mic = stream.getAudioTracks()[0];
    if (config.fake && !/^fake/i.test(mic.label)) throw new Error('自检没有用上假麦克风，已停止');

    const recorder = new SegmentRecorder();
    const vadContext = new AudioContext(); cleanup.push(() => vadContext.close());
    await vadContext.resume();
    const { minSpeechMs, redemptionMs, positiveSpeechThreshold, negativeSpeechThreshold } = MANUAL_TURN.vad;
    const vad = await MicVAD.new({
      model: 'v5', baseAssetPath: '/vad/', onnxWASMBasePath: '/vad/', audioContext: vadContext,
      ortConfig: (runtime) => { runtime.env.logLevel = 'error'; runtime.env.wasm.numThreads = 1; },
      minSpeechMs, redemptionMs, positiveSpeechThreshold, negativeSpeechThreshold,
      getStream: async () => stream, pauseStream: async () => {}, resumeStream: async () => stream,
      onFrameProcessed: (p) => recorder.frame(p.isSpeech, performance.now()),
      onSpeechStart: () => recorder.start(performance.now()),
      onSpeechRealStart: () => recorder.confirm(),
      onSpeechEnd: () => recorder.end(), onVADMisfire: () => recorder.end(),
    });
    cleanup.push(() => vad.destroy());

    const app = new RTCPeerConnection(); const teacher = new RTCPeerConnection();
    cleanup.push(() => app.close(), () => teacher.close());
    app.onicecandidate = ({ candidate }) => { if (candidate) void teacher.addIceCandidate(candidate); };
    teacher.onicecandidate = ({ candidate }) => { if (candidate) void app.addIceCandidate(candidate); };
    const player = new Audio(); player.autoplay = true; cleanup.push(() => { player.pause(); player.srcObject = null; });
    app.ontrack = (event) => { player.srcObject = event.streams[0]; };
    app.addTrack(mic, stream);
    const context = new AudioContext({ sampleRate: 48000 }); cleanup.push(() => context.close());
    await context.resume();
    const speech = await context.decodeAudioData(await (await fetch('/teacher.wav')).arrayBuffer());
    const outgoing = context.createMediaStreamDestination(); outgoing.channelCount = 1;
    teacher.addTrack(outgoing.stream.getAudioTracks()[0], outgoing.stream);
    await app.setLocalDescription(await app.createOffer()); await teacher.setRemoteDescription(app.localDescription!);
    await teacher.setLocalDescription(await teacher.createAnswer()); await app.setRemoteDescription(teacher.localDescription!);
    for (let waited = 0; app.connectionState !== 'connected'; waited += 100) {
      if (waited >= 10_000) throw new Error(`本机连接没有建立（${app.connectionState}）`);
      await sleep(100);
    }
    return {
      openedAt, recorder, settings: mic.getSettings() as Record<string, unknown>, micLive: () => mic.readyState === 'live' && !mic.muted,
      startTeacher() { const source = context.createBufferSource(); source.buffer = speech; source.loop = true; source.connect(outgoing); source.start(); },
      /** Cumulative energy and duration of the teacher audio handed to the loudspeaker. */
      async teacherAudio() {
        let energy = 0; let seconds = 0;
        (await app.getStats()).forEach((stat) => { if (stat.type === 'inbound-rtp' && stat.kind === 'audio') { energy = stat.totalAudioEnergy ?? 0; seconds = stat.totalSamplesDuration ?? 0; } });
        return { energy, seconds, playing: !player.paused };
      },
      close,
    };
  } catch (error) { close(); throw error; }
}
type Bench = Awaited<ReturnType<typeof connect>>;

async function micCheck(bench: Bench): Promise<boolean> {
  const { recorder } = bench;
  while (true) {
    show('第 1 步，共 4 步', '先试一下麦克风', '请用平常的声音说：「你好，我来试一下麦克风」。\n听到后会自动进入下一步。');
    const known = recorder.segments.length;
    for (const deadline = performance.now() + (config.fake ? 8000 : 20_000); performance.now() < deadline; await sleep(100)) {
      if (recorder.segments.slice(known).some((s) => s.confirmed)) return true;
    }
    if (config.fake) return false;
    show('第 1 步，共 4 步', '没有听到你的声音', '请检查系统设置里的「声音 → 输入」选对了麦克风。换了麦克风就关掉窗口，重新运行命令。');
    await choose('再试一次');
  }
}

async function prompts(step: string, title: string, text: string, words: string[], recorder: SegmentRecorder): Promise<TrialResult> {
  show(step, title, text);
  await countdown(5000);
  const windows: TrialWindow[] = [];
  for (const [index, word] of Array.from(words.entries())) {
    byId('step').textContent = `${step} · ${index + 1}/${words.length}`;
    const from = performance.now(); big(word, true); await sleep(TRIAL_MS);
    windows.push({ from, to: performance.now() }); big('…'); await sleep(REST_MS);
  }
  return summarizeTrials(recorder.segments, windows);
}

async function runRound(device: Device): Promise<Round> {
  let watch: ReturnType<typeof watchAudio> | null = null;
  show('准备', '正在打开麦克风…', '如果弹出权限提示，请点「允许」。');
  const bench = await connect();
  try {
    const { recorder } = bench;
    const micHeardBeforeTest = await micCheck(bench);
    bench.startTeacher();
    const { before, confirmedLoudspeaker } = await prepareAudio(device);
    if (config.fake) await sleep(Math.max(0, bench.openedAt + config.fakeQuietAtMs - performance.now()));
    show('第 3 步，共 4 步', '安静，不要说话', '老师会继续说话。请等倒计时结束。');
    watch = watchAudio(before);
    await countdown(3000); // let the click and the chair settle
    const from = performance.now(); const startFrames = recorder.frames; const teacherBefore = await bench.teacherAudio();
    await countdown(config.quietMs);
    const to = performance.now(); const quietFrames = recorder.frames - startFrames;
    // Let speech that is still running reach its real length before it is counted.
    for (let waited = 0; recorder.speaking && waited < 3000; waited += 50) await sleep(50);
    const quiet = summarizeQuiet(recorder.segments, from, to);
    const repeat = await prompts('第 4 步，共 4 步：跟读', '看到单词就小声读一遍', '老师还在说话，不用管。每个单词读一次，看到「…」就停。', WORDS, recorder);
    const interject = await prompts('第 4 步，共 4 步：插话', '看到「等一下」就说一遍', '用平常的声音说。看到「…」就停。', WORDS.map(() => '等一下'), recorder);
    const end = performance.now(); const teacherAfter = await bench.teacherAudio(); const changedDuring = await watch.finish();
    const seconds = teacherAfter.seconds - teacherBefore.seconds;
    const coverage = (frames: number, ms: number) => frames * FRAME_MS / ms;
    const checks = {
      micHeardBeforeTest, echoCancellation: bench.settings.echoCancellation,
      frameCoverage: bench.micLive() ? Number(Math.min(1, coverage(quietFrames, to - from), coverage(recorder.frames - startFrames, end - from)).toFixed(3)) : 0,
      teacherLevel: teacherAfter.playing && seconds > 0 ? Number(Math.sqrt(Math.max(0, teacherAfter.energy - teacherBefore.energy) / seconds).toFixed(4)) : 0,
      outputVolume: before.volume, outputMuted: before.muted, changedDuring,
    };
    // Settings only: no device labels or IDs, which can carry a person's name.
    const micSettings = Object.fromEntries(['echoCancellation', 'noiseSuppression', 'autoGainControl', 'channelCount', 'sampleRate', 'latency'].map((key) => [key, bench.settings[key] ?? null]));
    return { device, output: before.output, input: before.input, confirmedLoudspeaker, micSettings, checks, quiet, repeat, interject, verdict: judge(quiet, repeat, checks) };
  } finally { watch?.stop(); bench.close(); }
}

const deviceName = (device: Device) => device === 'speaker' ? '外放' : '耳机';
function showResult(round: Round): void {
  const { quiet, repeat, interject, verdict, checks } = round;
  const title = { pass: '过关', fail: '没过关', invalid: '这次不算，请重测' }[verdict.status];
  const longest = Math.max(0, ...quiet.detections.map((d) => d.spanMs));
  show(`${deviceName(round.device)}结果`, `${deviceName(round.device)}：${title}`, [
    ...verdict.reasons, verdict.reasons.length ? '' : null,
    `安静时误检：${quiet.falseDetections} 次，最长 ${(longest / 1000).toFixed(1)} 秒`,
    `听到跟读：${repeat.detected}/${repeat.trials}　听到「等一下」：${interject.detected}/${interject.trials}`,
    `播放设备：${OUTPUT_NAMES[round.output]}　麦克风：${INPUT_NAMES[round.input]}`,
    checks.outputVolume === null ? '测试时音量：读不到' : `测试时音量：${checks.outputVolume}%`,
    checks.outputVolume !== null && checks.outputVolume < LOW_VOLUME ? '音量偏低，比平时上课小就重测。' : null,
    '结果已保存。这是成人的声音，不能代表孩子。',
  ].filter((line) => line !== null).join('\n'), verdict.status);
}

async function main() {
  config = await (await fetch('/config')).json();
  if (!config.fake) window.addEventListener('pagehide', () => { navigator.sendBeacon('/done'); });
  void navigator.wakeLock?.request('screen').catch(() => {});
  show('准备', '回声测试', '看看老师的声音会不会被当成孩子在说话。\n每种设备约 6 分钟，先测外放，再测耳机。不会录音，也不联网。\n\n请先拔掉或断开耳机，用平时上课的音箱。');
  let device: Device = 'speaker';
  await choose('开始测外放');
  while (true) {
    try {
      const round = await runRound(device);
      await post('/round', round);
      showResult(round);
    } catch (error) {
      if (config.fake) throw error;
      const denied = error instanceof DOMException && error.name === 'NotAllowedError';
      show('出错了', '这次没有测完', denied ? '没有麦克风权限。请到「系统设置 → 隐私与安全性 → 麦克风」，允许运行命令的终端 App（用 Chrome 时是 Google Chrome），再重新运行命令。' : `原因：${error instanceof Error ? error.message : String(error)}`);
    }
    const other: Device = device === 'speaker' ? 'headphones' : 'speaker';
    if (config.fake) break;
    const next = await choose(`换成${deviceName(other)}，继续测`, `重测${deviceName(device)}`, '结束');
    if (next === 2) break;
    if (next === 0) device = other;
    show('准备', `准备测${deviceName(device)}`, device === 'headphones' ? '请戴上平时用的耳机，确认声音从耳机里出来。' : '请断开耳机，用平时上课的音箱。');
    await choose('准备好了');
  }
  show('完成', '测完了', '可以关掉这个窗口。');
  await post('/done', {});
}

main().catch(async (error) => {
  show('出错了', '页面没能启动', String(error));
  await post('/error', { message: String(error?.stack ?? error) }).catch(() => {});
});
