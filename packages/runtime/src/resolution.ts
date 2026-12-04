/**
 * Loading (core sections 6.4 and 14). A load finds or creates the instance
 * of a definition id and instance name and opens a session on it for the
 * loading principal.
 *
 * - The first load installs the instance: its owner is the loading
 *   principal's person, or the person host policy names. A load by a
 *   principal with no person, and no owner named, is refused with
 *   `instance.forbidden`.
 * - A later load needs access to the instance; without it the load is
 *   refused with `instance.forbidden` and shows nothing of the instance.
 * - A load with a definition of another digest, or with a part that
 *   resolves to another digest, is an update: only the owner may make it,
 *   and anyone else is refused with `instance.forbidden` while the instance
 *   keeps what it runs.
 *
 * Building an instance checks the definition, builds the tree of app nodes,
 * binds providers once (with `config` evaluated with the owner's
 * environment, and required fields the definition leaves out supplied by
 * the host), reports on catalogs, controls, capabilities, parts, surfaces,
 * grants and code, and declares the instance's grant requests. Opening a
 * session answers what must be answered before the load completes (see
 * `requests.ts`). Anything required that cannot be satisfied fails the load
 * with `resolution.failed` and leaves nothing running.
 */
import { capabilityContract, catalogContext, check, controlContract, digestSync, joinPointer, originOf, satisfies, verifyDerivedFrom, withoutAssetData, withoutIncluded } from '@openappdefinition/core';
import type { CodeModule, Definition, Diagnostic, Linked, Part, TypeRef } from '@openappdefinition/core';
import type { AppRef, AuditLog, Decision, GrantStore, IssuedGrant, Principal, PrincipalRef } from '@openappdefinition/grants';
import { Auditor } from './audit.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { compileNode } from './compile.ts';
import { DEFAULT_INTERACTIVE_TIMEOUT_MS } from './gate.ts';
import type { NodeModel } from './compile.ts';
import { typeProblem, validateFields } from './fields.ts';
import { Instance, isDynamic, makeEnvironment } from './instance.ts';
import { isLocalized, personLanguagesOf, personOfConfig } from './language.ts';
import { AppNode } from './node.ts';
import type { Binding } from './node.ts';
import { placeOf, refKey, standIn } from './place.ts';
import type { RandomSource } from './random.ts';
import { approvalFor, approverMeta, approves, declaration, describeRequests, issueAnswer, issueUnasked, narrows, recordDecline, replacedKey, statusOf, termChanges, unasked } from './requests.ts';
import type { RequestInfo } from './requests.ts';
import { envOf, evalValue, personJson } from './scope.ts';
import { Session } from './session.ts';
import type { StateStorage } from './storage.ts';
import type { ApprovalRequest, CapabilityProvider, DeclinedAtLoad, DefinitionChange, EnvConfig, HostConfig, LoadOptions, LoadResult, ReportItem, ResolutionReport, ResumeResult, Surface } from './types.ts';
import { deepEqual, deepFreeze, entries, isObject, messageOf, own } from './util.ts';
import { AppImpl } from './app.ts';
import { normalizePrincipal } from './principal.ts';
import { EffectRecords } from './once.ts';

export interface HostServices {
  config: HostConfig;
  clock: Clock;
  random: RandomSource;
  grants: GrantStore;
  audit: AuditLog;
  storage: StateStorage;
  /** The host's environment, which `Host.setEnvironment` changes. */
  env: EnvConfig;
  /** The instances running on this host, by definition id and instance name. */
  instances: Map<string, Instance>;
  /** Loads in progress, by instance, so that two loads of one instance run one after the other. */
  locks: Map<string, Promise<unknown>>;
  /**
   * Instances being resumed, by key: each holds a place under
   * `HostConfig.maxUnattended` from before its first wait until it runs or
   * is refused, so that resumes at the same time never exceed the bound.
   */
  resuming: Set<string>;
  /**
   * Ids of the access grants given as the default member access, by
   * instance (`$defaultAccess` in storage): only these follow an update.
   * Access given with a list, or delegated with `App.delegate`, never does.
   */
  defaults: Map<string, Set<string>>;
  /**
   * The records of effects that happen once, by instance, kept across the
   * instance's rebuilds and updates: a call in progress under an identity
   * holds later calls under it on whichever instance runs next.
   */
  effects: Map<string, EffectRecords>;
  /**
   * When each person's acts that write records kept for life happened
   * within the last hour, by instance and then by person
   * (`maxGrantChangesPerPerson`): kept by the host, so that closing every
   * session and loading the instance again does not start the count again.
   */
  grantChanges: Map<string, Map<string, number[]>>;
}

/** The counts of acts that write records kept for life of an instance, made on first use. */
function grantChangesOf(h: HostServices, app: AppRef): Map<string, number[]> {
  const key = JSON.stringify([app.id, app.instance]);
  let m = h.grantChanges.get(key);
  if (m === undefined) {
    m = new Map();
    h.grantChanges.set(key, m);
  }
  return m;
}

/** The records of effects that happen once of an instance, made on first use. */
export function effectsOf(h: HostServices, app: AppRef): EffectRecords {
  const key = JSON.stringify([app.id, app.instance]);
  let e = h.effects.get(key);
  if (e === undefined) {
    e = new EffectRecords({
      app,
      storage: h.storage,
      clock: h.clock,
      maxRecords: Math.max(1, h.config.maxEffectRecordsPerPerson ?? 1000),
      maxBytes: Math.max(1, h.config.maxEffectBytesPerPerson ?? 1_048_576),
      // A claim outlives the longest a provider call may take.
      claimMs: 2 * (h.config.callTimeoutMs ?? 30_000),
    });
    h.effects.set(key, e);
  }
  return e;
}

/** The ids of the access grants of an instance given as the default member access, read from storage once. */
export async function defaultsOf(h: HostServices, app: AppRef): Promise<Set<string>> {
  const key = JSON.stringify([app.id, app.instance]);
  let set = h.defaults.get(key);
  if (set === undefined) {
    set = new Set();
    h.defaults.set(key, set);
    const stored = own(await loadInternal(h, app, '$defaultAccess'), 'grants');
    if (Array.isArray(stored)) for (const id of stored) if (typeof id === 'string') set.add(id);
  }
  return set;
}

/**
 * How a delegation of all of an access that lists actions is told apart
 * from one given with the same list (core section 6.1): only the first is
 * full access when the access it comes from is. Kept beside the default
 * grants, under this prefix.
 */
const WHOLE = 'whole:';

/** Records that a delegation was given of all of the access it comes from, with no list of its own. */
export function markWhole(h: HostServices, app: AppRef, grantId: string): void {
  markDefault(h, app, WHOLE + grantId);
}

/** Whether an access grant was given as the default member access, or (`whole`) delegated whole. */
export function isMarked(h: HostServices, app: AppRef, grantId: string, whole: boolean): boolean {
  return h.defaults.get(JSON.stringify([app.id, app.instance]))?.has(whole ? WHOLE + grantId : grantId) === true;
}

/** Records that an access grant was given as the default member access. */
export function markDefault(h: HostServices, app: AppRef, grantId: string, previous?: string): void {
  const key = JSON.stringify([app.id, app.instance]);
  void (async () => {
    const set = await defaultsOf(h, app);
    if (previous !== undefined) set.delete(previous);
    set.add(grantId);
    await saveDefaults(h, app, set);
  })();
  // Known at once, before storage has it, so an update that follows sees it.
  let now = h.defaults.get(key);
  if (now === undefined) {
    now = new Set();
    h.defaults.set(key, now);
  }
  if (previous !== undefined) now.delete(previous);
  now.add(grantId);
}

async function saveDefaults(h: HostServices, app: AppRef, set: Set<string>): Promise<void> {
  // Only grants still in force are kept, so the list stays as long as the instance's members.
  const valid = new Set(h.grants.list({ kind: 'access', app, valid: true }).map((g) => g.id));
  for (const id of [...set]) if (!valid.has(id.startsWith(WHOLE) ? id.slice(WHOLE.length) : id)) set.delete(id);
  await saveInternal(h, app, '$defaultAccess', { grants: [...set] });
}

const ALL_SURFACES: Surface[] = ['visual', 'voice', 'agent'];

/** What an instance was built with, for reports and for telling an update. */
interface Built {
  identity: Identity;
  items: ReportItem[];
  partControls: Map<AppNode, ReportItem[]>;
  controlsAt: number;
  rootControls: number;
  served: Surface[];
  diagnostics: Diagnostic[];
}

/** The definitions an instance runs: the root's id, version and digest, and those of every part it resolved. */
export interface Identity {
  id: string;
  version: string;
  digest: string;
  parts: Record<string, { id: string; version: string; digest: string }>;
  /** Stored entries of each definition (by part path) and their scopes, so an update can find what it no longer declares. */
  entries: Record<string, Record<string, string>>;
  /** The actions a member holds by default: every root action that is not `internal`. */
  memberActions: string[];
}

const built = new WeakMap<Instance, Built>();

/**
 * The note of a part, or of the design system, that came with the file: its
 * definition is a carried copy (core section 4), so its `id` is a claim of the
 * file and nothing this host vouches for.
 */
const CARRIED_NOTE = 'carried in the file';

function failure(items: ReportItem[], message: string, diagnostics: Diagnostic[] = [], code = 'resolution.failed'): LoadResult {
  return { ok: false, report: { ok: false, items }, diagnostics, error: { code, message } };
}

function forbidden(message: string): LoadResult {
  // Nothing of the instance is shown: no report items, no diagnostics.
  return failure([], message, [], 'instance.forbidden');
}

interface CompiledTree {
  model: NodeModel;
  parts: Map<string, CompiledTree>;
}

/** Compiles a linked tree, parts first: what a definition derives from a part's sensitive exported state is sensitive too. */
function compileTree(linked: Linked): CompiledTree {
  const parts = new Map<string, CompiledTree>();
  const sensitive = new Map<string, Set<string>>();
  for (const [name, childLinked] of Object.entries(linked.parts)) {
    const child = compileTree(childLinked);
    parts.set(name, child);
    sensitive.set(name, new Set(child.model.exportedState.filter((e) => child.model.sensitiveClosure.has(e))));
  }
  return { model: compileNode(linked, sensitive), parts };
}

function buildTree(linked: Linked, path: string[], parent: AppNode | undefined, part: Part | undefined, compiled: CompiledTree = compileTree(linked)): AppNode {
  const node = new AppNode(compiled.model, path, parent, part);
  if (part !== undefined && isObject(part.with)) {
    for (const input of Object.keys(part.with)) {
      const p = node.model.inputs.get(input);
      if (p !== undefined && p.length > 0) node.driven.push(p);
    }
  }
  for (const [name, childLinked] of Object.entries(linked.parts)) {
    const decl = own(linked.definition.parts, name) as Part | undefined;
    node.children.set(name, buildTree(childLinked, [...path, name], node, decl, compiled.parts.get(name)));
  }
  return node;
}

