/**
 * Loading (core section 14): check the definition, build the tree of app
 * nodes, bind providers, report on catalogs, controls, capabilities, parts,
 * surfaces, grants and code, collect grant requests (parts' requests after
 * their parent's attenuation), withdraw stored grants that answered an
 * earlier form of a request or a request no longer made, ask the approver
 * about the rest, issue grants, and start
 * the kernel. Anything required that cannot be satisfied fails the load
 * with `resolution.failed` and leaves nothing running.
 */
import { capabilityContract, catalogTypeContext, check, controlContract, digestSync, joinPointer, originOf, satisfies } from '@openappdefinition/core';
import type { CapabilityGrant, CodeModule, Definition, Diagnostic, Grant, Linked, Part, ScopeDeclaration } from '@openappdefinition/core';
import { GrantError, attenuateRequest } from '@openappdefinition/grants';
import type { AppRef, AuditLog, Decision, GrantRequest, GrantStore, IssuedGrant, Principal } from '@openappdefinition/grants';
import { Auditor } from './audit.ts';
import type { Clock } from './clock.ts';
import { compileNode } from './compile.ts';
import { validateFields } from './fields.ts';
import { withTimeout } from './gate.ts';
import { Kernel } from './kernel.ts';
import { AppNode } from './node.ts';
import type { Binding } from './node.ts';
import type { RandomSource } from './random.ts';
import { evalValue } from './scope.ts';
import type { StateStorage } from './storage.ts';
import type { ApprovalRequest, CapabilityProvider, EnvConfig, HostConfig, LoadOptions, LoadResult, ReportItem, ResolutionReport, Surface } from './types.ts';
import { entries, isObject, messageOf, own } from './util.ts';
import { AppImpl } from './app.ts';
import { normalizePrincipal } from './principal.ts';

export interface HostServices {
  config: HostConfig;
  clock: Clock;
  random: RandomSource;
  grants: GrantStore;
  audit: AuditLog;
  storage: StateStorage;
  /** The environment apps load with, which may differ from `config.env` after `Host.setEnvironment`. */
  env?: EnvConfig;
  /** Where a loaded app is registered until it is disposed, so the host can reach it. */
  kernels?: Set<Kernel>;
}

const ALL_SURFACES: Surface[] = ['visual', 'voice', 'agent'];

function failure(items: ReportItem[], message: string, diagnostics: Diagnostic[] = []): LoadResult {
  return { ok: false, report: { ok: false, items }, diagnostics, error: { code: 'resolution.failed', message } };
}



