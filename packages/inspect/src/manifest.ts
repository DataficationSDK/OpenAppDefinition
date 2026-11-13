/**
 * The agent discovery manifest of core section 12.1, produced from the
 * definition alone. It lists the tools, resources and events the agent
 * surface exposes and the grant requests behind them. It carries no state
 * values and no `initial` values, so it is safe to publish; a host adds the
 * grants the app actually holds with `withHeldGrants`.
 */
import { capabilityContract, fieldMapToJsonSchema, scopeDeclaration, stateKind, toJsonSchema, walkDefinition } from '@openappdefinition/core';
import type { FieldMap, Linked, TypeRef } from '@openappdefinition/core';
import { parse } from '@openappdefinition/expr';
import { describeExpression, expressionKind } from './expression.ts';
import type { ExpressionContext } from './expression.ts';
import { partGrants } from './explain.ts';
import { agentEvents, agentResources, agentSurface, agentTools } from './surface.ts';
import { asString, entriesOf, isObject, own, setOwn, strings } from './util.ts';
import type { Obj } from './util.ts';

/** The value of the `oadAgentManifest` marker key. */
export const MANIFEST_FORMAT = '0.2';

export interface ManifestTool {
  /** The action's name, which is the tool's name. */
  name: string;
  /** The `describe` override for agents when present, otherwise the action's description. */
  description: string;
  /** Self-contained JSON Schema (2020-12) of the action's input. */
  inputSchema: Record<string, unknown>;
  /** Self-contained JSON Schema of the action's output, when it declares one. */
  outputSchema?: Record<string, unknown>;
  /** Whether the host must obtain a person's confirmation before running it for an agent. */
  confirm: boolean;
  /** The action's `allow` guard in words, when it has one. A call that does not meet it is refused. */
  conditions?: string;
}

export interface ManifestResource {
  /** The state entry's name. */
  name: string;
  description?: string;
  /** Self-contained JSON Schema of the entry's type. */
  schema: Record<string, unknown>;
  kind: 'stored' | 'derived' | 'sourced';
  /** For a sourced entry, the `alias.operation` it is read from. */
  source?: string;
  /** Present and true when the entry is marked sensitive and is exposed because `resources.include` lists it. */
  sensitive?: true;
}

export interface ManifestEvent {
  /** The event name as a rule trigger names it: an app event, `flow:name` or `action:name`. */
  name: string;
  description?: string;
  /** JSON Schema of the payload, when it can be known from the definition. */
  payload?: Record<string, unknown>;
}

export interface ManifestScope {
  name: string;
  /** The scope's description from its contract, shown to approvers. */
  description?: string;
  sensitivity?: 'low' | 'medium' | 'high';
}

export interface ManifestRequest {
  /** The grant request's name in the definition that holds it. */
  name: string;
  /** For a request of an included definition, the part names from this definition down to it. */
  part?: string[];
  kind: 'capability' | 'code';
  capability?: string;
  /** The contract, as `catalogId:contractName`, when it resolved. */
  contract?: string;
  scopes?: ManifestScope[];
  code?: string;
  reason: string;
  required: boolean;
  rate?: { count: number; per: string };
  duration?: string;
  /** The `where` condition as written. For a part's request narrowed by its parent, both conditions joined with `&&`. */
  where?: string;
}

/**
 * A grant the app holds, added by a host at run time. Its fields beyond
 * `request` are the host's to define; a host SHOULD include the scopes and
 * expiry it issued.
 */
export interface HeldGrant {
  /** The name of the grant request it was issued for. */
  request: string;
  part?: string[];
  [key: string]: unknown;
}

export interface AgentManifest {
  oadAgentManifest: string;
  id: string;
  version: string;
  meta: Record<string, unknown>;
  instructions?: string;
  tools: ManifestTool[];
  resources: ManifestResource[];
  events: ManifestEvent[];
  /** What the app asks for. These are requests, not issued permissions. */
  requests: ManifestRequest[];
  /**
   * The grants the app actually holds. A definition alone cannot know them,
   * so this is `null` until a host fills it in with `withHeldGrants`.
   */
  grants: HeldGrant[] | null;
}