/** The identity of the definitions a linked tree resolves to. */
export function identityOf(linked: Linked): Identity {
  const parts: Identity['parts'] = {};
  const entriesOf: Identity['entries'] = {};
  const visit = (l: Linked, path: string[]): void => {
    const scopes: Record<string, string> = {};
    for (const [name, e] of entries(l.definition.state)) {
      if (!isObject(e) || 'derive' in e || 'source' in e) continue;
      scopes[name] = typeof e['scope'] === 'string' ? e['scope'] : 'user';
    }
    entriesOf[path.join('.')] = scopes;
    if (path.length > 0) parts[path.join('.')] = { id: l.definition.id, version: l.definition.version, digest: digestSync(l.definition) };
    for (const [name, child] of Object.entries(l.parts)) visit(child, [...path, name]);
  };
  visit(linked, []);
  const memberActionsOf = defaultMemberActions(linked);
  return { id: linked.definition.id, version: linked.definition.version, digest: digestSync(linked.definition), parts, entries: entriesOf, memberActions: memberActionsOf };
}

function sameDefinitions(a: Identity, b: Identity): boolean {
  return a.digest === b.digest && deepEqual(a.parts, b.parts);
}

/**
 * The most parts the record of an update names one by one. An app may
 * include up to 1024 definitions; the record's `partsChanged` counts every
 * part that changed, and `parts` lists the first of them by path.
 */
const MAX_RECORDED_PARTS = 32;

/** The parts of an identity, read as stored: an identity stored without parts has none. */
function partsOf(identity: Identity | undefined): Identity['parts'] {
  return identity !== undefined && isObject(identity.parts) ? identity.parts : {};
}

/**
 * Every part whose resolved definition differs between two identities,
 * in order of path: its path, and the `id`, version and digest before and
 * after. A part that is new has only the members after; one that is gone,
 * only those before.
 */
function changedParts(from: Identity['parts'], to: Identity['parts']): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const path of [...new Set([...Object.keys(from), ...Object.keys(to)])].sort()) {
    const a = Object.hasOwn(from, path) ? from[path] : undefined;
    const b = Object.hasOwn(to, path) ? to[path] : undefined;
    if (a?.digest === b?.digest) continue;
    out.push({
      part: path.split('.'),
      ...(a === undefined ? {} : { fromId: a.id, fromVersion: a.version, fromDigest: a.digest }),
      ...(b === undefined ? {} : { toId: b.id, toVersion: b.version, toDigest: b.digest }),
    });
  }
  return out;
}

/** One digest for the parts an instance resolved: of the path and digest of each, in order of path. */
function partsDigest(parts: Identity['parts']): string {
  return digestSync(Object.keys(parts).sort().map((path) => [path, parts[path]!.digest]));
}

function itemName(node: AppNode, name: string): string {
  return [...node.path, name].join('.');
}

/** The fully qualified name (`catalogId:contract`) of a control reference, when it resolves. */
function qualified(linked: Linked, ref: unknown): string | undefined {
  if (typeof ref !== 'string') return undefined;
  const match = controlContract(linked, ref);
  return match === undefined ? undefined : `${match.catalog.id}:${match.name}`;
}

/**
 * Walks the visual views of one definition and reports every control node,
 * with pointers into that definition. Each item's `detail.use` says what a
 * renderer draws for the node: `control`, `fallback`, `degradeTo` or
 * `placeholder`. `detail.contract` is the fully qualified name of the
 * contract drawn, when one is.
 */
function reportControls(node: AppNode, config: HostConfig, items: ReportItem[]): void {
  const visual = node.model.definition.surfaces?.visual;
  if (!isObject(visual)) return;
  const can = config.controls;
  const linked = node.model.linked;
  const walk = (n: unknown, pointer: string, depth: number): void => {
    if (!isObject(n) || depth > 200) return;
    if (typeof n['control'] === 'string') {
      const ref = n['control'];
      const match = controlContract(linked, ref);
      const catalogId = match?.catalog.id ?? '';
      const own_ = match === undefined ? undefined : `${catalogId}:${match.name}`;
      // A control whose catalog the host cannot find is missing: it resolves to its fallback.
      const answer = match === undefined ? 'none' : can === undefined ? 'full' : safeAnswer(() => can(catalogId, match.name));
      const support = match?.contract.surfaces?.visual;
      const withContract = (use: string, contract: string | undefined, extra: Record<string, unknown> = {}): Record<string, unknown> =>
        contract === undefined ? { ...extra, use } : { ...extra, use, contract };
      let item: ReportItem;
      if (answer === 'full' && support?.support !== 'degraded' && support?.support !== 'none') {
        item = { kind: 'control', name: ref, pointer, status: 'satisfied', detail: withContract('control', own_) };
      } else if (answer === 'full' || answer === 'degraded') {
        item = { kind: 'control', name: ref, pointer, status: 'degraded', note: support?.note ?? 'the host draws it with reduced fidelity', detail: withContract('control', own_) };
      } else if (isObject(n['fallback'])) {
        item = { kind: 'control', name: ref, pointer, status: 'degraded', note: 'the host cannot draw it; its fallback node is shown instead', detail: withContract('fallback', qualified(linked, n['fallback']['control'])) };
      } else if (support?.degradeTo !== undefined && (can === undefined || safeAnswer(() => can(catalogId, support.degradeTo!)) !== 'none')) {
        const to = support.degradeTo;
        item = { kind: 'control', name: ref, pointer, status: 'degraded', note: `the host cannot draw it; it degrades to ${to}`, detail: withContract('degradeTo', catalogId === '' ? undefined : `${catalogId}:${to}`, { degradeTo: to }) };
      } else {
        item = { kind: 'control', name: ref, pointer, status: 'missing', note: 'the host cannot draw it; a placeholder showing its accessible label is shown instead', detail: { use: 'placeholder' } };
      }
      items.push(item);
      if (Array.isArray(n['children'])) n['children'].forEach((c, i) => walk(c, `${pointer}/children/${i}`, depth + 1));
      for (const [slot, t] of entries(n['slots'])) walk(t, joinPointer(`${pointer}/slots`, slot), depth + 1);
      walk(n['fallback'], `${pointer}/fallback`, depth + 1);
    }
  };
  for (const [view, v] of entries(visual.views)) walk(own(v, 'body'), joinPointer('/surfaces/visual/views', view, 'body'), 0);
}

/**
 * Reports `meta.derivedFrom` of one definition when it carries a digest
 * (core section 14): verified when the host holds the definition it names
 * and the digest matches, unverified when the host does not hold it.
 * Returns why the load fails when the digest does not match.
 */
function reportOrigin(node: AppNode, registry: HostConfig['registry'], items: ReportItem[]): string | undefined {
  let v: ReturnType<typeof verifyDerivedFrom>;
  try {
    v = verifyDerivedFrom(node.model.definition, registry);
  } catch {
    v = { status: 'unverified' };
  }
  if (v.status === 'none') return undefined;
  const from = own(node.model.definition.meta, 'derivedFrom');
  const id = String(own(from, 'id'));
  const version = String(own(from, 'version'));
  const item = (status: ReportItem['status'], verified: boolean, note: string): ReportItem => ({ kind: 'origin', name: itemName(node, id), pointer: '/meta/derivedFrom', status, note, detail: { id, version, verified } });
  if (v.status === 'verified') {
    items.push(item('satisfied', true, `derived from ${id} ${version}, which this host holds and whose digest matches`));
    return undefined;
  }
  if (v.status === 'unverified') {
    items.push(item('degraded', false, `the origin is unverified: this host does not hold ${id} ${version}`));
    return undefined;
  }
  items.push(item('missing', false, `the digest of ${id} ${version} that this host holds does not match the one meta.derivedFrom gives`));
  return `the definition says it derives from ${id} ${version} with a digest that does not match the one this host holds`;
}

/**
 * Reports each type reference of one definition through a catalog the host
 * cannot find (core section 14): it is treated as `any` at run time and
 * marked `degraded`. Each type is reported once, at its first use.
 */
function reportTypes(node: AppNode, items: ReportItem[]): void {
  const linked = node.model.linked;
  const missing = new Set(Object.keys(isObject(linked.definition.uses?.catalogs) ? linked.definition.uses.catalogs : {}).filter((a) => !Object.hasOwn(linked.catalogs, a)));
  if (missing.size === 0) return;
  const seen = new Set<string>();
  let visited = 0;
  const walk = (v: unknown, pointer: string, depth: number): void => {
    if (depth > 64 || ++visited > 100_000) return;
    if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, `${pointer}/${i}`, depth + 1));
      return;
    }
    if (!isObject(v)) return;
    for (const [k, x] of Object.entries(v)) {
      const at = joinPointer(pointer, k);
      if ((k === 'type' || k === '$ref') && typeof x === 'string') {
        const m = /^([^:\s]+):([^[\]?\s]+)/.exec(x);
        if (m !== null && missing.has(m[1]!) && !seen.has(`${m[1]}:${m[2]}`)) {
          const name = `${m[1]}:${m[2]}`;
          seen.add(name);
          items.push({ kind: 'type', name: itemName(node, name), pointer: at, status: 'degraded', note: `its catalog (${m[1]}) was not found: values are taken as any type` });
        }
      } else walk(x, at, depth + 1);
    }
  };
  walk(linked.definition, '', 0);
}

function safeAnswer(f: () => unknown): 'full' | 'degraded' | 'none' {
  try {
    const a = f();
    return a === 'full' || a === 'degraded' ? a : 'none';
  } catch {
    return 'none';
  }
}

/**
 * The configuration of a capability: `config` evaluated once, member by
 * member, with the owner's environment (a member that fails is left
 * unsupplied), then each required field still missing supplied by the host
 * (`HostConfig.config`). Returns the value and what the host supplied, or
 * the field nobody supplied.
 */
function configFor(h: HostServices, app: AppRef, node: AppNode, alias: string, use: { config?: unknown }, contractId: string, fields: Record<string, unknown> | undefined, env: Record<string, unknown>): { value: Record<string, unknown>; supplied: Record<string, unknown> } | { missing: string } {
  const value: Record<string, unknown> = {};
  if (isObject(use.config)) {
    for (const [field, expr] of Object.entries(use.config)) {
      try {
        value[field] = evalValue(node, expr, { env: envOf(node, env) });
      } catch {
        // A member that fails is left unsupplied (core section 17).
      }
    }
  } else if (use.config !== undefined) {
    try {
      const v = evalValue(node, use.config, { env: envOf(node, env) });
      if (isObject(v)) Object.assign(value, v);
    } catch {
      // A config that fails is left unsupplied.
    }
  }
  const supplied: Record<string, unknown> = {};
  for (const [field, decl] of entries(fields)) {
    if (Object.hasOwn(value, field)) continue;
    const required = isObject(decl) && decl['required'] !== false && !Object.hasOwn(decl, 'default');
    if (!required) continue;
    let v: unknown;
    try {
      v = h.config.config?.({ app: { ...app }, part: [...node.path], alias, contract: contractId, field });
    } catch {
      v = undefined;
    }
    if (v === undefined) return { missing: field };
    value[field] = v;
    supplied[field] = v;
  }
  return { value, supplied };
}

