/**
 * A host that holds everything in memory and reaches nothing of Node: the
 * host a look runs on, and the host of a page that runs a whole app by
 * itself. State, grants and the audit log live in memory stores, files in
 * the providers' in-memory file store, and time on a clock that moves only
 * when it is moved. It listens on nothing.
 *
 * Providers: the scripted providers answer from the sample document. A
 * capability the sample does not cover is served by the reference provider
 * only when it acts on the device alone (files, media, location, clipboard,
 * share, scheduler, notify.send) or is served from memory: the app's own
 * records, in a record store new for each host with its default limits, the
 * people directory, which lists the host's people, and a notification to
 * another of those people, which goes to the same outbox. Every other
 * operation that would reach a network or a service fails as unreachable,
 * with the words the reference host uses offline, and a capability whose
 * every operation does so is never connected to its real provider at all.
 * Every permission request is allowed unless the caller declines it, steps
 * that need the person are answered as cancelled unless the caller answers
 * them, the location has no source, notifications go to an outbox in memory,
 * and wakes are timed on the host's clock.
 *
 * What a Node process adds (a code runner, the host's own wording of a
 * request) is given as options; `look-host.ts` gives them for a look.
 */
import type { Linked, Registry } from '@openappdefinition/core';
import { CORE_CATALOG, OFFLINE_MESSAGE, ProviderError, providersFor, reachesNetwork } from '@openappdefinition/providers';
import type { FetchLike, InteractionHost, ProviderSet, SampleDocument } from '@openappdefinition/providers';
import { Host, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver, CapabilityProvider, Clock, CodeRunner, Decision, ExpressionCost, ProviderInstance } from '@openappdefinition/runtime';
import { LOOK_TIME_ZONE, clean, cleanLine } from './look-clean-text.ts';

/** One person the host serves. */
export interface MemoryPerson {
  id: string;
  name: string;
  /** Undefined for the owner when no roles were named: every role the app declares. */
  roles: readonly string[] | undefined;
  owner: boolean;
}

/** What the host is built for: a definition that passed its checks, linked, with the documents it was checked against. */
export interface MemorySource {
  linked: Linked;
  registry: Registry;
  sample: SampleDocument | undefined;
  /** The people of the host, the first the one it serves first. */
  people: readonly MemoryPerson[];
}

export interface MemoryHostOptions {
  /** The moment the clock shows at the start, as an ISO datetime. */
  now: string;
  /** Requests the approver declines, by key; every other request is allowed. */
  decline: ReadonlySet<string>;
  /** What the HTTP provider is given in place of the network. It is never connected for a capability the sample does not cover. */
  fetch?: FetchLike;
  /** When optional requests are put to the approver: as the app opens (`load`), or when the person's work first needs one (`later`, as the reference host asks one person). */
  askOptional: 'load' | 'later';
  /** Runs the app's code modules. Default: a runner that refuses every call with `code.unsupported`. */
  codeRunner?: CodeRunner;
  /** A request in words, as `asked` lists it. Default: `plainWording`. */
  wording?: (request: ApprovalRequest) => string;
  /**
   * The time zone, locale and host name the app is given, and the person's languages in order of preference. Default: UTC,
   * en-US, `oad-look`, and no languages (the locale alone).
   */
  env?: { timeZone?: string; locale?: string; hostName?: string; languages?: string[] };
  /** Answers the steps the person would take in the host's own interface. Each is counted in `interactions` first. Default: every one is answered as cancelled. */
  interactions?: InteractionHost;
  /** Told the cost of each evaluation of an expression of the app (`HostConfig.costs`), for a look that reports how close an expression comes to its budget. */
  costs?: (cost: ExpressionCost) => void;
}

/** Requests listed in what was asked, at most. */
export const MAX_ASKED = 64;

