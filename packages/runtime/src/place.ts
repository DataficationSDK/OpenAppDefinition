/**
 * Where values are kept, and who acts (core sections 6.4.4 and 7).
 *
 * A *place* is whose values a piece of work reads and writes: one person
 * (or a principal acting for no person, which stands in a person's place),
 * on one device, in one session, or with no session. Every unit of work runs
 * at exactly one place, chosen by the table of who acts:
 *
 * - `shared` values are the instance's, the same at every place;
 * - `user` values and sourced values are the place's person's;
 * - `device` values are the person's on the session's device;
 * - `session` values are the session's.
 *
 * With no session, `session` and `device` entries hold their initial values:
 * a write to them is seen by the rest of that work and then dropped.
 *
 * Committed values are kept in *slots*, one per node and scope owner, keyed
 * by `slotKey`: the JSON of `["shared"]`, `["user", person]`,
 * `["device", person, device]` or `["session", session id]`, so two places
 * never share a key whatever characters their ids hold. A key is never
 * parsed: each slot keeps the place it belongs to.
 */
import { copyPrincipal, personOf } from '@openappdefinition/grants';
import type { PersonRef, Principal, PrincipalRef } from '@openappdefinition/grants';
import type { FlowMeta, SourceStatus } from './state.ts';
import { deepFreeze } from './util.ts';

export interface Place {
  /** Whose values: `person:<id>`, or `agent:<id>` for a principal acting for no person. */
  readonly key: string;
  /** The person, or the principal standing in for one. */
  readonly owner: PrincipalRef;
  /** The person's name, for `user.person` and `user.onBehalfOf`. */
  readonly name: string;
  /** Whether `owner` is a person. */
  readonly isPerson: boolean;
  /**
   * The device: the session's, or, for work with no session on a value kept
   * on one device (a flow timer over a `device` collection), that device.
   * Null otherwise.
   */
  readonly device: string | null;
  /** The session id, or null for work with no session. */
  readonly session: string | null;
}

/** Committed values of one node for one scope owner. */
export interface Slot {
  readonly scope: Scope;
  /** The place whose values these are, with no session for `user` and `device` slots; null for the shared slot. */
  readonly place: Place | null;
  /** Stored values (and, in a user slot, sourced values) by entry name. Frozen. */
  readonly values: Map<string, unknown>;
  /** Singleton flow states (shared slot only). */
  readonly flows: Map<string, string>;
  /** Flow bookkeeping, by flow name, for flows whose collection lives in this slot (and singletons, in the shared slot). */
  readonly flowMeta: Map<string, Readonly<Record<string, FlowMeta>>>;
  /** Status of sourced entries (user slot). */
  readonly sources: Map<string, SourceStatus>;
  /** Storage version of each persisted entry, internal ones included (`null`: nothing stored yet). */
  readonly versions: Map<string, string | null>;
  /** Last value read from or written to storage, the base of a merge. */
  readonly bases: Map<string, unknown>;
}

export function emptySlot(scope: Scope, place: Place | null): Slot {
  return { scope, place, values: new Map(), flows: new Map(), flowMeta: new Map(), sources: new Map(), versions: new Map(), bases: new Map() };
}

/** The slot key of the shared slot. */
export const SHARED = JSON.stringify(['shared']);

/** The key of a person's `user` slot. */
export function userSlot(personKey: string): string {
  return JSON.stringify(['user', personKey]);
}

/** The key of a person's `device` slot on one device. */
export function deviceSlot(personKey: string, device: string): string {
  return JSON.stringify(['device', personKey, device]);
}

/** The key of a session's slot. */
export function sessionSlot(session: string): string {
  return JSON.stringify(['session', session]);
}

/** The place a slot's values belong to, without the session (for `user` and `device` slots). */
export function slotPlace(scope: Scope, place: Place): Place | null {
  if (scope === 'shared') return null;
  if (scope === 'session') return place;
  return deepFreeze({ ...place, session: null, device: scope === 'device' ? place.device : null });
}

export type Scope = 'session' | 'device' | 'user' | 'shared';

/** The slot a scope's values live in at a place, or null when the place has none (no session). */
export function slotKey(scope: Scope, place: Place): string | null {
  switch (scope) {
    case 'shared':
      return SHARED;
    case 'user':
      return userSlot(place.key);
    case 'device':
      return place.device === null ? null : deviceSlot(place.key, place.device);
    case 'session':
      return place.session === null ? null : sessionSlot(place.session);
  }
}

/** The string that names a principal standing in a person's place. */
export function refKey(ref: PrincipalRef): string {
  return `${ref.kind}:${ref.id}`;
}

/**
 * Who a principal's values belong to: its person, or, when it acts for no
 * person, the principal itself. Throws on a malformed principal.
 */
export function standIn(principal: Principal): { owner: PrincipalRef; name: string; isPerson: boolean; person: PersonRef | null } {
  const copy = copyPrincipal(principal);
  const person = personOf(copy);
  if (person !== null) return { owner: { id: person.id, kind: 'person' }, name: person.name, isPerson: true, person };
  return { owner: { id: copy.id, kind: copy.kind }, name: copy.name ?? copy.id, isPerson: false, person: null };
}

/** The place of a principal, on a device and in a session (or with neither). */
export function placeOf(principal: Principal, device: string | null, session: string | null): Place {
  const s = standIn(principal);
  return deepFreeze({ key: refKey(s.owner), owner: { ...s.owner }, name: s.name, isPerson: s.isPerson, device: session === null ? null : device, session });
}

/** The place of a person or standing-in principal given by reference, with no session (and, when given, on one device). */
export function placeOfRef(owner: PrincipalRef, name: string, device: string | null = null): Place {
  return deepFreeze({ key: refKey(owner), owner: { ...owner }, name, isPerson: owner.kind === 'person', device, session: null });
}

/**
 * The principal the app acts for at a place: the person, or the principal
 * standing in for one. For a person this is a plain person principal; for
 * a principal acting for no person it is that principal as presented.
 */
export function behalfOf(place: Place, standingIn?: Principal): Principal {
  if (place.isPerson) return { id: place.owner.id, kind: 'person', name: place.name, roles: [], onBehalfOf: null };
  if (standingIn !== undefined) return standingIn;
  return { id: place.owner.id, kind: place.owner.kind, name: place.name, roles: [], onBehalfOf: null };
}

/**
 * The app principal (core section 6.4.4) acting on behalf of someone, as
 * the grant store and providers see it: it carries the instance's app id,
 * also for work inside a part.
 */
export function appPrincipal(appId: string, name: string, onBehalfOf: Principal): Principal {
  return { id: appId, kind: 'app', name, roles: [], onBehalfOf };
}
