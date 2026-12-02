/**
 * The `App` interface: one session's handle on an instance and one of its
 * nodes. Renderers, agent adapters and hosts use only this. Every read
 * through a handle is made for the session's principal with the session's
 * values; every invocation acts as that principal. Every entry point that
 * changes anything becomes a unit on the instance's queue and never throws:
 * failures come back as an `ActionResult` with a code from the core error
 * list.
 */
import { evaluateSelectors, hasSelectors } from '@openappdefinition/expr';
import type { Expr, Questions, ResolvedSegment } from '@openappdefinition/expr';
import { directionOfLanguage, fixedText } from '@openappdefinition/core';
import type { Definition, Linked, ViewStateEntry } from '@openappdefinition/core';
import { keptForLife } from '@openappdefinition/grants';
import type { AppRef, AuditKind, AuditTombstone, AuditView, Decision, IssuedGrant, Principal, PrincipalRef } from '@openappdefinition/grants';
import { ACTION_REFUSAL, ActionRefusal, REFUSED_WORDS, RuntimeError, actionRefusal, errorLabel, labelError, toAppError } from './errors.ts';
import { ONCE_UNREADABLE } from './once.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import type { Instance, UnitOutcome } from './instance.ts';
import type { AppNode } from './node.ts';
import { normalizePrincipal } from './principal.ts';
import { approvalFor, approverMeta, approves, issueAnswer, recordDecline, statusOf } from './requests.ts';
import { personOfConfig, personOfEnv, textAnswer } from './language.ts';
import type { PersonLanguages } from './language.ts';
import type { RequestInfo } from './requests.ts';
import { buildScope, envOf, evalGuard, evalValue, personJson, textsOf } from './scope.ts';
import { QuestionCache } from './questions.ts';
import { typeProblem } from './fields.ts';
import type { Session } from './session.ts';
import { Layer } from './state.ts';
import { admitAction, askConfirmation, asksConfirmation, execSteps, newUnit, precheck, readAt, recordable, runAction, selectorLabel, viewRoot, writePath, writeViewState } from './steps.ts';
import type { Admitted, Caller, DoneWords, Origin, ViewStateCell } from './steps.ts';
import { CLEAN, entryLabel, fieldsOf, isClean, readableLabel } from './labels.ts';
import { localsAt, siteLabels, viewFields } from './viewlabels.ts';
import type { Label } from './labels.ts';
import { REDACTED } from './audit.ts';
import type {
  ActionResult,
  AnswerResult,
  App,
  AskResult,
  ConfirmPrompt,
  SessionEnd,
  AuditPage,
  AuditQuery,
  DelegationSpec,
  DispatchContext,
  EvalResult,
  EvalScope,
  InvokeContext,
  Navigation,
  PeoplePage,
  PeopleQuery,
  PersonEntry,
  RequestView,
  ResolutionReport,
  SessionEnvironmentPatch,
  ShownLanguage,
  SessionInfo,
  Snapshot,
  Surface,
  ViewStateResult,
  WriteContext,
} from './types.ts';
import { deepFreeze, define, hasOwn, isObject, messageOf, own, toJson } from './util.ts';
import { fileRefsIn } from './filerefs.ts';
import { withTimeout } from './clock.ts';

const SURFACES: Surface[] = ['visual', 'voice', 'agent'];

/**
 * What an agent is told when it may not use an action or read a resource,
 * whatever the reason (core.md section 12.1): the name is unknown, the
 * action is internal, the agent surface does not expose it, or the agent's
 * access does not cover it. The same code and text in every case, so a
 * refusal never tells an agent whether a name exists.
 */
export const AGENT_ACTION_REFUSAL: AppError = ACTION_REFUSAL;
export const AGENT_RESOURCE_REFUSAL: AppError = Object.freeze({ code: 'action.forbidden', message: 'this resource is not available to the agent' });

/** What a call beyond the bounds on work waiting is told. */
const TOO_MANY_CHANGES = 'this person has changed who may do what in this app too often in the last hour; try again later';
const TOO_MUCH: AppError = Object.freeze({ code: 'action.failed', message: 'too much work of this app is waiting already; try again when it has finished' });

/** The refusal of an agent's input holding a file reference the host did not issue. It says no more than that. */
export const FOREIGN_FILE_REF: AppError = Object.freeze({ code: 'action.invalidInput', message: 'a file reference in the input is not one this host issued' });

/** What a session whose principal no longer holds access is told, whatever it asks. */
export const ACCESS_ENDED: AppError = Object.freeze({ code: 'grant.denied', message: 'this session has ended: its principal no longer holds access to the app' });
/** What a session that ended is told. */
export const SESSION_ENDED: AppError = Object.freeze({ code: 'action.failed', message: 'the session has ended' });

/** The host's words for a message an agent is not told. */
/** Records of a page of `App.audit` when no `limit` is given, and the most a page holds. */
export const DEFAULT_AUDIT_PAGE = 100;
export const MAX_AUDIT_PAGE = 500;

export const WITHHELD_FROM_AGENT = 'this did not succeed; the reason is not shown because it may carry a value this agent cannot read';
/** The host's words in place of a done message an agent is not told. */
export const DONE_WITHHELD_FROM_AGENT = 'it was done; what the app says about it is not shown because it may carry a value this agent cannot read';

/** Refusals in the host's own fixed words, which carry nothing the app computed. */
function fixedRefusal(e: AppError): boolean {
  if (e.by === 'app') return false;
  const fixed = [ACTION_REFUSAL, TOO_MUCH, FOREIGN_FILE_REF, ACCESS_ENDED, SESSION_ENDED];
  if (fixed.some((f) => f.code === e.code && f.message === e.message)) return true;
  if (e.message === REFUSED_WORDS || e.message === ONCE_UNREADABLE) return true;
  // An action's name, never a value: `allow` that did not hold, a confirmation not given.
  return (
    (e.code === 'action.forbidden' && /^[^\s]{1,256} is not allowed$/u.test(e.message)) ||
    (e.code === 'action.declined' && /^[^\s]{1,256} was not confirmed$/u.test(e.message))
  );
}

/**
 * What an agent is told of a failure (core section 7.3, "Messages and
 * outputs"): a message computed from a sensitive value the agent cannot
 * read as a resource is replaced by the host's words, and the code is kept.
 * It follows the value, as redaction in the audit log does (`labels.ts`): a
 * message computed from nothing sensitive, or only from entries the agent
 * may read, reaches it as written, whatever else the work read.
 */
function forAgent(error: AppError, readable: (entry: string) => boolean): AppError {
  const label = errorLabel(error);
  if (isClean(label) || fixedRefusal(error)) return error;
  if ([...label].every(readable)) return error;
  return { code: error.code, message: error.code === 'action.refused' ? REFUSED_WORDS : WITHHELD_FROM_AGENT, by: 'host' };
}

const UNREADABLE_CURSOR: AppError = Object.freeze({ code: 'action.invalidInput', message: 'after is not a cursor this log gave; read again from the start, without after' });
const UNKNOWN_ORDER: AppError = Object.freeze({ code: 'action.invalidInput', message: 'order is "oldest" or "newest"' });

/**
 * A cursor of the audit log says where reading stood: the id of the last
 * record read, and a count of records kept for the life of the instance.
 * Reading oldest first (`<count>.<id>`) the count is of those the reader
 * had read up to and including that record; reading newest first
 * (`n<count>.<id>`) it is of those older than that record, which the reader
 * has still to read. A cursor is read only in the order that gave it.
 */
function readCursor(text: string, order: 'oldest' | 'newest'): { lives: number; id: string } | undefined {
  const m = (order === 'newest' ? /^n(0|[1-9][0-9]{0,8})\.([^\s]{1,200})$/ : /^(0|[1-9][0-9]{0,8})\.([^\s]{1,200})$/).exec(text);
  return m === null ? undefined : { lives: Number(m[1]), id: m[2]! };
}

/**
 * Where the page after a cursor starts in what the reader reads (`all`,
 * oldest first): after the record the cursor names. When the reader no
 * longer sees it but the log keeps it, after its place in the log. When
 * the log no longer keeps it, every ordinary record before it went first
 * (records leave oldest first) and only records kept for life remain of
 * those before it: the page starts after the last of them the reader had
 * read, so nothing is read twice or skipped.
 */
function resumeAt(all: readonly (AuditView | AuditTombstone)[], cursor: { lives: number; id: string }, life: (id: string) => boolean, log: readonly { id: string }[]): number {
  const at = all.findIndex((r) => r.id === cursor.id);
  if (at >= 0) return at + 1;
  const place = log.findIndex((r) => r.id === cursor.id);
  if (place >= 0) {
    const later = new Set(log.slice(place + 1).map((r) => r.id));
    const i = all.findIndex((r) => later.has(r.id));
    return i < 0 ? all.length : i;
  }
  if (cursor.lives === 0) return 0;
  let seen = 0;
  for (let i = 0; i < all.length; i++) {
    if (life(all[i]!.id) && ++seen === cursor.lives) return i + 1;
  }
  return all.length;
}

