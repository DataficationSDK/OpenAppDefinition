/**
 * The agent principal and what it is delegated. The agent acts for one
 * person (the owner unless the host names another), and the access it holds
 * is delegated from that person's own access grant: by default exactly the
 * tools and resources the app's agent surface exposes, by name (a part's
 * exported action as `part.action`), or the narrower lists the host was
 * given, as tool names (`budget-logDeposit`) or names (`budget.logDeposit`).
 * It is never given a name the agent surface does not offer, and never `'*'`.
 *
 * A grant from an earlier run is reused when it covers exactly the same
 * names; otherwise earlier grants this agent holds on the instance are
 * revoked and a new one is issued, so the agent never keeps access from a
 * wider configuration.
 */
import type { Linked } from '@openappdefinition/core';
import type { GrantStore, IssuedGrant } from '@openappdefinition/grants';
import { agentResources, agentTools } from '@openappdefinition/inspect';
import type { AppRef, Principal } from '@openappdefinition/runtime';
import { actionNameOf } from '@openappdefinition/mcp';
import { HostError, messageOf } from './errors.ts';

export interface AgentOptions {
  /** The id of the person the agent acts for, one of the host's people. Default: the owner. */
  for?: string;
  id?: string;
  name?: string;
  /** Tools to give the agent: a subset of what the agent surface exposes. Default: all of them. */
  tools?: string[];
  /** Resources to give the agent: a subset of what the agent surface exposes. Default: all of them. */
  resources?: string[];
}

export const DEFAULT_AGENT = Object.freeze({ id: 'local-agent', name: 'Agent' });

/** Whether the definition declares an agent surface. */
export function hasAgentSurface(linked: Linked): boolean {
  const s = (linked.definition as { surfaces?: { agent?: unknown } }).surfaces?.agent;
  return s !== null && typeof s === 'object';
}

/** The agent principal acting for `person`. It holds no roles of its own. */
export function agentPrincipal(options: AgentOptions | undefined, person: Principal): Principal {
  const id = options?.id ?? DEFAULT_AGENT.id;
  const name = options?.name ?? DEFAULT_AGENT.name;
  if (typeof id !== 'string' || id.trim() === '' || id.length > 200) throw new HostError('host.options', "The agent's id must be a non-empty text of at most 200 characters.");
  if (typeof name !== 'string' || name.length > 200) throw new HostError('host.options', "The agent's name must be a text of at most 200 characters.");
  if (id === person.id) throw new HostError('host.options', "The agent's id must differ from the person's.");
  for (const [what, list] of [['tools', options?.tools], ['resources', options?.resources]] as const) {
    if (list !== undefined && (!Array.isArray(list) || !list.every((x) => typeof x === 'string'))) throw new HostError('host.options', `The agent's ${what} must be a list of names.`);
  }
  return { id, kind: 'agent', name, roles: [], onBehalfOf: person };
}

export interface Delegation {
  actions: string[];
  resources: string[];
  grant: IssuedGrant;
  /** Names asked for that the agent surface does not offer; they were left out. */
  ignored: string[];
  reused: boolean;
}

function sameList(a: unknown, b: readonly string[]): boolean {
  return Array.isArray(a) && a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
}

/**
 * Gives `agent` access to the instance, delegated from `person`'s own access
 * grant. Throws `host.agent` when the person holds no access to delegate.
 */
export function delegateToAgent(grants: GrantStore, app: AppRef, linked: Linked, person: Principal, agent: Principal, options: AgentOptions | undefined): Delegation {
  const offeredTools = agentTools(linked);
  const offeredResources = agentResources(linked);
  const ignored: string[] = [];
  const pick = (offered: string[], wanted: string[] | undefined, tools: boolean): string[] => {
    if (wanted === undefined) return offered;
    const names = wanted.map((w) => (tools ? (actionNameOf(w) ?? w) : w));
    for (const [i, n] of names.entries()) if (!offered.includes(n)) ignored.push(wanted[i]!);
    return offered.filter((name) => names.includes(name));
  };
  const actions = pick(offeredTools, options?.tools, true);
  const resources = pick(offeredResources, options?.resources, false);
  const parent = grants.list({ kind: 'access', app, holder: person.id, valid: true }).find((g) => g.holder.kind === 'person');
  if (parent === undefined) throw new HostError('host.agent', `The agent cannot be served: ${person.name ?? person.id} holds no access to this app to give it.`);
  const held = grants.list({ kind: 'access', app, holder: agent.id, valid: true }).filter((g) => g.holder.kind === 'agent');
  const match = held.find((g) => g.parent === parent.id && sameList(g.actions, actions) && sameList(g.resources, resources) && g.expiresAt === undefined);
  if (match !== undefined && held.length === 1) return { actions, resources, grant: match, ignored, reused: true };
  // Withdrawn by whoever gave it, which may be another person than the one the agent acts for now.
  for (const g of held) {
    try {
      grants.revoke(g.id, g.issuer);
    } catch (e) {
      throw new HostError('host.agent', `The agent's earlier access could not be withdrawn: ${messageOf(e)}`, { cause: e });
    }
  }
  let grant: IssuedGrant;
  try {
    grant = grants.delegate(parent.id, agent, { actions, resources, roles: [] }, person);
  } catch (e) {
    throw new HostError('host.agent', `The agent could not be given access: ${messageOf(e)}`, { cause: e });
  }
  return { actions, resources, grant, ignored, reused: false };
}