/**
 * The configuration kept for a capability since it was bound for the
 * instance: `config` is evaluated once, with the owner's environment, and
 * kept until an update (core section 5).
 */
async function keptConfig(h: HostServices, app: AppRef, node: AppNode, alias: string): Promise<{ value: Record<string, unknown>; supplied: Record<string, unknown> } | undefined> {
  try {
    const r = await h.storage.load(configKey(app, node, alias));
    const v = r?.value;
    if (!isObject(v) || !isObject(v['value']) || !isObject(v['supplied'])) return undefined;
    return { value: v['value'], supplied: v['supplied'] };
  } catch {
    return undefined;
  }
}

function configKey(app: AppRef, node: AppNode, alias: string) {
  return { app: app.id, instance: app.instance, scope: 'shared' as const, person: '', device: '', entry: node.storageEntry(`$config.${alias}`) };
}

async function keepConfig(h: HostServices, app: AppRef, node: AppNode, alias: string, kept: { value: Record<string, unknown>; supplied: Record<string, unknown> }): Promise<void> {
  const key = configKey(app, node, alias);
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const cur = await h.storage.load(key);
      if ((await h.storage.save(key, kept, cur?.version ?? null)).ok) return;
    } catch {
      return;
    }
  }
}

async function bindNode(h: HostServices, app: AppRef, node: AppNode, items: ReportItem[], connected: Binding[], env: Record<string, unknown>, reuse: boolean): Promise<boolean> {
  let ok = true;
  const def = node.model.definition;
  for (const [alias, rawUse] of entries(def.capabilities)) {
    const use = rawUse as NonNullable<Definition['capabilities']>[string];
    const required = use.required !== false;
    const match = capabilityContract(node.model.linked, alias);
    const contractId = match === undefined ? String(use.contract) : `${match.catalog.id}:${match.name}`;
    const b: Binding = { alias, available: false, contractId, owned: false, traits: [...(match?.contract.interface.traits ?? [])] };
    if (match !== undefined) {
      b.contract = match.contract;
      b.catalog = match.catalog;
    }
    const mapped = own(node.part?.capabilities, alias);
    const name = itemName(node, alias);
    if (typeof mapped === 'string' && node.parent !== undefined) {
      const pb = node.parent.bindings.get(mapped);
      if (pb !== undefined) {
        b.available = pb.available;
        if (pb.provider !== undefined) b.provider = pb.provider;
        if (pb.instance !== undefined) b.instance = pb.instance;
        if (pb.origin !== undefined) b.origin = pb.origin;
        if (pb.declared !== undefined) b.declared = pb.declared;
        if (pb.supplied !== undefined) b.supplied = pb.supplied;
      }
      node.bindings.set(alias, b);
      items.push({ kind: 'capability', name, status: b.available ? 'satisfied' : 'missing', note: `uses the parent's capability ${mapped}`, detail: { contract: contractId, provider: b.provider?.id ?? null } });
      if (!b.available && required) ok = false;
      continue;
    }
    b.declared = { part: [...node.path], alias, config: use.config === undefined ? null : use.config };
    const range = own(own(def.uses?.catalogs, match?.alias ?? ''), 'version');
    const candidates = (h.config.providers ?? []).filter(
      (p) => isObject(p) && p.contract === contractId && typeof p.version === 'string' && (typeof range !== 'string' || satisfies(p.version, range)),
    );
    const explicit = own(h.config.bindings, name);
    let chosen: CapabilityProvider | undefined;
    let note: string | undefined;
    if (typeof explicit === 'string') {
      chosen = candidates.find((p) => p.id === explicit);
      if (chosen === undefined) note = `the provider chosen for it (${explicit}) does not implement ${contractId} in a matching version`;
    } else {
      for (const id of use.prefer ?? []) {
        chosen = candidates.find((p) => p.id === id);
        if (chosen !== undefined) break;
      }
      chosen ??= candidates[0];
      if (chosen === undefined) note = `no provider implements ${contractId}${typeof range === 'string' ? ` ${range}` : ''}`;
    }
    let supplied: Record<string, unknown> | undefined;
    if (chosen !== undefined && match !== undefined) {
      try {
        // Kept since the capability was first bound for the instance; evaluated again only at an update.
        const kept = reuse ? await keptConfig(h, app, node, alias) : undefined;
        const cfgValue = kept ?? configFor(h, app, node, alias, use, contractId, match.contract.interface.config as Record<string, unknown> | undefined, env);
        if ('missing' in cfgValue) throw new Error(`its required configuration ${cfgValue.missing} is not supplied`);
        supplied = cfgValue.supplied;
        if (kept === undefined) await keepConfig(h, app, node, alias, { value: cfgValue.value, supplied: cfgValue.supplied });
        const cfg = validateFields(catalogContext(node.model.linked, match.catalog), match.contract.interface.config, cfgValue.value);
        if (!cfg.ok) throw new Error(`its config does not match the contract: ${cfg.message}`);
        const provider = chosen;
        const instance = await withTimeout(h.clock, h.config.callTimeoutMs ?? 30_000, Promise.resolve().then(() => provider.connect(cfg.value, { app: { ...app }, alias, part: [...node.path] })), () => new Error('the provider did not connect in time'));
        if (!isObject(instance) || typeof (instance as { call?: unknown }).call !== 'function') throw new Error('the provider returned no usable instance');
        b.provider = provider;
        b.instance = instance;
        b.owned = true;
        b.available = true;
        if (Object.keys(supplied).length > 0) b.supplied = supplied;
        if (b.traits.includes('egress') && typeof cfg.value['origin'] === 'string') {
          const origin = originOf(cfg.value['origin']);
          if (origin !== undefined) b.origin = origin;
        }
        connected.push(b);
      } catch (e) {
        note = `${chosen.id} could not be connected: ${messageOf(e)}`;
      }
    }
    if (note !== undefined) b.note = note;
    node.bindings.set(alias, b);
    const detail: Record<string, unknown> = { contract: contractId, provider: b.provider?.id ?? null, required };
    if (b.supplied !== undefined) detail['supplied'] = { ...b.supplied };
    const item: ReportItem = { kind: 'capability', name, status: b.available ? 'satisfied' : 'missing', detail };
    if (note !== undefined) item.note = note;
    else if (b.provider !== undefined) item.note = `bound to ${b.provider.id}${b.provider.pricing !== undefined && b.provider.pricing.model !== 'free' ? ` (${b.provider.pricing.model})` : ''}`;
    items.push(item);
    if (!b.available && required) ok = false;
  }
  for (const child of node.children.values()) {
    const childOk = await bindNode(h, app, child, items, connected, env, reuse);
    const carried = child.model.linked.carried === true;
    const notes = [...(carried ? [CARRIED_NOTE] : []), ...(childOk ? [] : ['a capability the part requires is missing'])];
    const detail = { id: child.model.definition.id, version: child.model.definition.version, ...(carried ? { carried: true } : {}) };
    items.push({ kind: 'part', name: child.path.join('.'), pointer: `/parts/${child.name}`, status: childOk ? 'satisfied' : 'missing', ...(notes.length === 0 ? {} : { note: notes.join('; ') }), detail });
    if (!childOk) ok = false;
  }
  return ok;
}

async function checkCode(h: HostServices, node: AppNode, items: ReportItem[]): Promise<void> {
  for (const [name, raw] of entries(node.model.definition.code)) {
    const mod = raw as CodeModule;
    const source = own(mod, 'source');
    const pointer = `/code/${name}`;
    let issue: { code: string; message: string } | undefined;
    if (h.config.codeRunner === undefined) issue = { code: 'code.unsupported', message: 'this host does not run code modules' };
    else if (own(mod, 'runtime') !== 'js') issue = { code: 'code.unsupported', message: `this host runs only js modules, not ${String(own(mod, 'runtime'))}` };
    else if (typeof source !== 'string') issue = { code: 'code.unsupported', message: 'this host runs only inline module sources' };
    else if (h.config.codeRunner.validate !== undefined) {
      try {
        const runner = h.config.codeRunner;
        await withTimeout(h.clock, h.config.callTimeoutMs ?? 30_000, Promise.resolve().then(() => runner.validate!({ runtime: 'js', source })), () => new Error('validation did not finish in time'));
      } catch (e) {
        issue = { code: 'code.failed', message: `the module cannot be used: ${messageOf(e)}` };
      }
    }
    if (issue !== undefined) node.codeIssues.set(name, issue);
    items.push({ kind: 'code', name: itemName(node, name), pointer, status: issue === undefined ? 'satisfied' : 'missing', ...(issue === undefined ? {} : { note: issue.message }) });
  }
  for (const child of node.children.values()) await checkCode(h, child, items);
}

function makeEnv(clock: Clock, cfg: EnvConfig, linked: Linked): Record<string, unknown> {
  return makeEnvironment(clock.now(), cfg, null, { root: linked.definition, localized: treeLocalized(linked) });
}

/** Whether a definition or any part below it carries `localization`. */
function treeLocalized(linked: Linked, depth = 0): boolean {
  if (isLocalized(linked.definition)) return true;
  return depth < 16 && Object.values(linked.parts ?? {}).some((p) => treeLocalized(p, depth + 1));
}

/** A person principal for a reference: answers and grants by use are given in a person's name. */
function personPrincipal(ref: PrincipalRef, name?: string): Principal {
  return { id: ref.id, kind: 'person', ...(name === undefined ? {} : { name }), roles: [], onBehalfOf: null };
}

/**
 * Whether a checked definition can be loaded: it passes its checks, or the
 * only errors are catalogs the host cannot find, which do not fail a load by
 * themselves (core section 14): their controls are missing, their
 * capabilities missing and their types `any`, and the report says so.
 */
function loadable(checked: ReturnType<typeof check>): boolean {
  if (checked.linked === undefined) return false;
  return checked.ok || checked.diagnostics.every((d) => d.severity !== 'error' || d.code === 'uses.catalogNotFound');
}

/**
 * A linked tree whose definitions, the root's and every part's, carry no
 * `data` in their assets and no `included`. The runtime never needs the
 * bytes of a picture, nor the carried copies once linking has found the
 * parts and the design system in them: what an app keeps and gives out is
 * the definition without them, which has the same digest (core section 16).
 * Whether a part or the design system came from the file stays on the tree
 * (`Linked.carried`, `Linked.designCarried`). A part linked at several places
 * stays one object.
 */
export function withoutLinkedAssetData(linked: Linked, done = new Map<Linked, Linked>()): Linked {
  const seen = done.get(linked);
  if (seen !== undefined) return seen;
  const out: Linked = { ...linked, definition: withoutIncluded(withoutAssetData(linked.definition)), parts: {} };
  done.set(linked, out);
  for (const [name, part] of Object.entries(linked.parts)) out.parts[name] = withoutLinkedAssetData(part, done);
  return out;
}

