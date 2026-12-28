'use client';

import { MANUAL_TURN } from '@/lib/realtime/manual-turn';

/** Silero v5 works on 512-sample frames at 16 kHz. */
const FRAME_MS = 32;

export interface LocalSpeech {
  /** Stop reporting (classroom paused). Any speech in progress is dropped without an `end`. */
  pause(): void;
  resume(): void;
  /** Release the model and the audio graph. Never stops the caller's stream. */
  destroy(): void;
}
export interface LocalSpeechHandlers {
  /** The first voiced frame, before it is certain to be speech: a cough gets no `onStart` or `onEnd` after it. */
  onOnset?(): void;
  onStart(): void;
  /**
   * `sinceStartMs`: time from `start` to the last voiced frame (the detector's end hangover excluded); the manual-turn clock.
   * `voicedMs`: length of the frames that held speech, including those before `start` was certain.
   */
  onEnd(speech: { sinceStartMs: number; voicedMs: number }): void;
}

/** Assets live in public/vad (scripts/copy-vad-assets.mjs) and are served by the app itself, in dev and in the packaged app. */
const ASSET_BASE = '/vad/';

/**
 * Silero VAD on the classroom's own microphone (no second capture). Loaded lazily: manual-turn mode decides turns with it,
 * speaker mode only counts speech that the closed microphone missed. Audio never leaves this module.
 * Resolves once the model is running; rejects if the assets cannot be loaded.
 */
export async function startLocalSpeech(stream: MediaStream, handlers: LocalSpeechHandlers): Promise<LocalSpeech> {
  const { MicVAD } = await import('@ricky0123/vad-web');
  const { minSpeechMs, redemptionMs, positiveSpeechThreshold, negativeSpeechThreshold } = MANUAL_TURN.vad;
  const audioContext = new AudioContext();
  await audioContext.resume().catch(() => {});
  let realStartAt = 0;
  let announced = false;
  let enabled = true;
  let voicedMs = 0;
  let vad: Awaited<ReturnType<typeof MicVAD.new>>;
  try {
    vad = await MicVAD.new({
      model: 'v5', baseAssetPath: ASSET_BASE, onnxWASMBasePath: ASSET_BASE, audioContext,
      // One thread: no SharedArrayBuffer / cross-origin isolation needed.
      ortConfig: (runtime) => { runtime.env.logLevel = 'error'; runtime.env.wasm.numThreads = 1; },
      minSpeechMs, redemptionMs, positiveSpeechThreshold, negativeSpeechThreshold,
      // The library would stop the shared stream on pause; the classroom owns it.
      getStream: async () => stream, pauseStream: async () => {}, resumeStream: async () => stream,
      // The library reports a frame before the start it causes, so that first frame is counted here.
      onSpeechStart: () => { voicedMs = FRAME_MS; if (enabled) handlers.onOnset?.(); },
      onFrameProcessed: (probabilities) => { if (probabilities.isSpeech >= negativeSpeechThreshold) voicedMs += FRAME_MS; },
      onSpeechRealStart: () => { if (!enabled) return; announced = true; realStartAt = performance.now(); handlers.onStart(); },
      onVADMisfire: () => {},
      onSpeechEnd: () => {
        if (!announced) return;
        announced = false;
        if (enabled) handlers.onEnd({ sinceStartMs: Math.max(0, performance.now() - realStartAt - redemptionMs), voicedMs });
      },
    });
  } catch (error) { void audioContext.close().catch(() => {}); throw error; }
  return {
    pause() { enabled = false; announced = false; },
    resume() { enabled = true; },
    destroy() { enabled = false; announced = false; void vad.destroy().catch(() => {}).finally(() => { void audioContext.close().catch(() => {}); }); },
  };
}
