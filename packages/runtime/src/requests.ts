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
 * - **Contained.** What is done under it stays inside the app: a code
 *   module, which runs in the host's sandbox (unless `HostConfig.askCode`),
 *   or a capability request every scope of which the connection serving it
 *   promises to keep inside the app (`ProviderInstance.contained`). Nobody
 *   is asked: the grant is issued with `contained: true`, at the same
 *   moments and on the same terms as a grant given by use.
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
import { FIXED_TEXT_REFERENCE, appLanguages, digestBytesSync, digestSync, givenByUse, languageSetting, lookupText } from '@openappdefinition/core';
import type { CapabilityGrant, CodeModule, Definition, Grant, ScopeDeclaration } from '@openappdefinition/core';
import { GrantError, attenuateRequest } from '@openappdefinition/grants';
import { CORE_CATALOG } from './filerefs.ts';
import type { AppRef, Decision, DeclaredRequest, GrantRequest, GrantStore, IssuedGrant, Principal, PrincipalRef } from '@openappdefinition/grants';
import { placeText, settingOf } from './language.ts';
import type { PersonLanguages } from './language.ts';
import type { AppNode } from './node.ts';
import type { ApprovalRequest, ApprovalScope, HostConfig, ReportItem, RequestChange, RequestStatus } from './types.ts';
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
  /** What is done under it stays inside the app, so nobody is asked: a code module, or every scope promised by its provider. Never with `byUse`. */
  contained: boolean;
  /** When `contained`: why, a phrase that completes "Not asked: ...". */
  notAsked?: string;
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
  /** What the basis was computed from, member by member, to say what changed since an earlier answer. */
  terms?: RequestTerms;
  /**
   * When the reason is a reference to one of the definition's texts: for
   * each of the definition's languages, the reason as a person shown that
   * language reads it, the language of the table it comes from, and the
   * basis of the request read so. `basis` is the default language's. A
   * grant given by a person who read one of them answers the request while
   * that one is unchanged.
   */
  forms?: Map<string, { reason: string; table: string; basis: string }>;
}

/**
 * What the root definition calls itself, for an approver: `meta.name` and
 * `meta.description` in the language the app is shown to the person asked
 * (the default language when no person is given), and, for a definition
 * with `localization`, the language each of the two is written in.
 */
export function approverMeta(definition: Definition, person: PersonLanguages | undefined): { name: string; description: string; nameLanguage?: string; descriptionLanguage?: string } {
  const language = person === undefined ? null : settingOf(definition, person).language;
  const name = definition.meta?.name ?? '';
  const description = definition.meta?.description ?? '';
  const nameLanguage = placeLanguage(definition, name, language);
  const descriptionLanguage = placeLanguage(definition, description, language);
  return {
    name: String(placeText(definition, name, language)),
    description: String(placeText(definition, description, language)),
    ...(nameLanguage === undefined ? {} : { nameLanguage }),
    ...(descriptionLanguage === undefined ? {} : { descriptionLanguage }),
  };
}

/** The default language of a definition with `localization`, or null. */
function defaultLanguage(definition: Definition): string | null {
  const dflt = own(own(definition, 'localization'), 'default');
  return typeof dflt === 'string' && languageSetting(definition, []).language !== null ? dflt : null;
}

/**
 * The language the text of a fixed-text place is written in, as a reader
 * shown `language` reads it (null: the default language): the language of
 * the table a reference's text comes from, and the default language for a
 * plain text or a reference no table answers. Undefined for a definition
 * without `localization`.
 */
export function placeLanguage(definition: Definition, value: unknown, language: string | null): string | undefined {
  const dflt = defaultLanguage(definition);
  if (dflt === null) return undefined;
  const match = typeof value === 'string' ? FIXED_TEXT_REFERENCE.exec(value) : null;
  if (match === null) return dflt;
  return lookupText(definition, match[1]!, language ?? dflt)?.language ?? dflt;
}

/**
 * The language a person reads a request of a node in: the node's shown
 * language for that person, or null for a definition without
 * `localization` (or nobody in particular: the default language).
 */
