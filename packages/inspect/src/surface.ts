/**
 * What a definition exposes on its agent surface and what it can reach,
 * computed from the definition alone. Shared by the explanation, the agent
 * manifest and the change explanation, so all three agree.
 */
import { capabilityContract, originOf } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { asArray, asString, entriesOf, isObject, keysOf, own, strings } from './util.ts';
import type { Obj } from './util.ts';

export function agentSurface(linked: Linked): Obj | undefined {
  const agent = own(own(linked.definition, 'surfaces'), 'agent');
  return isObject(agent) ? agent : undefined;
}

/**
 * The actions an agent can call as tools, in document order: every action
 * that is not `internal`, narrowed by `tools.include` and `tools.exclude`.
 * Empty when there is no agent surface.
 */
export function agentTools(linked: Linked): string[] {
  const agent = agentSurface(linked);
  if (agent === undefined) return [];
  const tools = own(agent, 'tools');
  const include = own(tools, 'include');
  const exclude = strings(own(tools, 'exclude'));
  return entriesOf(own(linked.definition, 'actions'))
    .filter(([, action]) => own(action, 'internal') !== true)
    .map(([name]) => name)
    .filter((name) => !Array.isArray(include) || include.includes(name))
    .filter((name) => !exclude.includes(name));
}

/**
 * The state entries an agent can read, in document order: every entry that
 * is not `sensitive`, or exactly those in `resources.include` (the only way
 * to expose a sensitive entry), less `resources.exclude`.
 */
export function agentResources(linked: Linked): string[] {
  const agent = agentSurface(linked);
  if (agent === undefined) return [];
  const resources = own(agent, 'resources');
  const include = own(resources, 'include');
  const exclude = strings(own(resources, 'exclude'));
  return entriesOf(own(linked.definition, 'state'))
    .filter(([name, entry]) => (Array.isArray(include) ? include.includes(name) : own(entry, 'sensitive') !== true))
    .map(([name]) => name)
    .filter((name) => !exclude.includes(name));
}

/** The app events listed for agents. */
export function agentEvents(linked: Linked): string[] {
  const agent = agentSurface(linked);
  if (agent === undefined) return [];
  return [...new Set(strings(own(own(agent, 'events'), 'include')))];
}

/** Whether the definition requests a grant on a capability whose contract has the trait. */
export function capabilitiesWithTrait(linked: Linked, trait: string): string[] {
  const out: string[] = [];
  for (const alias of keysOf(own(linked.definition, 'capabilities'))) {
    const match = capabilityContract(linked, alias);
    if (match === undefined || !asArray(own(match.contract.interface, 'traits')).includes(trait)) continue;
    out.push(alias);
  }
  return out;
}

/** Names of grant requests on a capability alias. */
export function grantsOn(linked: Linked, alias: string): string[] {
  return entriesOf(own(linked.definition, 'grants'))
    .filter(([, g]) => own(g, 'capability') === alias)
    .map(([name]) => name);
}

export interface EgressOrigin {
  /** The capability alias whose configured origin this is. */
  capability: string;
  /** The origin as `scheme://host[:port]`, when the config names one statically. */
  origin?: string;
  /** The configured value as written, when it is an expression or not an http origin. */
  configured?: unknown;
  /** Grant requests on the capability. */
  grants: string[];
  pointer: string;
}

/**
 * Network origins the app may reach through capabilities with the `egress`
 * trait that have at least one grant request (core section 6.3).
 */
export function egressOrigins(linked: Linked): EgressOrigin[] {
  const out: EgressOrigin[] = [];
  for (const alias of capabilitiesWithTrait(linked, 'egress')) {
    const grants = grantsOn(linked, alias);
    if (grants.length === 0) continue;
    const configured = own(own(own(own(linked.definition, 'capabilities'), alias), 'config'), 'origin');
    const pointer = `/capabilities/${alias}/config/origin`;
    let literal: string | undefined;
    if (typeof configured === 'string') literal = configured.startsWith('==') ? configured.slice(1) : configured.startsWith('=') ? undefined : configured;
    const origin = literal !== undefined ? originOf(literal) : undefined;
    const item: EgressOrigin = { capability: alias, grants, pointer };
    if (origin !== undefined) item.origin = origin;
    else item.configured = configured;
    out.push(item);
  }
  return out;
}

/** Every `alias.event` and `action:` and `flow:` name used as a rule trigger, for event payload descriptions. */
export function ruleTriggers(linked: Linked): string[] {
  return entriesOf(own(linked.definition, 'rules'))
    .map(([, rule]) => asString(own(own(rule, 'when'), 'event')))
    .filter((e): e is string => e !== undefined);
}
