/**
 * Linking resolves what a definition uses: catalogs by alias, the catalogs
 * those catalogs use (transitively), included definitions (recursively,
 * through parts) and the design system. A reference of `uses.definitions` or
 * `uses.design` is looked up first among the carried copies of the file the
 * referring document came in (`carried.ts`), then in the registry. It
 * verifies pinned digests, rejects include cycles and enforces the depth
 * limit. Lookups over the result find
 * contracts, operations, events, scopes and catalog types by the names a
 * definition uses.
 */
import { Diagnostics } from './diagnostics.ts';
import type { Diagnostic } from './diagnostics.ts';
import type {
  CapabilityContract,
  CapabilityEvent,
  CapabilityUse,
  Catalog,
  Contract,
  ControlContract,
  Definition,
  Design,
  Operation,
  ScopeDeclaration,
  TypeSchema,
} from './model.ts';
import { joinPointer } from './pointer.ts';
import type { Registry } from './registry.ts';
import { satisfies } from './semver.ts';
import { definitionDigestSync } from './assets.ts';
import { ScopeCache, carriedCopies, findDefinition, findDesign } from './carried.ts';
import type { CarriedCopies } from './carried.ts';
import { catalogTypeContext } from './types.ts';
import type { CatalogLink, TypeContext } from './types.ts';
import { asObject, asString, dict, entriesOf, isObject, own } from './util.ts';

/** A capability declared by a definition, with its contract when it resolved. */
export interface Capability {
  alias: string;
  use: CapabilityUse;
  contract?: CapabilityContract;
  catalog?: Catalog;
  contractName?: string;
}

export interface Linked {
  definition: Definition;
  /** Resolved catalogs by alias. Aliases that did not resolve are absent. */
  catalogs: Record<string, Catalog>;
  /**
   * For every catalog reached, directly or through other catalogs, what its
   * own `uses.catalogs` resolved to. Shared by a definition and its parts.
   */
  catalogLinks: Map<Catalog, CatalogLink>;
  /** Linked included definitions by part name. Parts that did not resolve are absent. */
  parts: Record<string, Linked>;
  design?: Design;
  /**
   * True when this definition is a carried copy: it was found in the
   * `included` of the file it came in, not where the host looks otherwise.
   * Absent for the definition that was linked and for one the registry gave.
   */
  carried?: true;
  /** True when `design` is a carried copy of the file. */
  designCarried?: true;
}

/** Parts may nest this many levels below the root definition. */
export const MAX_PART_DEPTH = 8;

/** A problem found below an included definition, reported against the alias of the root that leads to it. */
interface LinkProblem {
  code: 'part.cycle' | 'part.tooDeep';
  message: string;
}

interface LinkState {
  registry: Registry;
  /** A number for each set of carried copies met, so that what is linked once is keyed by where it came from. */
  scopeIds: Map<CarriedCopies, number>;
  /** The positions in the root's own `included` that a reference resolved to. */
  used: Set<number>;
  rootScope: CarriedCopies;
  scopes: ScopeCache;
  /**
   * Completed links by id, version and the level they are included at, so a
   * shared include links at most once per level and what is too deep does not
   * depend on the order in which includes are met.
   */
  done: Map<string, { linked: Linked; problems: LinkProblem[] }>;
  catalogLinks: Map<Catalog, CatalogLink>;
}

/**
 * Resolves the `uses.catalogs` of `start` and of every catalog reached from
 * it, recording each in `links`. A catalog already in `links` is not
 * resolved again, so cycles end. `self`, when given, is the document being
 * checked: an alias whose id is the document's own id and whose range its
 * version satisfies resolves to it.
 */
export function resolveCatalogUses(start: Catalog, registry: Registry, links: Map<Catalog, CatalogLink>, self?: Catalog): void {
  const queue: Catalog[] = [start];
  for (let i = 0; i < queue.length; i++) {
    const catalog = queue[i]!;
    if (links.has(catalog)) continue;
    const resolved = dict<Catalog>();
    const missing: string[] = [];
    for (const [alias, ref] of entriesOf(own(own(catalog, 'uses'), 'catalogs'))) {
      const found = lookupCatalog(registry, own(ref, 'id'), own(ref, 'version'), self);
      if (found === undefined) missing.push(alias);
      else {
        resolved[alias] = found;
        if (!links.has(found)) queue.push(found);
      }
    }
    links.set(catalog, { catalogs: resolved, missing });
  }
}

