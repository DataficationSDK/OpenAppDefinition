/**
 * The grant requests of an instance and when each is asked (core section 6,
 * "When a request is asked", and section 6.4.2).
 *
 * At every load the instance's requests are described and declared to the
 * grant store (`declareRequests`), each with a basis that stands for what an
 * approver would be asked now. A request is then answered in one of three
 * ways:
 *
 * - **Given by use.** Every scope is marked `consent: "use"` by a contract
 *   from a catalog the host trusts (the core catalog, and those
 *   `HostConfig.trustedConsent` names), of a capability with neither the
 *   `background` nor the `egress` trait. Nobody is asked: the grant is issued
 *   with `byUse: true` as the owner (a request of the instance) or as the
 *   person (a personal request), and again when it changed or its grant
 *   expired, never while a decline of it stands.
 * - **Required.** Asked before the load completes: requests of the instance
 *   of the owner, personal requests of each person at their first session.
 *   A decline, or no answer, fails the load: for everyone (a request of the
 *   instance) or for that person (a personal request).
 * - **Optional.** Asked with the required ones when the host says so
 *   (`HostConfig.askOptional: "load"`), otherwise later: when the host puts
 *   them to the person (`App.ask`), or when the person's own work makes a
 *   call one of them would cover, which then waits for the answer.
 *
 * Everything asked at one moment goes to the approver in one
 * `Approver.decide` call. A request whose decline stands is never asked.
 */
import { digestBytesSync, digestSync, givenByUse } from '@openappdefinition/core';
import type { CapabilityGrant, CodeModule, Grant, ScopeDeclaration } from '@openappdefinition/core';
import { GrantError, attenuateRequest } from '@openappdefinition/grants';
import { CORE_CATALOG } from './filerefs.ts';
import type { AppRef, Decision, DeclaredRequest, GrantRequest, GrantStore, IssuedGrant, Principal, PrincipalRef } from '@openappdefinition/grants';
import type { AppNode } from './node.ts';
import type { ApprovalRequest, ApprovalScope, HostConfig, ReportItem, RequestStatus } from './types.ts';
import { entries, isObject, messageOf, own } from './util.ts';

/** Version of the description a grant basis is computed from. */
const BASIS_FORMAT = 2;

const SENSITIVITY_ORDER = ['low', 'medium', 'high'] as const;

/** One grant request of one definition of the instance, as this host describes it. */
export interface RequestInfo {
  node: AppNode;
  /** The request's name in its definition. */
  name: string;
  /** Part path and name joined with dots. */
  key: string;
  part: string[];
  pointer: string;
  required: boolean;
  kind: 'capability' | 'code';
  /**
   * `declared`: declared to the grant store and answerable. `declinedByParent`:
   * the including definition declined it with `false`. `unavailable`: its
   * capability or module is not available here, or it cannot be described;
   * it is not asked.
   */
  status: 'declared' | 'declinedByParent' | 'unavailable';
  note?: string;
  /** The request after the including definition's attenuation. */
  request?: GrantRequest;
  basis?: string;
  personal: boolean;
  /** Every scope is given by use, by a contract from a catalog the host trusts. */
  byUse: boolean;
  alias?: string;
  contract?: string;
  origin?: string;
  /** The digest of a code module's text. */
  digest?: string;
  scopes?: ApprovalScope[];
  operations?: string[];
  /** Narrowed by the including definition. */
  narrowedByParent: boolean;
  /** What an approver is shown, less who is asked and whether it replaces an earlier answer. */
  shown?: Omit<ApprovalRequest, 'askedOf' | 'replaces'>;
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
    operations: request.operations === undefined ? null : [...request.operations],
    reason: request.reason,
    where: orNull(request.where),
    rate: request.rate === undefined ? null : { count: request.rate.count, per: request.rate.per },
    duration: orNull(request.duration),
    required: request.required !== false,
  };
}