/** Loads a definition: finds or creates the instance and opens a session on it. */
export async function loadApp(h: HostServices, definition: unknown, options: LoadOptions): Promise<LoadResult> {
  const p0 = normalizePrincipal(options?.principal);
  if (p0 === undefined) return failure([], 'the loading principal must have an id and a kind of person, agent or app');
  if (p0.kind === 'app') return forbidden('an app principal does not load an app instance');
  // Roles are never taken from the principal a caller presents: they come from the grant store.
  const principal: Principal = stripRoles(p0);
  try {
    standIn(principal);
  } catch (e) {
    return failure([], `the loading principal is not valid: ${messageOf(e)}`);
  }
  let checked: ReturnType<typeof check>;
  try {
    checked = check(definition, h.config.registry);
  } catch (e) {
    return failure([], `the definition could not be checked: ${messageOf(e)}`);
  }
  if (!loadable(checked)) return failure([], 'the definition does not pass its checks', checked.diagnostics);
  // The checks have read the pictures' bytes and the carried copies; from here on the app holds its definitions without them.
  const linked = withoutLinkedAssetData(checked.linked!);
  const name = typeof options.instance === 'string' && options.instance !== '' ? options.instance : h.random.uuid();
  const key = JSON.stringify([linked.definition.id, name]);
  const previous = h.locks.get(key) ?? Promise.resolve();
  // The timers of an instance this load built start once the load ended.
  const loadThen = (): Promise<LoadResult> => loadLocked(h, linked, checked.diagnostics, name, principal, options).finally(() => h.instances.get(key)?.releaseTimers());
  const run = previous.then(loadThen, loadThen);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  h.locks.set(key, tail);
  void tail.then(() => {
    if (h.locks.get(key) === tail) h.locks.delete(key);
  });
  return run;
}

/** Runs `work` after every earlier load or resume of the same instance. */
function locked<T>(h: HostServices, key: string, work: () => Promise<T>): Promise<T> {
  const previous = h.locks.get(key) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  h.locks.set(key, tail);
  void tail.then(() => {
    if (h.locks.get(key) === tail) h.locks.delete(key);
  });
  return run;
}

/** Instances running on this host with no session open, and the places held by resumes under way. */
export function unattendedCount(h: HostServices, except?: Instance): number {
  let n = 0;
  const own = except === undefined ? undefined : JSON.stringify([except.app.id, except.app.instance]);
  for (const k of h.resuming) if (k !== own) n++;
  for (const i of h.instances.values()) if (i !== except && i.unattended && i.running) n++;
  return n;
}

/**
 * Starts an installed instance with no session (core section 6.4, work with
 * nobody present), as a host does at start for an instance that holds a
 * grant on a capability with the `background` trait: it is built from
 * storage, its providers are bound and subscribed and its timers started,
 * and nobody is asked anything. Refused for an instance that is not
 * installed, one that runs a definition of another digest, one that holds
 * no such grant, and when the host runs as many instances with no session
 * as `HostConfig.maxUnattended` allows. An instance already running is
 * left as it is.
 */
export async function resumeApp(h: HostServices, definition: unknown, name: unknown): Promise<ResumeResult> {
  const refuse = (code: string, message: string): ResumeResult => ({ ok: false, error: { code, message, by: 'host' } });
  if (typeof name !== 'string' || name === '') return refuse('resolution.failed', 'resume needs the name of an installed app instance');
  let checked: ReturnType<typeof check>;
  try {
    checked = check(definition, h.config.registry);
  } catch (e) {
    return refuse('resolution.failed', `the definition could not be checked: ${messageOf(e)}`);
  }
  if (!loadable(checked)) return refuse('resolution.failed', 'the definition does not pass its checks');
  const linked = withoutLinkedAssetData(checked.linked!);
  const app: AppRef = { id: linked.definition.id, instance: name };
  const key = JSON.stringify([app.id, name]);
  return locked(h, key, async () => {
    const live = h.instances.get(key);
    if (live !== undefined && !live.disposed) {
      return sameDefinitions(built.get(live)!.identity, identityOf(linked)) ? { ok: true } : refuse('resolution.failed', 'the app instance runs another definition');
    }
    const record = h.grants.instance(app);
    if (record === undefined) return refuse('resolution.failed', 'no app instance of this name is installed on this host');
    // The place is taken before the first wait and given back however the resume ends.
    const max = h.config.maxUnattended ?? 16;
    if (unattendedCount(h) >= max) return refuse('resolution.failed', `this host runs as many app instances with nobody present as it allows (${max})`);
    h.resuming.add(key);
    try {
      return await resumeReserved(h, linked, checked.diagnostics, app, key, record.owner.id, refuse);
    } finally {
      h.resuming.delete(key);
      // The timers of the instance this resume built start once the resume ended.
      h.instances.get(key)?.releaseTimers();
    }
  });
}

/** The rest of `resumeApp`, run while the instance holds its place under `maxUnattended`. */
async function resumeReserved(
  h: HostServices,
  linked: NonNullable<ReturnType<typeof check>['linked']>,
  diagnostics: ReturnType<typeof check>['diagnostics'],
  app: AppRef,
  key: string,
  ownerId: string,
  refuse: (code: string, message: string) => ResumeResult,
): Promise<ResumeResult> {
  {
    const identity = identityOf(linked);
    const stored = (await loadInternal(h, app, '$definition')) as Identity | undefined;
    if (stored === undefined || !sameDefinitions(stored, identity)) return refuse('resolution.failed', 'the app instance runs another definition: only a load by its owner updates it');
    const storedOwner = await loadInternal(h, app, '$owner');
    const ownerRef: PrincipalRef = { id: ownerId, kind: 'person' };
    const ownerName = isObject(storedOwner) && typeof storedOwner['name'] === 'string' ? storedOwner['name'] : ownerRef.id;
    const ownerP = personPrincipal(ownerRef, ownerName);
    const auditor = new Auditor(h.audit, app, () => {});
    const ownerEnv = makeEnv(h.clock, h.env, linked);
    const b = await buildInstance(h, app, linked, identity, diagnostics, ownerRef, ownerName, ownerEnv, auditor, true);
    if ('error' in b) return refuse('resolution.failed', b.error);
    const instance = b.instance;
    const cause = auditor.record({ kind: 'lifecycle', principal: instance.appPrincipalFor(instance.ownerPlace), data: { event: 'resume', definition: app.id, version: linked.definition.version } });
    try {
      // What the host binds may have changed since the instance last ran: that is the host's change, and nobody is asked.
      await declareRequests(h, instance, { by: ownerP, hostPolicy: 'what this host binds for the app changed', ...(cause === '' ? {} : { cause }) });
      if (!instance.backgroundHeld()) {
        await instance.dispose();
        return refuse('grant.denied', 'the app instance holds no grant on a capability that runs in the background');
      }
      await instance.initState(ownerEnv);
    } catch (e) {
      await instance.dispose();
      return refuse('resolution.failed', `the app instance could not be started: ${messageOf(e)}`);
    }
    instance.subscribeProviders();
    await instance.startTimers();
    if (instance.disposed) return refuse('resolution.failed', 'the app instance stopped while it was being started');
    instance.running = true;
    h.instances.set(key, instance);
    // Its grants are watched from now on, as when a session opens: it stops when its background grant runs out.
    instance.watchExpiry();
    return { ok: true };
  }
}

/**
 * Declares an instance's requests to the grant store. A grant withdrawn
 * because its request changed is remembered as replaced until it is
 * answered, with what it was given for (the terms of the request as it was
 * declared before, kept in `$terms`: a declaration withdraws every grant
 * given for an older one), so that the approver can be told what changed.
 */
async function declareRequests(h: HostServices, instance: Instance, options: { by: Principal; hostPolicy?: string; cause?: string }): Promise<void> {
  await instance.loadReplaced();
  // A grant that ran out while the instance was not running is remembered before the store lets it go.
  await instance.noteRanOut(true);
  const previous = await instance.loadTerms();
  const declared = h.grants.declareRequests(instance.app, declaration(instance.requests), options);
  for (const w of declared.withdrawn) {
    if (w.reason !== 'changed') continue;
    const info = instance.requests.find((i) => i.name === w.request && i.part.join('.') === w.part.join('.'));
    if (info === undefined) continue;
    const k = replacedKey(info, w.person ?? null);
    instance.replaced.set(k, w.grant);
    // The withdrawn grant answered the request as it was last declared: every older answer was withdrawn then.
    const before = previous.get(info.key);
    if (before !== undefined) instance.replacedTerms.set(k, before);
    else instance.replacedTerms.delete(k);
  }
  if (declared.withdrawn.length > 0) await instance.saveReplaced();
  const now = instance.requests.filter((i) => i.status === 'declared' && i.terms !== undefined);
  if (now.length !== previous.size || now.some((i) => termChanges(previous.get(i.key) ?? {}, i.terms!).length > 0)) await instance.saveTerms();
}

function stripRoles(p: Principal): Principal {
  return { ...p, roles: [], onBehalfOf: p.onBehalfOf === null ? null : stripRoles(p.onBehalfOf) };
}

