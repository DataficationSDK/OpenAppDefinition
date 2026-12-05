/** Test setup for the painter: hand-built nodes, a scripted session, and the examples on a real runtime. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { App, Approver, CodeRunner, Decision } from '@openappdefinition/runtime';
import { createSession } from '@openappdefinition/view';
import type { Json, LocalSession, Question, ResolvedSurface, SessionResult, ShownView, ViewNode, ViewSession } from '@openappdefinition/view';
import { createHostRoot, mount, webControls } from '../src/index.ts';
import type { HostRoot, MountOptions, Mounted } from '../src/index.ts';
import { alice, readJson, registry, repo } from './helpers.ts';

export const CORE = 'org.openappdefinition.core';

let counter = 0;

/** A node of a core control with sensible defaults. */
export function node(name: string, props: Record<string, Json> = {}, extra: Partial<ViewNode> = {}): ViewNode {
  counter++;
  return {
    key: extra.key ?? `/n${counter}`,
    pointer: '',
    part: [],
    id: null,
    control: name.includes(':') ? name : `${CORE}:${name}`,
    replaced: null,
    degraded: [],
    accessibility: { role: 'generic', alternateRoles: [], label: typeof props['label'] === 'string' ? props['label'] : typeof props['title'] === 'string' ? props['title'] : null, keyboard: [] },
    variant: null,
    props,
    hidden: false,
    disabled: false,
    events: [],
    handled: [],
    writable: {},
    problems: [],
    blocked: [],
    error: null,
    display: null,
    children: [],
    slots: {},
    ...extra,
  };
}

/** What a test may set on a one-view surface: the view's own fields and the surface's. */
export type SurfaceExtra = Partial<Omit<ResolvedSurface, 'views'>> & { view?: string; title?: string | null; modal?: string | null; visit?: number; views?: ShownView[] };

/** A surface showing one view with the given root, or the views given. */
export function view(root: ViewNode | null, extra: SurfaceExtra = {}): ResolvedSurface {
  const { view: name, title, modal, visit, views, ...rest } = extra;
  const shown: ShownView[] = views ?? [{ visit: visit ?? 1, position: 0, view: name ?? 'home', title: title === undefined ? 'Home' : title, root, modal: modal ?? null }];
  return {
    form: 'page',
    revision: 1,
    ended: false,
    sections: null,
    navigation: null,
    views: shown,
    depth: shown.length,
    canGoBack: shown.length > 1,
    shown: shown.length,
    questions: [],
    design: { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: { surface: '#ffffff', text: '#1b1f24', accent: '#2a5bd7', category1: '#2a78d6', category2: '#eb6834' }, space: { small: 8, medium: 16, large: 32 }, type: {}, radius: {}, motion: {} } },
    diagnostics: [],
    ...rest,
    end: rest.end ?? null,
  };
}

/** A question of `kind: 'event'` asked at a node. */
export function question(id: string, key: string, extra: Partial<Question> = {}): Question {
  return { id, kind: 'event', key, action: 'markSolved', part: [], description: 'Marks the ticket solved', message: null, input: {}, cut: [], agent: null, ...extra } as Question;
}

export interface Call {
  kind: 'event' | 'input' | 'back' | 'mode' | 'section' | 'answer' | 'shown';
  key?: string;
  name?: string;
  payload?: unknown;
  prop?: string;
  value?: unknown;
  mode?: string | null;
  view?: string;
  question?: string;
  yes?: boolean;
  count?: number;
}

/** A session that serves trees a test sets and records every request. */
export class ScriptedSession implements ViewSession {
  tree: ResolvedSurface;
  readonly calls: Call[] = [];
  reply: (call: Call) => SessionResult | Promise<SessionResult> = () => ({ ok: true });
  private readonly listeners = new Set<(v: ResolvedSurface) => void>();