/** The digest of a module's text, as code grants name it. */
export function textDigest(source: string): string {
  return digestBytesSync(new TextEncoder().encode(source));
}

function highest(levels: readonly string[]): 'low' | 'medium' | 'high' {
  let best = 0;
  for (const l of levels) {
    const i = SENSITIVITY_ORDER.indexOf(l as (typeof SENSITIVITY_ORDER)[number]);
    // A sensitivity this host does not know counts as the highest.
    best = Math.max(best, i < 0 ? 2 : i);
  }
  return SENSITIVITY_ORDER[best]!;
}

/**
 * Describes every grant request of the tree, parts after their parent's
 * attenuation, and reports each one that is not declared.
 */
export function describeRequests(root: AppNode, config: HostConfig, items: ReportItem[]): RequestInfo[] {
  const out: RequestInfo[] = [];
  // The mark is a catalog's promise: only the core catalog's, and those of the catalogs the host was told to trust, count.
  const trustedCatalogs = new Set([CORE_CATALOG, ...(Array.isArray(config.trustedConsent) ? config.trustedConsent.filter((x) => typeof x === 'string') : [])]);
  const visit = (node: AppNode): void => {
    for (const [name, raw] of entries(node.model.definition.grants)) {
      const req = raw as Grant;
      const key = [...node.path, name].join('.');
      const pointer = `/grants/${name}`;
      const required = own(req, 'required') !== false;
      const kind: 'capability' | 'code' = isObject(req) && 'capability' in req ? 'capability' : 'code';
      const info: RequestInfo = { node, name, key, part: [...node.path], pointer, required, kind, status: 'unavailable', personal: false, byUse: false, narrowedByParent: false };
      out.push(info);
      const att = own(node.part?.grants, name);
      if (att === false) {
        info.status = 'declinedByParent';
        info.note = 'declined by the including app';
        items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: info.note, detail: { required, declinedByParent: true } });
        continue;
      }
      let request: GrantRequest;
      try {
        const r = att === undefined ? (raw as GrantRequest) : attenuateRequest(raw as GrantRequest, att as Parameters<typeof attenuateRequest>[1]);
        if (r === null) throw new Error('declined');
        request = r;
      } catch (e) {
        info.note = `the including app's adjustment is not valid: ${messageOf(e)}`;
        items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: info.note, detail: { required } });
        continue;
      }
      info.request = request;
      info.narrowedByParent = att !== undefined;
      const shown: Omit<ApprovalRequest, 'askedOf' | 'replaces'> = {
        key,
        name,
        part: [...node.path],
        target: { code: '' },
        reason: request.reason,
        required,
        personal: false,
        sensitivity: 'high',
        traits: { background: false, egress: false },
        code: kind === 'code',
      };
      if (request.where !== undefined) shown.where = request.where;
      if (request.rate !== undefined) shown.rate = { ...request.rate };
      if (request.duration !== undefined) shown.duration = request.duration;
      // Everything the person is shown or that decides what the grant reaches. A stored grant
      // answers this request only while this description is unchanged.
      const described: Record<string, unknown> = { format: BASIS_FORMAT, kind, name, part: [...node.path], request: requestTerms(request) };
      if (kind === 'capability') {
        const alias = (req as CapabilityGrant).capability;
        info.alias = alias;
        const b = node.bindings.get(alias);
        if (b === undefined || !b.available || b.contract === undefined) {
          info.note = `not asked: the capability ${alias} is not available`;
          items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: info.note, detail: { required } });
          continue;
        }
        // A capability that runs in the background or sends data out is never given by use, whatever its contract says.
        const trusted = b.catalog !== undefined && trustedCatalogs.has(b.catalog.id) && !b.traits.includes('background') && !b.traits.includes('egress');
        const scopes: ApprovalScope[] = (request.scopes ?? []).map((s) => {
          const d = own(b.contract!.interface.scopes, s) as ScopeDeclaration | undefined;
          const consent = trusted && own(d, 'consent') === 'use' ? 'use' : 'asked';
          return { name: s, description: d?.description ?? s, sensitivity: d?.sensitivity ?? 'high', consent };
        });
        info.scopes = scopes;
        info.personal = b.traits.includes('personal');
        info.byUse = trusted && givenByUse(b.contract, { scopes: request.scopes ?? [], ...(request.operations === undefined ? {} : { operations: request.operations }) });
        info.contract = b.contractId;
        if (b.origin !== undefined) info.origin = b.origin;
        if (request.operations !== undefined) info.operations = [...request.operations];
        shown.target = { capability: alias, contract: b.contractId, scopes, ...(request.operations === undefined ? {} : { operations: [...request.operations] }) };
        shown.personal = info.personal;
        shown.sensitivity = highest(scopes.map((s) => s.sensitivity));
        shown.traits = { background: b.traits.includes('background'), egress: b.traits.includes('egress') };
        const pricing = b.provider?.pricing ?? b.contract.distribution?.pricing;
        if (b.provider !== undefined) shown.provider = { id: b.provider.id, ...(pricing === undefined ? {} : { pricing }) };
        if (b.supplied !== undefined && Object.keys(b.supplied).length > 0) shown.config = { ...b.supplied };
        described['capability'] = {
          alias,
          contract: b.contractId,
          catalog: { id: orNull(b.catalog?.id), version: orNull(b.catalog?.version) },
          declared: b.declared === undefined ? null : { part: [...b.declared.part], alias: b.declared.alias, config: b.declared.config },
          supplied: b.supplied === undefined ? null : b.supplied,
          origin: orNull(b.origin),
          provider: b.provider === undefined ? null : { id: b.provider.id, pricing: orNull(pricing) },
          scopes,
          personal: info.personal,
          byUse: info.byUse,
        };
      } else {
        const code = String(own(req, 'code'));
        const issue = node.codeIssues.get(code);
        if (issue !== undefined) {
          info.note = `not asked: ${issue.message}`;
          items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: info.note, detail: { required } });
          continue;
        }
        const mod = own(node.model.definition.code, code) as CodeModule | undefined;
        const source = own(mod, 'source');
        if (typeof source !== 'string') {
          info.note = 'not asked: this host runs only inline module sources';
          items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: info.note, detail: { required } });
          continue;
        }
        info.digest = textDigest(source);
        shown.target = { code };
        described['code'] = { module: code, runtime: orNull(own(mod, 'runtime')), digest: info.digest, external: orNull(own(mod, 'module')), limits: orNull(own(mod, 'limits')) };
      }
      try {
        info.basis = digestSync(described);
      } catch (e) {
        info.note = `not asked: the request could not be described: ${messageOf(e)}`;
        items.push({ kind: 'grant', name: key, pointer, status: 'missing', note: info.note, detail: { required } });
        continue;
      }
      info.shown = shown;
      info.status = 'declared';
    }
    for (const child of node.children.values()) visit(child);
  };
  visit(root);
  return out;
}

