/**
 * What a definition exposes on its agent surface and what it can reach,
 * computed from the definition alone. Shared by the explanation, the agent
 * manifest and the change explanation, so all three agree.
 */
import { capabilityContract, givenByUse, originOf } from '@openappdefinition/core';
import type { CapabilityContract, ContractMatch, Linked } from '@openappdefinition/core';
import { parse, references } from '@openappdefinition/expr';
import { asArray, asString, entriesOf, isObject, keysOf, own, strings } from './util.ts';
import type { Obj } from './util.ts';

/** The id of the core catalog, whose mark of a scope as given by use every host trusts. */
export const CORE_CATALOG_ID = 'org.openappdefinition.core';

/**
 * How a request is given by use. `core` is true when its contract is in the
 * core catalog, so no host asks for it in advance. Otherwise `catalog` is the
 * id of the catalog that makes the promise, and only a host that trusts that
 * catalog issues the grant without asking; any other host asks.
 */
export type ByUse = { core: true } | { core: false; catalog: string };

/** Whether a request with these scopes is given by use, and on which catalog's word; undefined when it is asked. */
export function byUseOf(match: ContractMatch<CapabilityContract> | undefined, scopes: readonly string[]): ByUse | undefined {
  if (match === undefined || !givenByUse(match.contract, { scopes })) return undefined;
  const id = asString(own(match.catalog, 'id')) ?? '';
  return id === CORE_CATALOG_ID ? { core: true } : { core: false, catalog: id };
}

export function agentSurface(linked: Linked): Obj | undefined {
  const agent = own(own(linked.definition, 'surfaces'), 'agent');
  return isObject(agent) ? agent : undefined;
}

/** The linked definition of a part of `linked`, or undefined. */
export function partOf(linked: Linked, part: string): Linked | undefined {
  if (!Object.hasOwn(linked.parts, part)) return undefined;
  return own(linked.parts, part) as Linked | undefined;
}

/**
 * A `part.name` reference to something a part exports (`actions`, `state` or
 * `events`), resolved to the part's linked definition and the name inside it.
 */
export function partExport(linked: Linked, ref: string, kind: 'actions' | 'state' | 'events'): { part: string; name: string; linked: Linked } | undefined {
  const dot = ref.indexOf('.');
  if (dot <= 0) return undefined;
  const part = ref.slice(0, dot);
  const name = ref.slice(dot + 1);
  if (!Object.hasOwn(own(linked.definition, 'parts') as object ?? {}, part)) return undefined;
  const child = partOf(linked, part);
  if (child === undefined || !strings(own(own(child.definition, 'exports'), kind)).includes(name)) return undefined;
  return { part, name, linked: child };
}

/**
 * The actions an agent can call as tools, in document order: every action
 * that is not `internal`, narrowed by `tools.include` and `tools.exclude`,
 * followed by the exported actions of parts that `tools.include` names as
 * `part.action`. Empty when there is no agent surface.
 */
export function agentTools(linked: Linked): string[] {
  const agent = agentSurface(linked);
  if (agent === undefined) return [];
  const tools = own(agent, 'tools');
  const include = own(tools, 'include');
  const exclude = strings(own(tools, 'exclude'));
  const own_ = entriesOf(own(linked.definition, 'actions'))
    .filter(([, action]) => own(action, 'internal') !== true)
    .map(([name]) => name)
    .filter((name) => !Array.isArray(include) || include.includes(name))
    .filter((name) => !exclude.includes(name));
  const fromParts = unique(strings(include).filter((name) => partExport(linked, name, 'actions') !== undefined && !own_.includes(name)));
  return [...own_, ...fromParts];
}

/**
 * The state entries an agent can read, in document order: every entry that
 * is neither sensitive (as the "Sensitivity" section of core.md decides,
 * so a derived entry that reads a sensitive one counts) nor `internal`, or
 * exactly those `resources.include` names (the only way to expose a
 * sensitive entry; an internal one never is), less `resources.exclude`,
 * followed by the exported state of parts that `resources.include` names as
 * `part.name`. View state is never a resource.
 */
export function agentResources(linked: Linked): string[] {
  const agent = agentSurface(linked);
  if (agent === undefined) return [];
  const resources = own(agent, 'resources');
  const include = own(resources, 'include');
  const exclude = strings(own(resources, 'exclude'));
  const sensitive = sensitivity(linked).sensitive;
  const own_ = entriesOf(own(linked.definition, 'state'))
    .filter(([, entry]) => own(entry, 'internal') !== true)
    .filter(([name]) => (Array.isArray(include) ? include.includes(name) : !sensitive.has(name)))
    .map(([name]) => name)
    .filter((name) => !exclude.includes(name));
  const fromParts = unique(strings(include).filter((name) => {
    const found = partExport(linked, name, 'state');
    return found !== undefined && !own_.includes(name) && own(own(own(found.linked.definition, 'state'), found.name), 'internal') !== true;
  }));
  return [...own_, ...fromParts];
}

