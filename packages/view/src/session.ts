/**
 * A visual session for one person: the current tree, a subscription that
 * fires after it changes, and the things a person can do. Every request
 * names a node by key and is checked against what the presenter itself
 * recorded for that node; the painter never supplies locals, pointers,
 * steps or state paths. Requests run one at a time, in order, and each
 * returns a plain result.
 */
import type { App, Principal } from '@openappdefinition/runtime';
import { coreModels } from './core-models.ts';
import { DesignContext } from './design.ts';
import { checkFields, typeProblem } from './fields.ts';
import { deepFreeze, isObject, messageOf, own, toJson } from './json.ts';
import type { ControlModel, EventContext, EventNode, EventOutcome, ModelServices } from './model.ts';
import { Evaluator, ViewStores, inputDefaults, resolveView } from './resolver.ts';
import type { NodeRecord, OutputWrite } from './resolver.ts';
import { SupportDecider } from './support.ts';
import type { FileRefLike, Json, ResolvedView, SessionLimits, SessionOptions, SessionResult, ViewDiagnostic, ViewError, ViewSession } from './types.ts';

export const DEFAULT_LIMITS: Required<SessionLimits> = { maxNodes: 10000, maxInstances: 2000, maxPending: 256, maxStack: 64, maxDepth: 128 };

const MODE = /^[a-z][a-zA-Z0-9]*$/;
const MAX_KEY = 16384;
const MAX_NAME = 128;
const MAX_NOTES = 10;

function refuse(message: string, code = 'action.forbidden'): SessionResult {
  return { ok: false, error: { code, message } };
}

function errorOf(e: unknown): ViewError {
  if (isObject(e) && typeof e['code'] === 'string' && typeof e['message'] === 'string') return { code: e['code'].slice(0, 128), message: e['message'].slice(0, 2048) };
  return { code: 'action.failed', message: 'the request failed' };
}

function positiveInt(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback;
}

const defaultSchedule = (run: () => void): void => {
  setTimeout(run, 0);
};

/** Local values an event wrote, with what each held before, so a refused event can be undone. */
type Journal = Map<string, Map<string, { seed: string; value: Json } | undefined>>;

interface StackEntry {
  view: string;
  input: Record<string, Json>;
}

export class LocalSession implements ViewSession {
  private readonly app: App;
  private readonly principal: Principal;
  private readonly options: SessionOptions;
  private readonly limits: Required<SessionLimits>;
  private readonly models = new Map<string, ControlModel>();
  private readonly stores = new ViewStores();
  private readonly evaluator = new Evaluator();
  private readonly support: SupportDecider;
  private readonly listeners = new Set<(view: ResolvedView) => void>();
  private readonly writing = new Set<Promise<void>>();
  private readonly unsubscribe: () => void;
  private readonly services: ModelServices;
  private design: DesignContext;
  private mode: string | null;
  private stack: StackEntry[] = [];
  private records = new Map<string, NodeRecord>();
  private tree: ResolvedView;
  private text = '';
  private revision = 0;
  private dirty = true;
  private scheduled = false;
  private disposed = false;
  private chain: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private notes: ViewDiagnostic[] = [];
  private shown: StackEntry | undefined;