async function loadLocked(h: HostServices, linked: Linked, diagnostics: Diagnostic[], name: string, principal: Principal, options: LoadOptions): Promise<LoadResult> {
  const def = linked.definition;
  const app: AppRef = { id: def.id, instance: name };
  const key = JSON.stringify([def.id, name]);
  const identity = identityOf(linked);
  const who = standIn(principal);
  const isPerson = (ref: PrincipalRef): boolean => principal.kind === 'person' && principal.id === ref.id && ref.kind === 'person';
  const sessionEnvConfig: EnvConfig = { ...h.env, ...(isObject(options.env) ? pickEnv(options.env) : {}) };
  const auditor = new Auditor(h.audit, app, () => {});

  let live = h.instances.get(key);
  if (live !== undefined && live.disposed) {
    h.instances.delete(key);
    live = undefined;
  }
  // The instance as the grant store and storage know it, when it is not running.
  const record = live === undefined ? h.grants.instance(app) : undefined;
  const storedOwner = live === undefined ? await loadInternal(h, app, '$owner') : undefined;
  const storedIdentity = live === undefined ? ((await loadInternal(h, app, '$definition')) as Identity | undefined) : undefined;
  let owner: PrincipalRef & { name?: string } | undefined = live !== undefined ? { ...live.owner, name: live.ownerName } : record !== undefined ? { ...record.owner } : undefined;
  if (owner === undefined && isObject(storedOwner) && typeof storedOwner['id'] === 'string') {
    // The grant store forgot an instance whose values storage keeps: only its owner installs it again.
    owner = { id: storedOwner['id'], kind: 'person', ...(typeof storedOwner['name'] === 'string' ? { name: storedOwner['name'] } : {}) };
    if (!isPerson(owner)) return forbidden('this app instance belongs to someone else');
  }
  const installing = live === undefined && record === undefined;
  if (installing && owner === undefined) {
    const named = options.owner;
    if (isObject(named) && typeof named.id === 'string' && named.id !== '' && named.kind === 'person') owner = { id: named.id, kind: 'person', ...(typeof named.name === 'string' ? { name: named.name } : {}) };
    else if (who.isPerson) owner = { ...who.owner, name: who.name };
    else return forbidden('an app instance is installed for a person; this principal acts for no person and host policy names no owner');
  }
  const ownerRef: PrincipalRef = { id: owner!.id, kind: 'person' };
  const ownerName = owner!.name ?? (isPerson(ownerRef) && typeof principal.name === 'string' ? principal.name : ownerRef.id);
  const runningIdentity = live !== undefined ? built.get(live)?.identity : storedIdentity;
  const updating = !installing && runningIdentity !== undefined && !sameDefinitions(runningIdentity, identity);

  // Who may come in. Access is checked first, with one message for everyone without it, so a
  // refusal tells nothing of the instance, not even whether it runs the definition presented.
  if (!installing) {
    const holds = live !== undefined ? live.holdsAccess(principal, false) : holdsSomeAccess(h.grants, app, principal);
    if (!holds) return forbidden('this principal holds no access to this app instance');
  }
  if (updating && !isPerson(ownerRef)) return forbidden('only the owner of this app instance may change the definition it runs');

  let instance = live;
  let report: ReportItem[];
  let fresh = false;
  const loadAuditor = auditor;
  const loadRecord = loadAuditor.record({ kind: 'lifecycle', principal, data: { event: 'load', definition: def.id, version: def.version } });
  const failed = (message: string, items: ReportItem[], cause = loadRecord): LoadResult => {
    loadAuditor.record({ kind: 'lifecycle', principal, cause, data: { event: 'load', phase: 'result' }, error: { code: 'resolution.failed', message } });
    return failure(items, message, diagnostics);
  };

  if (instance === undefined || updating) {
    if (updating && live !== undefined) {
      // The instance stops running the old definition: every session on it ends.
      await live.dispose('updated');
      h.instances.delete(key);
    }
    const ownerEnv = makeEnv(h.clock, isPerson(ownerRef) ? sessionEnvConfig : h.env, linked);
    const b = await buildInstance(h, app, linked, identity, diagnostics, ownerRef, ownerName, ownerEnv, auditor, !installing && !updating);
    if ('error' in b) return failed(b.error, b.items);
    instance = b.instance;
    fresh = true;
    if (installing) {
      try {
        h.grants.install(app, principal.kind === 'person' && principal.id === ownerRef.id ? principal : personPrincipal(ownerRef, ownerName), {
          ...(Array.isArray(options.ownerRoles) ? { roles: options.ownerRoles.filter((r) => typeof r === 'string') } : {}),
          ...(loadRecord === '' ? {} : { cause: loadRecord }),
        });
      } catch (e) {
        await instance.dispose();
        return failed(`the app instance could not be installed: ${messageOf(e)}`, built.get(instance)!.items);
      }
      await saveInternal(h, app, '$owner', { id: ownerRef.id, kind: 'person', name: ownerName });
      // A person the host's policy names as owner admits the loading principal as a member by the same policy.
      if (!isPerson(ownerRef)) {
        try {
          const given = admitDefault(h.grants, instance, principal, personPrincipal(ownerRef, ownerName), loadRecord);
          markDefault(h, app, given.id);
        } catch (e) {
          await instance.dispose();
          return failed(`the loading principal could not be admitted: ${messageOf(e)}`, built.get(instance)!.items);
        }
      }
    }
    if (updating) {
      const partChanges = changedParts(partsOf(runningIdentity), identity.parts);
      loadAuditor.record({
        kind: 'update',
        principal,
        cause: loadRecord,
        data: {
          check: 'definition',
          fromVersion: runningIdentity?.version ?? null,
          fromDigest: runningIdentity?.digest ?? null,
          toVersion: identity.version,
          toDigest: identity.digest,
          parts: partChanges.slice(0, MAX_RECORDED_PARTS),
          partsChanged: partChanges.length,
        },
      });
    }
    // Declare what the instance asks for now. A change is the owner's (an update), or the host's own (a provider or configuration it binds changed).
    try {
      await declareRequests(h, instance, {
        by: isPerson(ownerRef) ? principal : personPrincipal(ownerRef, ownerName),
        ...(isPerson(ownerRef) || installing ? {} : { hostPolicy: 'what this host binds for the app changed' }),
        ...(loadRecord === '' ? {} : { cause: loadRecord }),
      });
    } catch (e) {
      await instance.dispose();
      return failed(`the grant requests could not be declared: ${messageOf(e)}`, built.get(instance)?.items ?? []);
    }
    // A member admitted with the default access holds the new definition's default. Only grants recorded as
    // given by default follow, with what was delegated whole from them: access given with a list, and every
    // delegation given with a list, keep exactly what they hold.
    if (updating) {
      const ownerP = personPrincipal(ownerRef, ownerName);
      const fresh = memberActions(instance);
      const defaults = await defaultsOf(h, app);
      for (const g of h.grants.list({ kind: 'access', app, valid: true })) {
        if (!defaults.has(g.id) || g.issuer.id !== ownerRef.id || g.issuer.kind !== 'person') continue;
        if (sameNames(g.actions, fresh)) continue;
        try {
          const made = replaceAccess(h.grants, app, ownerP, { id: g.holder.id, kind: g.holder.kind, roles: [], onBehalfOf: null }, { actions: fresh, resources: g.resources ?? '*', roles: g.roles ?? [], ...(g.expiresAt === undefined ? {} : { expiresAt: g.expiresAt }) }, loadRecord, wholeMarks(h, app));
          defaults.delete(g.id);
          defaults.add(made.id);
        } catch (e) {
          instance.diag(undefined, `the default access of a member could not follow the update: ${messageOf(e)}`);
        }
      }
      await saveDefaults(h, app, defaults);
    }
    try {
      await instance.initState(ownerEnv);
      if (updating && runningIdentity !== undefined) await migrate(h, instance, runningIdentity, built.get(instance)!.items, ownerEnv);
    } catch (e) {
      await instance.dispose();
      return failed(`the app's state could not be set up: ${messageOf(e)}`, built.get(instance)?.items ?? []);
    }
    await saveInternal(h, app, '$definition', identity);
    if (updating) await instance.pruneSchedules();
    instance.subscribeProviders();
    await instance.startTimers();
    h.instances.set(key, instance);
  }
  const info = built.get(instance)!;
  report = visibleItems(info.items, instance, principal);

  // The session.
  const inst = instance;
  // Sessions are counted as they stand now: one whose access ended does not count. A principal acting
  // for no person counts against the person who gave it its access, and the owner is never shut out
  // by members: the owner is held only to the per-person bound.
  const going = [...inst.sessions.values()].filter((x) => x.live());
  const share = inst.shareOfPrincipal(principal);
  const mine = going.filter((x) => inst.shareOf(x) === share).length;
  const isOwner = share === refKey(inst.owner);
  if ((going.length >= inst.maxSessions && !isOwner) || mine >= inst.maxSessionsPerPerson) {
    if (fresh && inst.sessions.size === 0) await inst.dispose();
    const message = mine >= inst.maxSessionsPerPerson
      ? `this person has as many sessions open on this app instance as this host allows (${inst.maxSessionsPerPerson})`
      : `this app instance has as many sessions open as this host allows (${inst.maxSessions})`;
    return failed(message, report);
  }
  // An agent's session has a device of its own unless the host names one: it never shares its person's device values.
  const device =
    typeof options.device === 'string' && options.device !== ''
      ? options.device
      : principal.kind === 'agent'
        ? JSON.stringify(['agent', principal.id])
        : (h.config.device ?? 'device');
  const sessionId = h.random.uuid();
  const place = placeOf(principal, device, sessionId);
  const session = new Session({
    id: sessionId,
    principal,
    person: personJson(principal),
    place,
    device,
    envConfig: sessionEnvConfig,
    env: inst.makeEnv(sessionEnvConfig),
    authority: Array.isArray(options.authority) ? options.authority.filter((x) => typeof x === 'string') : [],
  });
  session.loadRecord = loadRecord;
  for (const k of Object.keys(sessionEnvConfig) as (keyof EnvConfig)[]) if (isObject(options.env) && Object.hasOwn(options.env, k)) session.ownEnv.add(k);
  inst.attach(session);
  const endSession = async (): Promise<void> => {
    await inst.endSession(session);
  };
  try {
    await inst.ensurePlace(place);
  } catch (e) {
    await endSession();
    return failed(messageOf(e), report);
  }

  // Answers before the load completes.
  const answered = await answerAtLoad(inst, session, updating ? 'update' : 'load', options, loadRecord, report);
  await inst.pruneReplaced();
  if (!answered.ok) {
    await endSession();
    const result = failed(answered.message, report, answered.cause || loadRecord);
    return answered.declined === undefined || result.ok ? result : { ...result, declined: answered.declined };
  }

  // The definition changed since this person last used the instance: the app's own, or a part's. `$seen` holds the
  // app's digest, its version and one digest of its parts (`partsDigest`). An entry kept without `parts` holds the
  // app's own digest alone: it tells of a change of that digest only, and is then kept again with the parts.
  let changed: DefinitionChange | undefined;
  const seenKey = inst.storageKey(inst.root, '$seen', 'user', place);
  const seen = await inst.load(seenKey);
  const seenDigest = own(seen?.value, 'digest');
  const seenParts = own(seen?.value, 'parts');
  const nowParts = partsDigest(identity.parts);
  const differs = typeof seenDigest === 'string' && (seenDigest !== identity.digest || (typeof seenParts === 'string' && seenParts !== nowParts));
  if (differs && !(updating && isPerson(ownerRef))) {
    const fromVersion = own(seen?.value, 'version');
    changed = { fromVersion: typeof fromVersion === 'string' ? fromVersion : null, toVersion: identity.version };
  }
  if (seenDigest !== identity.digest || seenParts !== nowParts) await inst.saveInternal(seenKey, () => ({ digest: identity.digest, version: identity.version, parts: nowParts }));

  await inst.startSessionTimers(session);
  inst.grantsChanged();
  const reportObj: ResolutionReport = { ok: true, items: report };
  const reports = new Map<AppNode, ResolutionReport>([[inst.root, reportObj]]);
  for (const [n, list] of info.partControls) {
    reports.set(n, { ok: true, items: [...report.slice(0, info.controlsAt), ...list, ...report.slice(info.controlsAt + info.rootControls)] });
  }
  const appObj = new AppImpl(inst, session, inst.root, (n) => reports.get(n) ?? reportObj, info.served, (n, p) => reportNow(inst, p, n));
  // `install` is the instance's first load.
  const installedKey = inst.storageKey(inst.root, '$installed', 'shared', null);
  if ((await inst.load(installedKey)) === undefined) {
    let first = false;
    try {
      first = (await h.storage.save(installedKey, { at: inst.hostEnv['now'] }, null)).ok;
    } catch {
      first = true;
    }
    if (first) {
      const rec = loadAuditor.record({ kind: 'lifecycle', principal, cause: loadRecord, data: { event: 'install' } });
      void inst.fireLifecycle('install', session, rec);
    }
  }
  // `becomes` triggers with `initial: true` that already hold fire when a session opens, in that session.
  void inst.fireInitialBecomes(session, loadRecord);
  return changed === undefined ? { ok: true, app: appObj, report: reportObj } : { ok: true, app: appObj, report: reportObj, changed };
}

