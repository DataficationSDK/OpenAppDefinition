/**
 * Reference provider for `org.openappdefinition.core:media`. The person
 * takes the photo or makes the recording through host-supplied capture
 * callbacks; the result goes into a file store (share it with the files
 * provider so the app can read it) and the app receives its FileRef. A
 * person who cancels yields null.
 *
 * Without callbacks, the provider captures placeholder content: a one-pixel
 * PNG photo and a short silent WAV clip, so demos and tests work with no
 * device.
 */
import type { AppRef, CapabilityProvider, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { FileStore, isKind } from './files.ts';
import type { FileContent } from './files.ts';
import { decodeBase64 } from './codec.ts';
import {
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  durationMs,
  fail,
  hostCallback,
  isObject,
  readConnect,
  readEnum,
  readInput,
  readPrincipal,
  readSignal,
  throwIfAborted,
} from './util.ts';

export interface CaptureRequest {
  app: AppRef;
  alias: string;
  principal: Principal;
  signal: AbortSignal | undefined;
}

export interface PhotoRequest extends CaptureRequest {
  facing: 'any' | 'front' | 'back';
}

export interface AudioRequest extends CaptureRequest {
  /** Longest recording allowed, in ms, when the app set one. */
  maxDurationMs?: number;
}

type Captured = FileContent | null | undefined;

export interface MediaOptions {
  id?: string;
  /** Where captures are stored. Default: a store of the provider's own. */
  store?: FileStore;
  /** Takes a photo; resolve to null when the person cancels. The media type must be an image type. */
  camera?: (request: PhotoRequest) => Captured | Promise<Captured>;
  /** Records audio; resolve to null when the person cancels. The media type must be an audio type. */
  microphone?: (request: AudioRequest) => Captured | Promise<Captured>;
}

export interface MediaProvider extends CapabilityProvider {
  readonly store: FileStore;
}

/** A 1x1 transparent PNG. */
const PLACEHOLDER_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** A WAV header for 0.1 s of 8 kHz, 8-bit mono silence. */
function silentWav(): Uint8Array {
  const samples = 800;
  const out = new Uint8Array(44 + samples);
  const view = new DataView(out.buffer);
  const ascii = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  out.fill(128, 44);
  return out;
}

export function mediaProvider(options: MediaOptions = {}): MediaProvider {
  const store = options.store ?? new FileStore();
  let photos = 0;
  let clips = 0;
  const camera = options.camera ?? ((): FileContent => ({ name: `photo-${++photos}.png`, mediaType: 'image/png', bytes: decodeBase64(PLACEHOLDER_PNG) }));
  const microphone = options.microphone ?? ((): FileContent => ({ name: `recording-${++clips}.wav`, mediaType: 'audio/wav', bytes: silentWav() }));

  const keep = (captured: Captured, kind: 'image' | 'audio', app: AppRef): unknown => {
    if (captured === null || captured === undefined) return null;
    if (!isObject(captured) || typeof captured.mediaType !== 'string' || !isKind(captured.mediaType, kind)) fail(kind === 'image' ? 'the camera did not give a photo' : 'the microphone did not give a recording');
    return store.add(captured, app);
  };

  return {
    id: options.id ?? 'org.openappdefinition.providers.media',
    contract: `${CORE_CATALOG}:media`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    store,
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias } = readConnect(ctx);
      const conn = new Connection();
      return {
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          const base = { app: { ...app }, alias, principal, signal };
          if (operation === 'capturePhoto') {
            const v = readInput(input, 'capturePhoto', ['facing']);
            const facing = readEnum(v['facing'], 'facing', ['any', 'front', 'back'] as const, 'any');
            const captured = await hostCallback(() => camera({ ...base, facing }), signal, 'the photo could not be taken');
            conn.check();
            return keep(captured, 'image', app);
          }
          if (operation === 'captureAudio') {
            const v = readInput(input, 'captureAudio', ['maxDuration']);
            const request: AudioRequest = { ...base };
            if (v['maxDuration'] !== undefined) {
              const ms = durationMs(v['maxDuration']);
              if (!Number.isFinite(ms) || ms <= 0) fail('maxDuration must be a positive duration such as PT30S');
              request.maxDurationMs = ms;
            }
            const captured = await hostCallback(() => microphone(request), signal, 'the recording could not be made');
            conn.check();
            return keep(captured, 'audio', app);
          }
          return fail(`media has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
        },
        dispose: () => conn.dispose(),
      };
    },
  };
}