export interface AskedRequest {
  key: string;
  required: boolean;
  text: string;
  answer: 'allowed' | 'declined' | 'not asked' | 'given without asking';
  /**
   * Set when a host gives the request without asking anyone: why, in the host's words that complete "Not asked: ...", such as
   * that a code module runs in a sandbox, that a provider keeps what is done inside the app, or that using it is the consent.
   */
  given?: string;
}

/** Answers of the approver a look keeps, at most. */
export const MAX_DECISIONS = 400;

/** One answer of the approver: which request, whom it was put to, and how the look answered it. */
export interface Decided {
  key: string;
  person: string;
  answer: 'allowed' | 'declined';
}

export interface MemoryHost {
  host: Host;
  /** The host's clock, which moves only when it is moved; `dispose` stops it. */
  clock: LookClock;
  /** The same clock, by the name a `wait` act moves it by. */
  moving: LookClock;
  providers: ProviderSet;
  /** What the approver was asked, in order, each key once. */
  asked: AskedRequest[];
  /** How many requests were asked beyond `MAX_ASKED`. */
  askedBeyond: number;
  /** Every answer the approver gave, in order, at most `MAX_DECISIONS`: the request, the id of the person asked, and the answer. */
  decisions: Decided[];
  /** How many answers were given in all, those beyond `MAX_DECISIONS` too. */
  decided: number;
  /** Operations that failed as unreachable, as `alias.operation` (a part's as `part.alias.operation`). */
  unreachable: Set<string>;
  /** Kinds of interactive steps the app asked of the person, each with how many times. */
  interactions: Map<string, number>;
  /** The id of the person whose screen the look reads now. */
  looking: string;
  /** The notifications the app sent, in order, at most `MAX_SENT`, each with whom it went to and who was looking then. */
  sent: SentNotification[];
  /** How many notifications the app sent in all. */
  sentCount: number;
  /** Holds the sample's answers back while closed. */
  gate: Gate;
  /** Ends the code runner and every timer of the runtime and the providers. */
  dispose(): void;
}

/** Whether a timer is the runtime's own refresh of `env`, by what the runtime says it is for: the instance's, or a session's. */
export function isTick(purpose: unknown): boolean {
  return typeof purpose === 'string' && (purpose === 'instance:env' || /^session:.+:env$/s.test(purpose));
}

/**
 * The look's clock: it shows one moment and moves only when a `wait` act
 * moves it. A wait moves it from one moment something falls due to the
 * next (`moveTo`, then `fireDue`), so that what each firing set off can run
 * before the next. The runtime's own refresh of `env`, which it sets once a
 * minute and names `instance:env` or `session:<id>:env`, is not counted as
 * something falling due, and each fires at most once each time the clock
 * moves, at the moment it moved to: a wait of a year costs no more than its
 * steps, and `env` is current at each. Every other timer, whatever its
 * delay, falls due at its moment. Once stopped, it fires nothing and sets
 * no more timers.
 */
export class LookClock implements Clock {
  private ms: number;
  private nextId = 1;
  private stopped = false;
  private readonly timers = new Map<number, { id: number; due: number; fn: () => void; tick: boolean }>();
  private readonly listeners = new Set<(due: number) => void>();
  /** Timers fired that were not the refresh of `env`. */
  fired = 0;
  /** Refreshes of `env` fired. */
  ticks = 0;

  constructor(start: string) {
    const ms = Date.parse(start);
    if (!Number.isFinite(ms)) throw new TypeError('the look needs a valid start datetime');
    this.ms = ms;
  }

  now(): string {
    return isoFromMs(this.ms);
  }

  /** The moment the clock shows, in ms since the epoch. */
  get time(): number {
    return this.ms;
  }

  setTimer(fn: () => void, delayMs: number, purpose?: string): unknown {
    if (this.stopped) return undefined;
    const id = this.nextId++;
    const delay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
    const tick = isTick(purpose);
    this.timers.set(id, { id, due: this.ms + delay, fn, tick });
    if (!tick) {
      for (const listener of this.listeners) {
        try {
          listener(this.ms + delay);
        } catch {
          // A listener that fails changes nothing for the timer.
        }
      }
    }
    return id;
  }

