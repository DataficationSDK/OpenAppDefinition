/**
 * Providers a host, a test or an embedding program can steer while an app
 * runs: `controlProviders` wraps a provider list so that
 *
 * - named capabilities are left unbound (connecting them fails, so the
 *   runtime reports them missing and `capabilities.<alias>.available` is
 *   false, or the load fails when one is required);
 * - while the host is offline, every provider that reaches a network or a
 *   service fails as an unreachable service would, and its events stop;
 * - an event of a capability can be delivered as its provider would deliver
 *   it, through the same subscription the runtime holds, so it meets the
 *   runtime's payload and grant checks like any other;
 * - the answer of one operation can be replaced, with a value or a failure,
 *   from then on; an interactive operation can be made to fail, never
 *   answered with a value, since only the person completes it.
 *
 * A capability is named by its alias, which addresses every connection made
 * under that alias, or by the dotted key of a part capability its parent
 * does not map (`savings.bank`), which addresses that part's connection only.
 */
import type { Linked } from '@openappdefinition/core';
import type { CapabilityProvider, EventContext, ProviderInstance } from '@openappdefinition/runtime';
import { treeBindings } from './scripted.ts';
import type { TreeBinding } from './scripted.ts';
import { CORE_CATALOG, ProviderError, hasOwn, isObject, plainJson, readConnect, readSignal, throwIfAborted } from './util.ts';

/** The message an operation fails with while the host is offline. */
export const OFFLINE_MESSAGE = 'the service could not be reached: this device has no network connection';
/** The message connecting a capability fails with when the host was told to leave it unbound. */
export const UNBOUND_MESSAGE = 'the host was started without it';

/**
 * Core contracts whose every operation reaches a network or a service. Of
 * `notify`, only `sendTo` (notifying someone else) does; the other core
 * contracts (files, media, location, clipboard, share, scheduler) act on the
 * device. Every contract outside the core catalog stands for an outside
 * service.
 */
const NETWORK_CONTRACTS = new Set(['http', 'records', 'directory']);
const NETWORK_OPERATIONS: Record<string, readonly string[]> = { notify: ['sendTo'] };

/** Whether an operation of a contract (`<catalog id>:<name>`) needs a network connection. Without an operation, whether any of its operations or events does. */
export function reachesNetwork(contractId: string, operation?: string): boolean {
  if (typeof contractId !== 'string') return true;
  if (!contractId.startsWith(`${CORE_CATALOG}:`)) return true;
  const name = contractId.slice(CORE_CATALOG.length + 1);
  if (NETWORK_CONTRACTS.has(name)) return true;
  const some = NETWORK_OPERATIONS[name];
  if (some === undefined) return false;
  return operation === undefined ? false : some.includes(operation);
}

/** A replacement answer: a value to return, or a failure with a message. */
export type ControlledAnswer = { value: unknown } | { error: string };

export interface ProviderControlOptions {
  /** Whether the host has a network connection now. Default: always. */
  online?: () => boolean;
  /** Capabilities to leave unbound, by alias or dotted part key. */
  without?: readonly string[];
}

export interface ProviderControl {
  /** The wrapped providers, to pass to `new Host({ providers })`. */
  readonly providers: CapabilityProvider[];
  /** The capabilities left unbound, as given. */
  readonly without: readonly string[];
  /**
   * Delivers an event of a capability to every live subscription made under
   * `key`, as its provider would, and returns how many listeners heard it
   * (zero when the app does not listen to that event, and while offline for
   * a capability that reaches a network). `about` names the person the
   * event concerns, as a provider says it; an event of a personal capability
   * reaches the app only with one. Throws `TypeError` when the app declares
   * no such capability or its contract has no such event, or `about` is
   * not `{ person: { id, name? } }`.
   */
  deliver(key: string, event: string, payload: unknown, about?: EventContext): number;
  /**
   * Replaces the answer of one operation from now on: `{ value }` is returned
   * (a fresh copy for every call), `{ error }` fails the call with that
   * message, `undefined` gives the provider its own answers back. While
   * offline, an operation that reaches a network still fails as unreachable.
   * Throws `TypeError` when the app declares no such capability or its
   * contract has no such operation, the answer is not one of these, or it
   * is a value for an interactive operation (which only the person
   * completes, in the host's interface).
   */
  answer(key: string, operation: string, answer: ControlledAnswer | undefined): void;
}

