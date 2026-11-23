/**
 * Reference provider for `org.openappdefinition.core:media`. The person
 * takes the photo or makes the recording in the host's own interface,
 * through the `InteractionHost` the host supplies; the result goes into a
 * file store (share it with the files provider so the app can read it),
 * recorded as handed over by that person, and the app receives its FileRef.
 * A person who cancels yields null. Without an interaction host, both
 * operations fail with `capability.unavailable`.
 */
import type { AppRef, CapabilityProvider, PersonRef, ProviderInstance } from '@openappdefinition/runtime';
import { FileStore, isKind, nameOf } from './files.ts';
import type { FileContent } from './files.ts';
import { decodeBase64 } from './codec.ts';
import { askPerson } from './interactions.ts';
import type { InteractionHost } from './interactions.ts';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  durationMs,
  fail,
  isObject,
  readConnect,
  readEnum,
  readInput,
  readPerson,
  readPrincipal,
  readSignal,
  throwIfAborted,
  DEFAULT_PROVIDER_NAMES,
  providerName,
} from './util.ts';

export interface MediaOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "Photos and recordings taken through this host". */
  name?: string;
  /** Where captures are stored. Default: a store of the provider's own. */
  store?: FileStore;
  /**
   * The host's interface in which the person takes a photo or records. A
   * photo must be an image and a recording audio. Without it, both
   * operations fail with `capability.unavailable`.
   */
  interactions?: InteractionHost;
  /** The name of an app, shown when the person is asked. */
  appName?: (app: AppRef) => string | undefined;
}

export interface MediaProvider extends CapabilityProvider {
  readonly store: FileStore;
}

/** A 1x1 transparent PNG. */
const PLACEHOLDER_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** A one-pixel PNG photo, for a scripted person's answer in tests and demos. */
export function placeholderPhoto(name = 'photo.png'): FileContent {
  return { name, mediaType: 'image/png', bytes: decodeBase64(PLACEHOLDER_PNG) };
}

/** A tenth of a second of silent WAV audio, for a scripted person's answer in tests and demos. */
export function placeholderRecording(name = 'recording.wav'): FileContent {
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
  return { name, mediaType: 'audio/wav', bytes: out };
}

export function mediaProvider(options: MediaOptions = {}): MediaProvider {
  const store = options.store ?? new FileStore();

  const keep = (captured: FileContent | undefined, kind: 'image' | 'audio', app: AppRef, person: PersonRef | null): unknown => {
    if (!isObject(captured) || typeof captured.mediaType !== 'string' || !isKind(captured.mediaType, kind)) fail(kind === 'image' ? 'the camera did not give a photo' : 'the microphone did not give a recording');
    return store.add(captured, app, { person, via: 'capture' });
  };

  return {
    id: options.id ?? 'org.openappdefinition.providers.media',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.media),
    contract: `${CORE_CATALOG}:media`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    store,
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(ctx);
      const appName = nameOf(options.appName, app);
      const at = { app, alias, part, ...(appName === undefined ? {} : { appName }) };
      const conn = new Connection();
      return guarded({
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          const person = readPerson(callCtx);
          if (operation === 'capturePhoto') {
            const v = readInput(input, 'capturePhoto', ['facing']);
            const facing = readEnum(v['facing'], 'facing', ['any', 'front', 'back'] as const, 'any');
            const result = await askPerson(options.interactions, { kind: 'capturePhoto', facing }, at, principal, person, signal);
            conn.check();
            return result.done ? keep(result.file, 'image', app, person) : null;
          }
          if (operation === 'captureAudio') {
            const v = readInput(input, 'captureAudio', ['maxDuration']);
            let maxDurationMs: number | undefined;
            if (v['maxDuration'] !== undefined) {
              const ms = durationMs(v['maxDuration']);
              if (!Number.isFinite(ms) || ms <= 0) fail('maxDuration must be a positive duration such as PT30S');
              maxDurationMs = ms;
            }
            const result = await askPerson(options.interactions, maxDurationMs === undefined ? { kind: 'captureAudio' } : { kind: 'captureAudio', maxDurationMs }, at, principal, person, signal);
            conn.check();
            return result.done ? keep(result.file, 'audio', app, person) : null;
          }
          return fail(`media has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
        },
        dispose: () => conn.dispose(),
      });
    },
  };
}