function pickEnv(env: object): EnvConfig {
  const out: EnvConfig = {};
  const e = env as Record<string, unknown>;
  if (typeof e['timezone'] === 'string') out.timezone = e['timezone'];
  if (typeof e['locale'] === 'string') out.locale = e['locale'];
  if (typeof e['currency'] === 'string' || e['currency'] === null) out.currency = e['currency'] as string | null;
  if (typeof e['online'] === 'boolean') out.online = e['online'];
  const languages = personLanguagesOf(e['languages']);
  if (languages !== undefined) out.languages = languages;
  if (typeof e['language'] === 'string' || e['language'] === null) out.language = e['language'] as string | null;
  return out;
}

/** Whether an authority grant was given, at the root of its chain, by a given person. */
function authorityFrom(store: GrantStore, id: string, person: PrincipalRef): boolean {
  try {
    const chain = store.chain(id);
    const root = chain[0];
    return root !== undefined && root.issuer.id === person.id && root.issuer.kind === person.kind;
  } catch {
    return false;
  }
}

function holdsSomeAccess(store: GrantStore, app: AppRef, principal: Principal): boolean {
  try {
    const a = store.effectiveAccess(app, principal);
    return a.actions === '*' || a.actions.length > 0 || a.resources === '*' || a.resources.length > 0;
  } catch {
    return false;
  }
}

async function loadInternal(h: HostServices, app: AppRef, entry: string): Promise<unknown> {
  try {
    const r = await h.storage.load({ app: app.id, instance: app.instance, scope: 'shared', person: '', device: '', entry });
    return r?.value;
  } catch {
    return undefined;
  }
}

async function saveInternal(h: HostServices, app: AppRef, entry: string, value: unknown): Promise<void> {
  const key = { app: app.id, instance: app.instance, scope: 'shared' as const, person: '', device: '', entry };
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const cur = await h.storage.load(key);
      const r = await h.storage.save(key, value, cur?.version ?? null);
      if (r.ok) return;
    } catch {
      return;
    }
  }
}

/** The actions a member holds by default (core section 6.4), as `defaultMemberActions` gives them for the running definition. */
export function memberActions(instance: Instance): string[] {
  return defaultMemberActions(instance.root.model.linked);
}

/**
 * A member's default access (core section 6.4): every action of the root
 * that is not `internal`, and, as `part.action`, the actions its parts
 * export.
 */
function defaultMemberActions(linked: Linked): string[] {
  const out = entries(linked.definition.actions)
    .filter(([, a]) => !(isObject(a) && a['internal'] === true))
    .map(([n]) => n);
  for (const [part, child] of Object.entries(linked.parts)) {
    const actions = child.definition.actions;
    for (const name of child.definition.exports?.actions ?? []) {
      const a = own(actions, name);
      if (isObject(a) && a['internal'] !== true) out.push(`${part}.${name}`);
    }
  }
  return out;
}

/** A list or `'*'`, as access grants hold actions, resources and roles. */
type Names = string[] | '*';

function intersect(a: Names | undefined, b: Names | undefined): Names {
  const x = a ?? [];
  const y = b ?? [];
  if (x === '*') return y === '*' ? '*' : [...y];
  if (y === '*') return [...x];
  return x.filter((n) => y.includes(n));
}

function sameNames(a: Names | undefined, b: readonly string[]): boolean {
  if (!Array.isArray(a)) return false;
  return a.length === b.length && b.every((n) => a.includes(n));
}

/** How `replaceAccess` tells a delegation given of all of an access, and records one it makes again (`markWhole`). */
export interface WholeMarks {
  isWhole(grantId: string): boolean;
  markWhole(grantId: string): void;
}

/** The marks of delegations given whole of an instance, as the host keeps them beside the default grants. */
export function wholeMarks(h: HostServices, app: AppRef): WholeMarks {
  return { isWhole: (id) => isMarked(h, app, id, true), markWhole: (id) => markWhole(h, app, id) };
}

/**
 * Gives a person or agent new access from the owner in place of the access
 * the owner gave them before: the new access is given first (so a refusal
 * changes nothing), then each delegation made from the old access is made
 * again from the new, and then the old access is revoked. A delegation
 * given of all of the old access (`marks`) is made again of all of the new
 * one and marked so, whatever the new access holds, so it is full access
 * exactly when the new access is (core section 6.1); any other delegation
 * is narrowed to what the new access covers (one that would cover nothing
 * ends). Returns the new grant. Throws a `GrantError` when the store
 * refuses the new access.
 */
export function replaceAccess(store: GrantStore, app: AppRef, owner: Principal, to: Principal, spec: { actions: Names; resources: Names; roles: Names; expiresAt?: string }, cause = '', marks?: WholeMarks): IssuedGrant {
  const old = store.list({ kind: 'access', app, holder: to.id, valid: true }).filter((g) => g.holder.kind === to.kind && g.issuer.id === owner.id && g.issuer.kind === owner.kind);
  const opts = cause === '' ? {} : { cause };
  const grant = store.grantAccess(app, to, { actions: spec.actions, resources: spec.resources, roles: spec.roles, ...(spec.expiresAt === undefined ? {} : { expiresAt: spec.expiresAt }) }, owner, opts);
  const holderOf = (g: IssuedGrant): Principal => ({ id: g.holder.id, kind: g.holder.kind, roles: [], onBehalfOf: null });
  const carry = (from: IssuedGrant, into: IssuedGrant, by: Principal, depth: number): void => {
    if (depth > 16) return;
    for (const child of store.list({ kind: 'access', app, parent: from.id, valid: true })) {
      const whole = marks?.isWhole(child.id) === true;
      const actions = whole ? (into.actions ?? []) : intersect(child.actions, into.actions);
      const resources = whole ? (into.resources ?? []) : intersect(child.resources, into.resources);
      const roles = intersect(child.roles, into.roles);
      if (actions !== '*' && actions.length === 0 && resources !== '*' && resources.length === 0) continue;
      try {
        // The holder keeps acting for whom it acted: an agent's chain is presented as it was.
        const made = store.delegate(into.id, holderOf(child), { actions, resources, roles, ...(child.expiresAt === undefined ? {} : { expiresAt: child.expiresAt }) }, by, opts);
        if (whole) marks!.markWhole(made.id);
        carry(child, made, holderOf(child), depth + 1);
      } catch {
        // A delegation the new access cannot carry ends with the old access.
      }
    }
  };
  for (const g of old) {
    if (g.id === grant.id) continue;
    carry(g, grant, to, 0);
    try {
      store.revoke(g.id, owner, opts);
    } catch {
      // Already gone.
    }
  }
  return grant;
}

/** Gives a principal the access the text gives a member by default, from the owner: every action that is not `internal` and every exported action of a part, every resource, no roles. */
export function admitDefault(store: GrantStore, instance: Instance, to: Principal | PrincipalRef, owner: Principal, cause: string): IssuedGrant {
  return store.grantAccess(instance.app, to, { actions: memberActions(instance), resources: '*', roles: [] }, owner, cause === '' ? {} : { cause });
}

async function buildInstance(
  h: HostServices,
  app: AppRef,
  linked: Linked,
  identity: Identity,
  diagnostics: Diagnostic[],
  owner: PrincipalRef,
  ownerName: string,
  ownerEnv: Record<string, unknown>,
  auditor: Auditor,
  reuseConfig: boolean,
): Promise<{ instance: Instance } | { error: string; items: ReportItem[] }> {
  const items: ReportItem[] = [];
  const def = linked.definition;
  for (const [alias, ref] of entries(def.uses?.catalogs)) {
    const cat = own(linked.catalogs, alias) as { id: string; version: string } | undefined;
    items.push({ kind: 'catalog', name: alias, pointer: `/uses/catalogs/${alias}`, status: cat === undefined ? 'missing' : 'satisfied', detail: { id: own(ref, 'id'), version: cat?.version ?? null } });
  }
  if (isObject(def.uses?.design)) {
    const note = linked.design === undefined ? 'not found; the host default applies' : linked.designCarried === true ? CARRIED_NOTE : undefined;
    items.push({ kind: 'design', name: String(def.uses.design.id), pointer: '/uses/design', status: linked.design === undefined ? 'degraded' : 'satisfied', ...(note === undefined ? {} : { note }) });
  }
  const root = buildTree(linked, [], undefined, undefined);
  const costs = h.config.costs;
  if (typeof costs === 'function') for (const n of root.all()) n.costs = costs;
  let mismatch: string | undefined;
  for (const n of root.all()) mismatch ??= reportOrigin(n, h.config.registry, items);
  if (mismatch !== undefined) return { error: mismatch, items };
  for (const n of root.all()) reportTypes(n, items);
  const served = h.config.surfaces ?? ALL_SURFACES;
  for (const s of ALL_SURFACES) {
    if (def.surfaces?.[s] === undefined) continue;
    items.push({ kind: 'surface', name: s, pointer: `/surfaces/${s}`, status: served.includes(s) ? 'satisfied' : 'missing', ...(served.includes(s) ? {} : { note: 'this host does not serve it; the kernel is unaffected' }) });
  }
  const controlsAt = items.length;
  const partControls = new Map<AppNode, ReportItem[]>();
  if (served.includes('visual')) {
    reportControls(root, h.config, items);
    for (const n of root.all()) {
      if (n === root) continue;
      const list: ReportItem[] = [];
      reportControls(n, h.config, list);
      partControls.set(n, list);
    }
  }
  const rootControls = items.length - controlsAt;
  const connected: Binding[] = [];
  const bound = await bindNode(h, app, root, items, connected, ownerEnv, reuseConfig);
  await checkCode(h, root, items);
  if (!bound) {
    for (const b of connected) {
      try {
        b.instance?.dispose?.();
      } catch {
        // Ignore failures while tearing down.
      }
    }
    return { error: 'a required capability or part could not be bound', items };
  }
  const requests = describeRequests(root, h.config, items);
  // Which access grants are the default member access, read from storage before the instance answers who holds full access.
  await defaultsOf(h, app);
  const instance = new Instance({
    app,
    root,
    owner,
    ownerName,
    requests,
    clock: h.clock,
    random: h.random,
    grants: h.grants,
    auditLog: h.audit,
    auditor,
    storage: h.storage,
    codeRunner: h.config.codeRunner,
    approver: h.config.approver,
    hostEnv: h.env,
    timeoutMs: h.config.callTimeoutMs ?? 30_000,
    interactiveTimeoutMs: h.config.interactiveTimeoutMs ?? DEFAULT_INTERACTIVE_TIMEOUT_MS,
    minIntervalMs: h.config.minIntervalMs ?? 16,
    maxSteps: h.config.maxSteps ?? 100_000,
    maxWriteWork: h.config.maxWriteWork ?? 10_000_000,
    confirmTimeoutMs: h.config.confirmTimeoutMs ?? 120_000,
    askTimeoutMs: h.config.askTimeoutMs ?? 60_000,
    maxSessions: h.config.maxSessions ?? 64,
    maxSessionsPerPerson: h.config.maxSessionsPerPerson ?? 8,
    maxListeners: h.config.maxListeners ?? 256,
    maxQueuedPerSession: h.config.maxQueuedPerSession ?? 64,
    maxQueued: h.config.maxQueued ?? 1024,
    maxQueuedPerPerson: h.config.maxQueuedPerPerson ?? 256,
    maxGrantChangesPerPerson: h.config.maxGrantChangesPerPerson ?? 60,
    grantChanges: grantChangesOf(h, app),
    accessMarks: { isDefault: (id) => isMarked(h, app, id, false), isWhole: (id) => isMarked(h, app, id, true), markWhole: (id) => markWhole(h, app, id) },
    maxPeople: h.config.maxPeople ?? 1000,
    isHostReference: h.config.isHostReference ?? (() => false),
    fileRefs: h.config.fileRefs,
    effects: effectsOf(h, app),
    served: h.config.surfaces ?? ALL_SURFACES,
    confirm: h.config.confirm,
    unattendedRoom: (i) => unattendedCount(h, i) < (h.config.maxUnattended ?? 16),
    onDispose: (i) => {
      const k = JSON.stringify([i.app.id, i.app.instance]);
      if (h.instances.get(k) === i) h.instances.delete(k);
    },
  });
  for (const d of diagnostics) instance.diag(undefined, `${d.code}: ${d.message}`, d.code, d.pointer);
  askOptional.set(instance, h.config.askOptional === 'load' ? 'load' : 'later');
  built.set(instance, { identity, items, partControls, controlsAt, rootControls, served, diagnostics });
  return { instance };
}

