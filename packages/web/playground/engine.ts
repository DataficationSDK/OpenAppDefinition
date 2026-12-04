/**
 * The part of the playground that runs apps, fetched once the first app is
 * to run: the check of the core package, the runtime's `Host`, the
 * reference and scripted providers with each sample's data, and the shell
 * of this package (from `host.js`), mounted into a frame of the page for
 * each person. Also the two other faces of a definition: the text form of
 * the screen shown, and the tools its agent surface offers.
 *
 * Nothing here asks another web address for anything: a sample's files come
 * from beside this module, requests an app makes to the web are refused in
 * the app's own flow (the request is never made), links that leave the app
 * are not followed and pictures from the web are not loaded.
 */
import { MemoryRegistry, check, fixedText } from '@openappdefinition/core';
import type { AssetSource, Definition, Diagnostic, Linked } from '@openappdefinition/core';
import { AuditLog, GrantStore } from '@openappdefinition/grants';
import type { Principal } from '@openappdefinition/grants';
import { agentManifest } from '@openappdefinition/inspect';
import type { AgentManifest } from '@openappdefinition/inspect';
import { providersFor } from '@openappdefinition/providers';
import { Host } from '@openappdefinition/runtime';
import type { CodeRunner } from '@openappdefinition/runtime';
import { renderText } from '@openappdefinition/view';
import type { ResolvedSurface } from '@openappdefinition/view';
import { createShellRouter, createWorkerCodeRunner, hasIcon, installFontData, mountLocalApp, pageLanguages, pagePlace, webControls } from '../src/index.ts';
import type { LocalApp, WorkerCodeRunner } from '../src/index.ts';
import { HELD_DOCUMENTS, OWN, fontData } from './common.ts';
export { beyondHosts, locatedPictures, pictureSource, takePictures, withPictures } from './picture-bytes.ts';
export type { TakenPictures } from './picture-bytes.ts';
export { fileToSave, ownFileName, savedWarns, savedWords } from './save.ts';
export type { FileToSave } from './save.ts';
import { samplePlace } from './samples.ts';
import type { SamplePerson } from './samples.ts';

/** What the build writes for one sample: `examples/<name>.json`. */
interface SampleFile {
  /** The definition's own text, as its file in the repository has it. */
  text?: string;
  /** The definition itself, for a sample that has no text (a document of the visitor's own has neither). */
  definition?: unknown;
  sample: Record<string, Record<string, unknown>>;
  /** Files of `examples/documents/` this sample's registry needs. */
  documents: string[];
}

/** A sample as the page uses it: its definition, its sample data and the registry its definition is checked against. */
export interface Sample {
  name: string;
  /** The definition's own text, as its file has it; empty for a document of the visitor's own. */
  text: string;
  definition: unknown;
  sample: Record<string, Record<string, unknown>>;
  registry: MemoryRegistry;
  /** The documents of the registry as they were fetched, pictures and all. */
  documents: readonly unknown[];
}

/** The outcome of checking a document. */
export interface Checked {
  ok: boolean;
  diagnostics: Diagnostic[];
  linked: Linked | undefined;
  /** How long the check took, in milliseconds. */
  ms: number;
}

const here = (path: string): URL => new URL(path, import.meta.url);
/** The worker bundle and the engine binary, each at the address the build gives it: with a stamp of the file's content, so a page never pairs this chunk with an older copy of either. */
const WORKER_FILE = typeof __OAD_WORKER_FILE__ === 'string' ? __OAD_WORKER_FILE__ : 'code-worker.js';
const ENGINE_FILE = typeof __OAD_ENGINE_FILE__ === 'string' ? __OAD_ENGINE_FILE__ : 'quickjs.wasm';
const documents = new Map<string, Promise<unknown>>();

async function json(url: URL): Promise<unknown> {
  const response = await fetch(url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`${url.pathname.split('/').pop() ?? 'a file'} could not be loaded (${response.status})`);
  return response.json();
}

/**
 * Fetches a sample and the registry documents it needs; each document is
 * fetched once for the whole page. `early` is the sample's file when the
 * page asked for it already, while this module was on its way.
 */