export interface ManifestOptions {
  /** Describe each tool's `allow` guard in words as `conditions`. Default true. */
  conditions?: boolean;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface EmitSite {
  with: unknown;
  owner: string;
  context: ExpressionContext;
}

/** Collects payload schemas for app events raised by `emit` steps. */
function emittedEvents(linked: Linked): Map<string, { sites: EmitSite[] }> {
  const out = new Map<string, { sites: EmitSite[] }>();
  try {
    walkDefinition(linked, {
      step: (step, _pointer, ctx) => {
        if (!Object.hasOwn(step, 'emit')) return;
        const name = asString(step['emit']);
        if (name === undefined) return;
        const owner = ctx.action !== undefined ? `the action ${ctx.action}` : ctx.rule !== undefined ? `the rule ${ctx.rule}` : ctx.flow !== undefined ? `the flow ${ctx.flow}` : ctx.view !== undefined ? `the view ${ctx.view}` : 'a step';
        const entry = out.get(name) ?? { sites: [] };
        const context: ExpressionContext = { linked, locals: ctx.locals };
        if (ctx.action !== undefined) {
          context.input = 'action';
          context.inputFields = own(own(own(linked.definition, 'actions'), ctx.action), 'input') as FieldMap | undefined;
        } else if (ctx.roots.has('event')) context.event = ctx.view !== undefined ? 'control' : 'payload';
        entry.sites.push({ with: step['with'], owner, context });
        out.set(name, entry);
      },
    });
  } catch {
    // Partial results are still useful for a malformed definition.
  }
  return out;
}

/** True unless the expression's result is built by an operator that never yields null. */
function mayReadNull(source: string): boolean {
  try {
    const e = parse(source);
    return !(e.kind === 'binary' || e.kind === 'unary' || e.kind === 'literal' || e.kind === 'template' || e.kind === 'list' || e.kind === 'map' || e.kind === 'has' || e.kind === 'macro');
  } catch {
    return true;
  }
}

const KIND_TYPES: Record<string, string> = { number: 'number', string: 'string', boolean: 'boolean', date: 'string', list: 'array', map: 'object', null: 'null' };

function isExpression(v: unknown): v is string {
  return typeof v === 'string' && v.startsWith('=') && !v.startsWith('==');
}

/** What can be known of one payload field across every place the event is raised. */
function fieldSchema(sites: EmitSite[], key: string): Record<string, unknown> {
  const values = sites.map((s) => (s.with as Obj)[key]);
  const prop: Record<string, unknown> = {};
  if (values.every((v) => !isExpression(v) && v !== undefined)) {
    const first = typeof values[0] === 'string' && values[0].startsWith('==') ? values[0].slice(1) : values[0];
    if (values.every((v) => JSON.stringify(typeof v === 'string' && v.startsWith('==') ? v.slice(1) : v) === JSON.stringify(first))) prop['const'] = first;
    return prop;
  }
  const kinds = new Set(values.map((v, i) => (isExpression(v) ? expressionKind(v.slice(1), sites[i]!.context) : v === null ? 'null' : Array.isArray(v) ? 'list' : isObject(v) ? 'map' : typeof v)));
  // A value read from somewhere may be null even when its kind is known.
  const mayBeNull = values.some((v) => isExpression(v) && mayReadNull(v.slice(1)));
  if (kinds.size === 1) {
    const k = [...kinds][0]!;
    if (Object.hasOwn(KIND_TYPES, k) && k !== 'null') prop['type'] = mayBeNull ? [KIND_TYPES[k], 'null'] : KIND_TYPES[k];
  }
  const notes: string[] = [];
  if (values.length === 1 && isExpression(values[0])) {
    const words = describeExpression(values[0].slice(1), sites[0]!.context);
    notes.push(`${words.charAt(0).toUpperCase()}${words.slice(1)}.`);
  }
  if (kinds.size === 1 && kinds.has('date')) notes.push('A date, or a date and time, in ISO 8601 form.');
  if (notes.length > 0) prop['description'] = notes.join(' ');
  return prop;
}

function payloadSchema(sites: EmitSite[]): Record<string, unknown> | undefined {
  if (sites.length === 0 || sites.some((s) => s.with !== undefined && !isObject(s.with))) return undefined;
  if (sites.every((s) => s.with === undefined)) return undefined;
  if (sites.some((s) => s.with === undefined)) return undefined;
  const order: string[] = [];
  for (const s of sites) for (const key of Object.keys(s.with as Obj)) if (!order.includes(key)) order.push(key);
  const properties: Record<string, unknown> = {};
  for (const key of order) setOwn(properties, key, fieldSchema(sites.filter((s) => Object.hasOwn(s.with as Obj, key)), key));
  const required = order.filter((key) => sites.every((s) => Object.hasOwn(s.with as Obj, key)));
  const schema: Record<string, unknown> = { type: 'object', properties };
  if (required.length > 0) schema['required'] = required;
  return schema;
}

const FLOW_PAYLOAD = {
  type: 'object',
  properties: {
    from: { type: 'string', description: 'The stage the process moved from.' },
    to: { type: 'string', description: 'The stage the process moved to.' },
    event: { type: 'string', description: 'The event that moved it.' },
    key: { description: 'For a process per list entry, the key of the entry that moved.' },
  },
  required: ['from', 'to', 'event', 'key'],
};

function scopeList(linked: Linked, capability: string, scopes: string[]): ManifestScope[] {
  return scopes.map((name) => {
    const decl = scopeDeclaration(linked, capability, name);
    const out: ManifestScope = { name };
    if (decl !== undefined && typeof decl.description === 'string') out.description = decl.description;
    if (decl !== undefined && (decl.sensitivity === 'low' || decl.sensitivity === 'medium' || decl.sensitivity === 'high')) out.sensitivity = decl.sensitivity;
    return out;
  });
}

/** A grant request as the manifest lists it, with a parent's narrowing applied. */
export function requestOf(holder: Linked, name: string, grant: Obj, path: string[] | undefined, adjust: Obj | undefined): ManifestRequest {
  const isCode = Object.hasOwn(grant, 'code') && !Object.hasOwn(grant, 'capability');
  const out: ManifestRequest = { name, kind: isCode ? 'code' : 'capability', reason: asString(grant['reason']) ?? '', required: grant['required'] !== false };
  if (path !== undefined) out.part = path;
  if (isCode) out.code = asString(grant['code']) ?? '';
  else {
    const capability = asString(grant['capability']) ?? '';
    out.capability = capability;
    const match = capabilityContract(holder, capability);
    if (match !== undefined) out.contract = `${match.catalog.id}:${match.name}`;
    let scopes = strings(grant['scopes']);
    if (adjust !== undefined && Array.isArray(adjust['scopes'])) scopes = scopes.filter((s) => strings(adjust['scopes']).includes(s));
    out.scopes = scopeList(holder, capability, scopes);
  }
  const rate = adjust !== undefined && isObject(adjust['rate']) ? adjust['rate'] : grant['rate'];
  if (isObject(rate) && typeof rate['count'] === 'number' && typeof rate['per'] === 'string') out.rate = { count: rate['count'], per: rate['per'] };
  const duration = adjust !== undefined && typeof adjust['duration'] === 'string' ? adjust['duration'] : grant['duration'];
  if (typeof duration === 'string') out.duration = duration;
  const wheres = [grant['where'], adjust?.['where']].filter((w): w is string => typeof w === 'string');
  if (wheres.length === 1) out.where = wheres[0]!;
  else if (wheres.length > 1) out.where = wheres.map((w) => `(${w})`).join(' && ');
  return out;
}

/**
 * The agent manifest of a linked definition (core section 12.1), for any
 * definition. An app with no agent surface exposes nothing to agents: its
 * manifest has no tools, resources, events or instructions, but still lists
 * its identity and its grant requests. Deterministic: the same definition
 * always gives the same manifest, in document order.
 */
export function agentManifest(linked: Linked, options: ManifestOptions = {}): AgentManifest {
  const agent = agentSurface(linked);
  const def = linked.definition as unknown as Obj;
  const describe = own(own(agent, 'tools'), 'describe');
  const tools: ManifestTool[] = agentTools(linked).map((name) => {
    const action = own(own(def, 'actions'), name) as Obj;
    const override = asString(own(describe, name));
    const output = own(action, 'output');
    const allow = asString(own(action, 'allow'));
    return {
      name,
      description: override ?? asString(own(action, 'description')) ?? '',
      inputSchema: fieldMapToJsonSchema(linked, own(action, 'input') as FieldMap | undefined),
      ...(output !== undefined ? { outputSchema: toJsonSchema(linked, output as TypeRef) } : {}),
      confirm: own(action, 'confirm') === true,
      ...(allow !== undefined && options.conditions !== false
        ? { conditions: describeExpression(allow, { linked, input: 'action', inputFields: own(action, 'input') as FieldMap | undefined, condition: true }) }
        : {}),
    };
  });
  const resources: ManifestResource[] = agentResources(linked).map((name) => {
    const entry = own(own(def, 'state'), name) as Obj;
    const res: ManifestResource = { name, schema: toJsonSchema(linked, own(entry, 'type') as TypeRef), kind: stateKind(entry) };
    const description = asString(own(entry, 'description'));
    if (description !== undefined) res.description = description;
    const source = asString(own(own(entry, 'source'), 'call'));
    if (source !== undefined) res.source = source;
    if (own(entry, 'sensitive') === true) res.sensitive = true;
    return { name: res.name, ...(res.description !== undefined ? { description: res.description } : {}), schema: res.schema, kind: res.kind, ...(res.source !== undefined ? { source: res.source } : {}), ...(res.sensitive ? { sensitive: true as const } : {}) };
  });
  const emitted = emittedEvents(linked);
  const events: ManifestEvent[] = agentEvents(linked).map((name) => {
    const ev: ManifestEvent = { name };
    if (name.startsWith('flow:')) {
      ev.description = `Raised each time the flow ${name.slice(5)} moves from one stage to another.`;
      ev.payload = clone(FLOW_PAYLOAD);
    } else if (name.startsWith('action:')) {
      ev.description = `Raised when the action ${name.slice(7)} completes.`;
    } else {
      const found = emitted.get(name);
      if (found !== undefined) {
        const owners = [...new Set(found.sites.map((s) => s.owner))];
        ev.description = `Raised by ${owners.join(', ')}.`;
        const payload = payloadSchema(found.sites);
        if (payload !== undefined) ev.payload = payload;
      }
    }
    return ev;
  });
  const requests: ManifestRequest[] = entriesOf(own(def, 'grants'))
    .filter(([, g]) => isObject(g))
    .map(([name, g]) => requestOf(linked, name, g as Obj, undefined, undefined));
  for (const pg of partGrants(linked)) {
    if (pg.adjustments.some((a) => a.adjustment === false)) continue;
    let adjust: Obj | undefined;
    for (const a of pg.adjustments) if (a.adjustment !== false) adjust = { ...(adjust ?? {}), ...a.adjustment };
    requests.push(requestOf(pg.holder, pg.name, pg.grant, pg.path, adjust));
  }
  const manifest: AgentManifest = {
    oadAgentManifest: MANIFEST_FORMAT,
    id: asString(own(def, 'id')) ?? '',
    version: asString(own(def, 'version')) ?? '',
    meta: isObject(own(def, 'meta')) ? clone(own(def, 'meta') as Obj) : {},
    tools,
    resources,
    events,
    requests,
    grants: null,
  };
  const instructions = agent === undefined ? undefined : asString(own(agent, 'instructions'));
  if (instructions !== undefined) {
    return { oadAgentManifest: manifest.oadAgentManifest, id: manifest.id, version: manifest.version, meta: manifest.meta, instructions, tools, resources, events, requests, grants: null };
  }
  return manifest;
}

/** A copy of a manifest with the grants a host has issued to the app. */
export function withHeldGrants(manifest: AgentManifest, grants: HeldGrant[]): AgentManifest {
  return { ...clone(manifest), grants: clone(grants) };
}
