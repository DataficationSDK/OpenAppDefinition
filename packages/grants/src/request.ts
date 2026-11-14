/**
 * Grant requests and their attenuation. A request is an upper bound: every
 * narrowing step may only remove scopes, shorten (or add) the list of
 * operations, add conditions, lower the rate or shorten the duration.
 */

import { fail } from './errors.ts';
import type { Attenuation, GrantRequest, Rate } from './model.ts';
import { durationNoLonger } from './time.ts';
import {
  isName,
  isPlainObject,
  isScope,
  isText,
  onlyKeys,
  own,
  readDuration,
  readRate,
  readUniqueList,
} from './validate.ts';
import { checkWhere, combineWhere } from './where.ts';

/**
 * True when `child` permits no more uses than `parent` in every window:
 * no higher count over a window that is no shorter. A window of `child`
 * at least as long as `parent`'s contains every window of `parent`.
 */
export function rateNoLooser(child: Rate, parent: Rate): boolean {
  return child.count <= parent.count && durationNoLonger(parent.per, child.per);
}

/** Validates an untrusted request and returns a normalized copy. */
export function readRequest(request: unknown): GrantRequest {
  if (!isPlainObject(request)) fail('invalid', 'a grant request must be an object');
  onlyKeys(request, ['capability', 'code', 'scopes', 'operations', 'reason', 'where', 'rate', 'duration', 'required'], 'grant request');
  const capability = own(request, 'capability');
  const code = own(request, 'code');
  if ((capability === undefined) === (code === undefined)) fail('invalid', 'a grant request names exactly one of capability or code');
  const reason = own(request, 'reason');
  if (!isText(reason)) fail('invalid', 'a grant request needs a non-empty reason');
  const out: GrantRequest = { reason };
  if (capability !== undefined) {
    if (!isName(capability)) fail('invalid', 'the capability of a grant request must be a name');
    out.capability = capability;
    out.scopes = readUniqueList(own(request, 'scopes'), isScope, 'scopes', { nonEmpty: true });
    const operations = own(request, 'operations');
    if (operations !== undefined) out.operations = readUniqueList(operations, isName, 'operations', { nonEmpty: true });
    const where = own(request, 'where');
    if (where !== undefined) out.where = checkWhere(where, 'where');
  } else {
    if (!isName(code)) fail('invalid', 'the code of a grant request must be a name');
    out.code = code;
    if (own(request, 'scopes') !== undefined) fail('invalid', 'a code request must not have scopes');
    if (own(request, 'operations') !== undefined) fail('invalid', 'a code request must not have operations');
    if (own(request, 'where') !== undefined) fail('invalid', 'a code request must not have where');
  }
  const rate = own(request, 'rate');
  if (rate !== undefined) out.rate = readRate(rate, 'rate');
  const duration = own(request, 'duration');
  if (duration !== undefined) out.duration = readDuration(duration, 'duration');
  const required = own(request, 'required');
  if (required !== undefined) {
    if (typeof required !== 'boolean') fail('invalid', 'required must be a boolean');
    out.required = required;
  }
  return out;
}

/** A validated narrowing: the fields of an attenuation or of an approving decision. */
export interface Narrowing {
  scopes?: string[];
  operations?: string[];
  where?: string;
  rate?: Rate;
  duration?: string;
}

/**
 * Validates an attenuation or decision against a validated request. Throws
 * `widen` for any attempt to exceed the request, and `invalid` for
 * malformed input. Returns `null` for `false`.
 */
export function readNarrowing(request: GrantRequest, attenuation: unknown, what: string): Narrowing | null {
  if (attenuation === false) return null;
  if (attenuation === undefined) return {};
  if (!isPlainObject(attenuation)) fail('invalid', `${what} must be false or an object`);
  onlyKeys(attenuation, ['scopes', 'operations', 'where', 'rate', 'duration'], what, 'widen');
  const out: Narrowing = {};
  const scopes = own(attenuation, 'scopes');
  const operations = own(attenuation, 'operations');
  const where = own(attenuation, 'where');
  if (request.code !== undefined) {
    if (scopes !== undefined) fail('invalid', `${what} cannot set scopes on a code request`);
    if (operations !== undefined) fail('invalid', `${what} cannot set operations on a code request`);
    if (where !== undefined) fail('invalid', `${what} cannot set where on a code request`);
  }
  if (operations !== undefined) {
    const list = readUniqueList(operations, isName, `${what}.operations`, { nonEmpty: true });
    // A request without a list covers every operation within its scopes, so any list narrows it.
    if (request.operations !== undefined) {
      for (const o of list) {
        if (!request.operations.includes(o)) fail('widen', `${what} adds the operation ${JSON.stringify(o)}, which was not requested`);
      }
    }
    out.operations = list;
  }
  if (scopes !== undefined) {
    const list = readUniqueList(scopes, isScope, `${what}.scopes`, { nonEmpty: true });
    for (const s of list) {
      if (!(request.scopes ?? []).includes(s)) fail('widen', `${what} adds the scope ${JSON.stringify(s)}, which was not requested`);
    }
    out.scopes = list;
  }
  if (where !== undefined) out.where = checkWhere(where, `${what}.where`);
  const rate = own(attenuation, 'rate');
  if (rate !== undefined) {
    const r = readRate(rate, `${what}.rate`);
    if (request.rate !== undefined && !rateNoLooser(r, request.rate)) {
      fail('widen', `${what} sets a rate of ${r.count} per ${r.per}, which is looser than the requested ${request.rate.count} per ${request.rate.per}`);
    }
    out.rate = r;
  }
  const duration = own(attenuation, 'duration');
  if (duration !== undefined) {
    const d = readDuration(duration, `${what}.duration`);
    if (request.duration !== undefined && !durationNoLonger(d, request.duration)) {
      fail('widen', `${what} sets a duration of ${d}, which may be longer than the requested ${request.duration}`);
    }
    out.duration = d;
  }
  return out;
}

/**
 * Applies a parent's attenuation to a part's request (core section 13):
 * fewer scopes, a shorter `operations` list, an added `where` (joined to the
 * part's by logical and), a lower rate or a shorter duration. `false`
 * declines and yields `null`; `undefined` leaves the request as it is. The
 * result never exceeds the request: an attempt to widen it throws a
 * `GrantError` with reason `widen`.
 */
export function attenuateRequest(request: GrantRequest, attenuation: Attenuation | undefined): GrantRequest | null {
  const base = readRequest(request);
  const n = readNarrowing(base, attenuation, 'attenuation');
  if (n === null) return null;
  const out: GrantRequest = { ...base };
  if (n.scopes !== undefined) out.scopes = n.scopes;
  if (n.operations !== undefined) out.operations = n.operations;
  if (n.where !== undefined) out.where = combineWhere(base.where, n.where, 'where');
  if (n.rate !== undefined) out.rate = n.rate;
  if (n.duration !== undefined) out.duration = n.duration;
  return out;
}
