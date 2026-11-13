/**
 * Reference providers for `org.openappdefinition.core:share` and
 * `org.openappdefinition.core:clipboard`.
 *
 * Sharing goes to a host-supplied share sheet; by default it is recorded in
 * a bounded in-memory list and counts as completed. Files may be shared only
 * when they are in the file store and this app instance was given them.
 *
 * The clipboard is the device's, so by default one in-memory clipboard is
 * shared by every app instance connected to the same provider, as a real
 * clipboard is; reading it needs the more sensitive `clipboard.read` grant.
 */
import type { AppRef, CapabilityProvider, Principal, ProviderInstance } from '@openappdefinition/runtime';
import type { FileRef, FileStore } from './files.ts';
import {
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  Ring,
  fail,
  hostCallback,
  limitOption,
  optionalString,
  readConnect,
  readInput,
  readPrincipal,
  readSignal,
  readString,
  throwIfAborted,
} from './util.ts';

export interface ShareRequest {
  title?: string;
  text?: string;
  url?: string;
  files?: FileRef[];
  app: AppRef;
  alias: string;
  principal: Principal;
  signal: AbortSignal | undefined;
}

export interface ShareOptions {
  id?: string;
  /** The store shared files must come from. Without one, sharing files is refused. */
  store?: FileStore;
  /** Opens the share sheet; resolve to whether the person completed it. Default: records the request and completes. */
  share?: (request: ShareRequest) => boolean | Promise<boolean>;
  /** Most requests the default share sheet keeps. Default 100. */
  historySize?: number;
}

export interface ShareProvider extends CapabilityProvider {
  /** What the default share sheet received, oldest first. */
  shared(): Omit<ShareRequest, 'signal'>[];
}

const MAX_TEXT = 100_000;

export function shareProvider(options: ShareOptions = {}): ShareProvider {
  const history = new Ring<Omit<ShareRequest, 'signal'>>(limitOption(options.historySize, 'historySize', 100));
  const sheet =
    options.share ??
    ((req: ShareRequest): boolean => {
      const { signal: _signal, ...kept } = req;
      history.push(structuredClone(kept));
      return true;
    });

  return {
    id: options.id ?? 'org.openappdefinition.providers.share',
    contract: `${CORE_CATALOG}:share`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    shared: () => history.list().map((r) => structuredClone(r)),
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias } = readConnect(ctx);
      const conn = new Connection();
      return {
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          if (operation !== 'send') fail(`share has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          const v = readInput(input, 'send', ['title', 'text', 'url', 'files']);
          const req: ShareRequest = { app: { ...app }, alias, principal, signal };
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
          const done = await hostCallback(() => sheet(req), signal, 'the content could not be shared');
          return done === true;
        },
        dispose: () => conn.dispose(),
      };
    },
  };
}

/** A clipboard as a host provides it. */
export interface Clipboard {
  read(ctx: { app: AppRef; principal: Principal; signal: AbortSignal | undefined }): string | null | Promise<string | null>;
  write(text: string, ctx: { app: AppRef; principal: Principal; signal: AbortSignal | undefined }): boolean | Promise<boolean>;
}

export interface ClipboardOptions {
  id?: string;
  /** The device clipboard. Default: one in-memory clipboard for this provider. */
  clipboard?: Clipboard;
  /** Longest text copied. Default 1 MiB of UTF-16 code units. */
  maxText?: number;
}

export interface ClipboardProvider extends CapabilityProvider {
  /** What the default in-memory clipboard holds. */
  text(): string | null;
}

export function clipboardProvider(options: ClipboardOptions = {}): ClipboardProvider {
  const maxText = limitOption(options.maxText, 'maxText', 1024 * 1024);
  let held: string | null = null;
  const board: Clipboard = options.clipboard ?? {
    read: () => held,
    write: (text) => {
      held = text;
      return true;
    },
  };
  return {
    id: options.id ?? 'org.openappdefinition.providers.clipboard',
    contract: `${CORE_CATALOG}:clipboard`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    text: () => held,
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app } = readConnect(ctx);
      const conn = new Connection();
      return {
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          const c = { app: { ...app }, principal, signal };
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
      };
    },
  };
}