interface Subscription {
  contractId: string;
  alias: string;
  part: string[];
  event: string;
  listener: (payload: unknown, about?: EventContext) => void;
}

function readAbout(about: unknown): EventContext | undefined {
  if (about === undefined) return undefined;
  if (!isObject(about)) throw new TypeError('about must be { person: { id, name? } }');
  const keys = Object.keys(about);
  if (keys.length === 0) return {};
  const p = about['person'];
  if (keys.length !== 1 || !isObject(p) || typeof p['id'] !== 'string' || p['id'] === '' || p['id'].length > 256 || (p['name'] !== undefined && typeof p['name'] !== 'string')) {
    throw new TypeError('about must be { person: { id, name? } }');
  }
  return { person: typeof p['name'] === 'string' ? { id: p['id'], name: p['name'] } : { id: p['id'] } };
}

function dotted(part: readonly string[], alias: string): string {
  return [...part, alias].join('.');
}

/** Whether `key` (an alias, or a dotted part key) addresses a connection made under `alias` in `part`. */
function addresses(key: string, alias: string, part: readonly string[]): boolean {
  return key.includes('.') ? dotted(part, alias) === key : alias === key;
}

function readAnswer(answer: unknown): ControlledAnswer | undefined {
  if (answer === undefined) return undefined;
  if (!isObject(answer)) throw new TypeError('an answer is { value } or { error }');
  const keys = Object.keys(answer);
  if (keys.length === 1 && keys[0] === 'value') {
    try {
      return { value: plainJson(answer['value'] === undefined ? null : answer['value'], 'the answer') };
    } catch {
      throw new TypeError('the value of an answer must be JSON data');
    }
  }
  if (keys.length === 1 && keys[0] === 'error') {
    const e = answer['error'];
    if (typeof e !== 'string' || e.trim() === '' || e.length > 2000) throw new TypeError('the error of an answer must be a message of at most 2000 characters');
    return { error: e };
  }
  throw new TypeError('an answer is { value } or { error }');
}