/** The declaration the grant store records for an instance's requests. */
export function declaration(infos: readonly RequestInfo[]): DeclaredRequest[] {
  return infos
    .filter((i) => i.status === 'declared')
    .map((i) => ({ request: i.name, ...(i.part.length > 0 ? { part: [...i.part] } : {}), kind: i.kind, basis: i.basis!, personal: i.personal }));
}

/** What the grant store needs to answer a request: its name, part and what is bound. */
function answerContext(app: AppRef, info: RequestInfo, issuer: Principal, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    app,
    request: info.name,
    ...(info.part.length > 0 ? { part: [...info.part] } : {}),
    basis: info.basis,
    ...(info.contract === undefined ? {} : { contract: info.contract }),
    ...(info.origin === undefined ? {} : { origin: info.origin }),
    ...(info.digest === undefined ? {} : { digest: info.digest }),
    issuer,
    ...extra,
  };
}

/** Where a declared request stands for a principal (its person, for a personal request; the instance otherwise). */
export function statusOf(store: GrantStore, app: AppRef, info: RequestInfo, principal: Principal | null): RequestStatus {
  if (info.status !== 'declared') return info.status;
  const q = { app, request: info.name, ...(info.part.length > 0 ? { part: [...info.part] } : {}), principal };
  if (store.held(q)) return 'held';
  if (store.declined(q) !== null) return 'declined';
  return 'unanswered';
}

