/**
 * Reference providers for `org.openappdefinition.core:share` and
 * `org.openappdefinition.core:clipboard`, both personal: each acts for the
 * person a call is made for.
 *
 * Sharing is completed by the person in the host's own interface, through
 * the `InteractionHost` the host supplies; without one it fails with
 * `capability.unavailable`. Files may be shared only when they are in the
 * file store and were issued to this app instance.
 *
 * The clipboard is the person's: by default one in-memory clipboard per
 * person, which every instance connected to the provider reads and writes
 * for that person, as their device's clipboard is. A call made for one
 * person never reads or changes another's.
 */
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, PersonRef, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { nameOf } from './files.ts';
import type { FileRef, FileStore } from './files.ts';
import { askPerson } from './interactions.ts';
import type { InteractionHost } from './interactions.ts';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  OnceLogs,
  clockMs,
  fail,
  hostCallback,
  limitOption,
  optionalString,
  readConnect,
  readInput,
  readPrincipal,
  readSignal,
  readString,
  requirePerson,
  throwIfAborted,
  DEFAULT_PROVIDER_NAMES,
  providerName,
} from './util.ts';

export interface ShareOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "Sharing through this host". */
  name?: string;
  /** The store shared files must come from. Without one, sharing files is refused. */
  store?: FileStore;
  /**
   * The host's interface in which the person chooses where to share. Without
   * it, `send` fails with `capability.unavailable`.
   */
  interactions?: InteractionHost;
  /** The name of an app, shown when the person is asked. */
  appName?: (app: AppRef) => string | undefined;
  /** The clock `once` records are timed on. */
  clock?: Clock;
}

export interface ShareProvider extends CapabilityProvider {}

const MAX_TEXT = 100_000;

export function shareProvider(options: ShareOptions = {}): ShareProvider {
  const clock = options.clock ?? new SystemClock();
  const once = new OnceLogs(() => clockMs(clock));

  return {
    id: options.id ?? 'org.openappdefinition.providers.share',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.share),
    contract: `${CORE_CATALOG}:share`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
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
          const person = requirePerson(callCtx, 'sharing');
          if (operation !== 'send') fail(`share has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          const v = readInput(input, 'send', ['title', 'text', 'url', 'files']);
          const req: { title?: string; text?: string; url?: string; files?: FileRef[] } = {};
          const title = optionalString(v['title'], 'title', { max: 200, singleLine: true });
          if (title !== undefined) req.title = title;
          const text = optionalString(v['text'], 'text', { max: MAX_TEXT });
          if (text !== undefined) req.text = text;
          if (v['url'] !== undefined) {
            const url = readString(v['url'], 'url', { min: 1, max: 2048, singleLine: true });
            let parsed: URL | undefined;
            try {
              parsed = new URL(url);
            } catch {
              parsed = undefined;
            }
            // Only web addresses: a script or data address handed to a share target could run or mislead.
            if (parsed === undefined || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '') fail('url must be a web address starting with https:// or http://');
            req.url = parsed.href;
          }
          if (v['files'] !== undefined) {
            if (!Array.isArray(v['files']) || v['files'].length > 20) fail('files must be a list of at most 20 file references');
            const store = options.store;
            if (store === undefined && v['files'].length > 0) fail('this host cannot share files');
            const files: FileRef[] = [];
            for (const f of v['files']) {
              const ref = store?.refFor(f, app);
              if (ref === undefined) fail('one of the files is not available to this app');
              files.push(ref);
            }
            if (files.length > 0) req.files = files;
          }
          if (req.text === undefined && req.url === undefined && req.files === undefined) fail('give at least one of text, url or files');
          // The effect is the person's: a once key names it for that person.
          return once.run(app, callCtx, [part, alias, 'send', person.id], v, async (made) => {
            const result = await askPerson(options.interactions, { kind: 'share', ...req }, at, principal, person, signal);
            made();
            conn.check();
            return result.done;
          });
        },
        dispose: () => conn.dispose(),
      });
    },
  };
}

/** Who a clipboard is read or written for. */
export interface ClipboardContext {
  app: AppRef;
  /** The person whose clipboard it is. */
  person: PersonRef;
  principal: Principal;
  signal: AbortSignal | undefined;
}

/** The people's clipboards, as a host provides them. Each call is for one person's clipboard. */
export interface Clipboard {
  read(ctx: ClipboardContext): string | null | Promise<string | null>;
  write(text: string, ctx: ClipboardContext): boolean | Promise<boolean>;
}

export interface ClipboardOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "A clipboard kept by this host". */
  name?: string;
  /** The people's clipboards. Default: one in-memory clipboard per person for this provider. */
  clipboard?: Clipboard;
  /** Longest text copied. Default 1 MiB of UTF-16 code units. */
  maxText?: number;
  /** Most people whose in-memory clipboard is kept; the least recently used is emptied first. Default 1000. */
  maxPeople?: number;
  /** Most text the in-memory clipboards hold, all people together, in UTF-16 code units; the least recently written is emptied first. Default 16 MiB. */
  maxTotalText?: number;
}

export interface ClipboardProvider extends CapabilityProvider {
  /** What one person's in-memory clipboard holds. */
  text(person: string): string | null;
}

export function clipboardProvider(options: ClipboardOptions = {}): ClipboardProvider {
  const maxText = limitOption(options.maxText, 'maxText', 1024 * 1024);
  const maxPeople = limitOption(options.maxPeople, 'maxPeople', 1000);
  const maxTotal = limitOption(options.maxTotalText, 'maxTotalText', 16 * 1024 * 1024);
  const held = new Map<string, string>();
  let total = 0;
  const board: Clipboard = options.clipboard ?? {
    read: (c) => held.get(c.person.id) ?? null,
    write: (text, c) => {
      const before = held.get(c.person.id);
      if (before !== undefined) {
        held.delete(c.person.id);
        total -= before.length + c.person.id.length;
      }
      held.set(c.person.id, text);
      total += text.length + c.person.id.length;
      while (held.size > maxPeople || total > maxTotal) {
        const [who, t] = held.entries().next().value as [string, string];
        held.delete(who);
        total -= t.length + who.length;
      }
      return true;
    },
  };
  return {
    id: options.id ?? 'org.openappdefinition.providers.clipboard',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.clipboard),
    contract: `${CORE_CATALOG}:clipboard`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    text: (person) => held.get(person) ?? null,
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app } = readConnect(ctx);
      const conn = new Connection();
      return guarded({
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          const person = requirePerson(callCtx, 'the clipboard');
          const c: ClipboardContext = { app: { ...app }, person, principal, signal };
          if (operation === 'write') {
            const v = readInput(input, 'write', ['text']);
            if (typeof v['text'] !== 'string') fail('text must be text');
            if (v['text'].length > maxText) fail(`text is longer than ${maxText} characters`);
            const text = v['text'];
            const ok = await hostCallback(() => board.write(text, c), signal, 'the text could not be copied');
            return ok === true;
          }
          if (operation === 'read') {
            readInput(input, 'read', []);
            const text = await hostCallback(() => board.read(c), signal, 'the clipboard could not be read');
            if (text === null || text === undefined) return null;
            if (typeof text !== 'string') fail('the clipboard could not be read');
            return text.length > maxText ? text.slice(0, maxText) : text;
          }
          return fail(`clipboard has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
        },
        dispose: () => conn.dispose(),
      });
    },
  };
}