function lookupCatalog(registry: Registry, id: unknown, range: unknown, self?: Catalog): Catalog | undefined {
  if (typeof id !== 'string' || typeof range !== 'string') return undefined;
  if (self !== undefined && own(self, 'id') === id) {
    const version = asString(own(self, 'version'));
    if (version !== undefined && satisfies(version, range)) return self;
  }
  return safeLookup(() => registry.catalog(id, range));
}

/** The type context of a catalog reached by a linked definition, with the catalogs it uses. */
export function catalogContext(linked: Pick<Linked, 'catalogLinks'>, catalog: Catalog): TypeContext {
  return catalogTypeContext(catalog, linked.catalogLinks.get(catalog), (c) => linked.catalogLinks.get(c));
}

export interface CatalogContractMatch {
  catalog: Catalog;
  name: string;
  contract: Contract;
}

/**
 * The contract a catalog names: `name` for a contract of the same catalog,
 * or `alias:name` for a contract of a catalog it uses. `unresolved` is true
 * when the alias is declared but its catalog did not resolve, so the
 * reference cannot be checked; `undefined` means it names nothing.
 */
export function catalogContract(links: Map<Catalog, CatalogLink>, catalog: Catalog, ref: string): CatalogContractMatch | 'unresolved' | undefined {
  if (typeof ref !== 'string') return undefined;
  const colon = ref.indexOf(':');
  if (colon < 0) {
    const found = own(own(catalog, 'contracts'), ref);
    return isObject(found) ? { catalog, name: ref, contract: found as unknown as Contract } : undefined;
  }
  const alias = ref.slice(0, colon);
  const name = ref.slice(colon + 1);
  const link = links.get(catalog);
  const target = link !== undefined ? own(link.catalogs, alias) as Catalog | undefined : undefined;
  if (target === undefined) {
    const declared = Object.hasOwn(asObject(own(own(catalog, 'uses'), 'catalogs')), alias);
    if (!declared) return undefined;
    return 'unresolved';
  }
  const found = own(own(target, 'contracts'), name);
  return isObject(found) ? { catalog: target, name, contract: found as unknown as Contract } : undefined;
}