  /** Calls `listener` with the moment it falls due each time a timer that is not a refresh of `env` is set, until the returned function is called. */
  listen(listener: (due: number) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Ends every timer and sets no more. */
  stop(): void {
    this.stopped = true;
    this.timers.clear();
    this.listeners.clear();
  }

  clearTimer(handle: unknown): void {
    if (typeof handle === 'number') this.timers.delete(handle);
  }

  /** The earliest moment something falls due (a timer that is not a refresh of `env`), in ms, or undefined. */
  nextThing(): number | undefined {
    let best: number | undefined;
    for (const t of this.timers.values()) if (!t.tick && (best === undefined || t.due < best)) best = t.due;
    return best;
  }

  /** The timers that are not a refresh of `env`, by id, with the moment each falls due. */
  things(): Map<number, number> {
    const out = new Map<number, number>();
    for (const t of this.timers.values()) if (!t.tick) out.set(t.id, t.due);
    return out;
  }

  /**
   * Moves the clock to `to`, no earlier than now and no later than the next
   * thing that falls due, and fires each refresh of `env` due by then once.
   */
  moveTo(to: number): void {
    if (!Number.isFinite(to) || to < this.ms) return;
    this.ms = to;
    const due = [...this.timers.values()].filter((t) => t.tick && t.due <= to).sort((a, b) => a.due - b.due || a.id - b.id);
    for (const t of due) {
      if (!this.timers.delete(t.id)) continue;
      this.ticks++;
      t.fn();
    }
  }

  /** Fires every timer that is not a refresh of `env` and is due by now, in the order they fall due, those set while it fires included; returns how many fired. */
  fireDue(max: number): number {
    let n = 0;
    while (n < max) {
      let next: { id: number; due: number; fn: () => void; tick: boolean } | undefined;
      for (const t of this.timers.values()) {
        if (t.tick || t.due > this.ms) continue;
        if (next === undefined || t.due < next.due || (t.due === next.due && t.id < next.id)) next = t;
      }
      if (next === undefined) break;
      this.timers.delete(next.id);
      n++;
      this.fired++;
      next.fn();
    }
    return n;
  }
}

function isoFromMs(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.endsWith('.000Z') ? `${iso.slice(0, -5)}Z` : iso;
}

/** Notifications kept for the notes, at most. */
export const MAX_SENT = 10;

export interface SentNotification {
  title: string;
  body?: string;
  /** Whom it went to, by person id. */
  to: string;
  /** Whose screen the look read when it was sent. */
  looking: string;
}

/** Every role the app and its parts declare, sorted: the roles of an owner whose roles are not named, as the reference host gives them. */
export function declaredRoles(linked: Linked): string[] {
  const out = new Set<string>();
  const visit = (l: Linked, depth: number): void => {
    const roles = (l.definition as { roles?: unknown }).roles;
    if (roles !== null && typeof roles === 'object') for (const name of Object.keys(roles)) out.add(name);
    if (depth < 16) for (const part of Object.values(l.parts ?? {})) visit(part, depth + 1);
  };
  visit(linked, 0);
  return [...out].sort();
}

/** The people of the look's directory, each with their id, name and roles, as the reference host lists them. */
function directoryPeople(source: MemorySource): { id: string; name: string; roles: string[] }[] {
  const declared = declaredRoles(source.linked);
  return source.people.map((p) => ({ id: p.id, name: p.name, roles: p.owner && p.roles === undefined ? declared : [...(p.roles ?? [])] }));
}

/** Contracts a look serves from memory, though on a device they reach a service: the app's own records and the people directory. */
const IN_MEMORY = new Set([`${CORE_CATALOG}:records`, `${CORE_CATALOG}:directory`]);

/**
 * Operations a look serves from memory, though on a device they reach a
 * service: a notification to another of the look's people goes to the
 * look's outbox, and the provider refuses anyone who is not one of them.
 */
const IN_MEMORY_OPERATIONS: Readonly<Record<string, readonly string[]>> = { [`${CORE_CATALOG}:notify`]: ['sendTo'] };

function inMemory(contractId: string, operation: string | undefined): boolean {
  return IN_MEMORY.has(contractId) || (operation !== undefined && (IN_MEMORY_OPERATIONS[contractId]?.includes(operation) ?? false));
}

/** Whether a look fails an operation of this contract (every one, without `operation`) as unreachable when the sample does not answer for it. */
export function unreachableInLook(contractId: string, operation?: string): boolean {
  return !inMemory(contractId, operation) && reachesNetwork(contractId, operation);
}

/** A network that answers nothing: every request fails before it is made. */
const NO_NETWORK: FetchLike = () => Promise.reject(new Error('a look reaches no network'));

function dotted(part: readonly string[], alias: string): string {
  return [...part, alias].join('.');
}

/** The alias and part path a provider is connected under, read defensively. */
function connectedUnder(ctx: unknown): { alias: string; part: string[] } {
  const c = (ctx !== null && typeof ctx === 'object' ? ctx : {}) as { alias?: unknown; part?: unknown };
  const alias = typeof c.alias === 'string' ? c.alias : '';
  const part = Array.isArray(c.part) && c.part.every((p) => typeof p === 'string') ? [...(c.part as string[])] : [];
  return { alias, part };
}

/** An instance that fails every operation as unreachable and delivers no event. */
function unreachableInstance(key: string, failed: (what: string) => void): ProviderInstance {
  return {
    call(operation) {
      failed(`${key}.${String(operation)}`);
      return Promise.reject(new ProviderError(OFFLINE_MESSAGE));
    },
    subscribe() {
      return () => {};
    },
    dispose() {},
  };
}

/**
 * The providers as a look serves them: a connection the sample covers goes
 * to the scripted provider; any other fails each operation that reaches a
 * network or a service, and is not connected to the real provider when
 * every one of its operations would.
 */
/** Holds the sample's answers back until it is opened; opened for good once the look ends. */
export class Gate {
  private open = true;
  private waiting: (() => void)[] = [];
  /** How many calls waited, in all. */
  held = 0;
  /** The capabilities whose answers were held, by alias, at most 8. */
  readonly from = new Set<string>();