/** Whether a grant answering this request was in force before and is no longer: it expired. */
function expiredBefore(store: GrantStore, app: AppRef, info: RequestInfo, person: PrincipalRef | null): boolean {
  try {
    return store
      .list({ app, request: info.name, part: info.part, person: info.personal ? (person?.id ?? null) : null, valid: false })
      .some((g) => g.kind === info.kind && g.revokedAt === undefined && g.basis === info.basis);
  } catch {
    return false;
  }
}

/** The approval request for one declared request, asked of a person (or the owner). */
/** The key under which an instance remembers that a request replaces an answer given before: per person for a personal request. */
export function replacedKey(info: RequestInfo, person: PrincipalRef | null | undefined): string {
  return JSON.stringify([info.key, info.personal && person ? `${person.kind}:${person.id}` : null]);
}

export function approvalFor(store: GrantStore, app: AppRef, info: RequestInfo, askedOf: PrincipalRef & { name?: string }, replaced: { has(key: string): boolean }): ApprovalRequest {
  const replaces = replaced.has(replacedKey(info, askedOf)) || expiredBefore(store, app, info, info.personal ? askedOf : null);
  return { ...(info.shown as Omit<ApprovalRequest, 'askedOf' | 'replaces'>), askedOf: { ...askedOf }, replaces };
}

/** Issues the grant of a request given by use, as the one entitled to answer it. Never throws. */
export function issueByUse(store: GrantStore, app: AppRef, info: RequestInfo, issuer: Principal, cause: string): IssuedGrant | undefined {
  try {
    return store.issue(info.request!, {}, answerContext(app, info, issuer, { byUse: true, ...(cause === '' ? {} : { cause }) }) as never);
  } catch {
    return undefined;
  }
}

/** Issues the answer an approver gave. Returns the grant, or the reason it could not be issued. */
export function issueAnswer(store: GrantStore, app: AppRef, info: RequestInfo, decision: Decision, issuer: Principal, authority: string | undefined, cause: string): { grant: IssuedGrant } | { error: string } {
  try {
    const grant = store.issue(info.request!, decision, answerContext(app, info, issuer, { ...(authority === undefined ? {} : { authority }), ...(cause === '' ? {} : { cause }) }) as never);
    return { grant };
  } catch (e) {
    return { error: e instanceof GrantError ? e.message : messageOf(e) };
  }
}

/**
 * Records a decline: answered by someone entitled (remembered, so the
 * request is not asked again), or for want of anyone entitled to answer
 * (for this use only). Returns the id of its record, or `''`.
 */
export function recordDecline(store: GrantStore, app: AppRef, info: RequestInfo, issuer: Principal, answered: boolean, cause: string, authority?: string): string {
  try {
    const r = store.decline(info.request!, answerContext(app, info, issuer, { answered, ...(authority === undefined ? {} : { authority }), ...(cause === '' ? {} : { cause }) }) as never);
    return r.record ?? '';
  } catch {
    return '';
  }
}

/** Whether a decision approves (an object), as opposed to declining or giving nothing. */
export function approves(decision: unknown): decision is Exclude<Decision, false> {
  return isObject(decision);
}

/** Whether an approved decision narrows what was asked. */
export function narrows(decision: Decision): boolean {
  return isObject(decision) && Object.keys(decision).some((k) => (decision as Record<string, unknown>)[k] !== undefined);
}