function buildTree(linked: Linked, path: string[], parent: AppNode | undefined, part: Part | undefined): AppNode {
  const node = new AppNode(compileNode(linked), path, parent, part);
  if (part !== undefined && isObject(part.with)) {
    for (const input of Object.keys(part.with)) {
      const p = node.model.inputs.get(input);
      if (p !== undefined && p.length > 0) node.driven.push(p);
    }
  }
  for (const [name, childLinked] of Object.entries(linked.parts)) {
    const decl = own(linked.definition.parts, name) as Part | undefined;
    node.children.set(name, buildTree(childLinked, [...path, name], node, decl));
  }
  return node;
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
 * renderer draws for the node (core.md section 14): `control` (as requested,
 * possibly with reduced fidelity), `fallback` (the node's fallback),
 * `degradeTo` (the contract's declared replacement) or `placeholder`.
 * `detail.contract` is the fully qualified name of the contract drawn, when
 * one is.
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
      const answer = can === undefined ? 'full' : safeAnswer(() => can(catalogId, match?.name ?? ''));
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

function safeAnswer(f: () => unknown): 'full' | 'degraded' | 'none' {
  try {
    const a = f();
    return a === 'full' || a === 'degraded' ? a : 'none';
  } catch {
    return 'none';
  }
}

async function bindNode(h: HostServices, app: AppRef, node: AppNode, items: ReportItem[], connected: Binding[]): Promise<boolean> {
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
    if (chosen !== undefined && match !== undefined) {
      try {
        const cfgValue = use.config === undefined ? {} : evalValue(node, use.config, { env: envForConfig(h) });
        const cfg = validateFields(catalogTypeContext(match.catalog), match.contract.interface.config, cfgValue);
        if (!cfg.ok) throw new Error(`its config does not match the contract: ${cfg.message}`);
        const provider = chosen;
        const instance = await withTimeout(h.clock, h.config.callTimeoutMs ?? 30_000, Promise.resolve().then(() => provider.connect(cfg.value, { app: { ...app }, alias, part: [...node.path] })), () => new Error('the provider did not connect in time'));
        if (!isObject(instance) || typeof (instance as { call?: unknown }).call !== 'function') throw new Error('the provider returned no usable instance');
        b.provider = provider;
        b.instance = instance;
        b.owned = true;
        b.available = true;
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
    const item: ReportItem = { kind: 'capability', name, status: b.available ? 'satisfied' : 'missing', detail: { contract: contractId, provider: b.provider?.id ?? null, required } };
    if (note !== undefined) item.note = note;
    else if (b.provider !== undefined) item.note = `bound to ${b.provider.id}${b.provider.pricing !== undefined && b.provider.pricing.model !== 'free' ? ` (${b.provider.pricing.model})` : ''}`;
    items.push(item);
    if (!b.available && required) ok = false;
  }
  for (const child of node.children.values()) {
    const childOk = await bindNode(h, app, child, items, connected);
    items.push({ kind: 'part', name: child.path.join('.'), pointer: `/parts/${child.name}`, status: childOk ? 'satisfied' : 'missing', ...(childOk ? {} : { note: 'a capability the part requires is missing' }), detail: { id: child.model.definition.id, version: child.model.definition.version } });
    if (!childOk) ok = false;
  }
  return ok;
}

function envForConfig(h: HostServices): Record<string, unknown> {
  const now = h.clock.now();
  const env = h.env ?? h.config.env;
  return { now, today: now.slice(0, 10), timezone: env?.timezone ?? 'UTC', locale: env?.locale ?? 'en-US', currency: env?.currency ?? null, online: env?.online ?? true, surface: null, host: env?.host ?? { name: 'oad-reference-runtime', version: '0.2.0' } };
}

async function checkCode(h: HostServices, node: AppNode, items: ReportItem[]): Promise<void> {
  for (const [name, raw] of entries(node.model.definition.code)) {
    const mod = raw as CodeModule;
    const source = own(mod, 'source');
    const pointer = `/code/${name}`;
    let issue: { code: string; message: string } | undefined;
    if (h.config.codeRunner === undefined) issue = { code: 'code.unsupported', message: 'this host does not run code modules' };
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

interface Pending {
  node: AppNode;
  name: string;
  key: string;
  request: GrantRequest;
  narrowedByParent: boolean;
  /** What the request is now; stored on the grant so a later load can tell whether it changed. */
  basis: string;
  /** Id of an earlier grant for this request that is withdrawn because the request changed. */
  replaced?: string;
  contract?: string;
  origin?: string;
}

/** What collecting the grant requests of the app tree yields. */
interface Collected {
  /** Requests to put to the approver, in order, with their approval entries. */
  pending: Pending[];
  approval: ApprovalRequest[];
  /** Valid grants that answered an earlier form of a request still asked for. They are withdrawn before asking. */
  stale: { key: string; grant: IssuedGrant }[];
  /** Part path and name of every request the definitions still make and their including apps still allow. */
  asked: Set<string>;
}

/** Version of the description a grant basis is computed from. */
const BASIS_FORMAT = 1;

function requestKey(part: readonly string[], name: string): string {
  return JSON.stringify([part, name]);
}

/** JSON `null` for a missing value, so that a description never holds `undefined`. */
function orNull<T>(v: T | undefined): T | null {
  return v === undefined ? null : v;
}

/** The request terms that are material to consent, after any adjustment by an including app. */
function requestTerms(request: GrantRequest): Record<string, unknown> {
  return {
    capability: orNull(request.capability),
    code: orNull(request.code),
    scopes: request.scopes === undefined ? null : [...request.scopes],
    reason: request.reason,
    where: orNull(request.where),
    rate: request.rate === undefined ? null : { count: request.rate.count, per: request.rate.per },
    duration: orNull(request.duration),
    required: request.required !== false,
  };
}

/** Capability and code grants held by the app instance itself, valid now. */
function heldByInstance(h: HostServices, app: AppRef): IssuedGrant[] {
  return h.grants
    .list({ app, holder: app.instance, valid: true })
    .filter((g) => (g.kind === 'capability' || g.kind === 'code') && g.holder.kind === 'app' && g.holder.id === app.instance);
}

function collectRequests(h: HostServices, app: AppRef, node: AppNode, items: ReportItem[], out: Collected): void {
  let held: IssuedGrant[] = [];
  try {
    held = heldByInstance(h, app).filter((g) => samePart(g.part, node.path));
  } catch {
    held = [];
  }
  for (const [name, raw] of entries(node.model.definition.grants)) {
    const req = raw as Grant;
    const key = itemName(node, name);
    const pointer = `/grants/${name}`;
    const required = own(req, 'required') !== false;
    const att = own(node.part?.grants, name);
    if (att === false) {
      items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: 'declined by the including app', detail: { required } });
      continue;
    }
    let request: GrantRequest;
    try {
      const r = att === undefined ? (raw as GrantRequest) : attenuateRequest(raw as GrantRequest, att as Parameters<typeof attenuateRequest>[1]);
      if (r === null) throw new Error('declined');
      request = r;
    } catch (e) {
      items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: `the including app's adjustment is not valid: ${messageOf(e)}`, detail: { required } });
      continue;
    }
    out.asked.add(requestKey(node.path, name));
    const kind = 'capability' in req ? 'capability' : 'code';
    const base = { name, part: [...node.path], reason: request.reason, required } as ApprovalRequest;
    if (request.where !== undefined) base.where = request.where;
    if (request.rate !== undefined) base.rate = { ...request.rate };
    if (request.duration !== undefined) base.duration = request.duration;
    // Everything the person is shown or that decides what the grant reaches. A stored grant
    // answers this request only while this description is unchanged.
    const described: Record<string, unknown> = { format: BASIS_FORMAT, kind, name, part: [...node.path], request: requestTerms(request) };
    let contract: string | undefined;
    let origin: string | undefined;
    if (kind === 'capability') {
      const alias = (req as CapabilityGrant).capability;
      const b = node.bindings.get(alias);
      if (b === undefined || !b.available || b.contract === undefined) {
        items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: `not asked: the capability ${alias} is not available`, detail: { required } });
        continue;
      }
      const scopes = (request.scopes ?? []).map((s) => {
        const d = own(b.contract!.interface.scopes, s) as ScopeDeclaration | undefined;
        return { name: s, description: d?.description ?? s, sensitivity: d?.sensitivity ?? 'high' };
      });
      base.target = { capability: alias, contract: b.contractId, scopes };
      const pricing = b.provider?.pricing ?? b.contract.distribution?.pricing;
      if (b.provider !== undefined) base.provider = { id: b.provider.id, ...(pricing === undefined ? {} : { pricing }) };
      contract = b.contractId;
      if (b.origin !== undefined) origin = b.origin;
      described['capability'] = {
        alias,
        contract: b.contractId,
        catalog: { id: orNull(b.catalog?.id), version: orNull(b.catalog?.version) },
        declared: b.declared === undefined ? null : { part: [...b.declared.part], alias: b.declared.alias, config: b.declared.config },
        origin: orNull(b.origin),
        provider: b.provider === undefined ? null : { id: b.provider.id, pricing: orNull(pricing) },
        scopes,
      };
    } else {
      const code = String(own(req, 'code'));
      const issue = node.codeIssues.get(code);
      if (issue !== undefined) {
        items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: `not asked: ${issue.message}`, detail: { required } });
        continue;
      }
      base.target = { code };
      const mod = own(node.model.definition.code, code);
      described['code'] = {
        module: code,
        runtime: orNull(own(mod, 'runtime')),
        source: orNull(own(mod, 'source')),
        external: orNull(own(mod, 'module')),
        limits: orNull(own(mod, 'limits')),
      };
    }
    let basis: string;
    try {
      basis = digestSync(described);
    } catch (e) {
      items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: `not asked: the request could not be described: ${messageOf(e)}`, detail: { required } });
      continue;
    }
    const mine = held.filter((g) => g.request === name);
    const current = mine.filter((g) => g.basis === basis);
    const outdated = mine.filter((g) => g.basis !== basis);
    for (const g of outdated) out.stale.push({ key, grant: g });
    if (current.length > 0) {
      items.push({ kind: 'grant', name: key, pointer, status: 'satisfied', note: 'already granted to this app instance', detail: { grant: current[0]!.id } });
      continue;
    }
    const p: Pending = { node, name, key, request, narrowedByParent: att !== undefined, basis };
    if (contract !== undefined) p.contract = contract;
    if (origin !== undefined) p.origin = origin;
    if (outdated.length > 0) {
      p.replaced = outdated[0]!.id;
      base.changed = true;
    }
    out.pending.push(p);
    out.approval.push(base);
  }
  for (const child of node.children.values()) collectRequests(h, app, child, items, out);
}