  constructor(app: App, options: SessionOptions) {
    this.app = app;
    this.options = options;
    this.principal = options.principal;
    const l = options.limits ?? {};
    this.limits = {
      maxNodes: positiveInt(l.maxNodes, DEFAULT_LIMITS.maxNodes),
      maxInstances: positiveInt(l.maxInstances, DEFAULT_LIMITS.maxInstances),
      maxPending: positiveInt(l.maxPending, DEFAULT_LIMITS.maxPending),
      maxStack: positiveInt(l.maxStack, DEFAULT_LIMITS.maxStack),
      maxDepth: positiveInt(l.maxDepth, DEFAULT_LIMITS.maxDepth),
    };
    for (const [name, model] of Object.entries(coreModels())) this.models.set(name, model);
    for (const [name, model] of Object.entries(options.models ?? {})) if (isObject(model)) this.models.set(name, model as ControlModel);
    this.support = new SupportDecider(options.controls);
    this.mode = typeof options.mode === 'string' && MODE.test(options.mode) ? options.mode : null;
    this.design = new DesignContext(app.linked, options.registry, this.mode);
    this.services = { acceptFiles: (files) => this.acceptFiles(files) };
    this.tree = deepFreeze({ revision: 0, view: null, title: null, canGoBack: false, root: null, design: this.design.resolved, diagnostics: [] });
    const visual = own(own(app.definition, 'surfaces'), 'visual');
    const start = options.start ?? (isObject(visual) && typeof visual['start'] === 'string' ? { view: visual['start'] } : undefined);
    if (start !== undefined) {
      const checked = this.checkInput(start.view, start.input ?? {});
      if (checked.ok) this.stack.push({ view: start.view, input: checked.input });
      else this.note('view.navigate', checked.message);
    } else {
      this.note('view.missing', 'the app has no visual surface');
    }
    // The runtime tells each part's listeners about that part's changes only, and embedded part views read them.
    const stops: (() => void)[] = [];
    const watch = (a: App, depth: number): void => {
      try {
        stops.push(a.subscribe(() => this.invalidate()));
      } catch {
        // An app that cannot be subscribed to is still shown when something else changes.
      }
      if (depth < 16) for (const part of Object.values(a.parts ?? {})) watch(part, depth + 1);
    };
    watch(app, 0);
    this.unsubscribe = () => {
      for (const stop of stops) stop();
    };
    this.resolveNow();
  }

  // Reading

  current(): ResolvedView {
    return this.tree;
  }