/**
 * Where the page after a cursor ends in what the reader reads (`all`,
 * oldest first), reading newest first: before the record the cursor names.
 * When the reader no longer sees it but the log keeps it, before its place
 * in the log. When the log no longer keeps it, every ordinary record before
 * it went first, so what remains before it is the records kept for life
 * the reader had still to read: the first `lives` of what the reader reads,
 * and never past an ordinary record, which is newer.
 */
function endBefore(all: readonly (AuditView | AuditTombstone)[], cursor: { lives: number; id: string }, life: (id: string) => boolean, log: readonly { id: string }[]): number {
  const at = all.findIndex((r) => r.id === cursor.id);
  if (at >= 0) return at;
  const place = log.findIndex((r) => r.id === cursor.id);
  if (place >= 0) {
    const earlier = new Set(log.slice(0, place).map((r) => r.id));
    for (let i = all.length - 1; i >= 0; i--) if (earlier.has(all[i]!.id)) return i + 1;
    return 0;
  }
  let end = 0;
  for (let i = 0; i < all.length && end < cursor.lives; i++) {
    if (!life(all[i]!.id)) break;
    end = i + 1;
  }
  return end;
}

function refuseAnswer(code: string, message: string): AnswerResult {
  return { ok: false, error: { code, message } };
}

export class AppImpl implements App {
  readonly ref: AppRef;
  readonly path: string[];
  readonly definition: Definition;
  readonly linked: Linked;
  readonly report: ResolutionReport;
  readonly parts: Record<string, App>;
  readonly session: SessionInfo;
  private readonly k: Instance;
  private readonly s: Session;
  private readonly node: AppNode;
  private readonly served: Surface[];

  private readonly reportNow: (node: AppNode, principal: Principal) => ResolutionReport;

  constructor(instance: Instance, session: Session, node: AppNode, reportFor: (node: AppNode) => ResolutionReport, served: Surface[], reportNow: (node: AppNode, principal: Principal) => ResolutionReport) {
    this.k = instance;
    this.reportNow = reportNow;
    this.s = session;
    this.node = node;
    this.ref = Object.freeze({ ...instance.app });
    this.path = [...node.path];
    this.definition = node.model.definition;
    this.linked = node.model.linked;
    this.report = reportFor(node);
    this.served = served;
    this.session = deepFreeze({
      id: session.id,
      principal: { ...session.principal },
      person: session.person === null ? null : { ...session.person },
      device: session.device,
      owner: session.place.isPerson && session.place.owner.id === instance.owner.id && instance.owner.kind === 'person',
    }) as SessionInfo;
    const parts: Record<string, App> = {};
    for (const [name, child] of node.children) define(parts, name, new AppImpl(instance, session, child, reportFor, served, reportNow));
    this.parts = Object.freeze(parts);
  }

  private get principal(): Principal {
    return this.s.principal;
  }

  /**
   * Why the session can no longer be used, or undefined while it goes on.
   * A session whose principal lost access ends here (core section 6.4).
   */
  private gone(): AppError | undefined {
    if (!this.k.disposed && this.k.check(this.s)) return undefined;
    return this.s.lostAccess ? { ...ACCESS_ENDED } : { ...SESSION_ENDED };
  }

  // Lifecycle

  async open(surface: Surface): Promise<void> {
    // A surface this host does not serve is never active. A host may open a served surface for an
    // app that declares none, which is how a headless app is run while someone uses it.
    if (!SURFACES.includes(surface) || this.gone() !== undefined || !this.served.includes(surface)) return;
    const k = this.k;
    const s = this.s;
    if (s.open.has(surface)) return;
    // Opening counts against the bounds on work waiting, like any other call; beyond them it is refused.
    const release = k.admitWork(s);
    if (release === undefined) return;
    try {
      const wasClosed = s.open.size === 0;
      s.open.add(surface);
      k.timers.resync();
      if (!wasClosed) return;
      // `open` runs when the session's first surface opens.
      const rec = k.auditor.record({ kind: 'lifecycle', principal: s.principal, surface, cause: s.loadRecord, data: { event: 'open' } });
      const done = k.fireLifecycle('open', s, rec);
      k.refreshOnOpen(s, rec);
      await done;
    } finally {
      release();
    }
  }

  async close(surface: Surface): Promise<void> {
    return this.closing(surface, false);
  }

  /** Closes a surface; when the session is ending (`ending`), even beyond the bounds on work waiting. */
  private async closing(surface: Surface, ending: boolean): Promise<void> {
    const k = this.k;
    const s = this.s;
    if (!s.open.has(surface) || this.gone() !== undefined) return;
    const release = k.admitWork(s) ?? (ending ? () => {} : undefined);
    if (release === undefined) return;
    try {
      s.open.delete(surface);
      // Closing the last person's surface stops timed work even while an agent stays connected.
      k.timers.resync();
      k.presenceChanged();
      if (s.open.size > 0) return;
      const rec = k.auditor.record({ kind: 'lifecycle', principal: s.principal, surface, cause: s.loadRecord, data: { event: 'close' } });
      await k.fireLifecycle('close', s, rec);
    } finally {
      release();
    }
  }

  async dispose(): Promise<void> {
    if (this.node.path.length > 0) return;
    // The waits of the work this session started end first, so nothing it started holds up its ending.
    try {
      this.s.stopWaits.abort(new RuntimeError('action.failed', 'the session is ending'));
    } catch {
      // A listener that throws while aborting does not stop the ending.
    }
    // A session that ends with a surface open closes it first, so its `close` rules run at its place.
    if (this.gone() === undefined) for (const surface of [...this.s.open]) await this.closing(surface, true);
    await this.k.endSession(this.s);
  }

  settled(): Promise<void> {
    return this.k.queue.settled();
  }

  diagnostics(): RuntimeDiagnostic[] {
    if (this.gone() !== undefined) return [];
    return this.k.diagnosticsFor(this.s);
  }

  setEnvironment(patch: SessionEnvironmentPatch): void {
    if (!isObject(patch) || this.gone() !== undefined) return;
    this.k.setSessionEnvironment(this.s, patch);
  }

  // Reading

  snapshot(): Snapshot {
    const empty = (): Snapshot => deepFreeze({ state: {}, sources: {}, flows: {}, capabilities: {}, grants: {}, parts: {}, env: this.s.env });
    if (this.gone() !== undefined) return empty();
    if (this.principal.kind !== 'agent') return this.k.snapshot(this.node, this.s) as unknown as Snapshot;
    // An agent sees only what `read` would give it, on the root handle; a part's handle shows it nothing.
    if (this.node.path.length > 0) return empty();
    const full = this.k.snapshot(this.node, this.s) as unknown as Snapshot;
    const state: Record<string, unknown> = {};
    const sources: Record<string, unknown> = {};
    for (const name of Object.keys(full.state)) {
      if (this.k.agentReach(this.principal, 'resource', name) === undefined) continue;
      define(state, name, full.state[name]);
      if (Object.hasOwn(full.sources, name)) define(sources, name, full.sources[name]);
    }
    // An exposed entry of a part, as `part.name`.
    for (const [partName, child] of this.node.children) {
      for (const e of child.model.exportedState) {
        const name = `${partName}.${e}`;
        if (this.k.agentReach(this.principal, 'resource', name) === undefined) continue;
        define(state, name, own(this.k.committed(child, this.s.place, this.k.reader(this.principal), this.s.env).values, e) ?? null);
      }
    }
    return deepFreeze({ state, sources, flows: {}, capabilities: {}, grants: {}, parts: {}, env: full.env });
  }

  subscribe(listener: (change: { changed: string[] }) => void): () => void {
    if (this.gone() !== undefined || (this.principal.kind === 'agent' && this.node.path.length > 0)) return () => {};
    this.countListener();
    let set = this.s.changeListeners.get(this.node);
    if (set === undefined) {
      set = new Set();
      this.s.changeListeners.set(this.node, set);
    }
    set.add(listener);
    // What the listener is told about is measured from now.
    this.k.changesFor(this.s, this.node);
    for (const child of this.node.children.values()) if (!this.s.seen.has(child)) this.k.changesFor(this.s, child);
    return this.release(set, listener);
  }

  /** Counts a listener against the session's bound; throws when the session holds as many as it may. */
  private countListener(): void {
    if (this.s.listeners >= this.k.maxListeners) throw new RangeError(`a session holds at most ${this.k.maxListeners} listeners`);
    this.s.listeners++;
  }

