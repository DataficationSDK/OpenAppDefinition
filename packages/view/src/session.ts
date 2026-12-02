/**
 * A visual session for one person: the current surface, a subscription that
 * fires after it changes, and the things a person can do. Every request
 * names a node by key, a section by its key, or a question by its id, and
 * is checked against what the presenter itself recorded; the painter never
 * supplies locals, pointers, steps or state paths. Requests run one at a
 * time, in order, and each returns a plain result.
 */
import { appLanguages, directionOfLanguage } from '@openappdefinition/core';
import type { App, ConfirmPrompt } from '@openappdefinition/runtime';
import { coreModels } from './core-models.ts';
import { DesignContext } from './design.ts';
import { checkFields, typeProblem } from './fields.ts';
import { cutToFit, deepFreeze, isObject, jsonEqual, jsonText, messageOf, own, sharedValues, toJson } from './json.ts';
import type { ControlModel, EventContext, EventNode, EventOutcome, ModelServices } from './model.ts';
import { Evaluator, bindingContext, errorText, inputDefaults, resolveView, shownLanguage } from './resolver.ts';
import type { NodeRecord, OutputWrite } from './resolver.ts';
import { surfaceForm } from './form.ts';
import type { SurfaceForm } from './types.ts';
import { resolveNavigation } from './navigation.ts';
import type { NavigationResult, SectionTarget } from './navigation.ts';
import { NavigationStack } from './stack.ts';
import type { StackEntry } from './stack.ts';
import { SupportDecider } from './support.ts';
import { doneOf } from './text.ts';
import type { DoneMessage, FileRefLike, HostDiagnostic, Json, NodeError, Question, ResolvedSurface, SessionLimits, SessionOptions, SessionResult, ShownView, ViewDiagnostic, ViewEndReason, ViewError, ViewSession } from './types.ts';

export const DEFAULT_LIMITS: Required<SessionLimits> = { maxNodes: 10000, maxInstances: 2000, maxPending: 256, maxStack: 64, maxDepth: 128, maxWork: 50000 };

/** Most views a painter may show at once. */
export const MAX_SHOWN = 3;
/** Most confirmations waiting for an answer at once; a further one is declined. */
export const MAX_QUESTIONS = 4;
/** Longest action input carried with a question, as JSON text with its cut marks. Long texts are cut to fit; an input that does not fit even so is declined. */
const MAX_QUESTION_INPUT = 16384;
const MAX_QUESTION_TEXT = 2048;

const MODE = /^[a-z][a-zA-Z0-9]*$/;
const MAX_KEY = 16384;
const MAX_NAME = 128;
/** Longest section key: a view's name, or the place of a section and an element's key text. */
const MAX_SECTION_KEY = 512;
const MAX_NOTES = 10;
/** How many things one node may hold at once (keys held down on a canvas), and how many nodes may hold something. */
export const MAX_HELD_PER_NODE = 32;
export const MAX_HOLDING_NODES = 16;

/** The refusals the session makes in its own words, never the app's, told apart by `LocalSession.refusedHere`. */
const OWN_REFUSALS = new WeakSet<ViewError>();

function refuse(message: string, code = 'action.forbidden'): SessionResult {
  const error = { code, message };
  OWN_REFUSALS.add(error);
  return { ok: false, error };
}

const ENDED: SessionResult = refuse('the session has ended', 'action.failed');
const CLOSED: SessionResult = refuse('the session is closed', 'action.failed');
const WAITING: SessionResult = refuse('a question is waiting for an answer');

function errorOf(e: unknown): ViewError {
  if (isObject(e) && typeof e['code'] === 'string' && typeof e['message'] === 'string') return { code: e['code'].slice(0, 128), message: e['message'].slice(0, 2048) };
  return { code: 'action.failed', message: 'the request failed' };
}

/**
 * A failure the runtime returned, as shown at a node: whose words it is
 * comes from the runtime (`by`), and is the host's when the runtime does
 * not say.
 */
function nodeError(e: unknown): NodeError {
  const { code, message } = errorOf(e);
  return { code, message, by: isObject(e) && e['by'] === 'app' ? 'app' : 'host' };
}

/** A diagnostic as a painter receives it: without the host's detail. */
function publicDiagnostic(d: HostDiagnostic): ViewDiagnostic {
  const out: ViewDiagnostic = { code: d.code, message: d.message };
  if (d.key !== undefined) out.key = d.key;
  if (d.pointer !== undefined) out.pointer = d.pointer;
  if (d.part !== undefined) out.part = d.part;
  return out;
}

/** Every reason the runtime gives for the end of a session. */
export const END_REASONS: readonly ViewEndReason[] = ['disposed', 'access', 'dismissed', 'updated', 'stopped'];

/** Every kind of question a surface carries. */
export const QUESTION_KINDS: readonly Question['kind'][] = ['event', 'agent', 'person'];

/** The reason the runtime gave for the end of a session, or undefined when it gave none that is known. */
function endReason(end: unknown): ViewEndReason | undefined {
  const reason = isObject(end) ? end['reason'] : undefined;
  return END_REASONS.find((r) => r === reason);
}

/**
 * The surface's `language` and `direction`, from the session's app; for an
 * app with `localization` also `locale`, and `languages` when it carries
 * more than one.
 */