  subscribe(listener: (view: ResolvedView) => void): () => void {
    if (typeof listener !== 'function' || this.disposed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Resolves once the app is idle, every write the presenter made is done and the tree is current. */
  async settled(): Promise<void> {
    for (let i = 0; i < 64 && !this.disposed; i++) {
      await this.app.settled();
      await this.chain;
      if (this.writing.size > 0) {
        await Promise.allSettled([...this.writing]);
        continue;
      }
      if (this.dirty) {
        this.resolveNow();
        continue;
      }
      return;
    }
  }

  // Requests

  event(key: string, name: string, payload?: unknown): Promise<SessionResult> {
    return this.serialize(async () => {
      const rec = this.find(key);
      if ('error' in rec) return rec.error;
      if (typeof name !== 'string' || name.length > MAX_NAME || !rec.events.has(name)) return refuse(`${rec.control ?? 'this node'} has no such event`);
      return this.runEvent(rec, name, payload);
    });
  }

  input(key: string, prop: string, value: unknown): Promise<SessionResult> {
    return this.serialize(async () => {
      const rec = this.find(key);
      if ('error' in rec) return rec.error;
      if (typeof prop !== 'string' || prop.length > MAX_NAME || !Object.hasOwn(rec.writable, prop)) return refuse('that prop cannot be written');
      const field = own(own(rec.match?.contract.interface, 'props'), prop);
      if (!isObject(field) || rec.typeCtx === undefined) return refuse('that prop cannot be written');
      const problem = typeProblem(rec.typeCtx, field['type'] as never, value);
      if (problem !== undefined) return refuse(`the value does not fit ${prop}: ${problem}`, 'action.invalidInput');
      const v = toJson(value);
      const node = this.eventNode(rec);
      let message: unknown;
      try {
        message = rec.model?.check?.(node, prop, v, this.services);
      } catch {
        message = 'the value could not be checked';
      }
      if (message !== undefined) return refuse(typeof message === 'string' ? message.slice(0, 512) : 'the value is not acceptable', 'action.invalidInput');
      const mapping = own(rec.model?.inputs, prop);
      const mapped = typeof mapping === 'function' ? (mapping as (value: Json, node: EventNode) => { event: string; payload: Record<string, Json> } | undefined)(v, node) : undefined;
      if (mapped !== undefined && rec.events.has(mapped.event)) return this.runEvent(rec, mapped.event, mapped.payload);
      const r = await this.writeProp(rec, prop, v);
      this.resolveNow();
      return r;
    });
  }

  back(): Promise<SessionResult> {
    return this.serialize(async () => {
      if (this.stack.length <= 1) return refuse('there is no view to go back to');
      this.stack.pop();
      this.notes = [];
      this.resolveNow();
      return { ok: true };
    });
  }

  setMode(mode: string | null): Promise<SessionResult> {
    return this.serialize(async () => {
      if (mode !== null && (typeof mode !== 'string' || mode.length > 64 || !MODE.test(mode))) return refuse('a mode is a name such as dark, or null', 'action.invalidInput');
      this.mode = mode;
      this.design = new DesignContext(this.app.linked, this.options.registry, mode);
      this.resolveNow();
      return { ok: true };
    });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.unsubscribe();
    } catch {
      // Nothing more to stop.
    }
    this.listeners.clear();
    this.stores.clear();
    this.records.clear();
  }

  // Internals

  private serialize(fn: () => Promise<SessionResult>): Promise<SessionResult> {
    if (this.disposed) return Promise.resolve(refuse('the session is closed', 'action.failed'));
    if (this.pending >= this.limits.maxPending) return Promise.resolve(refuse('too many requests are waiting'));
    this.pending++;
    const p = this.chain
      .then(() => (this.disposed ? refuse('the session is closed', 'action.failed') : fn()))
      .catch((e: unknown): SessionResult => ({ ok: false, error: errorOf(e) }))
      .finally(() => {
        this.pending--;
      });
    this.chain = p;
    return p;
  }

  private find(key: unknown): NodeRecord | { error: SessionResult } {
    if (typeof key !== 'string' || key.length > MAX_KEY) return { error: refuse('a node is named by its key') };
    if (this.dirty) this.resolveNow();
    const rec = this.records.get(key);
    if (rec === undefined) return { error: refuse('there is no node with that key in the current view') };
    if (rec.hidden) return { error: refuse('the node is hidden') };
    if (rec.disabled) return { error: refuse('the node is disabled') };
    return rec;
  }

  private eventNode(rec: NodeRecord): EventNode {
    return { key: rec.key, control: rec.control ?? '', contract: rec.match!.contract, props: rec.props, writable: rec.writable, memory: rec.memory, data: rec.data, display: rec.display };
  }

  private acceptFiles(files: Json[]): boolean {
    const f = this.options.acceptFiles;
    if (typeof f !== 'function') return false;
    try {
      return f(files as unknown as FileRefLike[]) === true;
    } catch {
      return false;
    }
  }

  private async runEvent(rec: NodeRecord, name: string, payload: unknown): Promise<SessionResult> {
    if (rec.match === undefined || rec.typeCtx === undefined) return refuse('this node has no events');
    const declared = own(own(rec.match.contract.interface, 'events'), name);
    const spec = own(rec.model?.events, name) as NonNullable<ControlModel['events']>[string] | undefined;
    const contractFields = (isObject(own(declared, 'payload')) ? own(declared, 'payload') : {}) as Record<string, never>;
    const request = (isObject(spec) && isObject(spec.request) ? spec.request : contractFields) as Record<string, never>;
    const supplied = new Set(Object.keys(contractFields).filter((k) => !Object.hasOwn(request, k)));
    const checked = checkFields(rec.typeCtx, request, payload, supplied);
    if (!checked.ok) return refuse(checked.message, 'action.invalidInput');
    const navigations: { view: string; input: Json }[] = [];
    // The control writes its local values before the handler runs, so a change the handler accepts shows at once.
    // When the event is refused or fails, those writes are undone, so the view goes back to what the app's state says.
    const journal: Journal = new Map();
    let outcome: EventOutcome = { ok: true, payload: checked.value };
    if (isObject(spec) && typeof spec.run === 'function') {
      try {
        outcome = await spec.run(this.eventContext(rec, navigations, journal), checked.value);
      } catch (e) {
        outcome = { ok: false, error: { code: 'action.failed', message: `the control could not handle the event: ${messageOf(e).slice(0, 256)}` } };
      }
    }
    if (!isObject(outcome) || outcome.ok !== true) {
      this.undo(journal);
      this.resolveNow();
      return { ok: false, error: errorOf(isObject(outcome) ? outcome.error : undefined) };
    }
    let event: Json = toJson(outcome.payload);
    if (isObject(declared)) {
      const final = checkFields(rec.typeCtx, contractFields, event);
      if (!final.ok) {
        this.undo(journal);
        this.resolveNow();
        return refuse(`the control produced a payload that does not fit its event: ${final.message}`, 'action.failed');
      }
      event = final.value;
    }
    const handler = rec.handlers.get(name);
    if (handler !== undefined && outcome.handler !== false) {
      const requested: { target: string; input: unknown }[] = [];
      let r: Awaited<ReturnType<App['dispatch']>>;
      try {
        r = await rec.app.dispatch(handler, {
          principal: this.principal,
          surface: 'visual',
          locals: rec.locals,
          view: rec.view,
          event,
          navigate: (target, input) => {
            requested.push({ target, input });
          },
          ...(typeof this.options.confirm === 'function' ? { confirm: this.options.confirm } : {}),
        });
      } catch (e) {
        r = { ok: false, error: { code: 'action.failed', message: messageOf(e) }, record: '' };
      }
      if (!r.ok) {
        this.undo(journal);
        this.resolveNow();
        return { ok: false, error: errorOf(r.error) };
      }
      if (requested.length > 0 && rec.part.length > 0) {
        this.note('view.navigate', `a handler of the part ${rec.part.join('.')} asked to navigate; an embedded view cannot change the app's view`);
      } else {
        for (const n of requested) this.navigate(n.target, n.input);
      }
    }
    for (const n of navigations) this.navigate(n.view, n.input);
    this.resolveNow();
    return { ok: true };
  }

  private eventContext(rec: NodeRecord, navigations: { view: string; input: Json }[], journal: Journal): EventContext {
    return {
      node: this.eventNode(rec),
      services: this.services,
      write: (prop, value) => this.writeProp(rec, prop, value, journal),
      navigate: (view, input) => {
        if (typeof view === 'string') navigations.push({ view, input: toJson(input) });
      },
    };
  }

  private async writeProp(rec: NodeRecord, prop: string, value: Json, journal?: Journal): Promise<SessionResult> {
    const mode = Object.hasOwn(rec.writable, prop) ? rec.writable[prop] : undefined;
    if (mode === 'bound') {
      const pointer = rec.binds[prop];
      if (pointer === undefined) return refuse('that prop cannot be written');
      let r: Awaited<ReturnType<App['write']>>;
      try {
        r = await rec.app.write(pointer, value, { principal: this.principal, surface: 'visual' });
      } catch (e) {
        return { ok: false, error: { code: 'action.failed', message: messageOf(e) } };
      }
      this.dirty = true;
      return r.ok ? { ok: true } : { ok: false, error: errorOf(r.error) };
    }
    if (mode === 'local') {
      if (this.disposed) return refuse('the session is closed', 'action.failed');
      let m = this.stores.local.get(rec.key);
      if (m === undefined) {
        m = new Map();
        this.stores.local.set(rec.key, m);
      }
      if (journal !== undefined) {
        let before = journal.get(rec.key);
        if (before === undefined) {
          before = new Map();
          journal.set(rec.key, before);
        }
        if (!before.has(prop)) before.set(prop, m.get(prop));
      }
      m.set(prop, { seed: rec.seeds[prop] ?? 'null', value: toJson(value) });
      this.dirty = true;
      return { ok: true };
    }
    return refuse('that prop cannot be written');
  }

  /**
   * Puts back the local values an event wrote. Only local view state is
   * undone: a bound prop was written through the app, so its value already is
   * the app's state. Nothing is written to the app, so undoing cannot start
   * another round of writes.
   */
  private undo(journal: Journal): void {
    if (journal.size === 0 || this.disposed) return;
    for (const [key, props] of journal) {
      let m = this.stores.local.get(key);
      for (const [prop, before] of props) {
        if (before === undefined) {
          m?.delete(prop);
          continue;
        }
        if (m === undefined) {
          m = new Map();
          this.stores.local.set(key, m);
        }
        m.set(prop, before);
      }
    }
    this.dirty = true;
  }

  private checkInput(view: string, input: unknown): { ok: true; input: Record<string, Json> } | { ok: false; message: string } {
    const v = own(own(own(own(this.app.definition, 'surfaces'), 'visual'), 'views'), view);
    if (typeof view !== 'string' || !isObject(v)) return { ok: false, message: `the app has no view ${String(view).slice(0, 64)}` };
    const fields = isObject(v['input']) ? v['input'] : {};
    const given = input === undefined || input === null ? {} : input;
    if (!isObject(given)) return { ok: false, message: `the input of ${view} must be an object` };
    const extra = new Set(Object.keys(given).filter((k) => !Object.hasOwn(fields, k)));
    if (extra.size > 0) this.note('view.navigate', `${view} takes no input named ${[...extra].join(', ').slice(0, 128)}; it is dropped`);
    const checked = checkFields(this.app.linked, fields as Record<string, never>, given, extra);
    if (!checked.ok) return { ok: false, message: `${view} cannot open: ${checked.message}` };
    return { ok: true, input: { ...inputDefaults(fields), ...checked.value } };
  }

  private navigate(target: string, input: unknown): void {
    if (target === 'back') {
      if (this.stack.length > 1) this.stack.pop();
      this.notes = [];
      return;
    }
    const kept = this.notes;
    this.notes = [];
    const checked = this.checkInput(target, input);
    if (!checked.ok) {
      this.notes = kept;
      this.note('view.navigate', checked.message);
      return;
    }
    this.stack.push({ view: target, input: checked.input });
    if (this.stack.length > this.limits.maxStack) this.stack.splice(0, this.stack.length - this.limits.maxStack);
  }

  private note(code: string, message: string): void {
    this.notes.push({ code, message });
    if (this.notes.length > MAX_NOTES) this.notes.splice(0, this.notes.length - MAX_NOTES);
  }

  private invalidate(): void {
    if (this.disposed) return;
    this.dirty = true;
    if (this.scheduled) return;
    this.scheduled = true;
    const run = (): void => {
      this.scheduled = false;
      if (this.dirty && !this.disposed) this.resolveNow();
    };
    try {
      (this.options.schedule ?? defaultSchedule)(run);
    } catch {
      this.scheduled = false;
    }
  }

  private resolveNow(): void {
    if (this.disposed) return;
    this.dirty = false;
    const top = this.stack[this.stack.length - 1];
    // A view opened again is a new instance: nothing kept for the previous one carries over.
    if (top !== this.shown) {
      this.stores.clear();
      this.shown = top;
    }
    let out: ReturnType<typeof resolveView> | undefined;
    if (top !== undefined) {
      try {
        out = resolveView({
          app: this.app,
          principal: this.principal,
          view: top.view,
          input: top.input,
          design: this.design,
          models: this.models,
          stores: this.stores,
          support: this.support,
          limits: this.limits,
          evaluator: this.evaluator,
        });
      } catch (e) {
        this.note('view.failed', `the view could not be resolved: ${messageOf(e).slice(0, 256)}`);
        out = undefined;
      }
    }
    this.records = out?.records ?? new Map();
    this.stores.prune(new Set(this.records.keys()), out?.used ?? new Map());
    const body = {
      view: top?.view ?? null,
      title: out?.title ?? null,
      canGoBack: this.stack.length > 1,
      root: out?.root ?? null,
      design: this.design.resolved,
      diagnostics: [...this.design.diagnostics, ...this.notes, ...(out?.diagnostics ?? [])].slice(0, 250),
    };
    const text = JSON.stringify(body);
    if (text !== this.text) {
      this.text = text;
      this.revision++;
      this.tree = deepFreeze({ revision: this.revision, ...body });
      for (const l of [...this.listeners]) {
        try {
          l(this.tree);
        } catch {
          // A listener's failure is its own.
        }
      }
    }
    for (const w of out?.writes ?? []) this.writeOutput(w);
  }

  private writeOutput(w: OutputWrite): void {
    const p: Promise<void> = w.app
      .write(w.pointer, w.value, { principal: this.principal, surface: 'visual' })
      .then((r) => {
        if (!r.ok) {
          this.note('view.output', `an output could not be written (${r.error.code}): ${r.error.message.slice(0, 256)}`);
          this.invalidate();
        }
      })
      .catch(() => {})
      .finally(() => {
        this.writing.delete(p);
      });
    this.writing.add(p);
  }
}

/** Opens the visual surface of a running app for one person. The host opens and closes the surface itself. */
export function createSession(app: App, options: SessionOptions): LocalSession {
  return new LocalSession(app, options);
}