function safeLookup<T>(fn: () => T | undefined): T | undefined {
  try {
    const value = fn();
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The digest of an included definition, as pins of parts and of `derivedFrom` take it: without the `data` of its assets. */
function digestOf(value: unknown): string | undefined {
  try {
    return definitionDigestSync(value);
  } catch {
    return undefined;
  }
}

/**
 * Links one definition. `stack` holds the ids of the definitions above it,
 * the root first. Diagnostics are reported only for the root (`diags`);
 * problems found below are collected in `problems`, and the root reports
 * them against the alias that leads to them.
 */
function linkOne(definition: Definition, scope: CarriedCopies, state: LinkState, stack: string[], problems: LinkProblem[], diags: Diagnostics | undefined): Linked {
  const uses = own(definition, 'uses');
  const catalogs = dict<Catalog>();
  for (const [alias, ref] of entriesOf(own(uses, 'catalogs'))) {
    const id = asString(own(ref, 'id'));
    const range = asString(own(ref, 'version'));
    const catalog = id !== undefined && range !== undefined ? safeLookup(() => state.registry.catalog(id, range)) : undefined;
    if (catalog !== undefined) catalogs[alias] = catalog;
    else diags?.add('uses.catalogNotFound', joinPointer('/uses/catalogs', alias), `catalog ${id ?? '?'} ${range ?? '?'} was not found`);
  }

  let design: Design | undefined;
  let designCarried = false;
  const designRef = own(uses, 'design');
  if (isObject(designRef)) {
    const id = asString(designRef['id']);
    const range = asString(designRef['version']);
    const found = findDesign(scope, state.registry, id, range);
    design = found?.document;
    if (found?.carried !== undefined) {
      designCarried = true;
      if (scope === state.rootScope) state.used.add(found.carried.index);
    }
    if (design === undefined) diags?.add('uses.designNotFound', '/uses/design', `design system ${id ?? '?'} ${range ?? '?'} was not found; the host default applies`);
  }

  const byAlias = dict<Linked>();
  for (const [alias, ref] of entriesOf(own(uses, 'definitions'))) {
    const pointer = joinPointer('/uses/definitions', alias);
    const problemsBelow: LinkProblem[] = [];
    const id = asString(own(ref, 'id'));
    const range = asString(own(ref, 'version'));
    const found = findDefinition(scope, state.registry, id, range, state.scopes);
    const included = found?.document;
    if (found?.carried !== undefined && scope === state.rootScope) state.used.add(found.carried.index);
    if (found === undefined || included === undefined) {
      diags?.add('uses.definitionNotFound', pointer, `definition ${id ?? '?'} ${range ?? '?'} was not found`);
      continue;
    }
    const pinned = asString(own(ref, 'digest'));
    if (pinned !== undefined) {
      const actual = digestOf(included);
      if (actual !== pinned) {
        diags?.add('uses.digestMismatch', joinPointer(pointer, 'digest'), `definition ${id} ${String(own(included, 'version'))} has digest ${actual ?? '(not computable)'}, not the pinned ${pinned}`);
        continue;
      }
    }
    const includedId = asString(own(included, 'id')) ?? id!;
    const chain = [...stack, includedId];
    const report = (problem: LinkProblem): void => {
      if (diags !== undefined) diags.add(problem.code, pointer, problem.message);
      else problems.push(problem);
    };
    if (stack.includes(includedId)) {
      report({ code: 'part.cycle', message: `parts include each other in a cycle: ${chain.join(' -> ')}` });
      continue;
    }
    // The root is level 0; this include is at level stack.length.
    if (stack.length > MAX_PART_DEPTH) {
      report({ code: 'part.tooDeep', message: `parts nest more than ${MAX_PART_DEPTH} levels deep: ${chain.join(' -> ')}` });
      continue;
    }
    const key = `${scopeId(state, found.scope)}:${found.carried !== undefined ? 'carried' : 'found'}:${includedId}@${String(own(included, 'version'))}#${stack.length}`;
    let done = state.done.get(key);
    if (done === undefined) {
      const linked = linkOne(included, found.scope, state, chain, problemsBelow, undefined);
      if (found.carried !== undefined) linked.carried = true;
      done = { linked, problems: problemsBelow };
      state.done.set(key, done);
    }
    for (const problem of done.problems) report(problem);
    byAlias[alias] = done.linked;
  }

  const parts = dict<Linked>();
  for (const [name, part] of entriesOf(own(definition, 'parts'))) {
    const alias = asString(own(part, 'definition'));
    if (alias !== undefined && Object.hasOwn(byAlias, alias)) parts[name] = byAlias[alias]!;
  }

  for (const catalog of Object.values(catalogs)) resolveCatalogUses(catalog, state.registry, state.catalogLinks);
  const linked: Linked = { definition, catalogs, catalogLinks: state.catalogLinks, parts };
  if (design !== undefined) linked.design = design;
  if (designCarried) linked.designCarried = true;
  return linked;
}

function scopeId(state: LinkState, scope: CarriedCopies): number {
  let id = state.scopeIds.get(scope);
  if (id === undefined) {
    id = state.scopeIds.size;
    state.scopeIds.set(scope, id);
  }
  return id;
}

/**
 * `link`, with the carried copies the definition's references are looked up
 * in given: for a carried copy, those of the file that carries it. `scope`
 * in the result is the set its own references were looked up in. `used`
 * holds the positions of the `included` of a definition linked with its own
 * copies that some reference resolved to.
 */
export function linkWithin(definition: Definition, registry: Registry, scope?: CarriedCopies): { linked?: Linked; diagnostics: Diagnostic[]; used: Set<number>; scope: CarriedCopies } {
  const diags = new Diagnostics();
  const used = new Set<number>();
  const ownScope = scope ?? carriedCopies(definition);
  if (!isObject(definition)) {
    diags.add('document.invalid', '', 'a definition must be a JSON object');
    return { diagnostics: diags.list, used, scope: ownScope };
  }
  const state: LinkState = { registry, scopeIds: new Map(), used, rootScope: scope === undefined ? ownScope : carriedCopies(undefined), scopes: new ScopeCache(), done: new Map(), catalogLinks: new Map() };
  const id = asString(definition['id']) ?? '';
  const linked = linkOne(definition, ownScope, state, [id], [], diags);
  return { linked, diagnostics: diags.list, used, scope: ownScope };
}


/**
 * Resolves the catalogs, included definitions and design system a definition
 * uses, looking a definition or a design system up first among the
 * definition's own carried copies (`included`). Never throws: unresolved references are reported as diagnostics and
 * left out of the result. `linked` is absent only when `definition` is not an
 * object.
 */
export function link(definition: Definition, registry: Registry): { linked?: Linked; diagnostics: Diagnostic[] } {
  const { linked, diagnostics } = linkWithin(definition, registry);
  return linked === undefined ? { diagnostics } : { linked, diagnostics };
}

/**
 * How a definition's `meta.derivedFrom` stands against a registry: `none`
 * when it has no `derivedFrom` or no `digest` in it, `verified` when the
 * registry holds the named definition and its digest matches, `mismatch`
 * when it holds it and the digest differs, and `unverified` when it does not
 * hold it. A host fails the load on `mismatch` and reports an unverified
 * origin on `unverified` (core.md, "Resolution and graceful degradation").
 */
export type DerivedFromStatus = 'none' | 'verified' | 'mismatch' | 'unverified';

export function verifyDerivedFrom(definition: Definition, registry: Registry): { status: DerivedFromStatus; actual?: string } {
  const from = own(own(definition, 'meta'), 'derivedFrom');
  const pinned = asString(own(from, 'digest'));
  const id = asString(own(from, 'id'));
  const version = asString(own(from, 'version'));
  if (pinned === undefined || id === undefined || version === undefined) return { status: 'none' };
  // An exact version is a range that only that version satisfies.
  const found = safeLookup(() => registry.definition(id, version));
  if (found === undefined || own(found, 'version') !== version) return { status: 'unverified' };
  const actual = digestOf(found);
  if (actual === undefined) return { status: 'unverified' };
  return actual === pinned ? { status: 'verified', actual } : { status: 'mismatch', actual };
}

// Lookups

export interface ContractMatch<C extends Contract = Contract> {
  contract: C;
  catalog: Catalog;
  alias: string;
  name: string;
}

/** Splits `alias:name`. */
export function splitContractRef(ref: string): { alias: string; name: string } | undefined {
  if (typeof ref !== 'string') return undefined;
  const m = /^([a-z][a-zA-Z0-9]*):([a-z][a-zA-Z0-9]*)$/.exec(ref);
  return m === null ? undefined : { alias: m[1]!, name: m[2]! };
}

/** The contract named `alias:name`, of either kind. */
export function contract(linked: Linked, ref: string): ContractMatch | undefined {
  const parts = splitContractRef(ref);
  if (parts === undefined) return undefined;
  const catalog = own(linked.catalogs, parts.alias) as Catalog | undefined;
  if (catalog === undefined) return undefined;
  const found = own(own(catalog, 'contracts'), parts.name);
  if (!isObject(found)) return undefined;
  return { contract: found as unknown as Contract, catalog, alias: parts.alias, name: parts.name };
}

/** The control contract named `alias:name`. */
export function controlContract(linked: Linked, ref: string): ContractMatch<ControlContract> | undefined {
  const match = contract(linked, ref);
  return match !== undefined && match.contract.kind === 'control' ? (match as ContractMatch<ControlContract>) : undefined;
}

/** The capability contract bound to a capability alias of the definition. */
export function capabilityContract(linked: Linked, capability: string): ContractMatch<CapabilityContract> | undefined {
  const ref = asString(own(own(own(linked.definition, 'capabilities'), capability), 'contract'));
  if (ref === undefined) return undefined;
  const match = contract(linked, ref);
  return match !== undefined && match.contract.kind === 'capability' ? (match as ContractMatch<CapabilityContract>) : undefined;
}

/** Splits `alias.member`. */
export function splitMemberRef(ref: string): { alias: string; member: string } | undefined {
  if (typeof ref !== 'string') return undefined;
  const m = /^([a-z][a-zA-Z0-9]*)\.([a-z][a-zA-Z0-9]*)$/.exec(ref);
  return m === null ? undefined : { alias: m[1]!, member: m[2]! };
}

export interface OperationMatch extends ContractMatch<CapabilityContract> {
  capability: string;
  operationName: string;
  operation: Operation;
}

/** The operation named `capabilityAlias.operation`. */
export function operation(linked: Linked, ref: string): OperationMatch | undefined {
  const parts = splitMemberRef(ref);
  if (parts === undefined) return undefined;
  const match = capabilityContract(linked, parts.alias);
  if (match === undefined) return undefined;
  const op = own(own(match.contract.interface, 'operations'), parts.member);
  if (!isObject(op)) return undefined;
  return { ...match, capability: parts.alias, operationName: parts.member, operation: op as unknown as Operation };
}

export interface CapabilityEventMatch extends ContractMatch<CapabilityContract> {
  capability: string;
  eventName: string;
  event: CapabilityEvent;
}

/** The capability event named `capabilityAlias.event`. */
export function capabilityEvent(linked: Linked, ref: string): CapabilityEventMatch | undefined {
  const parts = splitMemberRef(ref);
  if (parts === undefined) return undefined;
  const match = capabilityContract(linked, parts.alias);
  if (match === undefined) return undefined;
  const ev = own(own(match.contract.interface, 'events'), parts.member);
  if (!isObject(ev)) return undefined;
  return { ...match, capability: parts.alias, eventName: parts.member, event: ev as unknown as CapabilityEvent };
}

/** A scope declared by the contract of a capability alias. */
export function scopeDeclaration(linked: Linked, capability: string, scope: string): ScopeDeclaration | undefined {
  const match = capabilityContract(linked, capability);
  const found = own(own(match?.contract.interface, 'scopes'), scope);
  return isObject(found) ? (found as unknown as ScopeDeclaration) : undefined;
}

/**
 * Whether a grant request is given by use: true exactly when it names at
 * least one scope and every scope it names is declared by `contract` with
 * `consent: "use"`. A scope the contract does not declare, or declares as
 * asked, makes it false; so does a request with no scopes. A contract with
 * the `background` or `egress` trait can have no scope given by use, since
 * what those traits permit follows from holding a grant; its requests are
 * always asked, even when a catalog that fails its checks marks a scope
 * otherwise. `operations` only narrows what the grant covers, so it does not
 * change the answer.
 *
 * A host issues the grant for a request given by use without asking anyone,
 * and records that nobody was asked (core.md section 6, "When a request is
 * asked"). A host that does not trust the catalog the contract came from
 * should treat its scopes as asked and not call this.
 */
export function givenByUse(contract: CapabilityContract, request: { scopes: readonly string[]; operations?: readonly string[] }): boolean {
  const scopes = own(request, 'scopes');
  if (!Array.isArray(scopes) || scopes.length === 0) return false;
  const iface = own(contract, 'interface');
  const traits = own(iface, 'traits');
  if (Array.isArray(traits) && (traits.includes('background') || traits.includes('egress'))) return false;
  const declared = own(iface, 'scopes');
  return scopes.every((scope) => typeof scope === 'string' && own(own(declared, scope), 'consent') === 'use');
}

export interface CatalogTypeMatch {
  schema: TypeSchema;
  catalog: Catalog;
  alias: string;
  name: string;
}

/** The catalog type named `alias:TypeName`. */
export function catalogType(linked: Linked, ref: string): CatalogTypeMatch | undefined {
  if (typeof ref !== 'string') return undefined;
  const m = /^([a-z][a-zA-Z0-9]*):([A-Z][a-zA-Z0-9]*)$/.exec(ref);
  if (m === null) return undefined;
  const catalog = own(linked.catalogs, m[1]!) as Catalog | undefined;
  const schema = own(own(catalog, 'types'), m[2]!);
  if (catalog === undefined || !isObject(schema)) return undefined;
  return { schema: schema as TypeSchema, catalog, alias: m[1]!, name: m[2]! };
}

/** The declared capabilities of the definition with their resolved contracts. */
export function capabilities(linked: Linked): Capability[] {
  const out: Capability[] = [];
  for (const [alias, use] of entriesOf(own(linked.definition, 'capabilities'))) {
    const match = capabilityContract(linked, alias);
    const item: Capability = { alias, use: use as Capability['use'] };
    if (match !== undefined) {
      item.contract = match.contract;
      item.catalog = match.catalog;
      item.contractName = match.name;
    }
    out.push(item);
  }
  return out;
}
