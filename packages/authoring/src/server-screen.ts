/**
 * The tool server carrying the screen: the page built once per process and
 * waited for within a bound, the screen's resource for a client that draws
 * screens, and what a tool result carries for it.
 *
 * Nothing a tool input holds chooses what is served: the page is the one
 * built from this package's own sources (or, when that fails, a small page
 * that says so), the only readable resource is that page, and its address
 * is checked against a fixed pattern before anything is answered.
 */
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { Server } from '@modelcontextprotocol/sdk/server';
import { ListResourceTemplatesRequestSchema, ListResourcesRequestSchema, McpError, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { MAX_SAMPLE_BYTES, timeKey } from './drafts.ts';
import type { Drafts } from './drafts.ts';
import { appDigest, includedDefinitions } from './drafts-parts.ts';
import { entryKind, readJsonBounded } from './drafts-files.ts';
import { clientDrawsScreens, fallbackScreenHtml, isScreenUri, keySlots, screenContent, screenResource, screenToolMeta } from './screen-server.ts';
import type { ScreenPage, ScreenResource } from './screen-server.ts';
import type { ScreenData, ScreenMarker } from './screen/types.ts';

/** The tools whose results carry the screen. */
export const SCREEN_TOOLS: readonly string[] = Object.freeze(['create_app', 'import_app', 'change_app', 'undo_change', 'open_app']);

/** How long a request waits for the screen's page to be built, at most, in milliseconds. */
export const SCREEN_WAIT_MS = 15_000;

/**
 * The longest a result's screen data may be, in characters of JSON. Chat
 * products cut a tool result at about 150,000 characters, and a cut result
 * never reaches the page, so longer data is left out of the result.
 */
export const MAX_SCREEN_CONTENT_CHARS = 100_000;

/** The error code of the protocol for a resource that is not found. */
export const RESOURCE_NOT_FOUND = -32002;

/** Builds the screen's page; `screenPage` unless a test stands in for it. */
export type ScreenBuilder = () => Promise<{ html: string; hash: string }>;

/** Builds made for each builder in the life of the process, at most: the first, and one more after a failure. */
const MAX_BUILDS = 2;

interface Build {
  promise: Promise<void>;
  /** The page as it was built, and its resource without a key. */
  source?: ScreenPage;
  page?: ScreenResource;
  /** Whether the built page holds the element the page key is written into exactly once. */
  slot?: boolean;
  /** The page with the key it was last served with. */
  keyed?: { key: string; page: ScreenResource };
  /** Whether a line was written about a page that has no place for its key. */
  toldSlot?: boolean;
  failed?: string;
  /** Settles when the build settled or when the first wait for it ended, whichever comes first. */
  waited?: Promise<void>;
  /** Whether a line was written about this build. */
  told: boolean;
}

function digestOf(html: string): string {
  return `sha256-${createHash('sha256').update(html, 'utf8').digest('base64url')}`;
}

function reasonOf(e: unknown): string {
  const text = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  return text.trim() === '' ? 'the page could not be built, and no reason was given' : text;
}

/** The page of one builder, for the whole process. */
class ScreenLoader {
  private readonly builds: Build[] = [];
  private fallback: { reason: string; page: ScreenResource } | undefined;

  private readonly builder: ScreenBuilder;

  constructor(builder: ScreenBuilder) {
    this.builder = builder;
  }

  /** Starts the first build, when none was started; never waits for it. */
  start(): void {
    if (this.builds.length === 0) this.begin();
  }

  private begin(): Build {
    const build: Build = { promise: Promise.resolve(), told: false };
    build.promise = (async () => {
      try {
        const built = await this.builder();
        build.page = screenResource(built);
        build.source = { html: built.html, hash: built.hash };
        build.slot = keySlots(built.html) === 1;
      } catch (e) {
        build.failed = reasonOf(e);
      }
    })();
    this.builds.push(build);
    return build;
  }

  /** Whether `served` is a page this loader built, not the notice served in its place. */
  isBuilt(served: ScreenResource): boolean {
    return this.builds.some((b) => b.page === served);
  }

  /**
   * `served` as it is served with the page key `key`: the key written into
   * the built page, and the address that goes with it. The notice served in
   * the page's place, a page with no key, and a built page that has no one
   * place for the key are served as they are; for the last, `log` is told
   * once in the life of the process. The page is copied once for each new
   * key, never on a read with the key it was last served with.
   */
  keyed(served: ScreenResource, key: string | undefined, log: (line: string) => void): ScreenResource {
    const build = this.builds.find((b) => b.page === served);
    if (build?.source === undefined || key === undefined) return served;
    if (build.slot !== true) {
      if (build.toldSlot !== true) {
        build.toldSlot = true;
        log("The app's screen was built without exactly one place for the key that lets it reach the running app, so it is served as it was built: the chat shows a preview of the app on its sample data, which keeps nothing, and not the running app.");
      }
      return served;
    }
    if (build.keyed?.key !== key) build.keyed = { key, page: screenResource(build.source, key) };
    return build.keyed.page;
  }

  private fallbackFor(reason: string): ScreenResource {
    if (this.fallback?.reason !== reason) {
      // The reason is the server's own, for its log; the person reading the notice is told what to do.
      const html = fallbackScreenHtml(undefined);
      this.fallback = { reason, page: screenResource({ html, hash: digestOf(html) }) };
    }
    return this.fallback.page;
  }

  /**
   * The page to serve now: the built one once it is there. A build that is
   * under way is waited for, `waitMs` at most counted from the first wait for
   * it; a build that failed is tried once more, and then never again. Until
   * a page is built, and when none can be, the small page that says so is
   * served, and `log` is given one line about each build that did not give
   * a page in time.
   */
  async page(waitMs: number, log: (line: string) => void): Promise<ScreenResource> {
    let build = this.builds.at(-1) ?? this.begin();
    if (build.page !== undefined) return build.page;
    if (build.failed !== undefined && this.builds.length < MAX_BUILDS) build = this.begin();
    if (build.failed === undefined) {
      build.waited ??= new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        // The wait never keeps the process alive: a server that closed while a request waited ends at once.
        timer.unref();
        void build.promise.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      await build.waited;
      if (build.page !== undefined) return build.page;
    }
    const reason = build.failed ?? `the page was not built within ${waitMs / 1000} seconds`;
    if (!build.told) {
      build.told = true;
      const why = Array.from(reason.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, ' ').trim()).slice(0, 500).join('');
      log(`The app's screen could not be prepared, so a short notice is served in its place, and while it is, no result carries the app or says that the chat shows it; the tools work otherwise as before. Why: ${why}`);
    }
    return this.fallbackFor(reason);
  }
}

