/**
 * Does the teacher's own voice, played on the loudspeaker, get detected as the child? Development tool: a local page with a
 * WebRTC loopback, the classroom's mic constraints and its Silero VAD settings. No network, no API key, no recording.
 *
 *   pnpm exec tsx scripts/realtime-echo-bench.ts --out <file.json> [--browser electron|chrome]
 *   Self-check without real mic or sound: add --fake silence|speech|child [--quiet-seconds N]
 *     silence: nothing is ever said; speech: talks all the time (must fail); child: quiet first, then talks (must pass)
 */
import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify, parseArgs } from 'node:util';
import { build } from 'esbuild';
import { MANUAL_TURN } from '../src/lib/realtime/manual-turn';
import { PASS_LINE, type OutputKind, type Round } from './realtime-echo-bench/analysis';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const here = path.join(root, 'scripts/realtime-echo-bench');
const CHROME = '/Applications/Google Chrome.app';
const RATE = 48000;
const FAKE_QUIET_AT_MS = 14_000;
const log = (message: string) => console.log(`[echo-bench] ${message}`);

const { values: options } = parseArgs({ options: {
  out: { type: 'string' }, browser: { type: 'string', default: 'electron' }, fake: { type: 'string' }, 'quiet-seconds': { type: 'string', default: '180' },
} });
const { browser, fake } = options;
const quietSeconds = Number(options['quiet-seconds']);
if (process.platform !== 'darwin') throw new Error('macOS only: the bench needs say and system_profiler');
if (!options.out) throw new Error('--out <file.json> is required');
if (browser !== 'electron' && browser !== 'chrome') throw new Error('--browser must be electron or chrome');
if (fake !== undefined && !['silence', 'speech', 'child'].includes(fake)) throw new Error('--fake must be silence, speech or child');
if (!(quietSeconds > 0) || (!fake && quietSeconds !== 180)) throw new Error('--quiet-seconds is for --fake runs only');
const out = path.resolve(options.out);
if (existsSync(out)) throw new Error(`结果文件已经存在，请换一个文件名：${out}`);
if (browser === 'chrome' && !existsSync(CHROME)) throw new Error('Google Chrome is not installed');
mkdirSync(path.dirname(out), { recursive: true });

const work = mkdtempSync(path.join(tmpdir(), 'eduagent-echo-bench-'));
let child: ChildProcess | null = null;

/** 48 kHz mono PCM of one spoken line. */
function say(voice: 'Samantha' | 'Tingting', text: string): Buffer {
  const file = path.join(work, 'line.wav');
  execFileSync('say', ['-v', voice, '--file-format=WAVE', `--data-format=LEI16@${RATE}`, '-o', file, text]);
  const wav = readFileSync(file); let at = 12;
  while (wav.toString('latin1', at, at + 4) !== 'data') at += 8 + wav.readUInt32LE(at + 4);
  return wav.subarray(at + 8, at + 8 + wav.readUInt32LE(at + 4));
}
const silence = (ms: number) => Buffer.alloc(Math.round(RATE * ms / 1000) * 2);
function wav(pcm: Buffer): Buffer {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}
function teacherWav(): Buffer {
  const lines: Array<['Samantha' | 'Tingting', string]> = [
    ['Tingting', '小朋友你好，今天我们一起来学几个新的英语单词，准备好了吗？'], ['Samantha', 'This is an apple. A big, red apple. Can you say apple?'],
    ['Tingting', '苹果用英语怎么说呢？你听老师再读一遍。'], ['Samantha', 'Apple. I like to eat apples. Very good, let us try the next one.'],
    ['Tingting', '你看，图片上是一只小狗，它在草地上跑得很快。'], ['Samantha', 'Look at the dog! The dog is running. Where is the dog going?'],
    ['Tingting', '真棒！我们再来看下一张卡片，这是一只会飞的小鸟。'], ['Samantha', 'The bird can fly. It has two blue wings. Bird, bird, a little bird.'],
  ];
  return wav(Buffer.concat(lines.flatMap(([voice, text]) => [say(voice, text), silence(250)])));
}
/** What the fake microphone hears, on the page's fixed fake timeline. */
function fakeMicWav(): Buffer {
  if (fake === 'silence') return wav(silence(10_000));
  const word = say('Samantha', 'banana'); const beat = Buffer.concat([word, silence(2500 - word.length / 2 / RATE * 1000)]);
  const talk = (ms: number) => Buffer.concat(Array.from({ length: Math.ceil(ms / 2500) }, () => beat));
  if (fake === 'speech') return wav(talk(10_000));
  return wav(Buffer.concat([talk(10_000), silence(FAKE_QUIET_AT_MS - 10_000 + 3000 + quietSeconds * 1000 + 2000), talk(150_000)]));
}

