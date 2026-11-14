/**
 * The person behind a principal (core section 6.1): the principal itself
 * when it is a person, otherwise the person at the end of its `onBehalfOf`
 * chain, or none when the chain reaches no person.
 *
 * Every check in the grant store that depends on a person derives it here,
 * and a host builds `user.person` with the same function, so the two can
 * never disagree.
 */

import { fail } from './errors.ts';
import type { PersonRef, Principal, PrincipalKind, PrincipalRef } from './model.ts';
import { ACCESSOR, PRINCIPAL_KINDS, isId, isPlainObject, ownData, principalRefOf } from './validate.ts';

/** Longest `onBehalfOf` chain accepted, counting the principal itself. */
export const MAX_BEHALF_DEPTH = 16;

const MAX_NAME_LENGTH = 4096;

function dataMember(o: object, key: string): unknown {
  const v = ownData(o, key);
  if (v === ACCESSOR) fail('invalid', 'a principal must not hold accessor properties');
  return v;
}

/**
 * Copies a principal into plain, frozen data, reading each member exactly
 * once: `id`, `kind`, `name`, `person` and `onBehalfOf`, the chain followed
 * to at most 16 principals. A chain in which a person acts on behalf of
 * someone is malformed and refused here, for every entry point alike. `roles` is not copied: the store never trusts
 * the roles a principal presents. Every check works on the copy only, so a
 * principal that answers differently each time it is read cannot pass one
 * check as one principal and another as someone else. Throws a
 * `GrantError` with reason `invalid` for anything malformed, cyclic, too
 * deep or holding accessors.
 */
export function copyPrincipal(v: unknown): Principal {
  return copyAt(v, 0, new Set());
}

function copyAt(v: unknown, depth: number, seen: Set<unknown>): Principal {
  if (depth >= MAX_BEHALF_DEPTH) fail('invalid', 'the principal acts on behalf of too many principals');
  if (!isPlainObject(v)) fail('invalid', 'a principal must be an object');
  if (seen.has(v)) fail('invalid', 'the onBehalfOf chain of the principal forms a cycle');
  seen.add(v);
  const id = dataMember(v, 'id');
  const kind = dataMember(v, 'kind');
  const name = dataMember(v, 'name');
  const person = dataMember(v, 'person');
  const behalf = dataMember(v, 'onBehalfOf');
  if (!isId(id) || !PRINCIPAL_KINDS.includes(kind as PrincipalKind)) fail('invalid', 'a principal needs an id and a kind of person, agent or app');
  if (kind === 'person' && behalf !== null && behalf !== undefined) fail('invalid', 'a person does not act on behalf of anyone');
  const out: Principal = { id, kind: kind as PrincipalKind, roles: [], onBehalfOf: null };
  if (typeof name === 'string' && name.length <= MAX_NAME_LENGTH) out.name = name;
  if (person === null) out.person = null;
  else if (person !== undefined) {
    if (!isPlainObject(person)) fail('invalid', 'the person a principal names must be an object');
    const pid = dataMember(person, 'id');
    const pname = dataMember(person, 'name');
    if (!isId(pid)) fail('invalid', 'the person a principal names needs an id');
    out.person = { id: pid, name: typeof pname === 'string' && pname.length <= MAX_NAME_LENGTH ? pname : pid };
  }
  if (behalf !== null && behalf !== undefined) out.onBehalfOf = copyAt(behalf, depth + 1, seen);
  return Object.freeze(out);
}

/**
 * The person behind `principal`, as `user.person` gives it: `{ id, name }`,
 * where `name` is the person principal's `name` when it has a non-empty one
 * and its id otherwise; or `null` when the principal acts for no person.
 *
 * Throws a `GrantError` with reason `invalid` when the principal is
 * malformed: a member that is not an id and a kind, a chain that is cyclic
 * or longer than 16, a person who is itself acting on behalf of someone
 * (which would make "the person" ambiguous), or a `person` member that
 * disagrees with what the chain gives.
 */
export function personOf(principal: unknown): PersonRef | null {
  const found = personLink(copyPrincipal(principal));
  if (found === null) return null;
  return { id: found.ref.id, name: found.name };
}

/** As `personOf`, giving the person as a principal reference. Expects a principal already copied with `copyPrincipal`. */
export function personRefOf(principal: unknown): PrincipalRef | null {
  const found = personLink(principal);
  return found === null ? null : found.ref;
}

function personLink(principal: unknown): { ref: PrincipalRef; name: string } | null {
  if (!isPlainObject(principal)) fail('invalid', 'a principal must be an object');
  const seen = new Set<unknown>();
  let cur: unknown = principal;
  let found: { ref: PrincipalRef; name: string } | null = null;
  for (let depth = 0; cur !== null && cur !== undefined; depth++) {
    if (depth >= MAX_BEHALF_DEPTH) fail('invalid', 'the principal acts on behalf of too many principals');
    if (seen.has(cur)) fail('invalid', 'the onBehalfOf chain of the principal forms a cycle');
    seen.add(cur);
    const ref = principalRefOf(cur);
    if (ref === undefined) fail('invalid', 'a principal needs an id and a kind of person, agent or app');
    const behalf = ownData(cur as object, 'onBehalfOf');
    if (behalf === ACCESSOR) fail('invalid', 'a principal must not hold accessor properties');
    if (ref.kind === 'person') {
      if (behalf !== null && behalf !== undefined) fail('invalid', 'a person does not act on behalf of anyone');
      const name = ownData(cur as object, 'name');
      found = { ref, name: typeof name === 'string' && name.length > 0 && name.length <= MAX_NAME_LENGTH ? name : ref.id };
      break;
    }
    cur = behalf;
  }
  const claimed = ownData(principal, 'person');
  if (claimed === ACCESSOR) fail('invalid', 'a principal must not hold accessor properties');
  if (claimed !== undefined) {
    if (claimed === null) {
      if (found !== null) fail('invalid', 'the principal says it acts for no person, but its chain reaches one');
    } else {
      if (!isPlainObject(claimed) || found === null || ownData(claimed, 'id') !== found.ref.id) {
        fail('invalid', 'the person the principal names is not the person its chain reaches');
      }
    }
  }
  return found;
}
