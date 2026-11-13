/**
 * Linking resolves what a definition uses: catalogs by alias, included
 * definitions (recursively, through parts) and the design system. It
 * verifies pinned digests, rejects include cycles and enforces the depth
 * limit. Lookups over the result find contracts, operations, events, scopes
 * and catalog types by the names a definition uses.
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
import { digestSync } from './sha256.ts';
import { asString, dict, entriesOf, isObject, own } from './util.ts';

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
  /** Linked included definitions by part name. Parts that did not resolve are absent. */
  parts: Record<string, Linked>;
  design?: Design;
}

/** Parts may nest this many levels below the root definition. */
export const MAX_PART_DEPTH = 8;

interface LinkState {
  registry: Registry;
  /** Completed links by id and version, so shared includes link once. */
  done: Map<string, Linked>;
}

function safeLookup<T>(fn: () => T | undefined): T | undefined {
  try {
    const value = fn();
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function digestOf(value: unknown): string | undefined {
  try {
    return digestSync(value);
  } catch {
    return undefined;
  }
}

/**
 * Links one definition. `stack` holds the ids of the definitions above it.
 * Diagnostics are reported only for the root (`top` is the root alias
 * pointer the chain started from when below the root).
 */
function linkOne(definition: Definition, state: LinkState, stack: string[], top: string | undefined, diags: Diagnostics | undefined): Linked {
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
  const designRef = own(uses, 'design');
  if (isObject(designRef)) {
    const id = asString(designRef['id']);
    const range = asString(designRef['version']);
    design = id !== undefined && range !== undefined ? safeLookup(() => state.registry.design(id, range)) : undefined;
    if (design === undefined) diags?.add('uses.designNotFound', '/uses/design', `design system ${id ?? '?'} ${range ?? '?'} was not found; the host default applies`);
  }

  const byAlias = dict<Linked>();
  for (const [alias, ref] of entriesOf(own(uses, 'definitions'))) {
    const pointer = joinPointer('/uses/definitions', alias);
    const report = top ?? pointer;
    const id = asString(own(ref, 'id'));
    const range = asString(own(ref, 'version'));
    const included = id !== undefined && range !== undefined ? safeLookup(() => state.registry.definition(id, range)) : undefined;
    if (included === undefined) {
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
    if (stack.includes(includedId)) {
      rootDiags(state)?.add('part.cycle', report, `parts include each other in a cycle: ${chain.join(' -> ')}`);
      continue;
    }
    if (stack.length > MAX_PART_DEPTH) {
      rootDiags(state)?.add('part.tooDeep', report, `parts nest more than ${MAX_PART_DEPTH} levels deep: ${chain.join(' -> ')}`);
      continue;
    }
    const key = `${includedId}@${String(own(included, 'version'))}`;
    let linked = state.done.get(key);
    if (linked === undefined) {
      linked = linkOne(included, state, chain, report, undefined);
      state.done.set(key, linked);
    }
    byAlias[alias] = linked;
  }

  const parts = dict<Linked>();
  for (const [name, part] of entriesOf(own(definition, 'parts'))) {
    const alias = asString(own(part, 'definition'));
    if (alias !== undefined && Object.hasOwn(byAlias, alias)) parts[name] = byAlias[alias]!;
  }

  const linked: Linked = { definition, catalogs, parts };
  if (design !== undefined) linked.design = design;
  return linked;
}

const rootDiagnostics = new WeakMap<LinkState, Diagnostics>();

function rootDiags(state: LinkState): Diagnostics | undefined {
  return rootDiagnostics.get(state);
}

/**
 * Resolves the catalogs, included definitions and design system a definition
 * uses. Never throws: unresolved references are reported as diagnostics and
 * left out of the result. `linked` is absent only when `definition` is not an
 * object.
 */
export function link(definition: Definition, registry: Registry): { linked?: Linked; diagnostics: Diagnostic[] } {
  const diags = new Diagnostics();
  if (!isObject(definition)) {
    diags.add('document.invalid', '', 'a definition must be a JSON object');
    return { diagnostics: diags.list };
  }
  const state: LinkState = { registry, done: new Map() };
  rootDiagnostics.set(state, diags);
  const id = asString(own(definition, 'id')) ?? '';
  const linked = linkOne(definition, state, [id], undefined, diags);
  return { linked, diagnostics: diags.list };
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