function unique(names: string[]): string[] {
  return [...new Set(names)];
}

/** Which state entries are sensitive, and what makes each derived one so. */
export interface Sensitivity {
  /** Entries whose values are kept out of view: marked `sensitive: true`, or derived from a sensitive value without `sensitive: false`. */
  sensitive: ReadonlySet<string>;
  /**
   * For each derived entry that reads a sensitive value: those values, as
   * `name` for an entry of this definition or `part.name` for a part's
   * exported state, in the order the derivation reads them. The entry is
   * sensitive unless it says `sensitive: false`.
   */
  readsSensitive: ReadonlyMap<string, readonly string[]>;
}

const sensitivityCache = new WeakMap<object, Sensitivity>();
const MAX_PART_LEVELS = 8;

/**
 * The effective sensitivity of every state entry (see "Sensitivity" in
 * core.md): an entry that says `sensitive: true` is sensitive; a derived
 * entry that reads a sensitive entry, directly, through other derived
 * entries or through a part's exported state, is sensitive unless it says
 * `sensitive: false`. Each derivation is read once, so the cost follows the
 * size of the definition and its parts.
 */
export function sensitivity(linked: Linked, depth = 0): Sensitivity {
  const cached = sensitivityCache.get(linked);
  if (cached !== undefined) return cached;
  const state = own(linked.definition, 'state');
  const sensitive = new Set<string>();
  const readsSensitive = new Map<string, string[]>();
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string): boolean => {
    if (done.has(name)) return sensitive.has(name);
    if (visiting.has(name)) return false;
    const entry = own(state, name);
    if (!isObject(entry)) return false;
    visiting.add(name);
    let result = entry['sensitive'] === true;
    const derive = entry['derive'];
    if (typeof derive === 'string') {
      const reads: string[] = [];
      let refs: string[][] = [];
      try {
        refs = references(parse(derive));
      } catch {
        refs = [];
      }
      for (const ref of refs) {
        if (ref[0] === 'state' && ref[1] !== undefined && Object.hasOwn(state as object, ref[1])) {
          if (visit(ref[1]) && !reads.includes(ref[1])) reads.push(ref[1]);
        } else if (ref[0] === 'parts' && ref[1] !== undefined && ref[2] === 'state' && ref[3] !== undefined && depth < MAX_PART_LEVELS) {
          const found = partExport(linked, `${ref[1]}.${ref[3]}`, 'state');
          const label = `${ref[1]}.${ref[3]}`;
          if (found !== undefined && sensitivity(found.linked, depth + 1).sensitive.has(found.name) && !reads.includes(label)) reads.push(label);
        }
      }
      if (reads.length > 0) {
        readsSensitive.set(name, reads);
        if (entry['sensitive'] !== false) result = true;
      }
    }
    visiting.delete(name);
    done.add(name);
    if (result) sensitive.add(name);
    return result;
  };
  for (const name of keysOf(state)) visit(name);
  const out: Sensitivity = { sensitive, readsSensitive };
  sensitivityCache.set(linked, out);
  return out;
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

/**
 * Whether a grant request on a capability with the `egress` trait permits
 * egress: always without `operations`, and with it only when the list names
 * an operation whose effect is `read` (see "Egress" in core.md).
 */