/** The longest the build of the page may take in its thread, in milliseconds; the thread is then ended and the build has failed. */
export const SCREEN_BUILD_LIMIT_MS = 120_000;

/** The most memory the thread that builds the page may use for its objects, in megabytes; past it the thread is ended and the build has failed. */
export const SCREEN_BUILD_MEMORY_MB = 512;

const THREAD_ENTRY = new URL('./server-screen-thread.ts', import.meta.url);

/**
 * Builds the package's own page in a thread of its own, within
 * `SCREEN_BUILD_LIMIT_MS` and `SCREEN_BUILD_MEMORY_MB`. The thread's output
 * is taken and dropped, so nothing it does reaches the protocol stream.
 */
export function buildInThread(entry: URL = THREAD_ENTRY, limitMs = SCREEN_BUILD_LIMIT_MS, memoryMb = SCREEN_BUILD_MEMORY_MB): Promise<{ html: string; hash: string }> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(entry, { stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: memoryMb, maxYoungGenerationSizeMb: Math.max(4, Math.min(64, Math.floor(memoryMb / 8))) } });
    } catch (e) {
      reject(e instanceof Error ? e : new Error('the thread that builds the page could not start'));
      return;
    }
    worker.unref();
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate().catch(() => {});
    };
    const timer = setTimeout(() => finish(() => reject(new Error(`the page was not built within ${limitMs / 1000} seconds, so its thread was ended`))), limitMs);
    timer.unref();
    worker.once('message', (m: { ok?: unknown; html?: unknown; hash?: unknown; message?: unknown }) => {
      finish(() => (m.ok === true && typeof m.html === 'string' && typeof m.hash === 'string' ? resolve({ html: m.html, hash: m.hash }) : reject(new Error(typeof m.message === 'string' ? m.message : 'the page could not be built, and no reason was given'))));
    });
    worker.once('error', (e) => finish(() => reject(new Error(`the thread that builds the page failed: ${e.message}`))));
    worker.once('exit', () => finish(() => reject(new Error('the thread that builds the page ended before it gave a page'))));
  });
}

const loaders = new WeakMap<ScreenBuilder, ScreenLoader>();
const defaultBuilder: ScreenBuilder = () => buildInThread();

function loaderFor(builder: ScreenBuilder): ScreenLoader {
  let loader = loaders.get(builder);
  if (loader === undefined) {
    loader = new ScreenLoader(builder);
    loaders.set(builder, loader);
  }
  return loader;
}

export interface ScreenWiringOptions {
  /** Builds the page. Default: the package's own page, built once per process in a thread of its own. For tests. */
  builder?: ScreenBuilder;
  /** How long a request waits for the build, at most. Default `SCREEN_WAIT_MS`. For tests. */
  waitMs?: number;
  /** Where the line about a page that could not be built goes. */
  log: (line: string) => void;
  /** The page key the served page carries; undefined when there is none. Default: none. */
  pageKey?: () => Promise<string | undefined>;
}