  close(): void {
    this.open = false;
  }

  release(): void {
    this.open = true;
    const all = this.waiting;
    this.waiting = [];
    for (const go of all) go();
  }

  /** Resolves at once while open, otherwise when it opens. */
  pass(alias: string): Promise<void> {
    if (this.open) return Promise.resolve();
    this.held++;
    if (this.from.size < 8) this.from.add(clean(alias, 120));
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

/** An instance whose operations wait for the gate before they are answered. */
function heldInstance(inner: ProviderInstance, gate: Gate, alias: string): ProviderInstance {
  const out: ProviderInstance = {
    ...(inner.contained === undefined ? {} : { contained: inner.contained }),
    async call(operation, input, ctx) {
      await gate.pass(alias);
      return inner.call(operation, input, ctx);
    },
    dispose() {
      inner.dispose?.();
    },
  };
  if (typeof inner.subscribe === 'function') out.subscribe = (event, listener) => inner.subscribe!(event, listener);
  return out;
}

function offlineProviders(providers: readonly CapabilityProvider[], covers: (alias: string, part: string[]) => boolean, failed: (what: string) => void, gate: Gate): CapabilityProvider[] {
  return providers.map(
    (p): CapabilityProvider => ({
      id: p.id,
      ...(p.name === undefined ? {} : { name: p.name }),
      contract: p.contract,
      version: p.version,
      ...(p.pricing === undefined ? {} : { pricing: p.pricing }),
      async connect(config, ctx) {
        const { alias, part } = connectedUnder(ctx);
        // The sample answers, once the gate lets it: a look holds the first answers back to read the screen before them.
        if (covers(alias, part)) return heldInstance(await p.connect(config, ctx), gate, dotted(part, alias));
        const key = dotted(part, alias);
        if (IN_MEMORY.has(p.contract)) return p.connect(config, ctx);
        if (reachesNetwork(p.contract)) return unreachableInstance(key, failed);
        const inner = await p.connect(config, ctx);
        const wrapped: ProviderInstance = {
          ...(inner.contained === undefined ? {} : { contained: inner.contained }),
          call(operation, input, callCtx) {
            if (reachesNetwork(p.contract, operation) && !inMemory(p.contract, String(operation))) {
              failed(`${key}.${String(operation)}`);
              return Promise.reject(new ProviderError(OFFLINE_MESSAGE));
            }
            return inner.call(operation, input, callCtx);
          },
          dispose() {
            inner.dispose?.();
          },
        };
        if (typeof inner.subscribe === 'function') wrapped.subscribe = (event, listener) => inner.subscribe!(event, listener);
        return wrapped;
      },
    }),
  );
}


/** Lines of a worded request, each cleaned, empty ones dropped. */
export function requestLines(text: string): string {
  return text
    .split('\n')
    .map((l) => cleanLine(l.trim(), 800))
    .filter((l) => l !== '')
    .join('\n');
}

/** A request in plain words: its key and its reason, cleaned. */
export function plainWording(r: ApprovalRequest): string {
  return requestLines(`${clean(r.key, 200)}: ${clean(r.reason, 600)}`);
}

/** The error a code runner that runs nothing rejects with. */
class CodeUnsupported extends Error {
  readonly code = 'code.unsupported';
}

/**
 * A code runner that runs nothing: every call is refused with
 * `code.unsupported`. It has no `validate`, so that a module is refused when
 * it is called rather than when the app opens.
 */
export function refusingCodeRunner(): CodeRunner {
  return {
    run() {
      return Promise.reject(new CodeUnsupported('this host runs no code modules'));
    },
  };
}

/** Builds a host that holds everything in memory, for a source that passed its checks. */
export function memoryHost(source: MemorySource, options: MemoryHostOptions): MemoryHost {
  const moving = new LookClock(options.now);
  const clock = moving;
  const asked: AskedRequest[] = [];
  const decisions: Decided[] = [];
  let decided = 0;
  const unreachable = new Set<string>();
  const interactions = new Map<string, number>();
  let askedBeyond = 0;
  let ids = 0;
  // Every step the person would take in the host's own interface is counted, then answered as the caller answers it: as cancelled unless told otherwise.
  const steps: InteractionHost = {
    ask(request) {
      const kind = (request as { interaction?: { kind?: unknown } } | null)?.interaction?.kind;
      if (typeof kind === 'string') {
        const k = clean(kind, 40);
        const n = interactions.get(k);
        if (n !== undefined) interactions.set(k, Math.min(n + 1, Number.MAX_SAFE_INTEGER));
        else if (interactions.size < 16) interactions.set(k, 1);
      }
      return options.interactions === undefined ? { done: false } : options.interactions.ask(request);
    },
  };
  const people = source.people.map((p) => p.id);
  const providers = providersFor(source.linked, {
    clock,
    newId: () => `look-${++ids}`,
    interactions: steps,
    http: { fetch: options.fetch ?? NO_NETWORK },
    // Kept in memory and delivered to nobody; only the people of the look may be named.
    // Notifications go to an outbox in memory and the page shows them: none leaves the app.
    notify: { canNotify: (to: string, from: { id: string }) => to === from.id || people.includes(to), shownInside: true },
    // The directory lists the people of the look, and nobody else, as the reference host lists the people it was started with.
    directory: { people: directoryPeople(source) },
    ...(source.sample === undefined ? {} : { sample: source.sample }),
  });
  const failed = (what: string): void => {
    if (unreachable.size < 32) unreachable.add(clean(what, 200));
  };
  const gate = new Gate();
  const wrapped = offlineProviders(providers.providers, (alias, part) => providers.scripted.covers(alias, part), failed, gate);
  // Shared among several people, the reference host puts the instance's optional requests to the owner as the app opens,
  // and leaves a person's own optional requests until their own act first needs them.
  const shared = source.people.length > 1 && options.askOptional === 'later';
  const words = options.wording ?? plainWording;
  const approver: Approver = {
    async decide(requests, ctx) {
      const out: Record<string, Decision> = {};
      const moment = (ctx as { moment?: unknown } | undefined)?.moment;
      const opening = moment === undefined || moment === 'load' || moment === 'update';
      for (const r of Array.isArray(requests) ? requests : []) {
        if (shared && opening && r !== null && typeof r === 'object' && r.required !== true && (r as { personal?: unknown }).personal === true) continue;
        if (r === null || typeof r !== 'object' || typeof r.key !== 'string') continue;
        const declined = options.decline.has(r.key);
        out[r.key] = declined ? false : {};
        decided++;
        const person = (ctx as { principal?: { id?: unknown } } | undefined)?.principal?.id;
        if (decisions.length < MAX_DECISIONS) decisions.push({ key: clean(r.key, 200), person: typeof person === 'string' ? person : '', answer: declined ? 'declined' : 'allowed' });
        if (asked.some((a) => a.key === r.key)) continue;
        if (asked.length >= MAX_ASKED) {
          askedBeyond++;
          continue;
        }
        asked.push({ key: clean(r.key, 200), required: r.required === true, text: words(r), answer: declined ? 'declined' : 'allowed' });
      }
      return out;
    },
  };
  const sent: SentNotification[] = [];
  let sentCount = 0;
  const state = { looking: source.people[0]?.id ?? '' };
  // Each notification the app sends is kept, cleaned and cut, for the notes; it reaches nobody.
  providers.reference.notify?.onNotification((n) => {
    sentCount++;
    if (sent.length >= MAX_SENT) return;
    const body = typeof n.body === 'string' && n.body !== '' ? clean(n.body, 200) : undefined;
    sent.push({ title: clean(n.title, 200), ...(body === undefined ? {} : { body }), to: clean(n.to, 200), looking: state.looking });
  });
  const runner = options.codeRunner ?? refusingCodeRunner();
  const host = new Host({
    registry: source.registry,
    providers: wrapped,
    approver,
    storage: new MemoryStorage(),
    codeRunner: runner,
    clock,
    random: new SeededRandom(1),
    isHostReference: providers.isHostReference,
    fileRefs: providers.files,
    // Fixed unless the caller says otherwise, so that the same look gives the same text on every machine.
    env: { timezone: options.env?.timeZone ?? LOOK_TIME_ZONE, locale: options.env?.locale ?? 'en-US', online: true, host: { name: options.env?.hostName ?? 'oad-look', version: '0.2.0' }, ...(options.env?.languages === undefined ? {} : { languages: options.env.languages }) },
    surfaces: ['visual'],
    // Optional requests are asked when an act first needs one, as the reference host asks one person, unless the caller wants them all at once.
    askOptional: shared ? 'load' : options.askOptional,
    ...(options.costs === undefined ? {} : { costs: options.costs }),
  });
  return {
    host,
    clock,
    moving,
    providers,
    asked,
    get askedBeyond() {
      return askedBeyond;
    },
    decisions,
    get decided() {
      return decided;
    },
    unreachable,
    interactions,
    get looking() {
      return state.looking;
    },
    set looking(id: string) {
      state.looking = id;
    },
    sent,
    get sentCount() {
      return sentCount;
    },
    gate,
    dispose() {
      gate.release();
      clock.stop();
      runner.dispose?.();
    },
  };
}