export async function loadSample(name: string, early?: Promise<unknown>): Promise<Sample> {
  const file = (await (early ?? json(here(`examples/${encodeURIComponent(name)}.json`)))) as SampleFile;
  const registry = new MemoryRegistry();
  const docs = await Promise.all(
    file.documents.map((f) => {
      let p = documents.get(f);
      if (p === undefined) {
        p = json(here(`examples/documents/${encodeURIComponent(f)}`));
        documents.set(f, p);
        p.catch(() => documents.delete(f));
      }
      return p;
    }),
  );
  for (const d of docs) registry.tryAdd(d);
  const text = typeof file.text === 'string' ? file.text : '';
  return { name, text, definition: text === '' ? (file.definition ?? null) : JSON.parse(text), sample: file.sample ?? {}, registry, documents: docs };
}

/**
 * What a document of the visitor's own is checked and run with: no sample
 * data, and a registry of every catalog, design system and definition the
 * playground holds for its samples.
 */
export function ownSample(): Promise<Sample> {
  return loadSample(OWN, Promise.resolve({ definition: null, sample: {}, documents: HELD_DOCUMENTS }));
}

/** Checks a document against a sample's registry. Never throws: a check that cannot finish is a finding of its own. */
export function checkDocument(doc: unknown, sample: Sample): Checked {
  const t0 = performance.now();
  try {
    const r = check(doc, sample.registry);
    return { ok: r.ok, diagnostics: r.diagnostics, linked: r.linked, ms: performance.now() - t0 };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, diagnostics: [{ code: 'playground.check', severity: 'error', pointer: '', message: `The check could not finish: ${message.slice(0, 300)}` }], linked: undefined, ms: performance.now() - t0 };
  }
}

/** The tools the agent surface offers, as the agent manifest gives them. */
/**
 * An app's name as a reader of its default language reads it: a name that
 * points at the app's own table of texts (`=t('key')`) is read there. Nothing
 * for a definition without a name, or whose reference cannot be read.
 */
export function shownName(definition: unknown): string | undefined {
  const name = (definition as { meta?: { name?: unknown } } | null)?.meta?.name;
  if (typeof name !== 'string' || name.trim() === '') return undefined;
  try {
    const read = fixedText(definition as Definition, name, null).trim();
    return read === '' ? undefined : read;
  } catch {
    return name.trim().startsWith('=') ? undefined : name.trim();
  }
}

export function agentFace(linked: Linked): AgentManifest {
  return agentManifest(linked);
}

/** What `oad look` and other text hosts print for a screen: the presenter's text form of the surface shown. */
export function textFace(surface: ResolvedSurface): string {
  return renderText(surface, { drawsIcon: hasIcon });
}

/** One window an app is drawn in: a frame of the page, the device a person would use. */
export interface Frame {
  /** The frame's document, already holding the styles a window needs. */
  document: Document;
  person: SamplePerson;
}

export interface RunOptions {
  frames: Frame[];
  /** The definition to run, with or without the data of its pictures. */
  definition: unknown;
  /** The pictures held beside it, for its assets that come without data. */
  pictures?: AssetSource;
  linked: Linked;
  sample: Sample;
  /** The colour mode the app starts in. */
  mode: 'light' | 'dark';
  /** The view to open in place of the start, when the visitor was on it before a change. */
  start?: string;
  /** Kept across restarts of one sample, so that a change asks only for what it changed. */
  memory: Memory;
  /** Everyone the directory knows, for notifications to other people. */
  people: SamplePerson[];
  /** Said when the app tried to reach the web, follow a link or load a picture, which the playground does not do. */
  onHeld(what: 'request' | 'link' | 'picture', detail?: string): void;
  /** Told each time the first person's screen changes. */
  onSurface(surface: ResolvedSurface): void;
  /** Whether App info has its developer part. */
  developer?: boolean;
  /** The app is one element of a longer page: a sheet that arrives while the focus is elsewhere in the page waits for it. */
  embedded?: boolean;
  /** Told each time code runs through the worker. */
  onCodeRun(): void;
  /**
   * Aborted when the visitor leaves this start for another (another sample,
   * Start again, a change that restarts, the element leaving the page). A
   * question still open is taken away unanswered, the windows are emptied
   * at once, and whatever was started is disposed; `run` then rejects.
   */
  signal?: AbortSignal;
}

/** What one sample keeps from one restart to the next: the permissions its people answered, and what happened. */
export interface Memory {
  grants: GrantStore;
  audit: AuditLog;
}

const newId = (): string => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

export function freshMemory(): Memory {
  const now = (): string => new Date().toISOString();
  const audit = new AuditLog({ now, newId });
  return { audit, grants: new GrantStore({ now, newId, audit }) };
}