function readingLanguage(info: RequestInfo, person: PersonLanguages | undefined): string | null {
  if (person === undefined) return defaultLanguage(info.node.model.definition);
  return settingOf(info.node.model.definition, person).language;
}

/** The basis of a request as the person who answers it read it: the form in their language, else the declared basis. */
function basisFor(info: RequestInfo, person: PersonLanguages | undefined): string | undefined {
  if (info.forms === undefined) return info.basis;
  const language = readingLanguage(info, person);
  return (language === null ? undefined : info.forms.get(language)?.basis) ?? info.basis;
}

/** Every basis a grant may have been given for and still answer the request. */
function acceptedBases(info: RequestInfo): string[] {
  const out = info.basis === undefined ? [] : [info.basis];
  for (const f of info.forms?.values() ?? []) if (!out.includes(f.basis)) out.push(f.basis);
  return out;
}

/**
 * The forms of a request whose reason is a reference to one of the
 * definition's texts (`=t('key')`): one per language of the definition.
 * Undefined for a reason written as plain text, or a reference no table
 * answers, which behave as they always did.
 */
function reasonForms(definition: Definition, reason: unknown, described: Record<string, unknown>): Map<string, { reason: string; table: string; basis: string }> | undefined {
  if (typeof reason !== 'string') return undefined;
  const match = FIXED_TEXT_REFERENCE.exec(reason);
  const dflt = defaultLanguage(definition);
  if (match === null || dflt === null || placeText(definition, reason, null) === reason) return undefined;
  const out = new Map<string, { reason: string; table: string; basis: string }>();
  const request = own(described, 'request') as Record<string, unknown>;
  for (const language of appLanguages(definition)) {
    const text = placeText(definition, reason, language) as string;
    const table = lookupText(definition, match[1]!, language)?.language ?? dflt;
    out.set(language, { reason: text, table, basis: digestSync({ ...described, request: { ...request, reason: text }, language }) });
  }
  if (!out.has(dflt)) return undefined;
  return out;
}

/**
 * What a request's basis was computed from, one short string per member
 * (a digest for values that may be large), so that what changed between two
 * descriptions of a request can be named without keeping either in full.
 */
export type RequestTerms = Partial<Record<Exclude<RequestChange, 'expired'>, string>>;

/** The members of `RequestTerms`, in the order changes are listed. */
const TERM_MEMBERS: readonly Exclude<RequestChange, 'expired'>[] = ['scopes', 'operations', 'where', 'rate', 'duration', 'reason', 'required', 'contract', 'origin', 'provider', 'pricing', 'config', 'catalog', 'module'];

/** Short and plain: a digest for anything that is not already a short string. */
function fingerprint(value: unknown): string {
  const text = JSON.stringify(value ?? null);
  return text.length <= 64 ? text : digestSync(value ?? null);
}

function termsOf(request: GrantRequest, required: boolean, described: Record<string, unknown>): RequestTerms {
  const cap = own(described, 'capability');
  const code = own(described, 'code');
  return {
    scopes: fingerprint(request.scopes === undefined ? null : [...request.scopes].sort()),
    operations: fingerprint(request.operations === undefined ? null : [...request.operations].sort()),
    where: fingerprint(request.where ?? null),
    rate: fingerprint(request.rate ?? null),
    duration: fingerprint(request.duration ?? null),
    reason: fingerprint(request.reason),
    required: String(required),
    contract: fingerprint(own(cap, 'contract') ?? null),
    origin: fingerprint(own(cap, 'origin') ?? null),
    provider: fingerprint(own(own(cap, 'provider'), 'contained') === undefined ? (own(own(cap, 'provider'), 'id') ?? null) : [own(own(cap, 'provider'), 'id') ?? null, own(own(cap, 'provider'), 'contained')]),
    pricing: fingerprint(own(own(cap, 'provider'), 'pricing') ?? null),
    config: fingerprint({ declared: own(own(cap, 'declared'), 'config') ?? null, supplied: own(cap, 'supplied') ?? null }),
    catalog: fingerprint(own(own(cap, 'catalog'), 'version') ?? null),
    module: fingerprint(code ?? null),
  };
}

