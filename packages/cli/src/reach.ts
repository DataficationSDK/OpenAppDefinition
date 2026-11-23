/**
 * What moving the core catalog from its 0.1 line to 0.2 changes for the
 * requests of a definition.
 *
 * Rewriting the range of the core catalog changes no word of a request, yet
 * the request then stands under the 0.2 contract, where a scope can cover
 * more than it did. The comparison follows the rules the change report
 * applies to any other change of catalog version: a scope described as
 * covering more, an operation or event a scope newly covers, a request that
 * becomes given by use, a different sensitivity, a lost `personal` trait,
 * another new trait, and pricing that may now cost money. Each such change
 * is listed with the request's pointer and one sentence, and the upgrade
 * writes nothing without a person's yes.
 *
 * The 0.1 core catalog is kept with this package, since the registry holds
 * only 0.2 documents.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { escapePointerToken } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';

export const CORE_CATALOG_ID = 'org.openappdefinition.core';

/** One way in which a request covers more under the 0.2 core catalog than it did under 0.1. */
export interface Wider {
  /** `description`, `givenByUse`, `operation`, `event`, `interactive`, `sensitivity`, `trait`, `personal`, `pricing` or `catalogMissing`. */
  code: string;
  /** The request (`/grants/<name>`), or the catalog range when the 0.2 catalog was not found. */
  pointer: string;
  /** The scope, operation, event or trait concerned, when there is one. */
  subject?: string;
  message: string;
}

/**
 * Core scopes whose description changed between 0.1 and 0.2 because what
 * they cover grew, each with the sentence that says what it now also covers.
 */
export const CORE_SCOPES_WIDER: Readonly<Record<string, string>> = {
  'scheduler.background':
    'under the scope scheduler.background the app now also refreshes its data on a schedule, responds to events from its other capabilities and to changes such as coming back online, and wakes itself at times it sets, all while nobody has it open; in 0.1 the scope ran only its timers and rules',
  'files.read':
    'the scope files.read now also covers photos and recordings the person takes, files the app saved, and files that other people using the app shared with the person; in 0.1 it covered only files the person chose',
};

/**
 * Differences between the 0.1 and 0.2 core catalogs that give no request
 * more reach, each with the reason. Keys name the difference:
 * `description <scope>` for a description that says the same in other
 * words, `operation <scope> <name>` and `event <scope> <name>` for what a
 * scope newly covers, `trait <contract> <trait>` for a new trait, and
 * `interactive <contract> <operation>` for an operation that now waits for
 * the person. Any difference not listed here is reported.
 */