  constructor(tree: ResolvedSurface) {
    this.tree = tree;
  }
  current(): ResolvedSurface {
    return this.tree;
  }
  subscribe(listener: (v: ResolvedSurface) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  push(tree: ResolvedSurface): void {
    this.tree = { ...tree, revision: this.tree.revision + 1 };
    for (const l of [...this.listeners]) l(this.tree);
  }
  get listening(): number {
    return this.listeners.size;
  }
  private record(c: Call): Promise<SessionResult> {
    this.calls.push(c);
    return Promise.resolve(this.reply(c));
  }
  event(key: string, name: string, payload?: unknown): Promise<SessionResult> {
    return this.record({ kind: 'event', key, name, payload });
  }
  input(key: string, prop: string, value: unknown): Promise<SessionResult> {
    return this.record({ kind: 'input', key, prop, value });
  }
  back(): Promise<SessionResult> {
    return this.record({ kind: 'back' });
  }
  setMode(mode: string | null): Promise<SessionResult> {
    return this.record({ kind: 'mode', mode });
  }
  chooseSection(key: string): Promise<SessionResult> {
    return this.record({ kind: 'section', key });
  }
  answer(question: string, yes: boolean): Promise<SessionResult> {
    return this.record({ kind: 'answer', question, yes });
  }
  setShown(count: number): Promise<SessionResult> {
    return this.record({ kind: 'shown', count });
  }
  async dispose(): Promise<void> {
    this.listeners.clear();
  }
  /** Requests other than mode changes and how many views are shown. */
  get requests(): Call[] {
    return this.calls.filter((c) => c.kind !== 'mode' && c.kind !== 'shown');
  }
}

export interface Painted {
  window: Window;
  document: Document;
  root: HostRoot;
  mounted: Mounted;
  session: ScriptedSession;
  /** The app region's element for a node key. */
  el(key: string): HTMLElement;
  q<T extends Element = HTMLElement>(selector: string): T;
  qa<T extends Element = HTMLElement>(selector: string): T[];
  close(): Promise<void>;
}

/** Mounts a scripted session on a fresh window. */
export function paint(tree: ResolvedSurface, options: MountOptions = {}): Painted {
  const window = new Window({ url: 'http://localhost/' });
  const document = window.document as unknown as Document;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createHostRoot(container, { mode: 'light' });
  const session = new ScriptedSession(tree);
  const mounted = mount(session, root, { inputDelayMs: 20, onRenderError: () => {}, ...options });
  const scope = root.app;
  return {
    window,
    document,
    root,
    mounted,
    session,
    el(key) {
      const found = Array.from(scope.querySelectorAll<HTMLElement>('[data-oad-key]')).find((e) => e.getAttribute('data-oad-key') === key);
      if (found === undefined) throw new Error(`no element for ${key}`);
      return found;
    },
    q<T extends Element = HTMLElement>(selector: string): T {
      const found = scope.querySelector<T>(selector);
      if (found === null) throw new Error(`nothing matches ${selector}`);
      return found;
    },
    qa<T extends Element = HTMLElement>(selector: string): T[] {
      return Array.from(scope.querySelectorAll<T>(selector));
    },
    close: async () => {
      mounted.dispose();
      root.dispose();
      await window.happyDOM.close();
    },
  };
}

/** Lets queued promise callbacks and microtasks run. */
export async function settle(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
}

/**
 * Lets queued work run until `ready` says yes. It waits for the thing itself, never for a count of turns: how many
 * turns a change takes depends on how fast the machine is. The limit only stops a hang; when it passes, the caller's
 * own assertion says what was not reached.
 */
export async function settleUntil(ready: () => boolean, limitMs = 15_000): Promise<void> {
  const end = performance.now() + limitMs;
  while (!ready() && performance.now() < end) await settle(1);
}

export async function wait(ms: number): Promise<void> {
  await new Promise<void>((r) => setTimeout(r, ms));
}

export function fire(w: Window, target: EventTarget, type: string, init: Record<string, unknown> = {}): Event {
  const event = new w.Event(type, { bubbles: true, cancelable: true, ...init }) as unknown as Event;
  target.dispatchEvent(event);
  return event;
}

export function press(w: Window, target: EventTarget, key: string, init: Record<string, unknown> = {}, type: 'keydown' | 'keyup' = 'keydown'): KeyboardEvent {
  const event = new w.KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init }) as unknown as KeyboardEvent;
  target.dispatchEvent(event);
  return event;
}

export function click(target: Element): void {
  (target as HTMLElement).click();
}

/** Types text into a field the way a person would: the value changes and an input event fires. */
export function type(w: Window, field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new w.Event('input', { bubbles: true }) as unknown as Event);
}

/** Every node of a tree, depth first. */
export function allNodes(root: ViewNode | null): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    out.push(n);
    for (const instances of Object.values(n.slots)) for (const i of instances) for (const c of i.nodes) visit(c);
    for (const c of n.children) visit(c);
  };
  if (root !== null) visit(root);
  return out;
}

const approveAll: Approver = {
  async decide(requests) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

let runner: Promise<(CodeRunner & { dispose(): void }) | undefined> | undefined;
async function codeRunner(): Promise<(CodeRunner & { dispose(): void }) | undefined> {
  runner ??= (async () => {
    try {
      const mod = (await import('@openappdefinition/sandbox')) as unknown as { createCodeRunner(): Promise<CodeRunner & { dispose(): void }> };
      return await mod.createCodeRunner();
    } catch {
      return undefined;
    }
  })();
  return runner;
}

export function disposeCodeRunner(): void {
  void runner?.then((r) => r?.dispose());
}

export interface LoadedExample {
  app: App;
  host: Host;
  session: LocalSession;
  clock: ManualClock;
}

/** Loads an example with the runtime, the scripted providers from its sample data, and a session that counts only what this package draws. */
export async function loadExample(name: string): Promise<LoadedExample> {
  const reg = registry();
  const dir = join(repo, 'examples', name);
  const definition = readJson(join(dir, `${name}.oad.json`)) as Definition;
  const samplePath = join(dir, 'sample-data.json');
  const sample = (existsSync(samplePath) ? readJson(samplePath) : {}) as Record<string, Record<string, unknown>>;
  const checked = check(definition, reg);
  if (checked.linked === undefined) throw new Error(`${name} does not link`);
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  let n = 0;
  const set = providersFor(checked.linked, { clock, newId: () => `id-${++n}`, sample: sample as never });
  const r = await codeRunner();
  const host = new Host({
    registry: reg,
    providers: set.providers,
    approver: approveAll,
    clock,
    random: new SeededRandom(5),
    storage: new MemoryStorage(),
    isHostReference: set.isHostReference,
    controls: webControls,
    ...(r === undefined ? {} : { codeRunner: r }),
  });
  const loaded = await host.load(definition, { principal: alice });
  if (!loaded.ok) throw new Error(`${name} did not load: ${loaded.error.message}`);
  await loaded.app.settled();
  await loaded.app.open('visual');
  await loaded.app.settled();
  const session = createSession(loaded.app, { controls: webControls, confirm: async () => true, acceptFiles: (files) => files.every((f) => set.files.owns(f, loaded.app.ref)) });
  await session.settled();
  return { app: loaded.app, host, session, clock };
}