/** Most characters of a provider's name shown to a person. */
const MAX_PROVIDER_NAME = 80;

/** The host's name for a provider, trimmed, or undefined when it gives none that is plain text of 1 to 80 characters. */
export function providerName(provider: unknown): string | undefined {
  let raw: unknown;
  try {
    raw = isObject(provider) ? (provider as { name?: unknown }).name : undefined;
  } catch {
    return undefined;
  }
  if (typeof raw !== 'string') return undefined;
  const name = raw.trim();
  const length = [...name].length;
  if (length === 0 || length > MAX_PROVIDER_NAME || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return undefined;
  return name;
}

/** Plain terms read back from storage, or undefined when they are not terms. */
export function readTerms(value: unknown): RequestTerms | undefined {
  if (!isObject(value)) return undefined;
  const out: RequestTerms = {};
  for (const m of TERM_MEMBERS) {
    const v = own(value, m);
    if (typeof v === 'string' && v.length <= 200) out[m] = v;
  }
  return out;
}

/** The members in which two descriptions of a request differ. */
export function termChanges(before: RequestTerms, now: RequestTerms): RequestChange[] {
  return TERM_MEMBERS.filter((m) => before[m] !== now[m]);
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

/** Why nobody is asked for a code module, completing "Not asked: ...". */
export const CODE_NOT_ASKED = 'it runs in a sandbox, with no network and no access to your files';

/** Most characters of a provider's phrase for a contained scope. */
const MAX_CONTAINED_PHRASE = 120;

/**
 * The phrase a provider's connection gives for every scope of a request it
 * promises to keep inside the app (`ProviderInstance.contained`), joined
 * when they differ, or undefined when one scope has none or a phrase is not
 * plain text of 1 to 120 characters. Read once, as the host gave it.
 */
function containedPhrase(instance: unknown, scopes: readonly string[]): string | undefined {
  if (scopes.length === 0) return undefined;
  let promise: unknown;
  try {
    promise = isObject(instance) ? (instance as { contained?: unknown }).contained : undefined;
  } catch {
    return undefined;
  }
  if (!isObject(promise)) return undefined;
  const phrases: string[] = [];
  for (const scope of scopes) {
    let raw: unknown;
    try {
      raw = Object.hasOwn(promise, scope) ? (promise as Record<string, unknown>)[scope] : undefined;
    } catch {
      return undefined;
    }
    if (typeof raw !== 'string') return undefined;
    const phrase = raw.trim();
    const length = [...phrase].length;
    if (length === 0 || length > MAX_CONTAINED_PHRASE || /[\u0000-\u001f\u007f-\u009f]/.test(phrase)) return undefined;
    if (!phrases.includes(phrase)) phrases.push(phrase);
  }
  return phrases.join('; ');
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
      const info: RequestInfo = { node, name, key, part: [...node.path], pointer, required, kind, status: 'unavailable', personal: false, byUse: false, contained: false, narrowedByParent: false };
      out.push(info);
      const att = own(node.part?.grants, name);
      if (att === false) {
        info.status = 'declinedByParent';
        // Listed as declined by the including definition, not as missing: the part runs without it.
        info.note = 'declined by the including app';
        items.push({ kind: 'grant', name: key, pointer, status: 'degraded', note: info.note, detail: { required, declinedByParent: true } });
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
      if (node.model.linked.carried === true) shown.carried = true;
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
        // The host's own promise, through the connection it bound; a request given by use keeps that meaning.
        const notAsked = info.byUse ? undefined : containedPhrase(b.instance, request.scopes ?? []);
        if (notAsked !== undefined) {
          info.contained = true;
          info.notAsked = notAsked;
        }
        info.contract = b.contractId;
        if (b.origin !== undefined) info.origin = b.origin;
        if (request.operations !== undefined) info.operations = [...request.operations];
        shown.target = { capability: alias, contract: b.contractId, scopes, ...(request.operations === undefined ? {} : { operations: [...request.operations] }) };
        shown.personal = info.personal;
        shown.sensitivity = highest(scopes.map((s) => s.sensitivity));
        shown.traits = { background: b.traits.includes('background'), egress: b.traits.includes('egress') };
        const pricing = b.provider?.pricing ?? b.contract.distribution?.pricing;
        if (b.provider !== undefined) {
          const name = providerName(b.provider);
          shown.provider = { id: b.provider.id, ...(name === undefined ? {} : { name }), ...(pricing === undefined ? {} : { pricing }) };
        }
        if (b.supplied !== undefined && Object.keys(b.supplied).length > 0) shown.config = { ...b.supplied };
        // Where data goes, from the binding: the origin every fetch under the grant is matched against.
        if (shown.traits.egress && b.origin !== undefined) shown.origin = b.origin;
        described['capability'] = {
          alias,
          contract: b.contractId,
          catalog: { id: orNull(b.catalog?.id), version: orNull(b.catalog?.version) },
          declared: b.declared === undefined ? null : { part: [...b.declared.part], alias: b.declared.alias, config: b.declared.config },
          supplied: b.supplied === undefined ? null : b.supplied,
          origin: orNull(b.origin),
          // Whether the provider keeps it inside the app is part of what the grant was issued on: a promise withdrawn withdraws the grant.
          provider: b.provider === undefined ? null : { id: b.provider.id, pricing: orNull(pricing), ...(notAsked === undefined ? {} : { contained: notAsked }) },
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
        if (config.askCode !== true) {
          info.contained = true;
          info.notAsked = CODE_NOT_ASKED;
        }
        shown.target = { code };
        described['code'] = { module: code, runtime: orNull(own(mod, 'runtime')), digest: info.digest, external: orNull(own(mod, 'module')), limits: orNull(own(mod, 'limits')) };
      }
      try {
        info.basis = digestSync(described);
        info.terms = termsOf(request, required, described);
        const forms = reasonForms(node.model.definition, request.reason, described);
        if (forms !== undefined) {
          info.forms = forms;
          info.basis = forms.get(defaultLanguage(node.model.definition)!)!.basis;
          // What the reason reads in every language: a change of any of them is a change of the reason.
          info.terms.reason = fingerprint(Object.fromEntries([...forms].map(([language, f]) => [language, f.reason])));
        }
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
    .map((i) => {
      const others = acceptedBases(i).filter((b) => b !== i.basis);
      return { request: i.name, ...(i.part.length > 0 ? { part: [...i.part] } : {}), kind: i.kind, basis: i.basis!, ...(others.length > 0 ? { bases: others } : {}), personal: i.personal };
    });
}

/**
 * What the grant store needs to answer a request: its name, part and what
 * is bound, and the form of the request the answer is given for (the one
 * the person who answers read, when its reason is shown in their language).
 */
function answerContext(app: AppRef, info: RequestInfo, issuer: Principal, extra: Record<string, unknown> = {}, person?: PersonLanguages): Record<string, unknown> {
  return {
    app,
    request: info.name,
    ...(info.part.length > 0 ? { part: [...info.part] } : {}),
    basis: basisFor(info, person),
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

/** Whether a grant answering this request was in force before and is no longer: it expired. The store may let such a grant go. */
export function expiredBefore(store: GrantStore, app: AppRef, info: RequestInfo, person: PrincipalRef | null): boolean {
  try {
    return store
      .list({ app, request: info.name, part: info.part, person: info.personal ? (person?.id ?? null) : null, valid: false })
      .some((g) => g.kind === info.kind && g.revokedAt === undefined && g.basis !== undefined && acceptedBases(info).includes(g.basis));
  } catch {
    return false;
  }
}

/** The key under which an instance remembers that a request replaces an answer given before: per person for a personal request. */
export function replacedKey(info: RequestInfo, person: PrincipalRef | null | undefined): string {
  return JSON.stringify([info.key, info.personal && person ? `${person.kind}:${person.id}` : null]);
}

/**
 * The approval request for one declared request, asked of a person (or the
 * owner). When it replaces an earlier answer, `changes` names what differs:
 * the members of the description that changed since the answer that was
 * withdrawn (`previous` holds what that answer was given for, when this host
 * still knows it). When the grant that answered it ran out (`ranOut` holds
 * what the instance remembers ran out, with what that answer was given for,
 * since the store lets a grant that ended go), `changes` holds `expired`
 * after every member that differs from that answer; when what the answer
 * was given for is not known, `changes` is absent.
 */
export function approvalFor(
  store: GrantStore,
  app: AppRef,
  info: RequestInfo,
  askedOf: PrincipalRef & { name?: string },
  replaced: { has(key: string): boolean },
  previous?: { get(key: string): RequestTerms | undefined },
  ranOut?: { get(key: string): RequestTerms | null | undefined },
  person?: PersonLanguages,
): ApprovalRequest {
  const key = replacedKey(info, askedOf);
  const withdrawn = replaced.has(key);
  // What the instance remembers ran out, with what it was given for.
  const noted = withdrawn ? undefined : ranOut?.get(key);
  // Otherwise a grant the store still holds that ran out, given for the request as declared now.
  const expired = !withdrawn && (noted !== undefined || expiredBefore(store, app, info, info.personal ? askedOf : null));
  const out: ApprovalRequest = { ...(info.shown as Omit<ApprovalRequest, 'askedOf' | 'replaces'>), askedOf: { ...askedOf }, replaces: withdrawn || expired };
  // The reason in the language of the person who reads it, and that language, for a definition with `localization`.
  const language = readingLanguage(info, person);
  if (language !== null) {
    const form = info.forms?.get(language);
    if (form !== undefined) {
      out.reason = form.reason;
      out.language = form.table;
    } else {
      out.language = defaultLanguage(info.node.model.definition) ?? language;
    }
  }
  if (expired) {
    if (noted === undefined) out.changes = ['expired'];
    else if (noted !== null && info.terms !== undefined) out.changes = [...termChanges(noted, info.terms), 'expired'];
  } else if (withdrawn) {
    const before = previous?.get(key);
    if (before !== undefined && info.terms !== undefined) out.changes = termChanges(before, info.terms);
  }
  return out;
}

/** Whether nobody is asked for a request: it is given by use or contained. */
export function unasked(info: RequestInfo): boolean {
  return info.byUse || info.contained;
}

/** Issues the grant of a request given by use or contained, as the one entitled to answer it. Never throws. */
export function issueUnasked(store: GrantStore, app: AppRef, info: RequestInfo, issuer: Principal, cause: string): IssuedGrant | undefined {
  try {
    return store.issue(info.request!, {}, answerContext(app, info, issuer, { ...(info.byUse ? { byUse: true } : { contained: true }), ...(cause === '' ? {} : { cause }) }) as never);
  } catch {
    return undefined;
  }
}

/** Issues the answer an approver gave. Returns the grant, or the reason it could not be issued. */
export function issueAnswer(store: GrantStore, app: AppRef, info: RequestInfo, decision: Decision, issuer: Principal, authority: string | undefined, cause: string, person?: PersonLanguages): { grant: IssuedGrant } | { error: string } {
  try {
    const grant = store.issue(info.request!, decision, answerContext(app, info, issuer, { ...(authority === undefined ? {} : { authority }), ...(cause === '' ? {} : { cause }) }, person) as never);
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
export function recordDecline(store: GrantStore, app: AppRef, info: RequestInfo, issuer: Principal, answered: boolean, cause: string, authority?: string, person?: PersonLanguages): string {
  try {
    const r = store.decline(info.request!, answerContext(app, info, issuer, { answered, ...(authority === undefined ? {} : { authority }), ...(cause === '' ? {} : { cause }) }, person) as never);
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