/** A running app: one shell per person, all on one instance. */
export interface Running {
  opened: LocalApp[];
  /** The views on the first person's stack, from the bottom. */
  views(): string[];
  dispose(): Promise<void>;
  setMode(mode: 'light' | 'dark'): void;
}

/** How many apps of this page are open (mounted and not yet disposed), for a check of the page. */
let live = 0;
export function liveApps(): number {
  return live;
}

/** A signal aborted when either is. */
function either(a: AbortSignal | null | undefined, b: AbortSignal): AbortSignal {
  if (a === null || a === undefined) return b;
  const both = new AbortController();
  const end = (): void => both.abort();
  if (a.aborted || b.aborted) both.abort();
  else {
    a.addEventListener('abort', end, { once: true });
    b.addEventListener('abort', end, { once: true });
  }
  return both.signal;
}

/** What `run` rejects with when its start was left for another. */
export class Superseded extends Error {
  constructor() {
    super('this start was left for another');
    this.name = 'Superseded';
  }
}

let runner: WorkerCodeRunner | undefined;

/** The page's one code runner. Its worker and the engine binary are fetched only when an app first runs code. */
function codeRunner(onRun: () => void): CodeRunner {
  runner ??= createWorkerCodeRunner({ workerUrl: here(WORKER_FILE).href, wasmUrl: ENGINE_FILE });
  const inner = runner;
  return {
    validate: (m) => inner.validate(m),
    run: async (m, input, limits) => {
      const out = await inner.run(m, input, limits);
      onRun();
      return out;
    },
    dispose: () => {
      // The worker outlives one app: it is shared by every app the page runs.
    },
  };
}

/** The view of a definition's visual surface a restart can open: one that needs no input. */
function opensWithoutInput(definition: unknown, view: string): boolean {
  const views = (definition as { surfaces?: { visual?: { views?: Record<string, { input?: unknown }> } } }).surfaces?.visual?.views;
  if (views === undefined || !Object.hasOwn(views, view)) return false;
  const input = views[view]?.input;
  return input === undefined || input === null || (typeof input === 'object' && Object.keys(input).length === 0);
}

/** The view to open after a change: the topmost of the views the visitor was on that the changed document still has and that needs no input. */
export function keptView(definition: unknown, views: readonly string[]): string | undefined {
  for (let i = views.length - 1; i >= 0; i--) if (opensWithoutInput(definition, views[i] as string)) return views[i];
  return undefined;
}