function languageOf(app: App): { language: string | null; direction: 'ltr' | 'rtl'; locale?: string; languages?: string[] } {
  const l = shownLanguage(app);
  if (l.language === null) return { language: null, direction: l.direction };
  const tags = appLanguages(app.definition);
  return { language: l.language, direction: l.direction, locale: l.locale, ...(tags.length > 1 ? { languages: tags } : {}) };
}

function positiveInt(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : fallback;
}

const defaultSchedule = (run: () => void): void => {
  setTimeout(run, 0);
};

/** Local values an event wrote, with what each held before, so a refused event can be undone. */
type Journal = Map<string, Map<string, { seed: string; value: Json } | undefined>>;

interface Pending {
  question: Question;
  /** Gives the answer to the runtime and stops listening for the runtime to stop waiting. */
  resolve: (yes: boolean) => void;
}

export class LocalSession implements ViewSession {
  private readonly app: App;
  private readonly options: SessionOptions;
  private readonly limits: Required<SessionLimits>;
  private readonly models = new Map<string, ControlModel>();
  private readonly evaluator = new Evaluator();
  private readonly support: SupportDecider;
  private readonly listeners = new Set<(surface: ResolvedSurface) => void>();
  private readonly writing = new Set<Promise<void>>();
  private readonly stops: (() => void)[] = [];
  private readonly services: ModelServices;
  private readonly stack: NavigationStack;
  /** How the app is drawn, decided once from the definition. */
  private readonly form: SurfaceForm;
  /** Handler failures shown at nodes, until the node's next event or a change of view. */
  private readonly errors = new Map<string, NodeError>();
  private readonly questions = new Map<string, Pending>();
  private design: DesignContext;
  private mode: string | null;
  private shown: number;
  private records = new Map<string, NodeRecord>();
  /**
   * What nodes hold, by node key: the event that lets each go, its release payload by the model's id, and the node's
   * record as last resolved while it took events, which a release runs against once the node takes none.
   */
  private readonly holding = new Map<string, { rec: NodeRecord; event: string; held: Map<string, Json> }>();
  private tree: ResolvedSurface;
  private text = '';
  private revision = 0;
  private dirty = true;
  private scheduled = false;
  private disposed = false;
  private ended = false;
  private chain: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private asked = 0;
  private notes: HostDiagnostic[] = [];
  /** The current surface's diagnostics with the runtime's own messages, for the host only. */
  private hostDiags: HostDiagnostic[] = [];

  constructor(app: App, options: SessionOptions = {}) {
    this.app = app;
    this.options = isObject(options) ? options : {};
    const l = this.options.limits ?? {};
    this.limits = {
      maxNodes: positiveInt(l.maxNodes, DEFAULT_LIMITS.maxNodes),
      maxInstances: positiveInt(l.maxInstances, DEFAULT_LIMITS.maxInstances),
      maxPending: positiveInt(l.maxPending, DEFAULT_LIMITS.maxPending),
      maxStack: positiveInt(l.maxStack, DEFAULT_LIMITS.maxStack),
      maxDepth: positiveInt(l.maxDepth, DEFAULT_LIMITS.maxDepth),
      maxWork: positiveInt(l.maxWork, DEFAULT_LIMITS.maxWork),
    };
    for (const [name, model] of Object.entries(coreModels())) this.models.set(name, model);
    for (const [name, model] of Object.entries(this.options.models ?? {})) if (isObject(model)) this.models.set(name, model as ControlModel);
    this.support = new SupportDecider(this.options.controls);
    this.mode = typeof this.options.mode === 'string' && MODE.test(this.options.mode) ? this.options.mode : null;
    this.shown = Math.min(MAX_SHOWN, positiveInt(this.options.shown, 1));
    this.design = new DesignContext(app.linked, this.options.registry, this.mode);
    this.services = { acceptFiles: (files) => this.acceptFiles(files) };
    this.stack = new NavigationStack(app, this.limits.maxStack);
    this.form = surfaceForm(app.definition);
    this.tree = deepFreeze(this.body(0, []));
    const visual = own(own(app.definition, 'surfaces'), 'visual');
    const start = this.options.start ?? (isObject(visual) && typeof visual['start'] === 'string' ? { view: visual['start'] } : undefined);
    if (start !== undefined) {
      const checked = this.checkInput(start.view, start.input ?? {});
      if (checked.ok) this.stack.go(start.view, checked.input);
      else this.note('view.navigate', checked.message, checked.detail);
    } else {
      this.note('view.missing', 'the app has no visual surface');
    }
    // The runtime tells each part's listeners about that part's changes only, and embedded part views read them.
    const watch = (a: App, depth: number): void => {
      try {
        this.stops.push(a.subscribe(() => this.invalidate()));
      } catch {
        // An app that cannot be subscribed to is still shown when something else changes.
      }
      if (depth < 16) for (const part of Object.values(a.parts ?? {})) watch(part, depth + 1);
    };
    watch(app, 0);
    // Confirmations of work done for this person elsewhere (by an agent of theirs, or by them in another session that
    // could not ask there) are carried in the surface, unless the host asks in its own way.
    if (typeof this.options.confirm !== 'function') {
      try {
        this.stops.push(app.onConfirm((prompt, signal) => this.askElsewhere(prompt, signal)));
      } catch {
        // A session that holds as many listeners as it may is asked through the host instead.
      }
    }
    // The runtime says when the session ends, and why; registered on a session that has ended, it says so at once.
    try {
      this.stops.push(app.onEnd((end) => this.end(endReason(end))));
    } catch {
      // A session that holds as many listeners as it may still notices its end at its next request or resolve.
    }
    this.resolveNow();
  }