/**
 * Answers what must be answered before a session's load completes (core
 * section 6, "When a request is asked"): requests given by use or
 * contained are issued without asking, required requests (and optional ones when the host asks
 * them at load) are put to the person entitled who is present, in one
 * `Approver.decide` call, and a required request declined or left without
 * an answer fails the load: for everyone (a request of the instance) or for
 * this person (a personal request). Reports where each request stands.
 */
async function answerAtLoad(inst: Instance, session: Session, moment: 'load' | 'update', options: LoadOptions, cause: string, items: ReportItem[]): Promise<{ ok: true } | { ok: false; message: string; cause: string; declined?: DeclinedAtLoad }> {
  const store = inst.grants;
  const app = inst.app;
  const p = session.principal;
  const ownerPrincipal = personPrincipal(inst.owner, inst.ownerName);
  const isOwner = p.kind === 'person' && p.id === inst.owner.id && inst.owner.kind === 'person';
  const policyLoad = inst.approver !== undefined && askOptional.get(inst) === 'load';
  const allowNow = new Set(Array.isArray(options.allow) ? options.allow.filter((x) => typeof x === 'string') : []);
  const person = session.person === null ? null : personPrincipal({ id: session.person.id, kind: 'person' }, session.person.name);
  // Who reads what is asked as the app loads: the person whose session loads it.
  const reading = personOfConfig(session.envConfig);
  type Ask = { info: RequestInfo; issuer: Principal; authority?: string; request: ApprovalRequest };
  const asks: Ask[] = [];
  let failedOn: { info: RequestInfo; why: string; record: string } | undefined;
  const fail = (info: RequestInfo, why: string, record = ''): void => {
    if (failedOn === undefined) failedOn = { info, why, record };
  };
  // Who may answer here: the person entitled, or an agent presenting authority that very person gave.
  const entitled = (info: RequestInfo): { issuer: Principal; authority?: string } | undefined => {
    if (p.kind === 'person') return info.personal || isOwner ? { issuer: p } : undefined;
    if (p.kind === 'agent' && info.kind === 'capability') {
      const answerer: PrincipalRef | undefined = info.personal ? (person === null ? undefined : { id: person.id, kind: 'person' }) : inst.owner;
      if (answerer === undefined) return undefined;
      const authority = session.authority.find((id) => store.get(id)?.contract === info.contract && authorityFrom(store, id, answerer));
      if (authority !== undefined) return { issuer: p, authority };
    }
    return undefined;
  };
  for (const info of inst.requests) {
    if (info.status !== 'declared') continue;
    // A principal acting for no person holds no personal grant: an instance with a required personal request does not load for it.
    if (info.personal && person === null) {
      if (info.required) fail(info, 'is personal, and this principal acts for no person');
      continue;
    }
    let status = statusOf(store, app, info, p);
    // Only a person changes a declined answer: the person entitled, in the host's own interface.
    if (status === 'declined' && allowNow.has(info.key) && p.kind === 'person') {
      // The person entitled allows, in the host's own interface, a request they declined.
      const who = entitled(info);
      if (who !== undefined) {
        const r = issueAnswer(store, app, info, {}, who.issuer, who.authority, cause, reading);
        if ('grant' in r) status = 'held';
      }
    }
    if (status === 'held') continue;
    if (status === 'declined') {
      if (info.required) fail(info, 'was declined');
      continue;
    }
    // Given by use or contained: issued without asking, also when nobody entitled to answer is present.
    if (unasked(info)) {
      const issuer = info.personal ? person! : ownerPrincipal;
      if (issueUnasked(store, app, info, issuer, cause) !== undefined) continue;
      if (info.required) fail(info, 'could not be given');
      continue;
    }
    const who = entitled(info);
    if (who !== undefined && (info.required || policyLoad)) {
      asks.push({ ...who, info, request: approvalFor(store, app, info, info.personal ? { id: person!.id, kind: 'person', ...(person!.name === undefined ? {} : { name: person!.name }) } : { id: inst.owner.id, kind: inst.owner.kind, name: inst.ownerName }, inst.replaced, inst.replacedTerms, inst.ranOut, reading) });
    } else if (info.required) {
      // Nobody entitled to answer is present: declined for this use only, and asked again later.
      const record = recordDecline(store, app, info, p, false, cause);
      fail(info, info.personal ? 'is not answered yet' : 'is not answered yet; the owner answers it', record);
    }
  }
  if (asks.length > 0) {
    let decisions: unknown = {};
    let answeredAtAll = true;
    if (inst.approver === undefined) answeredAtAll = false;
    else {
      try {
        const meta = approverMeta(inst.root.model.definition, reading);
        const approver = inst.approver;
        const answer = Promise.resolve().then(() => approver.decide(asks.map((a) => a.request), { app: { ...app }, principal: p, meta, moment }));
        decisions = await withTimeout(inst.clock, inst.askTimeoutMs, answer, () => new Error('no answer in time'));
        if (!isObject(decisions)) decisions = {};
      } catch {
        answeredAtAll = false;
      }
    }
    for (const a of asks) {
      const d = answeredAtAll ? (own(decisions, a.info.key) as Decision | undefined) : undefined;
      if (d === false) {
        const record = recordDecline(store, app, a.info, a.issuer, true, cause, a.authority, reading);
        if (a.info.required) fail(a.info, 'was declined', record);
      } else if (approves(d)) {
        const r = issueAnswer(store, app, a.info, d, a.issuer, a.authority, cause, reading);
        if ('error' in r && a.info.required) fail(a.info, `could not be granted: ${r.error}`);
      } else if (a.info.required) {
        const record = recordDecline(store, app, a.info, a.issuer, false, cause, a.authority, reading);
        fail(a.info, 'received no answer', record);
      }
    }
  }
  items.push(...grantItems(inst, p));
  if (failedOn === undefined) return { ok: true };
  // Required requests whose decline stands: those this principal may answer are named, with the way back
  // (`LoadOptions.allow`); of any other, only that something the app needs was declined.
  const mayAnswer = (info: RequestInfo): boolean => p.kind === 'person' && (info.personal || isOwner);
  const standing = inst.requests.filter((info) => {
    if (info.status !== 'declared' || !info.required || (info.personal && person === null)) return false;
    try {
      return statusOf(store, app, info, p) === 'declined';
    } catch {
      return false;
    }
  });
  const named = standing.filter(mayAnswer);
  const declined: DeclinedAtLoad | undefined =
    standing.length === 0
      ? undefined
      : { requests: named.map((info) => approvalFor(store, app, info, info.personal ? { id: p.id, kind: 'person', ...(typeof p.name === 'string' ? { name: p.name } : {}) } : { id: inst.owner.id, kind: inst.owner.kind, name: inst.ownerName }, inst.replaced, inst.replacedTerms, inst.ranOut, reading)), others: named.length < standing.length };
  const message = mayAnswer(failedOn.info) || failedOn.why !== 'was declined' ? `the required grant ${failedOn.info.key} ${failedOn.why}` : 'something this app needs was declined by the person who answers for it';
  return { ok: false, message, cause: failedOn.record, ...(declined === undefined ? {} : { declined }) };
}

/** Where access and every declared request stand for a principal, as the report shows them. */
function grantItems(inst: Instance, principal: Principal): ReportItem[] {
  const isOwner = principal.kind === 'person' && principal.id === inst.owner.id && inst.owner.kind === 'person';
  const noPerson = personJson(principal) === null;
  const out: ReportItem[] = [{ kind: 'grant', name: 'access', status: 'satisfied', note: isOwner ? 'the owner of this app instance' : 'holds access to this app instance' }];
  for (const info of inst.requests) if (info.status === 'declared') out.push(grantItem(inst, info, principal, noPerson));
  return out;
}

/**
 * The items of what an instance was built with that a principal sees: an
 * item about one person's values (after an update) only for that person and
 * the owner.
 */
function visibleItems(items: readonly ReportItem[], inst: Instance, principal: Principal): ReportItem[] {
  const isOwner = principal.kind === 'person' && principal.id === inst.owner.id && inst.owner.kind === 'person';
  if (isOwner) return [...items];
  const mine = refKey(standIn(principal).owner);
  return items.filter((i) => {
    const whose = own(i.detail, 'person');
    return typeof whose !== 'string' || whose === mine;
  });
}

/**
 * The resolution report as it stands now for a session's principal on one
 * node of the instance (core section 14): what was resolved when the
 * instance was built, with the controls of that node's views, and every
 * grant request with where it stands at this moment. For an agent without
 * full access, each item is reduced to its kind, name and status.
 */
export function reportNow(inst: Instance, principal: Principal, node: AppNode): ResolutionReport {
  const info = built.get(inst);
  if (info === undefined) return { ok: false, items: [] };
  const all = node === inst.root ? info.items : [...info.items.slice(0, info.controlsAt), ...(info.partControls.get(node) ?? []), ...info.items.slice(info.controlsAt + info.rootControls)];
  let items = [...visibleItems(all, inst, principal), ...grantItems(inst, principal)];
  if (principal.kind === 'agent' && !inst.fullAccess(principal)) items = items.map((i) => ({ kind: i.kind, name: i.name, status: i.status }));
  return deepFreeze({ ok: true, items: items.map((i) => structuredClone(i)) }) as ResolutionReport;
}