/** Whether a grant's part path (absent for the root) is this node's. */
function samePart(part: readonly string[] | undefined, path: readonly string[]): boolean {
  const p = part ?? [];
  return p.length === path.length && p.every((s, i) => s === path[i]);
}

function narrows(decision: Decision): boolean {
  return isObject(decision) && Object.keys(decision).some((k) => (decision as Record<string, unknown>)[k] !== undefined);
}

export async function loadApp(h: HostServices, definition: unknown, options: LoadOptions): Promise<LoadResult> {
  const items: ReportItem[] = [];
  const principal0 = normalizePrincipal(options?.principal);
  if (principal0 === undefined) return failure(items, 'the loading principal must have an id and a kind of person, agent or app');
  let checked: ReturnType<typeof check>;
  try {
    checked = check(definition, h.config.registry);
  } catch (e) {
    return failure(items, `the definition could not be checked: ${messageOf(e)}`);
  }
  if (!checked.ok || checked.linked === undefined) {
    return failure(items, 'the definition does not pass its checks', checked.diagnostics);
  }
  const linked = checked.linked;
  const def = linked.definition;
  const declaredRoles = Object.keys(def.roles ?? {});
  const principal: Principal = principal0.roles.length > 0 ? principal0 : { ...principal0, roles: declaredRoles };
  const instance = typeof options.instance === 'string' && options.instance !== '' ? options.instance : h.random.uuid();
  const app: AppRef = { id: def.id, instance };
  const problems: string[] = [];
  const auditor = new Auditor(h.audit, app, (m) => problems.push(m));

  for (const [alias, ref] of entries(def.uses?.catalogs)) {
    const cat = own(linked.catalogs, alias) as { id: string; version: string } | undefined;
    items.push({ kind: 'catalog', name: alias, pointer: `/uses/catalogs/${alias}`, status: cat === undefined ? 'missing' : 'satisfied', detail: { id: own(ref, 'id'), version: cat?.version ?? null } });
  }
  if (isObject(def.uses?.design)) {
    items.push({ kind: 'design', name: String(def.uses.design.id), pointer: '/uses/design', status: linked.design === undefined ? 'degraded' : 'satisfied', ...(linked.design === undefined ? { note: 'not found; the host default applies' } : {}) });
  }

  const root = buildTree(linked, [], undefined, undefined);
  const served = h.config.surfaces ?? ALL_SURFACES;
  for (const s of ALL_SURFACES) {
    if (def.surfaces?.[s] === undefined) continue;
    items.push({ kind: 'surface', name: s, pointer: `/surfaces/${s}`, status: served.includes(s) ? 'satisfied' : 'missing', ...(served.includes(s) ? {} : { note: 'this host does not serve it; the kernel is unaffected' }) });
  }
  // Each app reports the controls of its own views, with pointers into its own definition.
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
  const disposeConnected = (): void => {
    for (const b of connected) {
      try {
        b.instance?.dispose?.();
      } catch {
        // Ignore failures while tearing down.
      }
    }
  };
  const loadRecord = auditor.record({ kind: 'lifecycle', principal, data: { event: 'load', definition: def.id, version: def.version } });
  /** A load that fails once it has begun is recorded as failed, after the record of its start. */
  const failed = (message: string): LoadResult => {
    auditor.record({ kind: 'lifecycle', principal, cause: loadRecord, data: { event: 'load', phase: 'result' }, error: { code: 'resolution.failed', message } });
    return failure(items, message, checked.diagnostics);
  };
  const bound = await bindNode(h, app, root, items, connected);
  await checkCode(h, root, items);
  if (!bound) {
    disposeConnected();
    return failed('a required capability or part could not be bound');
  }

  // Access: the loading principal gets full access unless the instance already belongs to someone else.
  let hasAccess = false;
  try {
    const held = h.grants.effectiveAccess(app, principal);
    hasAccess = held.actions === '*' || held.actions.length > 0 || held.resources === '*' || held.resources.length > 0;
    if (!hasAccess && principal.kind === 'person') {
      const g = h.grants.grantAccess(app, principal, { actions: '*', resources: '*' }, principal, loadRecord === '' ? {} : { cause: loadRecord });
      items.push({ kind: 'grant', name: 'access', status: 'satisfied', note: 'full access to this app instance', detail: { grant: g.id } });
      hasAccess = true;
    } else if (hasAccess) {
      items.push({ kind: 'grant', name: 'access', status: 'satisfied', note: 'already holds access to this app instance' });
    }
  } catch (e) {
    items.push({ kind: 'grant', name: 'access', status: 'missing', note: `no access to this app instance: ${messageOf(e)}` });
  }
  if (!hasAccess && !items.some((i) => i.kind === 'grant' && i.name === 'access')) {
    items.push({ kind: 'grant', name: 'access', status: 'missing', note: 'no access to this app instance' });
  }

  // Grant requests.
  const collected: Collected = { pending: [], approval: [], stale: [], asked: new Set() };
  collectRequests(h, app, root, items, collected);
  const { pending, approval } = collected;

  // A stored grant answers a request only as it was put to the person. Before asking, withdraw
  // the grants that answered an earlier form of a request, and those for requests no longer
  // made at all. A replaced grant stays withdrawn whatever the person now decides.
  const withdraw: { key: string; grant: IssuedGrant }[] = [...collected.stale];
  try {
    for (const g of heldByInstance(h, app)) {
      if (!collected.asked.has(requestKey(g.part ?? [], g.request ?? ''))) withdraw.push({ key: [...(g.part ?? []), g.request ?? ''].join('.'), grant: g });
    }
  } catch {
    // Listing fails only with the store's clock, and authorization refuses everything while it does.
  }
  for (const { key, grant } of withdraw) {
    let why = 'it is still valid';
    try {
      if (h.grants.validity(grant.id).valid) h.grants.revoke(grant.id, principal, loadRecord === '' ? {} : { cause: loadRecord });
    } catch (e) {
      why = messageOf(e);
    }
    // The revocation can take effect even when recording it fails; what counts is whether the grant still holds.
    if (h.grants.validity(grant.id).valid) {
      items.push({ kind: 'grant', name: key, status: 'missing', note: `an earlier grant for it could not be withdrawn: ${why}`, detail: { grant: grant.id } });
      disposeConnected();
      return failed(`an earlier grant for ${key} no longer matches what the app asks for and could not be withdrawn`);
    }
  }
  let decisions: Record<string, Decision> = {};
  let approverNote: string | undefined;
  if (approval.length > 0) {
    if (h.config.approver === undefined) approverNote = 'no approver is configured';
    else {
      try {
        const meta = { name: String(def.meta?.name ?? ''), description: String(def.meta?.description ?? '') };
        const d = await h.config.approver.decide(approval, { app: { ...app }, principal, meta });
        decisions = isObject(d) ? (d as Record<string, Decision>) : {};
      } catch (e) {
        approverNote = `the approver failed: ${messageOf(e)}`;
      }
    }
  }
  const issued: IssuedGrant[] = [];
  let declinedRequired: string | undefined;
  for (const p of pending) {
    const decision = own(decisions, p.key) as Decision | undefined;
    const required = p.request.required !== false;
    const pointer = `/grants/${p.name}`;
    let grant: IssuedGrant | null = null;
    let note: string | undefined = approverNote;
    if (decision !== undefined && decision !== false) {
      try {
        const authority = p.contract === undefined ? undefined : (options.authority ?? []).find((id) => h.grants.get(id)?.contract === p.contract);
        grant = h.grants.issue(p.request, decision, {
          app,
          request: p.name,
          ...(p.node.path.length > 0 ? { part: [...p.node.path] } : {}),
          basis: p.basis,
          ...(p.contract === undefined ? {} : { contract: p.contract }),
          ...(p.origin === undefined ? {} : { origin: p.origin }),
          issuer: principal,
          ...(authority === undefined ? {} : { authority }),
          ...(loadRecord === '' ? {} : { cause: loadRecord }),
        });
      } catch (e) {
        note = e instanceof GrantError ? `the grant could not be issued: ${e.message}` : `the grant could not be issued: ${messageOf(e)}`;
      }
    } else {
      if (note === undefined) note = 'declined by the approver';
      // A declined request is recorded by the grant store: which request, the decision and who
      // declined. No decision at all, or no approver to give one, counts as declined and says so.
      const answered = approverNote === undefined && decision !== undefined;
      try {
        h.grants.issue(p.request, false, {
          app,
          request: p.name,
          ...(p.node.path.length > 0 ? { part: [...p.node.path] } : {}),
          basis: p.basis,
          ...(p.contract === undefined ? {} : { contract: p.contract }),
          ...(p.origin === undefined ? {} : { origin: p.origin }),
          issuer: principal,
          ...(loadRecord === '' ? {} : { cause: loadRecord }),
          ...(answered ? {} : { answered: false }),
        });
      } catch {
        // The store records a request it cannot read as a refusal of its own.
      }
    }
    if (grant !== null) {
      issued.push(grant);
      const narrowed = narrows(decision as Decision) || p.narrowedByParent;
      const replaced = p.replaced === undefined ? {} : { replaced: p.replaced };
      items.push({ kind: 'grant', name: p.key, pointer, status: narrowed ? 'degraded' : 'satisfied', ...(narrowed ? { note: 'issued narrower than requested' } : {}), detail: { grant: grant.id, required, ...replaced } });
    } else {
      const replaced = p.replaced === undefined ? {} : { replaced: p.replaced };
      items.push({ kind: 'grant', name: p.key, pointer, status: 'missing', note: note ?? 'declined', detail: { required, ...replaced } });
      if (required && declinedRequired === undefined) declinedRequired = p.key;
    }
  }
  if (declinedRequired !== undefined) {
    for (const g of issued) {
      try {
        h.grants.revoke(g.id, principal, loadRecord === '' ? {} : { cause: loadRecord });
      } catch {
        // Best effort.
      }
    }
    disposeConnected();
    return failed(`the required grant ${declinedRequired} was declined`);
  }

  const kernel = new Kernel({
    app,
    root,
    principal,
    clock: h.clock,
    random: h.random,
    grants: h.grants,
    auditLog: h.audit,
    auditor,
    storage: h.storage,
    codeRunner: h.config.codeRunner,
    env: h.env ?? h.config.env ?? {},
    device: h.config.device ?? 'device',
    timeoutMs: h.config.callTimeoutMs ?? 30_000,
    minIntervalMs: h.config.minIntervalMs ?? 16,
    maxSteps: h.config.maxSteps ?? 100_000,
    confirmTimeoutMs: h.config.confirmTimeoutMs ?? 120_000,
    isHostReference: h.config.isHostReference ?? (() => false),
    fileRefs: h.config.fileRefs,
    ...(h.kernels === undefined ? {} : { onDispose: (k: Kernel) => h.kernels!.delete(k) }),
  });
  h.kernels?.add(kernel);
  kernel.loadRecord = loadRecord;
  for (const m of problems) kernel.diag(undefined, m);
  for (const d of checked.diagnostics) kernel.diag(undefined, `${d.code}: ${d.message}`, d.code, d.pointer);
  const report: ResolutionReport = { ok: true, items };
  const reports = new Map<AppNode, ResolutionReport>([[root, report]]);
  for (const [n, list] of partControls) {
    reports.set(n, { ok: true, items: [...items.slice(0, controlsAt), ...list, ...items.slice(controlsAt + rootControls)] });
  }
  try {
    await kernel.initState();
  } catch (e) {
    await kernel.dispose();
    return failed(`the app's state could not be set up: ${messageOf(e)}`);
  }
  kernel.subscribeStorage();
  kernel.subscribeProviders();
  kernel.startTimers();
  const appObj = new AppImpl(kernel, root, (n) => reports.get(n) ?? report, served);
  if (await kernel.firstInstall()) {
    const rec = auditor.record({ kind: 'lifecycle', principal, cause: loadRecord, data: { event: 'install' } });
    void kernel.fireLifecycle('install', rec);
  }
  // Becomes triggers with `initial: true` that already hold fire once at load.
  void kernel.fireInitialBecomes(loadRecord);
  return { ok: true, app: appObj, report };
}