/** Wraps `providers` for the definition `linked` so that a host can steer them; see the module comment. */
export function controlProviders(linked: Linked, providers: readonly CapabilityProvider[], options: ProviderControlOptions = {}): ProviderControl {
  const online = options.online ?? (() => true);
  const bindings: TreeBinding[] = treeBindings(linked);
  const known = (key: unknown): TreeBinding[] => (typeof key === 'string' && key !== '' ? bindings.filter((b) => addresses(key, b.alias, b.path)) : []);
  const without = [...(options.without ?? [])];
  for (const key of without) {
    if (known(key).length === 0) throw new TypeError(`the app declares no capability ${JSON.stringify(String(key))} that a provider is connected for`);
  }
  const unbound = (alias: string, part: readonly string[]): boolean => without.some((key) => addresses(key, alias, part));
  const answers = new Map<string, ControlledAnswer>();
  const subscriptions = new Set<Subscription>();
  const isOnline = (): boolean => {
    try {
      return online() !== false;
    } catch {
      return true;
    }
  };

  const wrapInstance = (inner: ProviderInstance, contractId: string, alias: string, part: string[]): ProviderInstance => {
    const mine = new Set<Subscription>();
    const offline = (operation?: string): boolean => !isOnline() && reachesNetwork(contractId, operation);
    const wrapped: ProviderInstance = {
      // What the connection promises stays inside the app still does: this host only replaces answers and goes offline.
      ...(inner.contained === undefined ? {} : { contained: inner.contained }),
      async call(operation, input, ctx) {
        throwIfAborted(readSignal(ctx));
        if (offline(operation)) throw new ProviderError(OFFLINE_MESSAGE);
        const replaced = answers.get(`${dotted(part, alias)}.${operation}`) ?? answers.get(`${alias}.${operation}`);
        if (replaced !== undefined) {
          if ('error' in replaced) throw new ProviderError(replaced.error);
          return structuredClone(replaced.value);
        }
        return inner.call(operation, input, ctx);
      },
      subscribe(event, listener) {
        if (typeof event !== 'string' || typeof listener !== 'function') return () => {};
        // Events from a service stop while the service cannot be reached.
        const guarded = (payload: unknown, about?: EventContext): void => {
          if (!offline()) listener(payload, about);
        };
        const s: Subscription = { contractId, alias, part, event, listener: guarded };
        subscriptions.add(s);
        mine.add(s);
        let off: (() => void) | undefined;
        try {
          const r = inner.subscribe?.(event, guarded);
          if (typeof r === 'function') off = r;
        } catch (e) {
          subscriptions.delete(s);
          mine.delete(s);
          throw e;
        }
        return () => {
          subscriptions.delete(s);
          mine.delete(s);
          off?.();
        };
      },
      dispose() {
        for (const s of mine) subscriptions.delete(s);
        mine.clear();
        inner.dispose?.();
      },
    };
    return wrapped;
  };

  const wrapped = providers.map(
    (p): CapabilityProvider => ({
      id: p.id,
      ...(p.name === undefined ? {} : { name: p.name }),
      contract: p.contract,
      version: p.version,
      ...(p.pricing === undefined ? {} : { pricing: p.pricing }),
      async connect(config, ctx) {
        const { alias, part } = readConnect(ctx);
        if (unbound(alias, part)) throw new ProviderError(UNBOUND_MESSAGE);
        const inner = await p.connect(config, ctx);
        if (!isObject(inner) || typeof (inner as { call?: unknown }).call !== 'function') return inner;
        return wrapInstance(inner, p.contract, alias, part);
      },
    }),
  );

  return {
    providers: wrapped,
    without,
    deliver(key, event, payload, about) {
      const matches = known(key).filter((b) => typeof event === 'string' && hasOwn(b.contract.interface.events ?? {}, event));
      if (matches.length === 0) throw new TypeError(`the capability ${JSON.stringify(String(key))} has no event ${JSON.stringify(String(event))}`);
      let copy: unknown;
      try {
        copy = plainJson(payload === undefined ? {} : payload, 'the payload');
      } catch {
        throw new TypeError('an event payload must be JSON data');
      }
      const context = readAbout(about);
      let heard = 0;
      for (const s of [...subscriptions]) {
        if (s.event !== event || !addresses(key, s.alias, s.part)) continue;
        if (!isOnline() && reachesNetwork(s.contractId)) continue;
        heard++;
        try {
          s.listener(structuredClone(copy), context === undefined ? undefined : structuredClone(context));
        } catch {
          // A failing listener does not stop delivery to the others.
        }
      }
      return heard;
    },
    answer(key, operation, answer) {
      const matches = known(key).filter((b) => typeof operation === 'string' && hasOwn(b.contract.interface.operations ?? {}, operation));
      if (matches.length === 0) throw new TypeError(`the capability ${JSON.stringify(String(key))} has no operation ${JSON.stringify(String(operation))}`);
      const a = readAnswer(answer);
      if (a !== undefined && 'value' in a && matches.some((b) => b.contract.interface.operations?.[operation]?.interactive === true)) {
        throw new TypeError(`${operation} asks a person for something; only the person completes it, so it cannot be given an answer`);
      }
      if (a === undefined) answers.delete(`${key}.${operation}`);
      else answers.set(`${key}.${operation}`, a);
    },
  };
}