/** Starts an app with fresh sample data, one shell for each frame. */
export async function run(o: RunOptions): Promise<Running> {
  const router = createShellRouter();
  // Every question this start asks goes through its own signal, so that leaving it takes each away unanswered: nothing is allowed and nothing remembered.
  const leaving = new AbortController();
  const outer = o.signal;
  const onLeave = (): void => {
    leaving.abort();
    // The windows are emptied at once, before the next start draws in them; what was mounted is disposed below.
    for (const f of o.frames) f.document.body?.replaceChildren();
  };
  if (outer?.aborted === true) throw new Superseded();
  outer?.addEventListener('abort', onLeave, { once: true });
  const approver = {
    decide: (requests: Parameters<typeof router.approver.decide>[0], ctx: Parameters<typeof router.approver.decide>[1]) =>
      leaving.signal.aborted ? Promise.resolve({}) : router.approver.decide(requests, { ...ctx, signal: either((ctx as { signal?: AbortSignal } | undefined)?.signal, leaving.signal) } as typeof ctx),
  };
  const interactions = {
    ask: (request: Parameters<typeof router.interactions.ask>[0]) =>
      leaving.signal.aborted ? Promise.resolve({ done: false } as Awaited<ReturnType<typeof router.interactions.ask>>) : router.interactions.ask({ ...request, signal: either(request.signal, leaving.signal) }),
  };
  let n = 0;
  const set = providersFor(o.linked, {
    sample: o.sample.sample as never,
    interactions,
    newId: () => `pg-${Date.now().toString(36)}-${++n}`,
    directory: { people: o.people.map((p) => ({ id: p.id, name: p.name })) },
    // Notifications are shown in the windows of this page and go nowhere else.
    notify: { shownInside: true },
    http: {
      fetch: (url: string) => {
        let origin = url;
        try {
          origin = new URL(url).origin;
        } catch {
          // Said as given.
        }
        o.onHeld('request', origin);
        return Promise.reject(new Error('the playground sends nothing to other web addresses'));
      },
    },
  });
  // The zone and locale of this run, read once: the app's `env` and the drawing of its dates and numbers both take them from here.
  const place = samplePlace(o.sample.name, pagePlace());
  // The person's languages, as their browser gives them: an app with `localization` is shown in the language chosen
  // from them, and one without is unchanged.
  const env = { timezone: place.timeZone, locale: place.locale, languages: pageLanguages() };
  const host = new Host({
    registry: o.sample.registry,
    providers: set.providers,
    approver,
    codeRunner: codeRunner(o.onCodeRun),
    controls: webControls,
    isHostReference: set.isHostReference,
    grants: o.memory.grants,
    audit: o.memory.audit,
    // An app stops when its windows close, whatever it may do with nobody present.
    maxUnattended: 0,
    // A host that draws a visual surface supports `every` down to 16 ms, as core section 9 asks: a game whose rule
    // ticks every 50 ms keeps its pace. A rule cannot keep the page busy all the same: a firing that falls due while
    // the app's work runs is folded into one, and between two firings input and drawing get their turn.
    minIntervalMs: 16,
    env,
  });
  const principal = (p: SamplePerson): Principal => ({ id: p.id, kind: 'person', name: p.name, roles: [], onBehalfOf: null });
  const nameOf = (id: string): string | undefined => o.people.find((p) => p.id === id)?.name;
  const assets = here('./').href;
  const opened: LocalApp[] = [];
  const open = async (frame: Frame, start: string | undefined): Promise<LocalApp> => {
    // The window's typefaces from the files the page has read already: each file is asked for once.
    installFontData(frame.document, assets, fontData);
    const mounted = await mountLocalApp(frame.document.body, {
      host,
      router,
      definition: o.definition as Definition,
      ...(o.pictures === undefined ? {} : { assetSource: o.pictures }),
      load: { principal: principal(frame.person), instance: 'playground', device: `browser-${frame.person.id}` },
      files: set.files,
      registry: o.sample.registry,
      nameOf,
      developer: o.developer === true,
      mode: o.mode,
      // Each window is a frame of the page around it, and gains the focus at the press made in it: a press in a
      // window without the focus (another person's window beside it, or the page around) counts from when the
      // mouse came into the window, so it answers a sheet at once; in a window with the focus nothing changes.
      countFromPointerEntry: 'unfocused',
      ...(o.embedded === true ? { waitForFocus: true } : {}),
      paint: { assets, locale: place.locale, timeZone: place.timeZone, holdLinks: () => o.onHeld('link'), holdPictures: () => o.onHeld('picture') },
      ...(start === undefined ? {} : { session: { start: { view: start } } }),
    });
    live++;
    const dispose = mounted.dispose.bind(mounted);
    let gone = false;
    mounted.dispose = async () => {
      if (gone) return;
      gone = true;
      live--;
      await dispose();
    };
    return mounted;
  };
  const disposeAll = async (): Promise<void> => {
    for (const a of [...opened].reverse()) {
      try {
        await a.dispose();
      } catch {
        // An app that fails to close is left behind; its frame is emptied.
      }
    }
  };
  const [first, ...others] = o.frames;
  if (first === undefined) throw new Error('there is no frame to draw the app in');
  const start = o.start !== undefined && opensWithoutInput(o.definition, o.start) ? o.start : undefined;
  try {
    const main = await open(first, start);
    opened.push(main);
    if (main.app !== undefined && !leaving.signal.aborted) {
      for (const f of others) {
        host.admit(main.app.ref, principal(f.person));
        opened.push(await open(f, start));
        if (leaving.signal.aborted) break;
      }
    }
  } catch (err) {
    await disposeAll();
    outer?.removeEventListener('abort', onLeave);
    throw leaving.signal.aborted ? new Superseded() : err;
  }
  outer?.removeEventListener('abort', onLeave);
  // A start left while it was opening is disposed, never dropped.
  if (leaving.signal.aborted) {
    await disposeAll();
    throw new Superseded();
  }
  const main = opened[0] as LocalApp;
  const off = main.session?.subscribe((s) => o.onSurface(s));
  if (main.session !== undefined) o.onSurface(main.session.current());
  return {
    opened,
    views: () => main.session?.current().views.map((v) => v.view) ?? [],
    setMode: (mode) => {
      for (const a of opened) a.shell.root.setMode(mode);
    },
    dispose: async () => {
      off?.();
      leaving.abort();
      await disposeAll();
    },
  };
}