type ProfilerDevice = Record<string, unknown> & { _name?: string };
function kindOf(device: ProfilerDevice | undefined): OutputKind {
  if (!device) return 'unknown';
  const transport = String(device.coreaudio_device_transport ?? '');
  if (transport.endsWith('bluetooth')) return 'bluetooth';
  if (transport.endsWith('usb')) return 'usb';
  if (!transport.endsWith('builtin')) return 'other';
  return /headphone|耳机/i.test(`${device._name} ${device.coreaudio_output_source ?? ''}`) ? 'wired-headphones' : 'builtin-speaker';
}
/** Read-only look at the default devices and volume. `outputKey` stays in the page's memory and is never saved. */
async function audioState() {
  const [profile, volume] = await Promise.all([
    run('system_profiler', ['SPAudioDataType', '-json']), run('osascript', ['-e', 'set v to get volume settings', '-e', '(output volume of v as text) & "," & (output muted of v as text)']),
  ]);
  const devices: ProfilerDevice[] = JSON.parse(profile.stdout).SPAudioDataType.flatMap((group: { _items?: ProfilerDevice[] }) => group._items ?? []);
  const output = devices.find((d) => d.coreaudio_default_audio_output_device === 'spaudio_yes');
  const input = devices.find((d) => d.coreaudio_default_audio_input_device === 'spaudio_yes');
  const [level, muted] = volume.stdout.trim().split(',');
  const inputKind = kindOf(input);
  return {
    output: kindOf(output), outputKey: `${output?._name}|${output?.coreaudio_output_source}`, input: inputKind === 'builtin-speaker' ? 'other' : inputKind,
    // A fake run plays nothing, so the Mac's own volume says nothing about it.
    volume: !fake && /^\d+$/.test(level) ? Number(level) : null, muted: !fake && muted === 'true',
  };
}

