/**
 * Reference provider for `org.openappdefinition.core:directory`: an
 * in-memory directory of people with roles and managers. The directory is
 * the organization's, so every app instance connected to one provider sees
 * the same people.
 *
 * Who `me` is: the person the call is made for (`CallContext.person`, the
 * person of the acting principal). Agents and the app are never `me`. A
 * call made for no person, or for a person who is not in the directory,
 * fails from `me` and from `manager` without `of`.
 *
 * The contract has the `multiUser` trait: the directory supplies identity
 * and roles for every person it lists, and a host that takes an app's roles
 * from it reads them with `rolesOf` and decides how they map onto the app's
 * roles (core section 6.4.3).
 */
import type { CapabilityProvider, PersonRef, Principal, ProviderInstance } from '@openappdefinition/runtime';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  fail,
  readConnect,
  readInput,
  readInteger,
  readPerson,
  readSignal,
  readString,
  throwIfAborted,
  DEFAULT_PROVIDER_NAMES,
  providerName,
} from './util.ts';

/** One person in the directory. */
export interface Person {
  id: string;
  name: string;
  roles?: string[];
  /** Id of this person's manager. */
  manager?: string;
}

export interface DirectoryOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "People listed in this host's directory". */
  name?: string;
  people?: Person[];
}

export interface DirectoryProvider extends CapabilityProvider {
  /** The directory's entry for a person (by id), as `me` gives it, or undefined when they are not listed. */
  whoIs(person: PersonRef | string): Principal | undefined;
  /** The roles the directory assigns a person, or undefined when they are not listed. */
  rolesOf(person: string): string[] | undefined;
}

const ID = { min: 1, max: 256, singleLine: true };

/** Most people a sample document may list for one directory, the characters of a name and the roles of a person. */
export const SAMPLE_PEOPLE_LIMITS = Object.freeze({ maxPeople: 1000, maxName: 200, maxRoles: 50 });

/** Text of 1 to `max` characters with no line breaks or other control characters. */
function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length >= 1 && [...value].length <= max && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value);
}

/**
 * The problems of a list of people as a sample document gives them for a
 * directory, each with the place in the list it concerns (`3.manager`, or
 * empty for the list): plain objects with an `id` (1 to 256 characters), a
 * `name` (1 to 200), optional `roles` (at most 50 names) and an optional
 * `manager`, the id of another person of the list. Every id is listed once,
 * and the list holds at most 1000 people.
 */
export function peopleProblems(list: unknown): { at: string; message: string }[] {
  const { maxPeople, maxName, maxRoles } = SAMPLE_PEOPLE_LIMITS;
  if (!Array.isArray(list)) return [{ at: '', message: 'the people must be a list, each { "id", "name", "roles", "manager" }, such as [{ "id": "u-1", "name": "Ana Silva", "manager": "u-2" }]' }];
  if (list.length > maxPeople) return [{ at: '', message: `a directory lists at most ${maxPeople} people, and this list has ${list.length}; give fewer` }];
  const problems: { at: string; message: string }[] = [];
  const first = new Map<string, number>();
  list.forEach((p, i) => {
    if (p === null || typeof p !== 'object' || Array.isArray(p)) {
      problems.push({ at: `${i}`, message: 'each person must be an object with an id and a name' });
      return;
    }
    const entry = p as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (!['id', 'name', 'roles', 'manager'].includes(key)) problems.push({ at: `${i}.${key}`, message: 'a person has an id, a name, roles and a manager, and nothing else; remove this field' });
    }
    if (!isText(entry['id'], 256)) problems.push({ at: `${i}.id`, message: 'a person id must be text of 1 to 256 characters with no line breaks or other control characters' });
    else if (first.has(entry['id'])) problems.push({ at: `${i}.id`, message: `the id ${JSON.stringify(entry['id'].slice(0, 64))} is the id of person ${first.get(entry['id'])} already; each person is listed once` });
    else first.set(entry['id'], i);
    if (!isText(entry['name'], maxName)) problems.push({ at: `${i}.name`, message: `a name must be text of 1 to ${maxName} characters with no line breaks` });
    const roles = entry['roles'];
    if (roles !== undefined && (!Array.isArray(roles) || roles.length > maxRoles || roles.some((r) => !isText(r, 256)))) {
      problems.push({ at: `${i}.roles`, message: `the roles must be a list of at most ${maxRoles} names, each text of 1 to 256 characters` });
    }
  });
  list.forEach((p, i) => {
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return;
    const { id, manager } = p as Record<string, unknown>;
    if (manager === undefined) return;
    if (!isText(manager, 256) || !first.has(manager)) problems.push({ at: `${i}.manager`, message: 'the manager must be the id of a person in this list; leave it out for a person nobody manages' });
    else if (manager === id) problems.push({ at: `${i}.manager`, message: 'a person cannot be their own manager; leave it out for a person nobody manages' });
  });
  return problems;
}