  // Reading

  /**
   * Whether a result this session gave is a refusal in its own words (a
   * value an input does not take, a request it cannot serve now) and not
   * the app's: an app may refuse in the same code and words.
   */
  refusedHere(result: SessionResult): boolean {
    return !result.ok && OWN_REFUSALS.has(result.error);
  }

  current(): ResolvedSurface {
    return this.tree;
  }

  subscribe(listener: (surface: ResolvedSurface) => void): () => void {
    if (typeof listener !== 'function' || this.disposed || this.ended) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Resolves once the app is idle, every write the presenter made is done and the surface is current. */
  /**
   * The current surface's diagnostics as the host sees them: each with `detail`, the runtime's or a
   * control model's own message, where there is one. It may name values of the app's state, so it is
   * for the host's logs only; the protocol never sends it and a painter never sees it.
   */
  hostDiagnostics(): HostDiagnostic[] {
    return this.hostDiags.map((d) => ({ ...d }));
  }

  async settled(): Promise<void> {
    for (let i = 0; i < 64 && !this.disposed && !this.ended; i++) {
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
    return this.serialize(true, async () => {
      const rec = this.find(key);
      if ('error' in rec) return rec.error;
      if (typeof name !== 'string' || name.length > MAX_NAME || !rec.events.has(name)) return refuse(`${rec.control ?? 'this node'} has no such event`);
      return this.runEvent(rec, name, payload);
    });
  }

  input(key: string, prop: string, value: unknown): Promise<SessionResult> {
    return this.serialize(true, async () => {
      const rec = this.find(key);
      if ('error' in rec) return rec.error;
      if (typeof prop !== 'string' || prop.length > MAX_NAME || !Object.hasOwn(rec.writable, prop)) return refuse('that prop cannot be written');
      // A prop only the control's own events change (a table's selection) is changed by raising that event.
      if (Array.isArray(rec.model?.eventOnly) && rec.model.eventOnly.includes(prop)) return refuse('that prop changes only through the control\'s events');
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
      // The node's next write clears the failure shown at it, as its next event does.
      if (this.errors.delete(rec.key)) this.dirty = true;
      const mapping = own(rec.model?.inputs, prop);
      const mapped = typeof mapping === 'function' ? (mapping as (value: Json, node: EventNode) => { event: string; payload: Record<string, Json> } | undefined)(v, node) : undefined;
      if (mapped !== undefined && rec.events.has(mapped.event)) return this.runEvent(rec, mapped.event, mapped.payload);
      const r = await this.writeProp(rec, prop, v);
      this.resolveNow();
      return r;
    });
  }

  back(): Promise<SessionResult> {
    return this.serialize(true, async () => {
      if (!this.stack.back()) return refuse('there is no view to go back to');
      this.viewChanged();
      this.resolveNow();
      return { ok: true };
    });
  }

  chooseSection(key: string): Promise<SessionResult> {
    return this.serialize(true, async () => {
      if (typeof key !== 'string' || key.length > MAX_SECTION_KEY) return refuse('a section is named by its key');
      // `when` decides what is offered: only a section offered now can be chosen, with the input it opens with now.
      const target = this.navigation()?.targets.get(key);
      if (target === undefined) {
        // A key no longer offered changes nothing; the painter is sent the navigation as it is now.
        this.resolveNow();
        return refuse('that section is not offered now');
      }
      this.stack.choose(target.view, target.input);
      this.viewChanged();
      this.resolveNow();
      return { ok: true };
    });
  }

  /**
   * For a host that opens a view for the person (a notification they
   * opened): goes to `view` with `input` as a `navigate` step of a handler
   * would. A view the navigation offers as a section, with the input that
   * section opens with, is that section chosen; any other view is shown on
   * top of what is open. Refused when the app has no such view or the input
   * does not fit it.
   */
  navigate(view: string, input?: unknown): Promise<SessionResult> {
    return this.serialize(true, async () => {
      if (typeof view !== 'string' || view.length > MAX_NAME) return refuse('a view is named by its name');
      const kept = this.notes;
      this.notes = [];
      const checked = this.checkInput(view, input ?? {});
      if (!checked.ok) {
        this.notes = kept;
        return refuse(checked.message, 'action.invalidInput');
      }
      if (this.offersSection(view, checked.input, this.offeredSections())) this.stack.choose(view, checked.input);
      else this.stack.go(view, checked.input);
      // The notes about the new view's input are kept; those about the view before go.
      this.viewChanged(this.notes);
      this.resolveNow();
      return { ok: true };
    });
  }

  /**
   * Answers a pending question. It does not wait behind other requests: the
   * event that asked is itself waiting for this answer.
   */
  async answer(question: string, yes: boolean): Promise<SessionResult> {
    const closed = this.over();
    if (closed !== undefined) return closed;
    if (typeof question !== 'string' || question.length > MAX_NAME) return refuse('a question is named by its id');
    if (typeof yes !== 'boolean') return refuse('an answer is yes or no', 'action.invalidInput');
    const p = this.questions.get(question);
    if (p === undefined) return refuse('no such question is waiting for an answer');
    this.questions.delete(question);
    p.resolve(yes);
    this.dirty = true;
    this.resolveNow();
    return { ok: true };
  }

  /** Takes effect at once, also while a request waits for an answer: it changes only how the surface is presented. */
  async setShown(count: number): Promise<SessionResult> {
    const closed = this.over();
    if (closed !== undefined) return closed;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_SHOWN) return refuse(`a painter shows from 1 to ${MAX_SHOWN} views`, 'action.invalidInput');
    this.shown = count;
    this.resolveNow();
    return { ok: true };
  }

  /** Takes effect at once, also while a request waits for an answer: it changes only how the surface is presented. */
  async setMode(mode: string | null): Promise<SessionResult> {
    const closed = this.over();
    if (closed !== undefined) return closed;
    if (mode !== null && (typeof mode !== 'string' || mode.length > 64 || !MODE.test(mode))) return refuse('a mode is a name such as dark, or null', 'action.invalidInput');
    this.mode = mode;
    this.design = new DesignContext(this.app.linked, this.options.registry, mode);
    this.resolveNow();
    return { ok: true };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.release();
    this.listeners.clear();
    this.records.clear();
    this.holding.clear();
    this.stack.clear();
  }

  // Internals

  /** The refusal of a request made once the session is over, or undefined while it goes on. */
  private over(): SessionResult | undefined {
    if (this.disposed) return CLOSED;
    if (this.ended || this.runtimeEnded()) {
      this.end();
      return ENDED;
    }
    return undefined;
  }

  /** Stops listening to the app and declines every question still waiting. */
  private release(): void {
    for (const stop of this.stops.splice(0)) {
      try {
        stop();
      } catch {
        // Nothing more to stop.
      }
    }
    for (const p of this.questions.values()) p.resolve(false);
    this.questions.clear();
  }

  /**
   * Whether the runtime's session has ended. Reading it notices access that
   * ran out, which the runtime then reports to the end listener.
   */
  private runtimeEnded(): boolean {
    try {
      return this.app.ended !== false;
    } catch {
      return true;
    }
  }

  /**
   * The runtime ended the session: the presenter session ends too, publishes
   * one last surface that says why, tells its listeners once, and refuses
   * everything after. Without a reason (the end listener could not be
   * registered), the runtime is asked for it, which it tells at once.
   */
  private end(reason?: ViewEndReason): void {
    if (this.ended || this.disposed) return;
    let why = reason;
    if (why === undefined) {
      try {
        this.app.onEnd((end) => {
          why = endReason(end);
        });
      } catch {
        // No reason to be had: the app is taken to have stopped.
      }
    }
    this.ended = true;
    this.release();
    this.records.clear();
    this.holding.clear();
    this.stack.clear();
    this.errors.clear();
    this.notes = [{ code: 'view.ended', message: 'the session has ended' }];
    this.revision++;
    this.tree = deepFreeze({ ...this.body(this.revision, []), ended: true, end: { reason: why ?? 'stopped' } });
    const listeners = [...this.listeners];
    this.listeners.clear();
    for (const l of listeners) {
      try {
        l(this.tree);
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /**
   * Runs a request after the ones before it. A request that would act on
   * the view (`acts`) is refused while a question of this session's own
   * event waits for an answer, so nothing changes behind it.
   */
  private serialize(acts: boolean, fn: () => Promise<SessionResult>): Promise<SessionResult> {
    if (this.disposed) return Promise.resolve(CLOSED);
    if (this.ended) return Promise.resolve(ENDED);
    if (this.pending >= this.limits.maxPending) return Promise.resolve(refuse('too many requests are waiting'));
    if (acts && this.waitingOnEvent()) return Promise.resolve(WAITING);
    this.pending++;
    const p = this.chain
      .then(async (): Promise<SessionResult> => {
        if (this.disposed) return CLOSED;
        if (this.ended || this.runtimeEnded()) {
          this.end();
          return ENDED;
        }
        if (acts && this.waitingOnEvent()) return WAITING;
        return fn();
      })
      .catch((e: unknown): SessionResult => ({ ok: false, error: errorOf(e) }))
      .finally(() => {
        this.pending--;
      });
    this.chain = p;
    return p;
  }

  private waitingOnEvent(): boolean {
    for (const p of this.questions.values()) if (p.question.kind === 'event') return true;
    return false;
  }

  private find(key: unknown): NodeRecord | { error: SessionResult } {
    if (typeof key !== 'string' || key.length > MAX_KEY) return { error: refuse('a node is named by its key') };
    if (this.dirty) this.resolveNow();
    const rec = this.records.get(key);
    if (rec === undefined) return { error: refuse('there is no node with that key in the current view') };
    if (rec.hidden) return { error: refuse('the node is hidden') };
    if (rec.disabled) return { error: refuse('the node is disabled') };
    if (rec.inert) return { error: refuse('a dialog is open; the rest of the view is unavailable') };
    return rec;
  }

  private eventNode(rec: NodeRecord): EventNode {
    return { key: rec.key, control: rec.control ?? '', contract: rec.match!.contract, props: rec.props, writable: rec.writable, given: rec.given, memory: rec.memory, data: rec.data, display: rec.display };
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

  /**
   * A confirmation of work done for this person elsewhere. Who asks is told
   * by the kind of the principal the runtime names, never by its name or id:
   * an agent of the person (`agent`), or the person themselves in another
   * session that had no way to ask there (`person`). Any other principal is
   * declined unasked.
   */
  private askElsewhere(prompt: ConfirmPrompt, signal: unknown): Promise<boolean> {
    const who = isObject(prompt) && isObject(prompt.principal) ? prompt.principal.kind : undefined;
    if (who !== 'agent' && who !== 'person') return Promise.resolve(false);
    return this.ask(who, prompt, null, signal);
  }

  /**
   * Puts a confirmation the runtime asked for into the surface and waits
   * for the person's answer. Beyond `MAX_QUESTIONS` waiting at once, and
   * once the session is over, the answer is no. `signal` fires when the
   * runtime stops waiting for the answer: the question then leaves the
   * surface at once. A question asked without one is declined unasked, since
   * nothing would say when to withdraw it.
   */
  private ask(kind: Question['kind'], prompt: ConfirmPrompt, key: string | null, signal: unknown): Promise<boolean> {
    if (!(signal instanceof AbortSignal) || signal.aborted) return Promise.resolve(false);
    if (this.disposed || this.ended || this.questions.size >= MAX_QUESTIONS || !isObject(prompt)) return Promise.resolve(false);
    // Questions about work done elsewhere take at most all slots but one, so a question about an event of this session always has a place.
    if (kind !== 'event' && [...this.questions.values()].filter((p) => p.question.kind !== 'event').length >= MAX_QUESTIONS - 1) return Promise.resolve(false);
    // The person sees the input of what they confirm. An input that cannot be carried, even with long texts cut, is declined unasked.
    const carried = cutToFit(prompt.input, MAX_QUESTION_INPUT);
    if (carried === undefined) return Promise.resolve(false);
    this.asked++;
    const id = `q${this.asked}`;
    const message = isObject(prompt.message) && typeof prompt.message.text === 'string' ? { text: prompt.message.text.slice(0, MAX_QUESTION_TEXT), by: prompt.message.by === 'app' ? ('app' as const) : ('host' as const) } : null;
    const who = isObject(prompt.principal) ? prompt.principal : undefined;
    const question: Question = {
      id,
      kind,
      key,
      action: String(prompt.action ?? '').slice(0, MAX_NAME),
      part: Array.isArray(prompt.part) ? prompt.part.map((p) => String(p).slice(0, MAX_NAME)) : [],
      description: String(prompt.description ?? '').slice(0, MAX_QUESTION_TEXT),
      ...(typeof prompt.language === 'string' ? { descriptionDirection: directionOfLanguage(prompt.language) } : {}),
      message,
      input: carried.value,
      cut: carried.cut,
      agent: kind === 'agent' && who !== undefined ? { id: String(who.id).slice(0, MAX_NAME), name: typeof who.name === 'string' ? who.name.slice(0, MAX_NAME) : null } : null,
    };
    return new Promise<boolean>((done) => {
      const withdraw = (): void => this.withdraw(id);
      signal.addEventListener('abort', withdraw, { once: true });
      const resolve = (yes: boolean): void => {
        signal.removeEventListener('abort', withdraw);
        done(yes);
      };
      this.questions.set(id, { question, resolve });
      this.dirty = true;
      this.resolveNow();
    });
  }

  /**
   * The runtime stopped waiting for a question (its time ran out, the work
   * ended, a session ended, the app stopped): it leaves the surface at once,
   * its slot is free, and an answer that comes later is refused. The surface
   * is resolved again just after, outside the runtime's own call.
   */
  private withdraw(id: string): void {
    const p = this.questions.get(id);
    if (p === undefined) return;
    this.questions.delete(id);
    p.resolve(false);
    this.dirty = true;
    queueMicrotask(() => {
      if (this.dirty) this.resolveNow();
    });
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
    // The node's next event clears the failure shown at it.
    if (this.errors.delete(rec.key)) this.dirty = true;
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
    const handler = outcome.handler === false ? undefined : rec.handlers.get(name);
    let holds: ReturnType<NonNullable<ControlModel['holds']>>;
    try {
      holds = handler === undefined ? undefined : rec.model?.holds?.(name, event);
    } catch {
      holds = undefined;
    }
    if (isObject(holds) && 'letsGo' in holds && typeof holds.letsGo === 'string') {
      // A release of what the node does not hold (never pressed here, or released already when the node stopped
      // taking events) is not heard again: every release the app hears follows a press it heard.
      const h = this.holding.get(rec.key);
      if (h === undefined || h.event !== name || !h.held.delete(holds.letsGo)) {
        this.resolveNow();
        return { ok: true };
      }
      if (h.held.size === 0) this.holding.delete(rec.key);
    }
    const steps: { target: string; input: unknown }[] = [];
    let done: DoneMessage | undefined;
    if (handler !== undefined) {
      const hostConfirm = this.options.confirm;
      const confirm = typeof hostConfirm === 'function' ? hostConfirm : (prompt: ConfirmPrompt, signal: AbortSignal): Promise<boolean> => this.ask('event', prompt, rec.key, signal);
      let r: Awaited<ReturnType<App['dispatch']>>;
      try {
        r = await rec.app.dispatch(handler, { ...bindingContext(rec.holder, rec.locals), event, confirm });
      } catch (e) {
        r = { ok: false, error: { code: 'action.failed', message: messageOf(e), by: 'host' }, record: '' };
      }
      if (!r.ok) {
        // The failure is shown at the node that raised the event, until its next event or a change of view.
        this.errors.set(rec.key, nodeError(r.error));
        this.undo(journal);
        this.resolveNow();
        return { ok: false, error: errorOf(r.error) };
      }
      if (r.viewState !== undefined) rec.holder.state = r.viewState;
      this.dirty = true;
      done = doneOf(r);
      if (isObject(holds) && 'holds' in holds && typeof holds.holds === 'string') this.hold(rec, name, holds.holds, toJson(holds.release));
      const requested = Array.isArray(r.navigations) ? r.navigations : [];
      // The runtime lists the navigate steps of an embedded part view's handler, which it ignored, apart.
      const ignored = Array.isArray(r.ignoredNavigations) ? r.ignoredNavigations : [];
      if (rec.part.length > 0) {
        if (requested.length > 0 || ignored.length > 0) this.note('view.navigate', `a handler of the part ${rec.part.join('.')} asked to navigate; an embedded view cannot change the app's view`);
      } else {
        steps.push(...requested);
      }
    }
    if (steps.length > 0 || navigations.length > 0) {
      // Navigating from a view below the top first closes the views above it. A handler that does not
      // navigate, and a control's own behaviour (a table's sort, a tab), close nothing.
      if (this.stack.closeAbove(rec.entry)) this.viewChanged();
      if (steps.length > 0) this.applyNavigations(steps);
      if (navigations.length > 0) this.applyNavigations(navigations.map((n) => ({ target: n.view, input: n.input })));
    }
    this.resolveNow();
    // What the app says it did goes to the painter with the result, which outlives a navigation.
    return done === undefined ? { ok: true } : { ok: true, done };
  }

  private eventContext(rec: NodeRecord, navigations: { view: string; input: Json }[], journal: Journal): EventContext {
    return {
      node: this.eventNode(rec),
      services: this.services,
      write: (prop, value) => this.writeProp(rec, prop, value, journal),
      navigate: (view, input) => {
        if (typeof view === 'string') navigations.push({ view, input: toJson(input) });
      },
      peer: (key) => {
        const other = typeof key === 'string' && key.length <= MAX_KEY ? this.records.get(key) : undefined;
        if (other === undefined || other.match === undefined || other.hidden || other.disabled || other.inert) return undefined;
        return this.eventNode(other);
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
        r = await rec.app.write(pointer, value, bindingContext(rec.holder, rec.locals));
      } catch (e) {
        r = { ok: false, error: { code: 'action.failed', message: messageOf(e), by: 'host' } } as Awaited<ReturnType<App['write']>>;
      }
      this.dirty = true;
      if (!r.ok) {
        // A write the runtime refused is shown at the node until its next event or write.
        this.errors.set(rec.key, nodeError(r.error));
        return { ok: false, error: errorOf(r.error) };
      }
      if (r.viewState !== undefined) rec.holder.state = r.viewState;
      return { ok: true };
    }
    if (mode === 'local') {
      if (this.disposed) return CLOSED;
      const stores = rec.entry.stores;
      let m = stores.local.get(rec.key);
      if (m === undefined) {
        m = new Map();
        stores.local.set(rec.key, m);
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
   * Puts back the local values an event wrote. Only values the presenter
   * keeps are undone: a bound prop was written through the app, so its value
   * already is the app's state. Nothing is written to the app, so undoing
   * cannot start another round of writes.
   */
  private undo(journal: Journal): void {
    if (journal.size === 0 || this.disposed) return;
    for (const [key, props] of journal) {
      const rec = this.records.get(key);
      if (rec === undefined) continue;
      const stores = rec.entry.stores;
      let m = stores.local.get(key);
      for (const [prop, before] of props) {
        if (before === undefined) {
          m?.delete(prop);
          continue;
        }
        if (m === undefined) {
          m = new Map();
          stores.local.set(key, m);
        }
        m.set(prop, before);
      }
    }
    this.dirty = true;
  }

  /**
   * Checks a view's input against its field map. A failure's `message` names the view only when it is one
   * of the app's views; `detail`, which may name values, goes to the host only.
   */
  private checkInput(view: string, input: unknown, quiet = false): { ok: true; input: Record<string, Json> } | { ok: false; message: string; detail: string } {
    const v = own(own(own(own(this.app.definition, 'surfaces'), 'visual'), 'views'), view);
    if (typeof view !== 'string' || !isObject(v)) return { ok: false, message: 'the app has no such view', detail: `view: ${String(view).slice(0, 64)}` };
    const fields = isObject(v['input']) ? v['input'] : {};
    const given = input === undefined || input === null ? {} : input;
    if (!isObject(given)) return { ok: false, message: `the input of ${view} must be an object`, detail: `the input of ${view} must be an object` };
    const extra = new Set(Object.keys(given).filter((k) => !Object.hasOwn(fields, k)));
    if (extra.size > 0 && !quiet) this.note('view.navigate', `${view} was given input it does not take; it is dropped`, `fields: ${[...extra].join(', ').slice(0, 128)}`);
    const checked = checkFields(this.app.linked, fields as Record<string, never>, given, extra);
    if (!checked.ok) return { ok: false, message: `${view} cannot open: its input does not fit`, detail: `${view} cannot open: ${checked.message}` };
    return { ok: true, input: { ...inputDefaults(fields), ...checked.value } };
  }

  /**
   * The navigation one handler asked for, in order. A named view that the
   * navigation offers now as a section, with the input that section opens
   * with, is that section chosen: the stack is replaced with it, or returns
   * to it when it is already at the bottom. Any other named view returns to
   * the visit on the stack with that view and equal input, or is pushed;
   * `back` closes the current view; `back` and then a named view replaces
   * the current one, also when it is the only one.
   */
  private applyNavigations(list: readonly { target: string; input: unknown }[]): void {
    const kept = this.notes;
    this.notes = [];
    let backAtBottom = false;
    let changed = false;
    // The offered sections are looked at once, when a named view first needs them; the handler's writes are already in.
    let offered: readonly SectionTarget[] | undefined;
    for (const n of list) {
      if (!isObject(n) || typeof n.target !== 'string') continue;
      if (n.target === 'back') {
        if (this.stack.back()) changed = true;
        else backAtBottom = true;
        continue;
      }
      const checked = this.checkInput(n.target, n.input);
      if (!checked.ok) {
        this.note('view.navigate', checked.message, checked.detail);
        continue;
      }
      offered ??= this.offeredSections();
      if (this.offersSection(n.target, checked.input, offered)) this.stack.choose(n.target, checked.input);
      else if (backAtBottom) this.stack.replaceBottom(n.target, checked.input);
      else this.stack.go(n.target, checked.input);
      backAtBottom = false;
      changed = true;
    }
    if (changed) this.viewChanged(this.notes);
    else this.notes = [...kept, ...this.notes].slice(-MAX_NOTES);
  }

  /** The stack changed: failures shown at nodes and notes about the previous view go. */
  private viewChanged(keep: HostDiagnostic[] = []): void {
    this.errors.clear();
    this.notes = keep;
    this.dirty = true;
  }

  private note(code: string, message: string, detail?: string): void {
    this.notes.push(detail === undefined ? { code, message } : { code, message, detail: detail.slice(0, 2048) });
    if (this.notes.length > MAX_NOTES) this.notes.splice(0, this.notes.length - MAX_NOTES);
  }

  private invalidate(): void {
    if (this.disposed || this.ended) return;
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

  /**
   * The sections the navigation offers now, each with the input its view
   * opens with after that view's defaults: none when the app declares no
   * navigation or it cannot be resolved.
   */
  private offeredSections(): readonly SectionTarget[] {
    try {
      const nav = this.navigation();
      return nav === null ? [] : [...nav.targets.values()];
    } catch {
      return [];
    }
  }

  /** Whether one of `offered` opens `view` with an input equal to `input`. */
  private offersSection(view: string, input: Record<string, Json>, offered: readonly SectionTarget[]): boolean {
    return offered.some((t) => t.view === view && jsonEqual(t.input, input));
  }

  /** The main navigation as it is now, or `null` when the app declares none. */
  private navigation(): NavigationResult | null {
    const bottom = this.stack.bottom();
    return resolveNavigation({
      app: this.app,
      evaluator: this.evaluator,
      bottom: bottom === undefined ? undefined : { view: bottom.view, input: bottom.input },
      open: (view, input) => {
        const checked = this.checkInput(view, input, true);
        return checked.ok ? checked.input : undefined;
      },
    });
  }

  private currency(): string | null {
    const r = this.evaluator.value(this.app, { c: '=env.currency' }, 'c', { surface: 'visual' });
    return r.ok && typeof r.value === 'string' ? r.value : null;
  }

  private body(revision: number, views: ShownView[], diagnostics: HostDiagnostic[] = []): ResolvedSurface {
    const all = [...this.design.diagnostics, ...this.notes, ...diagnostics].slice(0, 250);
    this.hostDiags = all;
    return {
      revision,
      ended: false,
      end: null,
      form: this.form,
      sections: null,
      navigation: null,
      views,
      depth: this.stack?.depth ?? 0,
      canGoBack: (this.stack?.depth ?? 0) > 1,
      shown: this.shown,
      questions: [...this.questions.values()].map((p) => p.question),
      design: this.design.resolved,
      // What reaches a painter: the presenter's own words, never the runtime's message or a value it names.
      diagnostics: all.map(publicDiagnostic),
      // The language the app is shown in and its direction: null and ltr for an app that declares no language.
      ...languageOf(this.app),
    };
  }

  private resolveNow(): void {
    if (this.disposed || this.ended) return;
    if (this.runtimeEnded()) {
      this.end();
      return;
    }
    this.dirty = false;
    sharedValues();
    const entries = this.stack.entries;
    const shownEntries = entries.slice(Math.max(0, entries.length - this.shown));
    const budget = { nodes: 0, work: 0 };
    // Every expression and binding the resolve evaluates is charged to the same budget as the elements it looks at.
    this.evaluator.meter = budget;
    const currency = this.currency();
    const records = new Map<string, NodeRecord>();
    const views: ShownView[] = [];
    const diagnostics: HostDiagnostic[] = [];
    const writes: OutputWrite[] = [];
    // The top view is resolved first, so it is the last to be cut short when the shown views hold more than maxNodes.
    const resolved: ShownView[] = [];
    [...shownEntries].reverse().forEach((entry: StackEntry) => {
      try {
        const out = resolveView({
          app: this.app,
          entry,
          position: entries.indexOf(entry),
          design: this.design,
          models: this.models,
          support: this.support,
          limits: this.limits,
          evaluator: this.evaluator,
          budget,
          currency,
          errors: this.errors,
        });
        for (const [k, r] of out.records) records.set(k, r);
        entry.stores.prune(new Set(out.records.keys()), out.used);
        for (const k of [...entry.parts.keys()]) if (!out.partKeys.has(k)) entry.parts.delete(k);
        resolved.push(out.view);
        diagnostics.push(...out.diagnostics);
        writes.push(...out.writes);
      } catch (e) {
        this.note('view.failed', 'the view could not be resolved', messageOf(e));
        resolved.push({ visit: entry.visit, position: entries.indexOf(entry), view: entry.view, title: null, root: null, modal: null });
      }
    });
    this.evaluator.meter = null;
    views.push(...resolved.reverse());
    this.records = records;
    this.releaseUnavailable(records);
    for (const k of [...this.errors.keys()]) if (!records.has(k)) this.errors.delete(k);
    let nav: NavigationResult | null = null;
    try {
      nav = this.navigation();
    } catch (e) {
      this.note('view.failed', 'the navigation could not be resolved', messageOf(e));
    }
    if (nav !== null) diagnostics.push(...nav.diagnostics);
    const body = { ...this.body(0, views, diagnostics), sections: nav?.sections ?? null, navigation: nav?.navigation ?? null };
    // The same text either way: from the texts of kept copies where many values were given again, otherwise JSON.stringify's own, quicker for a small tree.
    const text = sharedValues() >= SHARED_TEXT_FROM ? jsonText(body) : JSON.stringify(body);
    if (text !== this.text) {
      this.text = text;
      this.revision++;
      this.tree = deepFreeze({ ...body, revision: this.revision });
      for (const l of [...this.listeners]) {
        try {
          l(this.tree);
        } catch {
          // A listener's failure is its own.
        }
      }
    }
    for (const w of writes) this.writeOutput(w);
  }

  /** Records that a node holds `id` until an event with `release` lets it go; within the bounds, or not at all. */
  private hold(rec: NodeRecord, event: string, id: string, release: Json): void {
    let h = this.holding.get(rec.key);
    if (h === undefined) {
      if (this.holding.size >= MAX_HOLDING_NODES) return;
      h = { rec, event, held: new Map() };
      this.holding.set(rec.key, h);
    }
    if (h.event !== event) return;
    h.rec = rec;
    if (h.held.has(id) || h.held.size < MAX_HELD_PER_NODE) h.held.set(id, release);
  }

  /**
   * A node that holds something and takes no events any more (it left the view, or is hidden, disabled, behind a
   * dialog, or no longer handles the event) is sent the release of each thing it holds, once, by the session itself:
   * after the request under way, in the session's order, against the app the node belonged to and with the bindings
   * it had. A confirmation is answered no without asking, a navigation is ignored, and a failure is shown nowhere.
   */
  private releaseUnavailable(records: Map<string, NodeRecord>): void {
    for (const [key, h] of [...this.holding]) {
      const now = records.get(key);
      if (now !== undefined && !now.hidden && !now.disabled && !now.inert && now.handlers.has(h.event)) {
        h.rec = now;
        continue;
      }
      this.holding.delete(key);
      const releases = [...h.held.values()];
      const p: Promise<void> = this.chain
        .then(async () => {
          for (const release of releases) {
            if (this.disposed || this.ended) return;
            await this.runRelease(h.rec, h.event, release);
          }
        })
        .catch(() => {})
        .finally(() => {
          this.writing.delete(p);
        });
      this.chain = p;
      this.writing.add(p);
    }
  }

  private async runRelease(rec: NodeRecord, event: string, release: Json): Promise<void> {
    const handler = rec.handlers.get(event);
    if (handler === undefined) return;
    let r: Awaited<ReturnType<App['dispatch']>>;
    try {
      r = await rec.app.dispatch(handler, { ...bindingContext(rec.holder, rec.locals), event: release, confirm: () => Promise.resolve(false) });
    } catch (e) {
      r = { ok: false, error: { code: 'action.failed', message: messageOf(e), by: 'host' }, record: '' };
    }
    if (!r.ok) this.note('view.release', 'a release the session sent for a node that takes no events failed', errorText(r));
    else if (r.viewState !== undefined) rec.holder.state = r.viewState;
    this.invalidate();
  }

  /** Writes an output through its binding after the requests before it, so it never races a handler for the view state. */
  private writeOutput(w: OutputWrite): void {
    const p: Promise<void> = this.chain
      .then(async () => {
        if (this.disposed || this.ended) return;
        const r = await w.app.write(w.pointer, w.value, bindingContext(w.holder, w.locals));
        if (!r.ok) {
          this.note('view.output', 'an output could not be written', errorText(r));
        } else if (r.viewState !== undefined) {
          w.holder.state = r.viewState;
        }
        this.invalidate();
      })
      .catch(() => {})
      .finally(() => {
        this.writing.delete(p);
      });
    this.chain = p;
    this.writing.add(p);
  }
}

/**
 * Opens the visual surface of a running app for the person whose session
 * `app` is. The host opens and closes the surface itself.
 */
/** How many values given again from kept copies make writing a tree's text from the texts kept quicker than writing it whole. */
const SHARED_TEXT_FROM = 2000;

export function createSession(app: App, options: SessionOptions = {}): LocalSession {
  return new LocalSession(app, options);
}