  private release<T>(set: Set<T>, listener: T): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (set.delete(listener) && this.s.listeners > 0) this.s.listeners--;
    };
  }

  onEvent(listener: (event: { name: string; payload: unknown; at?: string }) => void): () => void {
    // An agent hears events on the root handle only, as the agent surface lists them.
    if (this.gone() !== undefined || (this.principal.kind === 'agent' && this.node.path.length > 0)) return () => {};
    this.countListener();
    let set = this.s.eventListeners.get(this.node);
    if (set === undefined) {
      set = new Set();
      this.s.eventListeners.set(this.node, set);
    }
    set.add(listener);
    return this.release(set, listener);
  }

  /** The node's committed state as the session's principal sees it. */
  private values(): Readonly<Record<string, unknown>> {
    return this.k.committed(this.node, this.s.place, this.k.reader(this.principal), this.s.env).values;
  }

  read(resource: string): { ok: true; value: unknown } | { ok: false; error: AppError } {
    const refuse = (code: string, message: string): { ok: false; error: AppError } => ({ ok: false, error: { code, message } });
    const ended = this.gone();
    if (ended !== undefined) return { ok: false, error: ended };
    const principal = this.principal;
    if (principal.kind === 'agent') {
      // The one way in: the root handle, and names the agent surface exposes (`part.name` for a part's).
      const reach = this.node.path.length === 0 ? this.k.agentReach(principal, 'resource', resource) : undefined;
      if (reach === undefined) return { ok: false, error: { ...AGENT_RESOURCE_REFUSAL } };
      // Access names a part's exported entry as `part.name`, the name the agent used.
      const auth = this.k.grants.authorizeResource({ app: this.k.app, principal, resource });
      if (!auth.allowed) return { ok: false, error: { ...AGENT_RESOURCE_REFUSAL } };
      // A read answers with the present environment, not the one of the agent's last call.
      return { ok: true, value: own(this.k.committed(reach.node, this.s.place, this.k.reader(principal), this.k.presentEnv(this.s)).values, reach.name) ?? null };
    }
    const entry = typeof resource === 'string' ? this.node.model.entries.get(resource) : undefined;
    if (entry === undefined) return refuse('action.forbidden', 'this resource is not available');
    if (this.node.path.length > 0) {
      if (!this.node.model.exportedState.includes(resource) || !this.k.holdsAccess(principal, false)) return refuse('action.forbidden', 'this resource is not available');
    } else {
      const auth = this.k.grants.authorizeResource({ app: this.k.app, principal, resource });
      if (!auth.allowed) return refuse('action.forbidden', 'this resource is not available');
    }
    return { ok: true, value: own(this.values(), resource) ?? null };
  }

  /**
   * Whether every core `FileRef` in an agent's validated input is one the
   * host issued, as `HostConfig.fileRefs.accepts` says. Without the hook,
   * an agent's input may hold no file reference at all.
   */
  private fileRefsAccepted(node: AppNode, admitted: Admitted, principal: Principal): boolean {
    const refs = fileRefsIn(node.model.linked, admitted.action.input, admitted.input);
    if (refs.length === 0) return true;
    const hook = this.k.fileRefs;
    if (hook === undefined) return false;
    for (const ref of refs) {
      const uri = ref['uri'];
      const id = ref['id'];
      const shown: { uri: string; id?: string } = { uri: typeof uri === 'string' ? uri : '' };
      if (typeof id === 'string') shown.id = id;
      let ok = false;
      try {
        ok = hook.accepts(Object.freeze(shown), principal, Object.freeze({ ...this.k.app })) === true;
      } catch {
        ok = false;
      }
      if (!ok) return false;
    }
    return true;
  }

  /**
   * Answers to `can` and `canSend` kept while everything they depend on is
   * unchanged: one evaluation pass. The pass is keyed on committed state,
   * the session's environment and the surface it is evaluated for, what is
   * granted, and the principal's roles, so an answer is never served for
   * another surface or after a role changed.
   */
  private pass: { gen: number; env: Record<string, unknown>; key: string; cache: QuestionCache } | undefined;

  private questionCache(env: Record<string, unknown>): QuestionCache {
    const gen = this.k.generation;
    const key = JSON.stringify([env['surface'] ?? null, this.k.reader(this.principal).key, this.k.grantsRoot(this.node, this.principal)]);
    const p = this.pass;
    if (p !== undefined && p.gen === gen && p.env === this.s.env && p.key === key) return p.cache;
    const cache = new QuestionCache();
    this.pass = { gen, env: this.s.env, key, cache };
    return cache;
  }

  /** The scope and the questions of a read made for the session's principal against committed state. */
  private scopeFor(scope: EvalScope | undefined, withEvent: boolean): { scope: Record<string, unknown>; questions: Questions } {
    const surface = SURFACES.includes(scope?.surface as Surface) ? (scope!.surface as Surface) : null;
    const env = surface === null ? this.s.env : Object.freeze({ ...this.s.env, surface });
    const reader = this.k.reader(this.principal);
    const parts: Parameters<typeof buildScope>[2] = { env, user: reader.user(this.node), grants: this.k.grantsRoot(this.node, this.principal) };
    if (isObject(scope?.locals)) parts.locals = scope.locals;
    if (scope?.view !== undefined || this.definition.surfaces?.visual !== undefined) parts.view = scope?.view ?? {};
    if (withEvent || scope?.event !== undefined) parts.event = scope?.event ?? null;
    // A voice intent's `reply` sees the action's input and output.
    if (scope !== undefined && ('input' in scope || 'output' in scope)) {
      parts.input = scope.input ?? {};
      parts.output = scope.output ?? null;
    }
    const view = this.k.view(this.s.place, reader, this.s.env);
    return { scope: buildScope(view, this.node, parts, this.k.capabilities(this.node)), questions: this.k.questions(view, this.node, this.principal, env, undefined, this.questionCache(env)) };
  }

  evaluate(value: unknown, scope?: EvalScope): unknown {
    const r = this.tryEvaluate(value, scope);
    return r.ok ? r.value : null;
  }

  tryEvaluate(value: unknown, scope?: EvalScope): EvalResult {
    const ended = this.gone();
    if (ended !== undefined) return { ok: false, error: ended };
    // An agent uses tools, resources and events, and nothing else.
    if (this.principal.kind === 'agent') return { ok: false, error: { ...AGENT_RESOURCE_REFUSAL } };
    try {
      const at = this.scopeFor(scope, false);
      return { ok: true, value: evalValue(this.node, value, at.scope, { questions: at.questions }) };
    } catch (e) {
      const error = toAppError(e, 'expression.error');
      this.k.diag(this.node, `a value could not be evaluated: ${error.message}`, error.code);
      return { ok: false, error: { code: error.code, message: error.message } };
    }
  }

  language(): ShownLanguage {
    const env = envOf(this.node, this.s.env);
    const language = env['language'];
    return { language: typeof language === 'string' ? language : null, direction: env['direction'] === 'rtl' ? 'rtl' : 'ltr', locale: String(env['locale']) };
  }

  textDirection(value: unknown): 'ltr' | 'rtl' | null {
    if (typeof value !== 'string' || this.gone() !== undefined) return null;
    const env = envOf(this.node, this.s.env);
    const person = personOfEnv(env);
    const language = env['language'];
    if (person === undefined || typeof language !== 'string') return null;
    const def = this.node.model.definition;
    // A plain literal is written in the default language.
    if (!value.startsWith('=') || value.startsWith('==')) {
      const dflt = own(own(def, 'localization'), 'default');
      return typeof dflt === 'string' ? directionOfLanguage(dflt) : null;
    }
    let expr: Expr;
    try {
      expr = this.node.model.compiler.expr(value.slice(1));
    } catch {
      return null;
    }
    // Exactly one `t()` call and nothing else: the language of the table its entry comes from.
    if (expr.kind !== 'call' || expr.name !== 't' || expr.args.length < 1 || expr.args.length > 2) return null;
    const key = expr.args[0]!;
    if (key.kind !== 'literal' || typeof key.value !== 'string') return null;
    return textAnswer(def, key.value, language, person, String(env['locale']))?.direction ?? null;
  }

  fixedText(value: string): string {
    if (typeof value !== 'string') return '';
    const language = envOf(this.node, this.s.env)['language'];
    return fixedText(this.node.model.definition, value, typeof language === 'string' ? language : null);
  }

  test(expression: string, scope?: EvalScope): boolean {
    if (typeof expression !== 'string' || this.gone() !== undefined || this.principal.kind === 'agent') return false;
    try {
      const at = this.scopeFor(scope, false);
      return evalGuard(this.node, expression, at.scope, (m) => this.k.diag(this.node, m, 'expression.error'), at.questions);
    } catch (e) {
      this.k.diag(this.node, messageOf(e), 'expression.error');
      return false;
    }
  }

  egress(url: string): { allowed: boolean; code?: string; record: string } {
    if (this.gone() !== undefined) return { allowed: false, code: 'egress.denied', record: '' };
    try {
      const r = this.k.gate.egress(this.node, url, this.s.env, this.principal, this.k.isHostReference);
      return r.allowed ? { allowed: true, record: r.record } : { allowed: false, code: r.code ?? 'egress.denied', record: r.record };
    } catch {
      return { allowed: false, code: 'egress.denied', record: '' };
    }
  }

  // Changing

  /**
   * Whether the surface an invocation comes through exposes the action
   * (core section 8, check 1). A part's handle exposes what the part
   * exports; the agent and voice surfaces expose the tools and intents they
   * list; no surface named is the host's own call.
   */
  private exposed(action: string, surface: Surface | null): boolean {
    const s = this.definition.surfaces;
    if (this.node.path.length > 0) return this.node.model.exportedActions.has(action);
    if (surface === null) return true;
    if (!this.served.includes(surface) || s?.[surface] === undefined) return false;
    if (surface === 'agent') {
      const tools = s.agent?.tools;
      if (tools?.include !== undefined && !tools.include.includes(action)) return false;
      if (tools?.exclude?.includes(action) === true) return false;
    }
    if (surface === 'voice') {
      const intents = Object.values(s.voice?.intents ?? {});
      if (!intents.some((i) => isObject(i) && i.action === action)) return false;
    }
    return true;
  }

  private finish(out: UnitOutcome, record: string, surface: Surface | null, data: Record<string, unknown>, input?: unknown): ActionResult {
    const k = this.k;
    const payload: Record<string, unknown> = { ...data, phase: 'result' };
    // The output is recorded in full unless it was computed from a sensitive value; a tool's output is returned as computed.
    if (out.ok && out.output !== undefined && out.output !== null) payload['output'] = isClean(out.label) ? out.output : REDACTED;
    const final = k.auditor.record({ kind: 'action', principal: this.principal, surface, cause: record, data: payload, ...(out.ok ? {} : { error: recordable(out.error) }) });
    const id = final || record;
    if (!out.ok) return { ok: false, error: this.principal.kind === 'agent' ? forAgent(out.error, (entry) => k.agentReach(this.principal, 'resource', entry) !== undefined) : out.error, record: id };
    const done = out.done === undefined ? undefined : this.doneFor(out.done);
    return { ok: true, output: out.output ?? null, record: id, ...(input === undefined ? {} : { input }), ...(done === undefined ? {} : { done }) };
  }

  /**
   * A done message as this session's principal is told it: the app's words,
   * except for an agent when they were computed from a sensitive value it
   * cannot read as a resource, which hears the host's words instead.
   */
  private doneFor(done: DoneWords): { message: string; by: 'app' | 'host' } {
    if (this.principal.kind !== 'agent' || isClean(done.label) || [...done.label].every((entry) => this.k.agentReach(this.principal, 'resource', entry) !== undefined)) return { message: done.text, by: 'app' };
    return { message: DONE_WITHHELD_FROM_AGENT, by: 'host' };
  }

  /** The person's own surface the work starts from, when it is a person's visual or voice surface. */
  private origin(surface: Surface | null): Origin | null {
    if (this.principal.kind !== 'person' || (surface !== 'visual' && surface !== 'voice')) return null;
    return { session: this.s, surface };
  }

  /**
   * Whose own act starts the cascade of this session's work, for asking
   * (`UnitState.starter`): the person on a visual or voice surface, or an
   * agent's call, whose person may be asked on a surface of their own.
   */
  private starter(surface: Surface | null): Origin | null {
    if (this.principal.kind === 'agent') return { session: this.s, surface: 'agent' };
    return this.origin(surface);
  }

  /**
   * The visual surface is for a person at the device. A handler or binding
   * is reachable only from a person's session on the visual surface of an
   * app that declares one, on a host that serves it.
   */
  private visualCaller(ctx: InvokeContext | undefined): AppError | undefined {
    const ended = this.gone();
    if (ended !== undefined) return ended;
    if (ctx?.surface !== 'visual') return { code: 'action.forbidden', message: 'handlers and bindings belong to the visual surface' };
    if (!this.served.includes('visual') || this.definition.surfaces?.visual === undefined) return { code: 'action.forbidden', message: 'the app has no visual surface on this host' };
    if (this.principal.kind !== 'person') return { code: 'action.forbidden', message: 'only a person uses the visual surface; agents use invoke and read' };
    return undefined;
  }

  /**
   * An invocation from outside the definition, as the session's principal
   * (core section 8, "Invoking an action"). Before anything is queued:
   * exposure and access are checked (which uses the access) and the input is
   * validated; for an action with `confirm` whose `allow` and `require` hold
   * now, the person is asked, so a pending answer holds up no other work.
   * A refusal queues nothing. In the unit, checks 1 to 4 are made again.
   */
  async invoke(action: string, input: unknown, ctx: InvokeContext = { surface: null }): Promise<ActionResult> {
    return this.bounded(this.principal.kind === 'agent' ? 'agent' : (ctx?.surface ?? null), 'action', () => this.invokeTaken(action, input, ctx));
  }

  /**
   * Runs one piece of work of the session within the bounds on work waiting:
   * per session, per person and per instance. Beyond them the work is
   * refused at once, before its input is read or anything is queued.
   */
  private async bounded(surface: Surface | null, kind: 'action' | 'handler' | 'state', work: () => Promise<ActionResult>): Promise<ActionResult> {
    const ended = this.gone();
    if (ended !== undefined) return { ok: false, error: { ...ended, by: 'host' }, record: this.k.auditor.record({ kind, principal: this.principal, surface, data: { part: this.path }, error: ended }) };
    const release = this.k.admitWork(this.s);
    if (release === undefined) {
      const error: AppError = { ...TOO_MUCH, by: 'host' };
      return { ok: false, error, record: this.k.auditor.record({ kind, principal: this.principal, surface, data: { part: this.path }, error }) };
    }
    try {
      const out = await work();
      // Whose words: the app's only where a `fail` step or a `require` entry made the error; the host's otherwise.
      if (!out.ok && out.error.by !== 'app') return { ...out, error: { code: out.error.code, message: out.error.message, by: 'host' } };
      return out;
    } finally {
      release();
    }
  }

  private async invokeTaken(action: string, input: unknown, ctx: InvokeContext): Promise<ActionResult> {
    const k = this.k;
    const principal = this.principal;
    const surface: Surface | null = principal.kind === 'agent' ? 'agent' : SURFACES.includes(ctx?.surface as Surface) ? (ctx.surface as Surface) : null;
    const data = { action: typeof action === 'string' ? action.slice(0, 2048) : null, part: this.path };
    const refuse = (error: AppError): ActionResult => {
      const record = k.auditor.record({ kind: 'action', principal, surface, data, error });
      return { ok: false, error, record };
    };
    const ended = this.gone();
    if (ended !== undefined) return refuse(ended);
    // Check 1, before anything else: every refusal the same, so none tells whether the name exists.
    let node = this.node;
    let name = action;
    if (principal.kind === 'agent') {
      // An agent reaches the app through the agent surface only, on the root handle; a part's action as `part.name`.
      const reach = this.node.path.length === 0 ? k.agentReach(principal, 'tool', action) : undefined;
      if (reach === undefined) return refuse({ ...ACTION_REFUSAL });
      node = reach.node;
      name = reach.name;
    } else if (typeof action !== 'string' || !this.exposed(action, surface)) {
      return refuse({ ...ACTION_REFUSAL });
    }
    // An agent never confirms for itself: its person is asked instead.
    const caller: Caller = { principal, surface, ...(principal.kind === 'person' && typeof ctx?.confirm === 'function' ? { confirm: ctx.confirm } : {}) };
    const origin = this.origin(surface);
    let record = '';
    let admitted: Admitted;
    const unit = newUnit();
    unit.stop = this.s.stopWaits.signal;
    const recorded = { action: name, part: node.path };
    try {
      admitted = admitAction(k, node, name, input, {
        principal,
        surface,
        cause: '',
        external: true,
        caller,
        patterns: unit.patterns,
        onRecord: (id) => {
          record = id;
        },
      });
    } catch (e) {
      // A refusal of check 1 records the name as given and nothing else, whatever the reason.
      if (e instanceof ActionRefusal && record === '') return refuse({ ...ACTION_REFUSAL });
      return this.finish({ ok: false, error: toAppError(e) }, record, surface, recorded);
    }
    if (principal.kind === 'agent' && !this.fileRefsAccepted(node, admitted, principal)) {
      return this.finish({ ok: false, error: { ...FOREIGN_FILE_REF } }, record, surface, recorded);
    }
    const invocation = record === '' ? null : record;
    // Asked ahead of the work when `allow` and `require` hold now; otherwise asked when the action runs.
    let confirmed = false;
    if (asksConfirmation(admitted.action)) {
      const reader = k.reader(principal);
      const env = deepFreeze({ ...this.s.env, surface, invocation });
      const now = { view: k.view(this.s.place, reader, this.s.env), env, principal, place: this.s.place, origin, caller, surface, unit };
      const pre = precheck(k, node, admitted, now);
      if (pre.holds) {
        try {
          await askConfirmation(k, caller, { place: this.s.place, origin, stop: this.s.stopWaits.signal }, node, name, admitted.action, admitted.input, pre.message);
          confirmed = true;
        } catch (e) {
          return this.finish({ ok: false, error: toAppError(e) }, record, surface, recorded);
        }
      }
    }
    const out = await k.serial(
      this.s.place,
      async (c) => {
        c.unit.stop = this.s.stopWaits.signal;
        const txn = new Layer();
        const view = k.workView(c, principal, [c.layer, txn]);
        const r = await runAction(k, node, name, input, {
          view,
          env: deepFreeze({ ...c.env, surface, invocation }),
          principal,
          place: c.place,
          origin,
          caller,
          surface,
          cause: '',
          unit: c.unit,
          external: true,
          deferResult: true,
          admitted,
          confirmed,
          saysDone: true,
        });
        while (view.layers.length > 2) view.pop();
        k.commit(c, txn, 0, r.record);
        return { ok: true, output: r.output, label: r.label, ...(r.done === undefined ? {} : { done: r.done }) };
      },
      { origin, starter: this.starter(surface), cause: () => record, suspends: true },
    );
    return this.finish(out, record, surface, recorded, admitted.input);
  }

  /** The declaration of a view of this definition. */
  private viewDef(view: string): { input?: unknown; state?: Record<string, ViewStateEntry> } | undefined {
    const v = own(own(this.definition.surfaces?.visual, 'views'), view);
    return isObject(v) ? (v as { input?: unknown; state?: Record<string, ViewStateEntry> }) : undefined;
  }

  /**
   * The view state of one visit of a view, as the presenter holds it: each
   * declared entry from `given` (plain data only), or null.
   */
  private cellOf(view: string, ctx: WriteContext | undefined): ViewStateCell {
    const entries = (isObject(this.viewDef(view)?.state) ? this.viewDef(view)!.state : {}) as Record<string, ViewStateEntry>;
    const data = (v: unknown): Record<string, unknown> => {
      try {
        const j = toJson(v ?? {});
        return isObject(j) ? (deepFreeze(j) as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    };
    const given = data(ctx?.viewState);
    const values: Record<string, unknown> = {};
    for (const k of Object.keys(entries)) define(values, k, hasOwn(given, k) ? given[k] : null);
    return { view, entries, inputs: data(ctx?.view), values };
  }

  /**
   * Runs one of this definition's visual handlers, named by the JSON Pointer
   * of the value under a node's `on/<event>`. The steps always come from the
   * definition; the caller supplies only data for the scope.
   */
  async dispatch(pointer: string, ctx: DispatchContext): Promise<ActionResult> {
    return this.bounded(ctx?.surface ?? null, 'handler', () => this.dispatchTaken(pointer, ctx));
  }

  private async dispatchTaken(pointer: string, ctx: DispatchContext): Promise<ActionResult> {
    const k = this.k;
    const principal = this.principal;
    const data = { handler: typeof pointer === 'string' ? pointer.slice(0, 2048) : null, part: this.path };
    const handler = typeof pointer === 'string' ? this.node.model.handlers.get(pointer) : undefined;
    const refusal = this.visualCaller(ctx) ?? (handler === undefined ? { code: 'action.forbidden', message: `${JSON.stringify(pointer)} is not a visual handler of ${this.node.label}` } : undefined);
    if (refusal !== undefined) {
      const record = k.auditor.record({ kind: 'handler', principal, surface: ctx?.surface ?? null, data, error: refusal });
      return { ok: false, error: refusal, record };
    }
    const surface: Surface = 'visual';
    const origin = this.origin(surface);
    const record = k.auditor.record({ kind: 'handler', principal, surface, data: { ...data, phase: 'invoke' } });
    const navigations: Navigation[] = [];
    const ignored: Navigation[] = [];
    // What the actions the handler runs say once done; the person hears the last one, and only if the handler succeeds.
    const said: { done?: DoneWords } = {};
    // The handler works on a copy of the view state; it is returned only when the handler succeeds.
    const cell = this.cellOf(handler!.view, ctx);
    const out = await k.serial(
      this.s.place,
      async (c) => {
        // A person's handler needs access to the instance, in an embedded part view too; what it runs is checked as it runs.
        if (!k.holdsAccess(principal, false)) throw actionRefusal();
        c.unit.stop = this.s.stopWaits.signal;
        c.unit.navigations = navigations;
        c.unit.ignoredNavigations = ignored;
        c.unit.said = said;
        const txn = new Layer();
        const view = k.workView(c, principal, [c.layer, txn]);
        const caller: Caller = { principal, surface, ...(typeof ctx.confirm === 'function' ? { confirm: ctx.confirm } : {}) };
        const frame = k.callerFrame(c, this.node, view, record, caller, { event: ctx.event ?? null }, true);
        // The handler is the outermost invocation of what it runs.
        frame.env = deepFreeze({ ...frame.env, invocation: record === '' ? null : record });
        frame.viewState = cell;
        // What the view's values, the event and the presenter's names carry is told from the definition, never from what the presenter passed.
        const site = siteLabels(this.node, pointer);
        frame.labels = { ...frame.labels, view: viewFields(this.node, handler!.view), event: fieldsOf(site?.event ?? readableLabel(this.node)) };
        if (isObject(ctx.locals)) {
          frame.locals = { ...ctx.locals };
          frame.labels = { ...frame.labels, locals: localsAt(site, this.node, Object.keys(frame.locals)) };
        }
        await execSteps(frame, handler!.steps);
        while (view.layers.length > 2) view.pop();
        k.commit(c, txn, 0, record);
        return { ok: true };
      },
      { origin, cause: () => record, suspends: true },
    );
    const final = k.auditor.record({ kind: 'handler', principal, surface, cause: record, data: { ...data, phase: 'result' }, ...(out.ok ? {} : { error: recordable(out.error) }) });
    if (!out.ok) return { ok: false, error: out.error, record: final || record };
    if (typeof ctx.navigate === 'function') {
      for (const n of navigations) {
        try {
          ctx.navigate(n.target, n.input);
        } catch {
          // A presenter that fails to navigate does not undo the work.
        }
      }
    }
    return {
      ok: true,
      record: final || record,
      viewState: cell.values,
      navigations: navigations.map((n) => ({ ...n })),
      ...(ignored.length === 0 ? {} : { ignoredNavigations: ignored.map((n) => ({ ...n })) }),
      ...(said.done === undefined ? {} : { done: { message: said.done.text, by: 'app' as const } }),
    };
  }

  /** A binding's path, resolved in the scope of its node: the root, and the names and selectors after it. */
  private bindingPath(path: string, cell: ViewStateCell, ctx: WriteContext | undefined): ResolvedSegment[] {
    const segs = this.node.model.compiler.path(path);
    if (!hasSelectors(segs)) return segs as string[];
    const at = this.scopeFor({ ...(isObject(ctx?.locals) ? { locals: ctx!.locals } : {}), view: viewRoot(cell), surface: 'visual' }, false);
    const texts = textsOf(this.node, at.scope);
    return evaluateSelectors(segs, at.scope, { questions: at.questions, ...(texts === undefined ? {} : { texts }) });
  }

  /**
   * Reads the instance's audit log as this session's principal may (core
   * section 15, "Who reads the audit log"): the owner every record; a
   * member their own invocations and what those caused on their own
   * behalf in full, the rest in outline; an agent its own invocations in
   * full, and in outline what they caused and, with full access, every
   * other record. Oldest first, or newest first with `order: 'newest'`,
   * which gives the same records reversed. Paged by a cursor (`after`,
   * `next`) that belongs to the order that gave it and survives the log
   * letting go of the record it names, and bounded (`limit`, at most
   * 500). A session that ended, or a principal that holds no access, reads
   * nothing. This is the only way a principal reads the log.
   */
  audit(query: AuditQuery = {}): AuditPage {
    const none: AuditPage = { records: [], next: null };
    if (this.gone() !== undefined) return none;
    const k = this.k;
    const reader = k.auditReader(this.principal);
    if (reader === null || query === null || typeof query !== 'object') return none;
    const limit = Number.isSafeInteger(query.limit) && (query.limit as number) > 0 ? Math.min(query.limit as number, MAX_AUDIT_PAGE) : DEFAULT_AUDIT_PAGE;
    const order = query.order === undefined ? 'oldest' : query.order;
    if (order !== 'oldest' && order !== 'newest') return { records: [], next: null, error: UNKNOWN_ORDER };
    try {
      if (typeof query.why === 'string') return { records: k.auditLog.whyFor(k.app, query.why, reader).slice(-MAX_AUDIT_PAGE), next: null };
      const filter: { kind?: AuditKind | AuditKind[]; from?: string; to?: string } = {};
      if (query.kind !== undefined) filter.kind = query.kind;
      if (typeof query.from === 'string') filter.from = query.from;
      if (typeof query.to === 'string') filter.to = query.to;
      const all = k.auditLog.readFor(k.app, reader, filter);
      const life = (id: string): boolean => {
        const e = k.auditLog.get(id);
        return e !== undefined && !('evicted' in e) && keptForLife(e);
      };
      let cursor: { lives: number; id: string } | undefined;
      if (query.after !== undefined) {
        cursor = typeof query.after === 'string' ? readCursor(query.after, order) : undefined;
        if (cursor === undefined) return { records: [], next: null, error: UNREADABLE_CURSOR };
      }
      if (order === 'newest') {
        // The same records as oldest first, reversed: a page ends where the one before it began.
        const end = cursor === undefined ? all.length : endBefore(all, cursor, life, k.auditLog.query({ app: k.app }));
        const begin = Math.max(0, end - limit);
        const records = all.slice(begin, end).reverse();
        if (begin === 0 || records.length === 0) return { records, next: null };
        let older = 0;
        for (let i = 0; i < begin; i++) if (life(all[i]!.id)) older++;
        return { records, next: `n${older}.${all[begin]!.id}` };
      }
      const start = cursor === undefined ? 0 : resumeAt(all, cursor, life, k.auditLog.query({ app: k.app }));
      const records = all.slice(start, start + limit);
      if (start + limit >= all.length || records.length === 0) return { records, next: null };
      let lives = 0;
      for (let i = 0; i < start + records.length; i++) if (life(all[i]!.id)) lives++;
      return { records, next: `${lives}.${records[records.length - 1]!.id}` };
    } catch {
      return none;
    }
  }

  /**
   * The resolution report as it stands now for this session's principal
   * (core section 14), reduced to kind, name and status for an agent
   * without full access.
   */
  currentReport(): ResolutionReport {
    if (this.gone() !== undefined) return { ok: false, items: [] };
    return this.reportNow(this.node, this.principal);
  }

  /**
   * Who uses the instance. The text does not say what a member may learn
   * of the others, so each principal learns the least: the owner every
   * person admitted; anyone else the owner's entry and their own; an agent
   * what its person would, and only with full access (an agent acting for
   * no person, the owner's entry). Persons only, in the order: the owner,
   * then by when their access was given. Paged and bounded as `audit` is.
   */
  people(query: PeopleQuery = {}): PeoplePage {
    const none: PeoplePage = { people: [], next: null };
    if (this.gone() !== undefined || query === null || typeof query !== 'object') return none;
    const k = this.k;
    const p = this.principal;
    if (p.kind === 'app' || (p.kind === 'agent' && !k.fullAccess(p))) return none;
    const limit = Number.isSafeInteger(query.limit) && (query.limit as number) > 0 ? Math.min(query.limit as number, MAX_AUDIT_PAGE) : DEFAULT_AUDIT_PAGE;
    try {
      const reader = p.kind === 'person' ? { id: p.id } : personJson(p);
      const ownerIsPerson = k.owner.kind === 'person';
      const readsAll = reader !== null && ownerIsPerson && reader.id === k.owner.id;
      const declared = Object.keys(k.root.model.definition.roles ?? {});
      const entry = (id: string, since: string): PersonEntry => {
        const who: Principal = { id, kind: 'person', roles: [], onBehalfOf: null };
        const owner = ownerIsPerson && id === k.owner.id;
        const known = k.people.get(`person:${id}`);
        return { key: `person:${id}`, id, name: owner ? k.ownerName : (known?.name ?? id), roles: [...k.grants.roles(k.app, who, declared)], owner, since };
      };
      const since = new Map<string, string>();
      for (const g of k.grants.list({ kind: 'access', app: k.app, valid: true })) {
        if (g.holder.kind !== 'person') continue;
        if (!readsAll && g.holder.id !== reader?.id && g.holder.id !== k.owner.id) continue;
        const at = since.get(g.holder.id);
        if (at === undefined || g.issuedAt < at) since.set(g.holder.id, g.issuedAt);
      }
      const installed = k.grants.instance(k.app)?.installedAt;
      if (ownerIsPerson && installed !== undefined) since.set(k.owner.id, installed);
      const all = [...since].map(([id, at]) => entry(id, at)).sort((a, b) => (a.owner !== b.owner ? (a.owner ? -1 : 1) : a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const start = typeof query.after === 'string' ? all.findIndex((e) => e.key === query.after) + 1 : 0;
      const people = all.slice(start, start + limit);
      return deepFreeze({ people, next: start + limit < all.length && people.length > 0 ? people[people.length - 1]!.key : null }) as PeoplePage;
    } catch {
      return none;
    }
  }

  /**
   * A two-way binding or a control output writing stored state or view
   * state, named by the JSON Pointer of an entry of a node's `bind` map. The
   * path comes from the definition. A binding never writes `shared` state.
   */
  async write(pointer: string, value: unknown, ctx: WriteContext): Promise<ActionResult> {
    return this.bounded(ctx?.surface ?? null, 'state', () => this.writeTaken(pointer, value, ctx));
  }

  private async writeTaken(pointer: string, value: unknown, ctx: WriteContext): Promise<ActionResult> {
    const k = this.k;
    const principal = this.principal;
    const data = { bind: typeof pointer === 'string' ? pointer.slice(0, 2048) : null, part: this.path };
    const bind = typeof pointer === 'string' ? this.node.model.binds.get(pointer) : undefined;
    const refusal = this.visualCaller(ctx) ?? (bind === undefined ? { code: 'action.forbidden', message: `${JSON.stringify(pointer)} is not a binding of ${this.node.label}` } : undefined);
    if (refusal !== undefined) {
      const record = k.auditor.record({ kind: 'state', principal, surface: ctx?.surface ?? null, data, error: refusal });
      return { ok: false, error: refusal, record };
    }
    const surface: Surface = 'visual';
    const path = bind!.path;
    const cell = this.cellOf(bind!.view, ctx);
    let root: unknown;
    try {
      root = this.node.model.compiler.path(path)[0];
    } catch {
      root = undefined;
    }
    if (root === 'view') {
      // View state belongs to the visit of the view: nothing is queued or recorded, and the presenter keeps the result.
      try {
        const segs = this.bindingPath(path, cell, ctx);
        writeViewState({ node: this.node, unit: newUnit(), rt: this.k }, cell, segs, { kind: 'set', value }, path);
      } catch (e) {
        return { ok: false, error: toAppError(e, 'expression.error'), record: '' };
      }
      return { ok: true, record: '', viewState: cell.values };
    }
    // Successive writes from one binding while the person types form one record (core section 15).
    const record = k.auditor.record({ kind: 'state', principal, surface, data, coalesce: { key: JSON.stringify(['bind', this.s.id, path]), within: 'PT1M' } });
    let entry: string | undefined;
    try {
      const segs = this.node.model.compiler.path(path);
      entry = segs[0] === 'state' && typeof segs[1] === 'string' ? segs[1] : undefined;
    } catch {
      entry = undefined;
    }
    // An error of a write to a sensitive entry may carry the value written.
    const label: Label = entryLabel(this.node, entry);
    const out = await k.serial(
      this.s.place,
      async (c) => {
        if (entry === undefined) throw new RuntimeError('state.readonly', `${path} is not stored state`);
        // Shared state changes only through actions (core section 8.1).
        if (this.node.model.entries.get(entry)?.scope === 'shared') throw new RuntimeError('state.readonly', `state.${entry} is shared and is changed only by actions`);
        // A person's binding needs access to the instance, in an embedded part view too; every refusal is the same.
        if (this.node.path.length > 0) {
          if (!k.holdsAccess(principal, false)) throw actionRefusal();
        } else {
          const auth = k.grants.authorizeResource({ app: k.app, principal, resource: entry, ...(record === '' ? {} : { cause: record }) });
          if (!auth.allowed) throw actionRefusal();
        }
        const txn = new Layer();
        const view = k.view(c.place, k.reader(principal), c.env, [c.layer, txn]);
        const frame = k.callerFrame(c, this.node, view, record, { principal, surface }, {}, false);
        // The binding's selectors see the node's names and the view.
        frame.viewState = cell;
        frame.labels = { ...frame.labels, view: viewFields(this.node, bind!.view) };
        if (isObject(ctx?.locals)) {
          frame.locals = { ...ctx.locals };
          frame.labels = { ...frame.labels, locals: localsAt(siteLabels(this.node, pointer), this.node, Object.keys(frame.locals)) };
        }
        try {
          writePath(frame, path, { kind: 'set', value });
        } catch (e) {
          // A failure of a selector may carry what the selector read.
          throw labelError(e, selectorLabel(frame, path));
        }
        // The binding's own record is the record of the change.
        k.commit(c, txn, 0, record, { quiet: true });
        return { ok: true };
      },
      { starter: this.origin(surface), cause: () => record },
    );
    if (out.ok) return { ok: true, record };
    const failed = k.auditor.record({ kind: 'state', principal, surface, cause: record, data: { ...data, phase: 'result' }, error: recordable(out.error, label) });
    return { ok: false, error: out.error, record: failed || record };
  }

  readBinding(pointer: string, ctx?: WriteContext): EvalResult {
    const refusal = this.visualCaller({ surface: 'visual' });
    if (refusal !== undefined) return { ok: false, error: refusal };
    const bind = typeof pointer === 'string' ? this.node.model.binds.get(pointer) : undefined;
    if (bind === undefined) return { ok: false, error: { code: 'action.forbidden', message: `${JSON.stringify(pointer)} is not a binding of ${this.node.label}` } };
    const cell = this.cellOf(bind.view, ctx);
    let segs: ResolvedSegment[];
    try {
      segs = this.bindingPath(bind.path, cell, ctx);
    } catch (e) {
      return { ok: false, error: toAppError(e, 'expression.error') };
    }
    const name = segs[1];
    if (typeof name !== 'string') return { ok: false, error: { code: 'state.readonly', message: `${bind.path} is not a binding path` } };
    let base: unknown;
    if (segs[0] === 'view') base = hasOwn(cell.values, name) ? cell.values[name] : hasOwn(cell.inputs, name) ? cell.inputs[name] : null;
    else if (segs[0] === 'state') base = own(this.values(), name) ?? null;
    else return { ok: false, error: { code: 'state.readonly', message: `${bind.path} is not a binding path` } };
    const r = readAt(base, segs.slice(2));
    if (!r.found) return { ok: false, error: { code: 'state.noElement', message: `${bind.path} selects no element` } };
    return { ok: true, value: r.value ?? null };
  }

  initialViewState(view: string, input?: Record<string, unknown>): ViewStateResult {
    const refusal = this.visualCaller({ surface: 'visual' });
    if (refusal !== undefined) return { ok: false, error: refusal };
    const def = typeof view === 'string' ? this.viewDef(view) : undefined;
    if (def === undefined) return { ok: false, error: { code: 'action.forbidden', message: `${JSON.stringify(view)} is not a view of ${this.node.label}` } };
    const cell = this.cellOf(view, { surface: 'visual', view: input ?? {} });
    const reader = this.k.reader(this.principal);
    const env = deepFreeze({ ...this.s.env, surface: 'visual' as const });
    const committed = this.k.view(this.s.place, reader, this.s.env);
    // A view state `initial` sees `env`, `state`, `user` and the view's inputs.
    const scope: Record<string, unknown> = {};
    define(scope, 'env', envOf(this.node, env));
    define(scope, 'state', committed.state(this.node));
    define(scope, 'user', reader.user(this.node));
    define(scope, 'view', cell.inputs);
    const questions = this.k.questions(committed, this.node, this.principal, env, undefined, this.questionCache(env));
    const state: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(cell.entries)) {
      let v: unknown = null;
      if (isObject(entry) && entry.initial !== undefined) {
        try {
          v = evalValue(this.node, entry.initial, scope, { questions });
          const problem = typeProblem(this.node.model.linked, entry.type, v);
          if (problem !== undefined) {
            this.k.diag(this.node, `the initial value of view.${name} of the view ${view} does not match its type (${problem}); it starts as null`, 'state.invalidValue');
            v = null;
          }
        } catch (e) {
          this.k.diag(this.node, `the initial value of view.${name} of the view ${view} failed: ${messageOf(e)}`, 'expression.error');
          v = null;
        }
      }
      define(state, name, v);
    }
    return { ok: true, state: deepFreeze(state) };
  }

  onConfirm(handler: (prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>): () => void {
    if (typeof handler !== 'function' || this.gone() !== undefined || this.principal.kind !== 'person') return () => {};
    this.countListener();
    this.s.confirmers.add(handler);
    return this.release(this.s.confirmers, handler);
  }

  get ended(): boolean {
    return this.gone() !== undefined;
  }

  get fullAccess(): boolean {
    return this.gone() === undefined && this.k.fullAccess(this.principal);
  }

  onEnd(listener: (end: SessionEnd) => void): () => void {
    if (typeof listener !== 'function') return () => {};
    if (this.gone() !== undefined) {
      // A session that ended already: told at once.
      try {
        listener({ reason: this.s.endReason ?? 'stopped' });
      } catch {
        // A listener that throws changes nothing.
      }
      return () => {};
    }
    this.countListener();
    this.s.endListeners.add(listener);
    return this.release(this.s.endListeners, listener);
  }

  // Grants

  /** The requests of this app's definition and the parts below it. */
  private infos(): RequestInfo[] {
    const below = new Set(this.node.all());
    return this.k.requests.filter((i) => below.has(i.node));
  }

  private info(key: string): RequestInfo | undefined {
    return typeof key === 'string' ? this.infos().find((i) => i.key === key) : undefined;
  }

  /** Whether the session's principal answers a request: its person for a personal one, the owner for the instance's. Only a person answers in the host's own interface. */
  private answers(info: RequestInfo): boolean {
    if (this.principal.kind !== 'person' || this.gone() !== undefined) return false;
    if (info.personal) return true;
    return this.principal.id === this.k.owner.id && this.k.owner.kind === 'person';
  }

  /** Who reads what this session is asked: its person's languages and kept choice. */
  private reading(): PersonLanguages {
    return personOfEnv(this.s.env) ?? personOfConfig(this.s.envConfig);
  }

  private askedOf(info: RequestInfo): PrincipalRef & { name?: string } {
    if (info.personal) return { id: this.principal.id, kind: this.principal.kind, ...(typeof this.principal.name === 'string' ? { name: this.principal.name } : {}) };
    return { id: this.k.owner.id, kind: this.k.owner.kind, name: this.k.ownerName };
  }

  grants(): RequestView[] {
    if (this.gone() !== undefined) return [];
    return this.infos().map((info) => {
      let status: RequestView['status'];
      try {
        status = statusOf(this.k.grants, this.k.app, info, this.principal);
      } catch {
        status = 'unanswered';
      }
      const view: RequestView = { key: info.key, name: info.name, part: [...info.part], personal: info.personal, required: info.required, byUse: info.byUse, contained: info.contained, ...(info.notAsked === undefined ? {} : { notAsked: info.notAsked }), status, answerable: info.status === 'declared' && this.answers(info) };
      if (status === 'held') Object.assign(view, this.allowedOf(info));
      if (info.status === 'declared') view.request = approvalFor(this.k.grants, this.k.app, info, this.askedOf(info), this.k.replaced, this.k.replacedTerms, this.k.ranOut, this.reading());
      return deepFreeze(view);
    });
  }

  /**
   * When a held request was allowed: the grant in force for it, for the
   * instance or for the session's person, issued last. Who allowed it is
   * told only when that is the session's own person or the owner, whom
   * every member already sees among the people of the instance; an
   * agent's session is told as its person would be. Anyone else is not
   * named, and neither is anyone to a session that acts for no person.
   */
  private allowedOf(info: RequestInfo): Pick<RequestView, 'allowedAt' | 'allowedBy'> {
    const k = this.k;
    const person = this.session.person;
    if (info.personal && person === null) return {};
    let g: IssuedGrant | undefined;
    try {
      const live = k.grants
        .list({ app: k.app, request: info.name, part: [...info.part], person: info.personal ? person!.id : null, valid: true })
        .filter((x) => x.revokedAt === undefined && x.kind === info.kind && x.basis === info.basis);
      g = live[live.length - 1];
    } catch {
      return {};
    }
    if (g === undefined) return {};
    const out: Pick<RequestView, 'allowedAt' | 'allowedBy'> = { allowedAt: g.issuedAt };
    const by = g.issuer;
    if (person === null || by.kind !== 'person') return out;
    const you = by.id === person.id;
    const owner = k.owner.kind === 'person' && by.id === k.owner.id;
    if (!you && !owner) return out;
    const name = owner ? k.ownerName : (k.people.get(`person:${by.id}`)?.name ?? person.name ?? by.id);
    out.allowedBy = { id: by.id, name, you };
    return out;
  }

  async ask(keys?: string[]): Promise<AskResult> {
    const result: AskResult = { asked: [], held: [], declined: [] };
    const approver = this.k.approver;
    if (approver === undefined || this.gone() !== undefined) return result;
    const wanted = Array.isArray(keys) ? new Set(keys.filter((x) => typeof x === 'string')) : undefined;
    const infos = this.infos().filter((i) => {
      if (i.status !== 'declared' || i.byUse || i.contained || !this.answers(i)) return false;
      if (wanted !== undefined && !wanted.has(i.key)) return false;
      // One question per request and answerer at a time.
      if (this.k.isAsking(i, this.principal)) return false;
      try {
        // A request whose decline stands is never asked again.
        return statusOf(this.k.grants, this.k.app, i, this.principal) === 'unanswered';
      } catch {
        return false;
      }
    });
    if (infos.length === 0) return result;
    const requests = infos.map((i) => approvalFor(this.k.grants, this.k.app, i, this.askedOf(i), this.k.replaced, this.k.replacedTerms, this.k.ranOut, this.reading()));
    result.asked = infos.map((i) => i.key);
    const work = (async (): Promise<void> => {
      let decisions: unknown;
      try {
        const meta = approverMeta(this.k.root.model.definition, this.reading());
        const answer = Promise.resolve().then(() => approver.decide(requests, { app: { ...this.k.app }, principal: this.principal, meta, moment: 'ask' }));
        decisions = await withTimeout(this.k.clock, this.k.askTimeoutMs, answer, () => new Error('no answer in time'));
      } catch {
        return;
      }
      // An answer that arrives after the session ended, or its access was taken, is not used.
      if (this.gone() !== undefined) return;
      for (const info of infos) {
        const d = own(decisions, info.key);
        // Each answer is an act that writes a record kept for life; past the bound the request stays unanswered.
        if ((d === false || approves(d)) && !this.k.takeGrantChange(this.s)) continue;
        if (d === false) {
          if (recordDecline(this.k.grants, this.k.app, info, this.principal, true, this.s.loadRecord, undefined, this.reading()) !== '' || statusOf(this.k.grants, this.k.app, info, this.principal) === 'declined') result.declined.push(info.key);
        } else if (approves(d)) {
          const r = issueAnswer(this.k.grants, this.k.app, info, d, this.principal, undefined, this.s.loadRecord, this.reading());
          if ('grant' in r) result.held.push(info.key);
        }
      }
      this.k.grantsChanged();
    })();
    // While these are at the approver, nothing puts them again: a call that needs one waits for this answer.
    for (const info of infos) this.k.markAsking(info, this.principal, work);
    await work;
    return result;
  }

  /**
   * Runs an act that writes records kept for the life of the instance,
   * within the bound on such acts per person (`maxGrantChangesPerPerson`):
   * past it the act is refused with `action.failed` and writes nothing. An
   * act that was refused for another reason does not count.
   */
  private grantChange(act: () => AnswerResult): AnswerResult {
    if (this.gone() === undefined && !this.k.takeGrantChange(this.s)) return refuseAnswer('action.failed', TOO_MANY_CHANGES);
    const r = act();
    if (!r.ok) this.k.returnGrantChange(this.s);
    return r;
  }

  allow(key: string, decision: Decision = {}): AnswerResult {
    return this.grantChange(() => this.allowNow(key, decision));
  }

  private allowNow(key: string, decision: Decision = {}): AnswerResult {
    const info = this.info(key);
    if (info === undefined || info.status !== 'declared') return refuseAnswer('grant.denied', 'there is no such request to answer');
    if (!this.answers(info)) return refuseAnswer('grant.denied', info.personal ? 'only the person it is for answers a personal request' : 'only the owner answers a request of the instance');
    if (!approves(decision)) return refuseAnswer('grant.denied', 'to decline a request, use decline');
    const r = issueAnswer(this.k.grants, this.k.app, info, decision, this.principal, undefined, this.s.loadRecord, this.reading());
    this.k.grantsChanged();
    return 'grant' in r ? { ok: true, grant: r.grant } : refuseAnswer('grant.denied', r.error);
  }

  decline(key: string): AnswerResult {
    return this.grantChange(() => this.declineNow(key));
  }

  private declineNow(key: string): AnswerResult {
    const info = this.info(key);
    if (info === undefined || info.status !== 'declared') return refuseAnswer('grant.denied', 'there is no such request to answer');
    if (!this.answers(info)) return refuseAnswer('grant.denied', info.personal ? 'only the person it is for answers a personal request' : 'only the owner answers a request of the instance');
    recordDecline(this.k.grants, this.k.app, info, this.principal, true, this.s.loadRecord, undefined, this.reading());
    this.k.grantsChanged();
    return statusOf(this.k.grants, this.k.app, info, this.principal) === 'declined' ? { ok: true } : refuseAnswer('grant.denied', 'the decline could not be recorded');
  }

  revoke(key: string, person?: PrincipalRef): AnswerResult {
    return this.grantChange(() => this.revokeNow(key, person));
  }

  private revokeNow(key: string, person?: PrincipalRef): AnswerResult {
    const info = this.info(key);
    if (info === undefined || info.status !== 'declared') return refuseAnswer('grant.denied', 'there is no such request');
    if (this.principal.kind !== 'person' || this.gone() !== undefined) return refuseAnswer('grant.denied', 'a person revokes a grant in the host\'s own interface');
    const target = info.personal ? (person ?? { id: this.principal.id, kind: 'person' as const }) : undefined;
    const own_ = target === undefined || (target.kind === 'person' && target.id === this.principal.id);
    if (this.answers(info) && own_) {
      // The one entitled to answer revokes by declining: the answer is replaced and the decline stands.
      if (statusOf(this.k.grants, this.k.app, info, this.principal) !== 'held') return refuseAnswer('grant.denied', 'no grant for this request is in force');
      recordDecline(this.k.grants, this.k.app, info, this.principal, true, this.s.loadRecord, undefined, this.reading());
      this.k.grantsChanged();
      return statusOf(this.k.grants, this.k.app, info, this.principal) === 'declined' ? { ok: true } : refuseAnswer('grant.denied', 'the grant could not be revoked');
    }
    // The owner revokes a member's personal grant with the store's revocation, which leaves it declined.
    const isOwner = this.principal.id === this.k.owner.id && this.k.owner.kind === 'person';
    if (!info.personal || !isOwner || target === undefined) return refuseAnswer('grant.denied', 'only the owner, or the person it is for, revokes this grant');
    let grants: IssuedGrant[] = [];
    try {
      grants = this.k.grants.list({ app: this.k.app, request: info.name, part: info.part, person: target.id, valid: true }).filter((g) => g.kind === 'capability');
    } catch {
      grants = [];
    }
    if (grants.length === 0) return refuseAnswer('grant.denied', 'no grant for this request is in force for that person');
    try {
      for (const g of grants) this.k.grants.revoke(g.id, this.principal, this.s.loadRecord === '' ? {} : { cause: this.s.loadRecord });
    } catch (e) {
      return refuseAnswer('grant.denied', messageOf(e));
    }
    this.k.grantsChanged();
    return { ok: true };
  }

  delegate(agent: Principal, spec: DelegationSpec = {}): AnswerResult {
    return this.grantChange(() => this.delegateNow(agent, spec));
  }

  private delegateNow(agent: Principal, spec: DelegationSpec = {}): AnswerResult {
    const to = normalizePrincipal(agent);
    if (to === undefined || to.kind !== 'agent') return refuseAnswer('grant.denied', 'access is delegated to an agent');
    if (this.principal.kind !== 'person' || this.gone() !== undefined) return refuseAnswer('grant.denied', 'a person delegates their own access');
    let parent: IssuedGrant | undefined;
    try {
      parent = this.k.grants.list({ kind: 'access', app: this.k.app, holder: this.principal.id, valid: true }).find((g) => g.holder.kind === 'person');
    } catch {
      parent = undefined;
    }
    if (parent === undefined) return refuseAnswer('grant.denied', 'the person holds no access to delegate');
    const narrowing: Record<string, unknown> = { roles: Array.isArray(spec.roles) ? [...spec.roles] : [] };
    if (spec.actions !== undefined) narrowing['actions'] = spec.actions;
    if (spec.resources !== undefined) narrowing['resources'] = spec.resources;
    if (typeof spec.expiresAt === 'string') narrowing['expiresAt'] = spec.expiresAt;
    if (typeof spec.duration === 'string') narrowing['duration'] = spec.duration;
    try {
      const grant = this.k.grants.delegate(parent.id, to, narrowing, this.principal, this.s.loadRecord === '' ? {} : { cause: this.s.loadRecord });
      // A delegation of all of the person's access, with no list of its own, is full access when theirs is (core section 6.1).
      if (spec.actions === undefined) this.k.accessMarks.markWhole(grant.id);
      return { ok: true, grant };
    } catch (e) {
      return refuseAnswer('grant.denied', messageOf(e));
    }
  }

  undelegate(agent: Principal): AnswerResult {
    return this.grantChange(() => this.undelegateNow(agent));
  }

  private undelegateNow(agent: Principal): AnswerResult {
    const to = normalizePrincipal(agent);
    if (to === undefined || this.principal.kind !== 'person' || this.gone() !== undefined) return refuseAnswer('grant.denied', 'a person takes back what they gave an agent');
    try {
      const mine = new Set(this.k.grants.list({ kind: 'access', app: this.k.app, holder: this.principal.id, valid: true }).filter((g) => g.holder.kind === 'person').map((g) => g.id));
      const theirs = this.k.grants.list({ kind: 'access', app: this.k.app, holder: to.id, valid: true }).filter((g) => g.holder.kind === to.kind && g.parent !== undefined && mine.has(g.parent));
      if (theirs.length === 0) return refuseAnswer('grant.denied', 'the person gave this agent no access');
      for (const g of theirs) this.k.grants.revoke(g.id, this.principal, this.s.loadRecord === '' ? {} : { cause: this.s.loadRecord });
      // The agent's sessions end at once.
      this.k.grantsChanged();
      return { ok: true };
    } catch (e) {
      return refuseAnswer('grant.denied', messageOf(e));
    }
  }
}