function principalOf(p: Person): Principal {
  return { id: p.id, kind: 'person', name: p.name, roles: [...(p.roles ?? [])], onBehalfOf: null };
}

/** Lowercase, accent-free text for name matching. */
function fold(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function directoryProvider(options: DirectoryOptions = {}): DirectoryProvider {
  const people = new Map<string, Person>();
  for (const raw of options.people ?? []) {
    if (raw === null || typeof raw !== 'object' || typeof raw.id !== 'string' || raw.id === '' || typeof raw.name !== 'string') {
      throw new TypeError('every person needs an id and a name');
    }
    if (people.has(raw.id)) throw new TypeError(`the person ${raw.id} is listed twice`);
    if (raw.roles !== undefined && (!Array.isArray(raw.roles) || raw.roles.some((r) => typeof r !== 'string'))) throw new TypeError(`the roles of ${raw.id} must be a list of names`);
    people.set(raw.id, { id: raw.id, name: raw.name, roles: [...(raw.roles ?? [])], ...(raw.manager === undefined ? {} : { manager: raw.manager }) });
  }
  for (const p of people.values()) {
    if (p.manager !== undefined && !people.has(p.manager)) throw new TypeError(`the manager of ${p.id} is not in the directory`);
    if (p.manager === p.id) throw new TypeError(`${p.id} cannot be their own manager`);
  }
  const ordered = [...people.values()];

  const whoIs = (person: PersonRef | string): Principal | undefined => {
    const id = typeof person === 'string' ? person : person !== null && typeof person === 'object' ? person.id : undefined;
    const p = typeof id === 'string' ? people.get(id) : undefined;
    return p === undefined ? undefined : principalOf(p);
  };

  const me = (person: PersonRef | null): Person => {
    if (person === null) fail('this work acts for no person, so there is no current user');
    const p = people.get(person.id);
    if (p === undefined) fail('you are not in the directory');
    return p;
  };

  return {
    id: options.id ?? 'org.openappdefinition.providers.directory',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.directory),
    contract: `${CORE_CATALOG}:directory`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    whoIs,
    rolesOf: (person) => {
      const p = typeof person === 'string' ? people.get(person) : undefined;
      return p === undefined ? undefined : [...(p.roles ?? [])];
    },
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      readConnect(ctx);
      const conn = new Connection();
      return guarded({
        async call(operation, input, callCtx) {
          conn.check();
          throwIfAborted(readSignal(callCtx));
          const person = readPerson(callCtx);
          switch (operation) {
            case 'me': {
              readInput(input, 'me', []);
              return principalOf(me(person));
            }
            case 'get': {
              const v = readInput(input, 'get', ['id']);
              const p = people.get(readString(v['id'], 'id', ID));
              return p === undefined ? null : principalOf(p);
            }
            case 'manager': {
              const v = readInput(input, 'manager', ['of']);
              const subject = v['of'] === undefined ? me(person) : people.get(readString(v['of'], 'of', ID));
              if (subject?.manager === undefined) return null;
              const m = people.get(subject.manager);
              return m === undefined ? null : principalOf(m);
            }
            case 'members': {
              const v = readInput(input, 'members', ['role']);
              const role = readString(v['role'], 'role', ID);
              return ordered.filter((p) => (p.roles ?? []).includes(role)).map(principalOf);
            }
            case 'find': {
              const v = readInput(input, 'find', ['text', 'limit']);
              const text = fold(readString(v['text'], 'text', { min: 1, max: 200, singleLine: true }).trim());
              const limit = readInteger(v['limit'], 'limit', 1, 100, 20);
              if (text === '') return [];
              const out: Principal[] = [];
              for (const p of ordered) {
                if (fold(p.name).includes(text)) out.push(principalOf(p));
                if (out.length >= limit) break;
              }
              return out;
            }
            default:
              return fail(`directory has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          }
        },
        dispose: () => conn.dispose(),
      });
    },
  };
}