/** Each instance's host policy for optional requests, set when it is built. */
export const askOptional = new WeakMap<Instance, 'load' | 'later'>();

/** Where one request stands for the loading principal, as the report shows it. */
function grantItem(inst: Instance, info: RequestInfo, principal: Principal, noPerson: boolean): ReportItem {
  const pointer = info.pointer;
  const detail: Record<string, unknown> = { required: info.required, personal: info.personal, byUse: info.byUse, ...(info.contained ? { contained: true } : {}) };
  if (info.personal && noPerson) return { kind: 'grant', name: info.key, pointer, status: 'missing', note: 'personal: held by no one acting for no person', detail };
  let status;
  try {
    status = statusOf(inst.grants, inst.app, info, principal);
  } catch {
    status = 'unanswered' as const;
  }
  const who = personJson(principal);
  // Grant ids only to whoever answers for the grant: the person for their own, the owner for the instance's.
  const ids = info.personal || (principal.kind === 'person' && principal.id === inst.owner.id && inst.owner.kind === 'person');
  const replaced = inst.replaced.get(replacedKey(info, who === null ? null : { id: who.id, kind: 'person' }));
  if (replaced !== undefined && ids) detail['replaced'] = replaced;
  if (status === 'held') {
    const held = heldGrant(inst, info, principal);
    if (held !== undefined && ids) detail['grant'] = held.id;
    const narrower = held !== undefined && issuedNarrower(info, held);
    if (info.byUse) return { kind: 'grant', name: info.key, pointer, status: 'satisfied', note: 'given by use; nobody was asked', detail };
    if (info.contained) return { kind: 'grant', name: info.key, pointer, status: 'satisfied', note: `nobody was asked: ${info.notAsked ?? 'it stays inside the app'}`, detail };
    return { kind: 'grant', name: info.key, pointer, status: narrower ? 'degraded' : 'satisfied', ...(narrower ? { note: 'issued narrower than requested' } : {}), detail };
  }
  if (status === 'declined') return { kind: 'grant', name: info.key, pointer, status: 'missing', note: 'declined', detail };
  return { kind: 'grant', name: info.key, pointer, status: 'missing', note: 'not asked yet', detail };
}

/** The grant in force for a request, for the instance or the principal's person. */
function heldGrant(inst: Instance, info: RequestInfo, principal: Principal): IssuedGrant | undefined {
  try {
    const person = info.personal ? (personJson(principal)?.id ?? null) : null;
    return inst.grants.list({ app: inst.app, request: info.name, part: info.part, person, valid: true }).find((x) => x.kind === info.kind && x.basis === info.basis);
  } catch {
    return undefined;
  }
}

/** Whether a grant is narrower than its request as it was shown. */
function issuedNarrower(info: RequestInfo, g: IssuedGrant): boolean {
  try {
    if (info.request === undefined) return false;
    if ((g.scopes ?? []).length < (info.request.scopes ?? []).length) return true;
    if (g.operations !== undefined && (info.request.operations === undefined || g.operations.length < info.request.operations.length)) return true;
    if (g.where.length > (info.request.where === undefined ? 0 : 1)) return true;
    if (g.rate !== undefined && (info.request.rate === undefined || g.rate.count < info.request.rate.count)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Applies an update to the values the instance keeps (core section 6.4.1):
 * a stored value that no longer conforms to its entry's type is replaced by
 * the entry's initial value, and the old value is kept where the person it
 * belongs to can retrieve it (`$replaced`: the owner's for `shared` values,
 * the person's own for `user` values); values of entries the definition no
 * longer declares are kept the same way; a flow instance in a state the
 * definition no longer declares is put in the flow's initial state without
 * running `enter` steps. The report says which values were replaced and
 * which flow instances were reset.
 */
async function migrate(h: HostServices, inst: Instance, from: Identity, items: ReportItem[], env: Record<string, unknown>): Promise<void> {
  void env;
  const ownerPlace = inst.ownerPlace;
  const keep = async (place: typeof ownerPlace | null, kept: { entry: string; value: unknown; reason: string }[]): Promise<void> => {
    if (kept.length === 0) return;
    const key = inst.storageKey(inst.root, '$replaced', place === null ? 'shared' : 'user', place);
    await inst.saveInternal(key, (cur) => {
      const list = Array.isArray(own(cur, 'entries')) ? (own(cur, 'entries') as unknown[]) : [];
      for (const k of kept) list.push({ ...k, at: inst.hostEnv['now'], fromVersion: from.version });
      return { entries: list.slice(-100) };
    });
  };
  const people = [...inst.people.values()];
  for (const node of inst.nodes) {
    const path = node.path.join('.');
    const declaredBefore = from.entries[path] ?? {};
    // Stored values that no longer conform, and values of entries no longer declared.
    const shared: { entry: string; value: unknown; reason: string }[] = [];
    for (const e of node.model.entries.values()) {
      if (e.kind !== 'stored' || e.scope !== 'shared') continue;
      const rec = await inst.load(inst.storageKey(node, e.name, 'shared', null));
      if (rec !== undefined && typeProblemOf(node, e.type, rec.value)) {
        shared.push({ entry: node.storageEntry(e.name), value: rec.value, reason: 'does not conform to the new type' });
        await inst.saveInternal(inst.storageKey(node, e.name, 'shared', null), () => inst.initialOf(node, e.name));
        inst.sharedSlot(node).values.delete(e.name);
        items.push({ kind: 'state', name: `${path === '' ? '' : `${path}.`}state.${e.name}`, status: 'degraded', note: 'replaced by its initial value: the stored value no longer conforms to its type; the owner can retrieve the old value' });
      }
    }
    for (const [name, scope] of Object.entries(declaredBefore)) {
      if (node.model.entries.has(name) || scope !== 'shared') continue;
      const rec = await inst.load(inst.storageKey(node, name, 'shared', null));
      if (rec !== undefined) {
        shared.push({ entry: node.storageEntry(name), value: rec.value, reason: 'no longer declared' });
        items.push({ kind: 'state', name: `${path === '' ? '' : `${path}.`}state.${name}`, status: 'degraded', note: 'no longer declared; the owner can retrieve its value' });
      }
    }
    await keep(null, shared);
    for (const p of people) {
      const place = placeOf({ id: p.owner.id, kind: p.owner.kind, name: p.name, roles: [], onBehalfOf: null }, null, null);
      const kept: { entry: string; value: unknown; reason: string }[] = [];
      for (const e of node.model.entries.values()) {
        if (e.kind !== 'stored' || e.scope !== 'user') continue;
        const key = inst.storageKey(node, e.name, 'user', place);
        const rec = await inst.load(key);
        if (rec !== undefined && typeProblemOf(node, e.type, rec.value)) {
          kept.push({ entry: node.storageEntry(e.name), value: rec.value, reason: 'does not conform to the new type' });
          await inst.saveInternal(key, () => inst.initialOf(node, e.name));
          inst.slotAt(node, 'user', place)?.values.delete(e.name);
        }
      }
      for (const [name, scope] of Object.entries(declaredBefore)) {
        if (node.model.entries.has(name) || scope !== 'user') continue;
        const rec = await inst.load(inst.storageKey(node, name, 'user', place));
        if (rec !== undefined) kept.push({ entry: node.storageEntry(name), value: rec.value, reason: 'no longer declared' });
      }
      if (kept.length > 0) {
        items.push({ kind: 'state', name: `${path === '' ? '' : `${path}.`}state`, status: 'degraded', note: `values of ${p.name} that no longer conform or are no longer declared were kept for them`, detail: { person: refKey(p.owner), entries: kept.map((k) => k.entry) } });
        await keep(place, kept);
      }
    }
    // Flow instances in a state the definition no longer declares.
    for (const flow of node.model.flows.values()) {
      if (flow.collection === undefined) {
        const rec = await inst.load(inst.storageKey(node, `$flow.${flow.name}`, 'shared', null));
        const st = own(rec?.value, 'state');
        if (typeof st === 'string' && !Object.hasOwn(flow.states, st)) {
          items.push({ kind: 'flow', name: `${path === '' ? '' : `${path}.`}flows.${flow.name}`, status: 'degraded', note: `was in ${st}, which the definition no longer declares; it is now in ${flow.initial}, and no enter steps ran` });
          const slot = inst.sharedSlot(node);
          slot.flows.set(flow.name, flow.initial);
          slot.flowMeta.set(flow.name, Object.freeze({ '': Object.freeze({ state: flow.initial, enteredAt: String(inst.hostEnv['now']) }) }));
          await inst.saveInternal(inst.storageKey(node, `$flow.${flow.name}`, 'shared', null), () => ({ state: flow.initial, meta: { '': { state: flow.initial, enteredAt: inst.hostEnv['now'] } } }));
        }
        continue;
      }
      const col = flow.collection;
      const entry = node.model.entries.get(col.entry);
      if (entry === undefined || entry.kind !== 'stored' || (entry.scope !== 'shared' && entry.scope !== 'user')) continue;
      const places = entry.scope === 'shared' ? [null] : people.map((p) => placeOf({ id: p.owner.id, kind: p.owner.kind, name: p.name, roles: [], onBehalfOf: null }, null, null));
      for (const place of places) {
        const key = inst.storageKey(node, col.entry, entry.scope, place);
        const rec = await inst.load(key);
        const list = col.path.length === 0 ? rec?.value : getPath(rec?.value, col.path);
        if (!Array.isArray(list)) continue;
        let reset = 0;
        const fixed = list.map((el) => {
          if (!isObject(el)) return el;
          const st = el[col.field];
          if (typeof st !== 'string' || Object.hasOwn(flow.states, st)) return el;
          reset++;
          return { ...el, [col.field]: flow.initial };
        });
        if (reset === 0) continue;
        const next = col.path.length === 0 ? fixed : setAt(rec!.value, col.path, fixed);
        await inst.saveInternal(key, () => next);
        (place === null ? inst.sharedSlot(node) : inst.slotAt(node, 'user', place)!).values.set(col.entry, deepFreeze(next));
        items.push({ kind: 'flow', name: `${path === '' ? '' : `${path}.`}flows.${flow.name}`, status: 'degraded', note: `${reset} element(s) were in a state the definition no longer declares; they are now in ${flow.initial}, and no enter steps ran`, ...(place === null ? {} : { detail: { person: place.key } }) });
      }
    }
  }
  void h;
  inst.syncFlowTimers();
}

function typeProblemOf(node: AppNode, type: TypeRef, value: unknown): boolean {
  return typeProblem(node.model.linked, type, value) !== undefined;
}

function getPath(root: unknown, path: readonly string[]): unknown {
  let cur = root;
  for (const s of path) cur = own(cur, s);
  return cur;
}

function setAt(root: unknown, path: readonly string[], value: unknown): unknown {
  if (path.length === 0) return value;
  const base = isObject(root) ? { ...root } : {};
  base[path[0]!] = setAt(own(root, path[0]!), path.slice(1), value);
  return base;
}

export { built, isDynamic };
