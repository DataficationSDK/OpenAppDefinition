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
import { MAX_SAMPLE_BYTES } from './drafts.ts';
import type { Drafts } from './drafts.ts';
import { readJsonBounded } from './drafts-files.ts';
import { clientDrawsScreens, fallbackScreenHtml, isScreenUri, screenContent, screenResource, screenToolMeta } from './screen-server.ts';
import type { ScreenResource } from './screen-server.ts';
import type { ScreenData, ScreenMarker } from './screen/types.ts';

/** The tools whose results carry the screen. */
export const SCREEN_TOOLS: readonly string[] = Object.freeze(['create_app', 'change_app', 'undo_change', 'open_app']);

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
  page?: ScreenResource;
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
        build.page = screenResource(await this.builder());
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

  private fallbackFor(reason: string): ScreenResource {
    if (this.fallback?.reason !== reason) {
      const html = fallbackScreenHtml(reason);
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
      log(`The app's screen could not be prepared, so a short notice is served in its place, and while it is, no result carries a preview or says that the chat shows one; the tools work otherwise as before. Why: ${why}`);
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
}

export interface ScreenWiring {
  /** Whether the connected client said it draws screens. */
  draws(): boolean;
  /** The tools as `tools/list` gives them to a client that draws screens. */
  tools(tools: readonly Tool[]): Promise<Tool[]>;
  /**
   * `result` with the screen's data for a client that draws screens: the
   * draft's definition and sample as they are stored now, read once within
   * their bounds. Run it inside the draft's `exclusive`. With `sentence`,
   * the text also ends with that sentence, when the data was added. Nothing
   * is added when the data cannot be read, or when `startable` says no of the digest
   * of the definition read: another process may have changed the draft
   * since this call started or timed it. Nothing is added either while the
   * page served is the notice in its place. Data longer than
   * `MAX_SCREEN_CONTENT_CHARS` is replaced by a `ScreenMarker`, without the
   * sentence.
   */
  carry(result: CallToolResult, name: string, address: string | undefined, sentence: string | undefined, startable: (digest: string) => boolean): Promise<CallToolResult>;
}

/**
 * The screen's data for a draft; a marker in its place when the data is
 * longer than `MAX_SCREEN_CONTENT_CHARS`; or undefined when it cannot be
 * read or is not the version `startable` accepts by its digest. Run it
 * inside the draft's `exclusive`.
 */
export async function screenDataOf(drafts: Drafts, name: string, address: string | undefined, startable: (digest: string) => boolean = () => false): Promise<ScreenData | ScreenMarker | undefined> {
  try {
    const read = await drafts.readDraft(name);
    if (!read.ok || !startable(read.digest)) return undefined;
    const sample = await readJsonBounded(drafts.files(name).sample, MAX_SAMPLE_BYTES, 'sample-data.json');
    const data = screenContent({ app: name, definition: read.definition, version: read.version, ...(sample === undefined ? {} : { sample: sample.value }), ...(address === undefined ? {} : { address }) });
    if (JSON.stringify(data).length <= MAX_SCREEN_CONTENT_CHARS) return data;
    return { oadScreen: 1, app: name, omitted: 'too-large', ...(address === undefined ? {} : { address }) };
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
  const page = (): Promise<ScreenResource> => loader.page(waitMs, options.log);
  const draws = (): boolean => clientDrawsScreens(server.getClientCapabilities());
  const notFound = (): McpError => new McpError(RESOURCE_NOT_FOUND, 'There is no resource at that address. The only resource of this server is its screen, for a client that draws screens.');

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
    tools: async (tools) => {
      const meta = screenToolMeta((await page()).uri);
      return tools.map((t) => (SCREEN_TOOLS.includes(t.name) ? { ...t, _meta: { ...meta, ui: { ...meta.ui } } } : t));
    },
    carry: async (result, name, address, sentence, startable) => {
      // While the notice is served in the page's place, the chat shows no preview, so none is carried or said.
      if (!loader.isBuilt(await page())) return result;
      const data = await screenDataOf(drafts, name, address, startable);
      if (data === undefined) return result;
      const first = result.content[0];
      // A marker shows no preview of the app, so the sentence that says one is shown is left out with it.
      if (sentence !== undefined && !('omitted' in data) && first?.type === 'text') result.content[0] = { ...first, text: `${first.text}\n\n${sentence}` };
      result.structuredContent = data as unknown as Record<string, unknown>;
      return result;
    },
  };
}