export const CORE_CHANGES_NOT_WIDER: Readonly<Record<string, string>> = {
  'trait files personal': 'each person now answers for themselves, where one answer from the owner covered everyone: fewer people are covered by one answer',
  'trait media personal': 'each person now answers for themselves, where one answer from the owner covered everyone: fewer people are covered by one answer',
  'trait location personal': 'each person now answers for themselves, where one answer from the owner covered everyone: fewer people are covered by one answer',
  'trait share personal': 'each person now answers for themselves, where one answer from the owner covered everyone: fewer people are covered by one answer',
  'trait clipboard personal': 'each person now answers for themselves, where one answer from the owner covered everyone: fewer people are covered by one answer',
  'interactive files save': 'the operation now runs only when a person acts in the host interface, which it did not have to before',
  'interactive share send': 'the operation now runs only when a person acts in the host interface, which it did not have to before',
  'operation records.read count': 'the upgrade limits a request on records.read with operations to what the scope covered in 0.1, so the request does not gain it',
  'operation records.read aggregate': 'the upgrade limits a request on records.read with operations to what the scope covered in 0.1, so the request does not gain it',
};

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v: unknown, key: string): unknown => (isObj(v) && Object.hasOwn(v, key) ? v[key] : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

let core01: Obj | undefined;

/** The 0.1 core catalog, as it was published with OAD 0.1. */
export function coreCatalog01(): Obj {
  core01 ??= JSON.parse(readFileSync(fileURLToPath(new URL('../data/core-catalog-0.1.json', import.meta.url)), 'utf8')) as Obj;
  return core01;
}

const SENSITIVITY = ['low', 'medium', 'high'];
const charges = (model: unknown): boolean => model === 'paid' || model === 'metered';

function effectWords(effect: unknown): string {
  if (effect === 'read') return 'which only reads';
  if (effect === 'write') return 'which changes data the service holds';
  if (effect === 'external') return 'which acts outside the app';
  return 'whose effect its contract does not state';
}

function list(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`;
}

/** What one request on a core contract covers more under `after` than under `before`. */
function compareRequest(pointer: string, grant: Obj, before: Obj, after: Obj, out: Wider[]): void {
  const add = (code: string, subject: string | undefined, message: string): void => {
    out.push({ code, pointer, ...(subject !== undefined ? { subject } : {}), message });
  };
  const bi = own(before, 'interface');
  const ai = own(after, 'interface');
  const scopes = strs(grant['scopes']);
  const only = Array.isArray(grant['operations']) ? strs(grant['operations']) : undefined;
  const consent = (iface: unknown, s: string): unknown => own(own(own(iface, 'scopes'), s), 'consent');
  if (scopes.length > 0 && scopes.every((s) => consent(ai, s) === 'use') && !scopes.every((s) => consent(bi, s) === 'use')) {
    add('givenByUse', undefined, `nobody is asked for this request any more: in 0.2 ${scopes.length === 1 ? `its scope ${scopes[0]} is` : `its scopes ${list(scopes)} are`} given by use, so the person's own act each time is taken as the answer`);
  }
  for (const s of scopes) {
    const bs = own(own(bi, 'scopes'), s);
    const as = own(own(ai, 'scopes'), s);
    if (!isObj(bs) || !isObj(as)) continue;
    if (bs['description'] !== as['description'] && CORE_CHANGES_NOT_WIDER[`description ${s}`] === undefined) {
      add('description', s, CORE_SCOPES_WIDER[s] ?? `the scope ${s} is now described as ${JSON.stringify(as['description'])}, where in 0.1 it was ${JSON.stringify(bs['description'])}, so it may cover more`);
    }
    if (bs['sensitivity'] !== as['sensitivity']) {
      const was = typeof bs['sensitivity'] === 'string' && SENSITIVITY.includes(bs['sensitivity']) ? bs['sensitivity'] : 'not stated';
      const now = typeof as['sensitivity'] === 'string' && SENSITIVITY.includes(as['sensitivity']) ? as['sensitivity'] : 'not stated';
      add('sensitivity', s, `what the scope ${s} covers is now rated ${now} sensitivity, where it was ${was}`);
    }
    for (const [kind, key] of [['operation', 'operations'], ['event', 'events']] as const) {
      const now = own(ai, key);
      if (!isObj(now)) continue;
      for (const [name, item] of Object.entries(now)) {
        if (own(item, 'scope') !== s || (only !== undefined && !only.includes(name))) continue;
        const old = own(own(bi, key), name);
        const ref = `${s} ${name}`;
        if (own(old, 'scope') !== s) {
          if (CORE_CHANGES_NOT_WIDER[`${kind} ${ref}`] !== undefined) continue;
          add(kind, name, kind === 'operation' ? `the scope ${s} now also covers the operation ${name}, ${effectWords(own(item, 'effect'))}` : `the scope ${s} now also lets the app be told about the event ${name}`);
        } else if (kind === 'operation' && own(old, 'effect') !== own(item, 'effect')) {
          add('operation', name, `the operation ${name} under the scope ${s} is now one ${effectWords(own(item, 'effect'))}, where it was one ${effectWords(own(old, 'effect'))}`);
        } else if (kind === 'operation' && own(old, 'interactive') === true && own(item, 'interactive') !== true) {
          add('interactive', name, `the operation ${name} under the scope ${s} no longer waits for the person to act in the host interface each time`);
        }
      }
    }
  }
  const bt = strs(own(bi, 'traits'));
  const at = strs(own(ai, 'traits'));
  if (bt.includes('personal') && !at.includes('personal')) add('personal', 'personal', 'it is now answered by the app owner for everyone who uses this copy of the app, where each person answered for themselves');
  for (const t of at) {
    if (bt.includes(t) || t === 'personal') continue;
    add('trait', t, `its service now has the ${t} trait${t === 'background' ? ', so holding it lets the app run while nobody has it open' : t === 'egress' ? ', so holding it can let the app load content from the web' : ''}`);
  }
  const bp = own(own(own(before, 'distribution'), 'pricing'), 'model');
  const ap = own(own(own(after, 'distribution'), 'pricing'), 'model');
  if ((charges(ap) && !charges(bp)) || (ap === 'metered' && bp !== 'metered')) add('pricing', String(ap), `its service is now marked ${String(ap)}: using it may cost money`);
}

/**
 * Every way in which the requests of the upgraded definition cover more
 * under the 0.2 core catalog than under the 0.1 one. `moved` names the
 * aliases under which the definition used the core catalog in 0.1 and still
 * uses it at a range 0.2.0 satisfies; `linked` is the upgraded definition
 * linked against the registry, which resolves those aliases to the 0.2
 * catalog. A moved alias whose catalog was not found is reported, since what
 * the move changes cannot then be worked out.
 */
export function widerThanBefore(doc: Obj, moved: ReadonlySet<string>, linked: Linked | undefined): Wider[] {
  const out: Wider[] = [];
  const old = own(coreCatalog01(), 'contracts');
  const capabilities = own(doc, 'capabilities');
  const grants = own(doc, 'grants');
  if (!isObj(grants)) return out;
  const missing = new Set<string>();
  for (const [name, grant] of Object.entries(grants)) {
    if (!isObj(grant) || typeof grant['capability'] !== 'string') continue;
    const contract = own(own(capabilities, grant['capability']), 'contract');
    if (typeof contract !== 'string') continue;
    const colon = contract.indexOf(':');
    const alias = colon > 0 ? contract.slice(0, colon) : '';
    if (!moved.has(alias)) continue;
    const contractName = contract.slice(colon + 1);
    const catalog = linked?.catalogs[alias];
    if (own(catalog, 'id') !== CORE_CATALOG_ID) {
      if (!missing.has(alias)) {
        missing.add(alias);
        out.push({ code: 'catalogMissing', pointer: `/uses/catalogs/${escapePointerToken(alias)}/version`, message: `the core catalog at ${String(own(own(own(own(doc, 'uses'), 'catalogs'), alias), 'version'))} was not found, so what moving to it changes for the requests on it cannot be worked out` });
      }
      continue;
    }
    const before = own(old, contractName);
    const after = own(own(catalog, 'contracts'), contractName);
    // A request whose contract the 0.1 catalog lacks did not resolve in 0.1; one the 0.2 catalog lacks fails the 0.2 checks.
    if (!isObj(before) || !isObj(after)) continue;
    compareRequest(`/grants/${escapePointerToken(name)}`, grant, before, after, out);
  }
  return out;
}