export interface ScreenWiring {
  /** Whether the connected client said it draws screens. */
  draws(): boolean;
  /**
   * The tools as `tools/list` gives them to a client that draws screens:
   * each of `tools` marked as the model's, the four that carry the screen
   * also with the screen's page, and then `pageTools`, the tools of the
   * app's page, as they are given.
   */
  tools(tools: readonly Tool[], pageTools: readonly Tool[]): Promise<Tool[]>;
  /**
   * `result` with the screen's data for a client that draws screens: the
   * draft's definition and sample as they are stored now, read once within
   * their bounds. Run it inside the draft's `exclusive`. With `sentence`,
   * the text also ends with that sentence, when the data was added. When
   * the data cannot be read, or `startable` says no of the digest of the
   * definition read and the key of that definition with the sample text
   * read (another process may have changed the draft since this call
   * started or timed it), a `ResultMarker` that says the version was
   * not started is carried in its place; data longer than
   * `MAX_SCREEN_CONTENT_CHARS` is replaced by one that says it is too large.
   * Neither marker comes with the sentence. Either way the result also
   * carries the handle `mint` gives, when it gives one. Nothing at all is
   * added while the page served is the notice in its place.
   */
  carry(result: CallToolResult, name: string, address: string | undefined, sentence: string | undefined, startable: (digest: string, key: string) => boolean, mint: () => Promise<string | undefined>): Promise<CallToolResult>;
  /** `result` with a marker that says the newest version was not started, and the handle `mint` gives; nothing while the notice is served. */
  notStarted(result: CallToolResult, name: string, address: string | undefined, mint: () => Promise<string | undefined>): Promise<CallToolResult>;
}

/** The key of a result's `_meta` that holds the handle for the app's page. */
export const HANDLE_META_KEY = 'org.openappdefinition/handle';

/** Whether the handle is also given as `structuredContent.handle`, beside the result's `_meta`, for a chat product that does not give a page the result's `_meta`. */
export const HANDLE_IN_CONTENT = true;

/**
 * What a result carries in the app's place when it cannot carry the app:
 * `too-large` when the data is longer than the bound, `not-started` when
 * the newest version was not started, so no definition is carried.
 */
export interface ResultMarker {
  oadScreen: 1;
  app: string;
  omitted: 'too-large' | 'not-started';
  address?: string;
  handle?: string;
}

/** Why a result carries a marker in the app's place, or undefined when it carries the app or nothing. */
export function omittedOf(result: CallToolResult): ResultMarker['omitted'] | undefined {
  const sc = result.structuredContent;
  if (sc === undefined || !('omitted' in sc)) return undefined;
  return sc['omitted'] === 'too-large' || sc['omitted'] === 'not-started' ? sc['omitted'] : undefined;
}

/** `result` with the handle in the two places a page looks for it. */
function withHandle(result: CallToolResult, handle: string | undefined): CallToolResult {
  if (handle === undefined) return result;
  result._meta = { ...(result._meta ?? {}), [HANDLE_META_KEY]: handle };
  if (HANDLE_IN_CONTENT && result.structuredContent !== undefined) result.structuredContent = { ...result.structuredContent, handle };
  return result;
}

/**
 * A draft's definition and sample document as they are read now, with the
 * definitions of the drafts it includes as they are now, the digest of the
 * app with its parts (see `appDigest`) and the key a time of their checks
 * is kept under (see `timeKey`), taken from the very text of the sample that
 * was read: a sample that is not a plain file counts as none, as it does for
 * a start. Undefined when either cannot be read, or the drafts it includes
 * cannot be found.
 */
export async function filesNow(drafts: Drafts, name: string): Promise<{ definition: Record<string, unknown>; version: string; digest: string; key: string; sample?: { value: unknown }; included: unknown[] } | undefined> {
  try {
    const read = await drafts.readDraft(name);
    if (!read.ok) return undefined;
    // The drafts it includes, as they are now: they travel with it, and the digest names them too, as a start's does.
    const found = await drafts.partsOf(read.definition, name);
    if (!found.ok) return undefined;
    const seen = appDigest(read.digest, found.parts);
    const path = drafts.files(name).sample;
    const sample = (await entryKind(path)) === 'file' ? await readJsonBounded(path, MAX_SAMPLE_BYTES, 'sample-data.json') : undefined;
    return { definition: read.definition, version: read.version, digest: seen, key: timeKey(seen, sample?.text), ...(sample === undefined ? {} : { sample: { value: sample.value } }), included: includedDefinitions(found.parts) };
  } catch {
    return undefined;
  }
}