export function permitsEgress(linked: Linked, grant: unknown): boolean {
  const operations = own(grant, 'operations');
  if (!Array.isArray(operations)) return true;
  const alias = asString(own(grant, 'capability')) ?? '';
  const ops = own(capabilityContract(linked, alias)?.contract.interface, 'operations');
  return strings(operations).some((name) => own(own(ops, name), 'effect') === 'read');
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
 * trait that have at least one grant request permitting egress (see "Egress"
 * in core.md). An origin left out of the definition is supplied by the host
 * when it binds the capability; `configured` is then undefined.
 */
export function egressOrigins(linked: Linked): EgressOrigin[] {
  const out: EgressOrigin[] = [];
  for (const alias of capabilitiesWithTrait(linked, 'egress')) {
    const grants = grantsOn(linked, alias).filter((name) => permitsEgress(linked, own(own(linked.definition, 'grants'), name)));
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

/** A grant request that reaches an origin, and whether what it covers can send data there. */
export interface OriginGrant {
  /** The request's name; for an included app's request, prefixed with the part names and dots. */
  name: string;
  /** Part names from this definition down to the one that holds the request; empty for this definition's own. */
  part: string[];
  /** True when an operation the request covers has an effect other than `read`, or when that cannot be told. */
  sends: boolean;
  /** True when the request also lets the host load content from the origin (see "Egress" in core.md). */
  loads: boolean;
}

/** A network origin the app's capability calls can reach. */
export interface ReachableOrigin {
  /** The capability alias whose configured origin this is, in the definition that declares it. */
  capability: string;
  /** Part names from this definition down to the one that declares the capability; empty for this definition's own. */
  part: string[];
  /** The origin as `scheme://host[:port]`, when the config names one statically. */
  origin?: string;
  /** The configured value as written, when it is an expression or not an http origin; undefined when the host supplies it. */
  configured?: unknown;
  /** Every grant request, here or in an included app, whose calls reach this origin. */
  grants: OriginGrant[];
  /** True when any of those requests can send data to the origin. */
  sends: boolean;
  /** Pointer of the configured origin, or of the part, in this definition. */
  pointer: string;
}

/** Whether what a request covers can send data: any covered operation whose effect is not `read`. */
function requestSends(linked: Linked, grant: unknown, operations: string[] | undefined): boolean {
  const alias = asString(own(grant, 'capability')) ?? '';
  const match = capabilityContract(linked, alias);
  if (match === undefined) return true;
  const scopes = strings(own(grant, 'scopes'));
  for (const [name, op] of entriesOf(own(match.contract.interface, 'operations'))) {
    if (!scopes.includes(asString(own(op, 'scope')) ?? '')) continue;
    if (operations !== undefined && !operations.includes(name)) continue;
    if (own(op, 'effect') !== 'read') return true;
  }
  return false;
}

/**
 * Every network origin the app's capability calls can reach: the configured
 * origin of each capability whose contract has the `egress` trait and on
 * which any grant is requested, whatever its operations, in this definition
 * and in the apps it includes. A part's capability that its parent maps onto
 * one of its own reaches the parent's origin. This is wider than
 * `egressOrigins`, which lists only where content may be loaded from.
 */
export function reachableOrigins(linked: Linked): ReachableOrigin[] {
  const out: ReachableOrigin[] = [];
  const byKey = new Map<string, ReachableOrigin>();
  const visit = (current: Linked, path: string[], resolve: (alias: string) => { linked: Linked; path: string[]; alias: string }, adjustments: unknown, depth: number): void => {
    if (depth > 8) return;
    for (const [name, raw] of entriesOf(own(current.definition, 'grants'))) {
      const alias = asString(own(raw, 'capability'));
      if (alias === undefined) continue;
      // The including app may decline a part's request, or narrow its scopes and operations.
      const adjust = own(adjustments, name);
      if (adjust === false) continue;
      const grant: Obj = { ...(isObject(raw) ? raw : {}) };
      if (isObject(adjust) && Array.isArray(adjust['scopes'])) grant['scopes'] = strings(grant['scopes']).filter((x) => strings(adjust['scopes']).includes(x));
      if (isObject(adjust) && Array.isArray(adjust['operations'])) grant['operations'] = Array.isArray(grant['operations']) ? strings(grant['operations']).filter((x) => strings(adjust['operations']).includes(x)) : adjust['operations'];
      if (strings(grant['scopes']).length === 0) continue;
      const target = resolve(alias);
      if (!asArray(own(capabilityContract(target.linked, target.alias)?.contract.interface, 'traits')).includes('egress')) continue;
      const key = `${target.path.join('.')}\u0000${target.alias}`;
      let entry = byKey.get(key);
      if (entry === undefined) {
        const configured = own(own(own(own(target.linked.definition, 'capabilities'), target.alias), 'config'), 'origin');
        let literal: string | undefined;
        if (typeof configured === 'string') literal = configured.startsWith('==') ? configured.slice(1) : configured.startsWith('=') ? undefined : configured;
        const origin = literal !== undefined ? originOf(literal) : undefined;
        entry = { capability: target.alias, part: target.path, grants: [], sends: false, pointer: target.path.length === 0 ? `/capabilities/${target.alias}/config/origin` : `/parts/${target.path[0]}` };
        if (origin !== undefined) entry.origin = origin;
        else if (configured !== undefined) entry.configured = configured;
        byKey.set(key, entry);
        out.push(entry);
      }
      const operations = Array.isArray(own(grant, 'operations')) ? strings(own(grant, 'operations')) : undefined;
      const sends = requestSends(current, grant, operations);
      entry.grants.push({ name: [...path, name].join('.'), part: path, sends, loads: permitsEgress(current, grant) });
      if (sends) entry.sends = true;
    }
    for (const [partName, part] of entriesOf(own(current.definition, 'parts'))) {
      const child = partOf(current, partName);
      if (child === undefined) continue;
      const mapping = own(part, 'capabilities');
      const childPath = [...path, partName];
      visit(child, childPath, (alias) => {
        const mapped = asString(own(mapping, alias));
        return mapped !== undefined ? resolve(mapped) : { linked: child, path: childPath, alias };
      }, own(part, 'grants'), depth + 1);
    }
  };
  visit(linked, [], (alias) => ({ linked, path: [], alias }), undefined, 0);
  return out;
}
