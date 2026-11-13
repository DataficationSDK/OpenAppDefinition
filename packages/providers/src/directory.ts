/**
 * Reference provider for `org.openappdefinition.core:directory`: an
 * in-memory directory of people with roles and managers. The directory is
 * the organization's, so every app instance connected to one provider sees
 * the same people.
 *
 * Who `me` is: the person the caller acts for. A person calling is
 * themselves; an agent or an app (including rules, which act as the app on
 * behalf of the session's person) is followed along its `onBehalfOf` chain
 * to the first person. Agents and apps are never `me`. A caller that acts
 * for no person, or whose person is not in the directory, gets an error
 * from `me` and from `manager` without `of`.
 */
import type { CapabilityProvider, Principal, ProviderInstance } from '@openappdefinition/runtime';
import {
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  actingPerson,
  fail,
  readConnect,
  readInput,
  readInteger,
  readPrincipal,
  readSignal,
  readString,
  throwIfAborted,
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
  people?: Person[];
}

export interface DirectoryProvider extends CapabilityProvider {
  /** Who `me` is for a caller, or undefined. */
  whoIs(principal: Principal): Principal | undefined;
}

const ID = { min: 1, max: 256, singleLine: true };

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

  const whoIs = (principal: Principal): Principal | undefined => {
    const person = actingPerson(principal);
    if (person === undefined) return undefined;
    const p = people.get(person.id);
    return p === undefined ? undefined : principalOf(p);
  };

  const me = (principal: Principal): Person => {
    const person = actingPerson(principal);
    if (person === undefined) fail('the caller does not act for a person');
    const p = people.get(person.id);
    if (p === undefined) fail('you are not in the directory');
    return p;
  };

  return {
    id: options.id ?? 'org.openappdefinition.providers.directory',
    contract: `${CORE_CATALOG}:directory`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    whoIs,
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      readConnect(ctx);
      const conn = new Connection();
      return {
        async call(operation, input, callCtx) {
          conn.check();
          throwIfAborted(readSignal(callCtx));
          const principal = readPrincipal(callCtx);
          switch (operation) {
            case 'me': {
              readInput(input, 'me', []);
              return principalOf(me(principal));
            }
            case 'get': {
              const v = readInput(input, 'get', ['id']);
              const p = people.get(readString(v['id'], 'id', ID));
              return p === undefined ? null : principalOf(p);
            }
            case 'manager': {
              const v = readInput(input, 'manager', ['of']);
              const subject = v['of'] === undefined ? me(principal) : people.get(readString(v['of'], 'of', ID));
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
      };
    },
  };
}