/**
 * The screen's data for a draft; a marker in its place when the data is
 * longer than `MAX_SCREEN_CONTENT_CHARS`; or undefined when it cannot be
 * read or is not the version `startable` accepts by the definition's digest
 * and the key of the definition with the sample carried. Run it inside the
 * draft's `exclusive`.
 */
export async function screenDataOf(drafts: Drafts, name: string, address: string | undefined, startable: (digest: string, key: string) => boolean = () => false): Promise<ScreenData | ScreenMarker | undefined> {
  try {
    const read = await filesNow(drafts, name);
    if (read === undefined || !startable(read.digest, read.key)) return undefined;
    const sample = read.sample;
    // Whether the app as the host runs it finds the design system it names: then the browser's Download puts it in the file, and the page can say so.
    const design = await drafts.designNamed(read.definition, name);
    const data = screenContent({ app: name, definition: read.definition, version: read.version, ...(sample === undefined ? {} : { sample: sample.value }), ...(read.included.length === 0 ? {} : { included: read.included, maxIncluded: drafts.maxIncluded }), ...(address === undefined ? {} : { address }), ...(design === undefined ? {} : { designFound: design.found }) });
    if (JSON.stringify(data).length <= MAX_SCREEN_CONTENT_CHARS) return data;
    return marker(name, 'too-large', address) as ScreenMarker;
  } catch {
    return undefined;
  }
}

/**
 * Makes `server` carry the screen: starts the build of the page without
 * waiting for it, and answers `resources/list` and `resources/read` for it.
 * Whether a client draws screens is asked of each connection, from what it
 * declared; a client that did not declare it gets no resource.
 */
export function wireScreen(server: Server, drafts: Drafts, options: ScreenWiringOptions): ScreenWiring {
  const loader = loaderFor(options.builder ?? defaultBuilder);
  loader.start();
  const waitMs = options.waitMs ?? SCREEN_WAIT_MS;
  const pageKey = options.pageKey ?? (async (): Promise<string | undefined> => undefined);
  // The page as it is served: the built page with this drafts folder's key in it, or the notice in its place.
  const page = async (): Promise<ScreenResource> => {
    const built = await loader.page(waitMs, options.log);
    if (!loader.isBuilt(built)) return built;
    return loader.keyed(built, await pageKey().catch(() => undefined), options.log);
  };
  // Whether the page is the built one, with or without its key; not the notice in its place.
  const isBuilt = async (): Promise<boolean> => loader.isBuilt(await loader.page(waitMs, options.log));
  const draws = (): boolean => clientDrawsScreens(server.getClientCapabilities());
  const notFound = (): McpError => new McpError(RESOURCE_NOT_FOUND, 'There is no resource at that address. The only resource here is the app\'s screen, for a client that draws screens.');

  server.setRequestHandler(ListResourcesRequestSchema, async () => (draws() ? { resources: [(await page()).entry] } : { resources: [] }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({ resourceTemplates: [] }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri: unknown = request.params.uri;
    // Any address of the screen, of this page or an earlier one, gets the page as it is now; nothing else is readable.
    if (!draws() || !isScreenUri(uri)) throw notFound();
    const [content] = (await page()).read.contents;
    return { contents: [{ ...content, uri: uri as string }] };
  });

  return {
    draws,
    tools: async (tools, pageTools) => {
      const meta = screenToolMeta((await page()).uri);
      // The model's tools are marked as the model's, so that a chat product that honours the mark refuses a page's call of them.
      const marked = tools.map((t) => (SCREEN_TOOLS.includes(t.name) ? { ...t, _meta: { ...meta, ui: { ...meta.ui, visibility: ['model'] } } } : { ...t, _meta: { ui: { visibility: ['model'] } } }));
      return [...marked, ...pageTools];
    },
    carry: async (result, name, address, sentence, startable, mint) => {
      // While the notice is served in the page's place, the chat shows no app, so none is carried or said.
      if (!(await isBuilt())) return result;
      const data = (await screenDataOf(drafts, name, address, startable)) ?? marker(name, 'not-started', address);
      const first = result.content[0];
      // A marker shows no app, so the sentence that says one is shown is left out with it.
      if (sentence !== undefined && !('omitted' in data) && first?.type === 'text') result.content[0] = { ...first, text: `${first.text}\n\n${sentence}` };
      result.structuredContent = data as unknown as Record<string, unknown>;
      return withHandle(result, await mint());
    },
    notStarted: async (result, name, address, mint) => {
      if (!(await isBuilt())) return result;
      result.structuredContent = marker(name, 'not-started', address) as unknown as Record<string, unknown>;
      return withHandle(result, await mint());
    },
  };
}

function marker(name: string, omitted: ResultMarker['omitted'], address: string | undefined): ResultMarker {
  return { oadScreen: 1, app: name, omitted, ...(address === undefined ? {} : { address }) };
}