async function main() {
  execFileSync(process.execPath, [path.join(root, 'scripts/copy-vad-assets.mjs')], { stdio: 'inherit' });
  const bundle = await build({ entryPoints: [path.join(here, 'page.ts')], bundle: true, write: false, format: 'esm', target: 'chrome120', logLevel: 'error' });
  log('preparing teacher speech…');
  const files: Record<string, [string, Buffer]> = {
    '/': ['text/html; charset=utf-8', readFileSync(path.join(here, 'page.html'))], '/page.js': ['text/javascript', Buffer.from(bundle.outputFiles[0].contents)],
    '/teacher.wav': ['audio/wav', teacherWav()],
    '/config': ['application/json', Buffer.from(JSON.stringify({ fake: Boolean(fake), quietMs: quietSeconds * 1000, fakeQuietAtMs: FAKE_QUIET_AT_MS }))],
  };
  for (const [name, type] of [['silero_vad_v5.onnx', 'application/octet-stream'], ['vad.worklet.bundle.min.js', 'text/javascript'], ['ort-wasm-simd-threaded.mjs', 'text/javascript'], ['ort-wasm-simd-threaded.wasm', 'application/wasm']]) {
    files[`/vad/${name}`] = [type, readFileSync(path.join(root, 'public/vad', name))];
  }

  const rounds: Round[] = []; let userAgent = ''; let origin = '';
  let finish: () => void; let fail: (error: Error) => void;
  const finished = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  function save(round: Round) {
    rounds.push(round);
    const version = (name: string) => userAgent.match(new RegExp(`${name}/([\\d.]+)`))?.[1] ?? null;
    writeFileSync(out, `${JSON.stringify({
      tool: 'realtime-echo-bench', note: '成人或合成声音，不能代表孩子。只含计数、时长和设备设置，没有录音。',
      date: new Date().toISOString(), fakeMicrophone: fake ?? null, browser, electron: version('Electron'), chromium: version('Chrome'),
      vad: MANUAL_TURN.vad, passLine: PASS_LINE, rounds,
    }, null, 2)}\n`);
    log(`${round.device}: ${round.verdict.status}; quiet false detections ${round.quiet.falseDetections} (long ${round.quiet.long}), repeat ${round.repeat.detected}/${round.repeat.trials}, interject ${round.interject.detected}/${round.interject.trials}`);
    round.verdict.reasons.forEach((reason) => log(`  ${reason}`));
  }
  const server = http.createServer((request, response) => {
    const reply = (status: number, type = 'text/plain', body: string | Buffer = '') => { response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); response.end(body); };
    const url = request.url ?? '';
    if (request.method === 'GET' && url === '/audio') {
      audioState().then((state) => reply(200, 'application/json', JSON.stringify(state)), (error) => { console.error('[echo-bench] audio device check failed:', error); reply(500); });
      return;
    }
    if (request.method === 'GET') { const file = files[url]; if (file) reply(200, ...file); else reply(404); return; }
    if (request.headers.origin !== origin) { reply(403); return; }
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString();
        if (url === '/round') { userAgent = request.headers['user-agent'] ?? ''; save(JSON.parse(body)); }
        else if (url === '/error') fail(new Error(`page: ${JSON.parse(body).message}`));
        else if (url === '/done') finish();
        else { reply(404); return; }
        reply(204);
      } catch (error) { console.error('[echo-bench] request failed:', url, error); reply(500); }
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const profile = path.join(work, 'profile');
  // Loopback candidates let both ends connect on a machine with no usable network interface.
  // Fake runs also lift the audio-service sandbox: it would block reading the fake microphone file, which then plays silence.
  const flags = ['--allow-loopback-in-peer-connection', `--disable-features=WebRtcHideLocalIpsWithMdns${fake ? ',AudioServiceSandbox' : ''}`];
  if (fake) {
    const mic = path.join(work, 'mic.wav'); writeFileSync(mic, fakeMicWav());
    flags.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--disable-audio-output');
  }
  if (browser === 'electron') {
    const env: NodeJS.ProcessEnv = { ...process.env, ECHO_BENCH_URL: origin, ECHO_BENCH_PROFILE: profile, ECHO_BENCH_FAKE: fake ? '1' : '' };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(createRequire(import.meta.url)('electron') as string, [...flags, path.join(here, 'electron-main.cjs')], { env, stdio: ['ignore', 'inherit', fake ? 'ignore' : 'inherit'] });
  } else {
    const args = [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...flags];
    // A real run goes through `open`, so macOS asks for Chrome's own microphone permission instead of the terminal's.
    child = fake ? spawn(`${CHROME}/Contents/MacOS/Google Chrome`, ['--headless=new', ...args, origin], { stdio: 'ignore' })
      : spawn('open', ['-n', '-W', '-a', CHROME, '--args', ...args, `--app=${origin}`], { stdio: 'inherit' });
  }
  child.once('error', (error) => fail(error));
  child.once('exit', (code) => { if (code) fail(new Error(`browser exited with code ${code}`)); else finish(); });
  process.once('SIGINT', () => fail(new Error('stopped')));
  process.once('SIGTERM', () => fail(new Error('stopped')));
  log(`${browser} opened${fake ? ` with a fake microphone (${fake})` : ''}. Follow the page.`);
  try { await finished; } finally { server.close(); server.closeAllConnections(); }

  if (!rounds.length) throw new Error('没有测完，没有保存结果');
  log(`结果：${out}`);
  if (fake) {
    const { quiet, repeat, interject, verdict } = rounds[0]; const heard = repeat.detected + interject.detected;
    const ok = fake === 'silence' ? quiet.falseDetections === 0 && heard === 0
      : fake === 'speech' ? quiet.falseDetections > 0 && heard > 0 && verdict.status !== 'pass'
        : verdict.status === 'pass' && quiet.falseDetections === 0 && interject.detected > 0;
    log(`self-check ${ok ? 'ok' : 'FAILED'}`);
    if (!ok) process.exitCode = 1;
  }
}

async function cleanup() {
  const exited = child && child.exitCode === null && child.signalCode === null ? new Promise((resolve) => child!.once('exit', resolve)) : null;
  // The temp profile path is unique to this run, so this only reaches the browser started here (Chrome is not our direct child under `open`).
  await run('pkill', ['-f', `user-data-dir=${path.join(work, 'profile')}`]).catch(() => {});
  if (browser === 'electron') child?.kill();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
main().catch((error) => { console.error(`[echo-bench] ${error instanceof Error ? error.message : error}`); process.exitCode = 1; }).finally(cleanup).then(() => process.exit());
