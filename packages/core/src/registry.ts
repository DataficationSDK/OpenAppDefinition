/**
 * Registries locate catalogs, definitions and design systems by id and
 * semver range. How a host fills one (a registry service, a folder, a
 * bundle) is up to the host; `MemoryRegistry` holds documents in memory.
 */
import type { Catalog, Definition, Design } from './model.ts';
import { maxSatisfying, parseVersion } from './semver.ts';
import { isObject } from './util.ts';

export interface Registry {
  /** The highest version of the catalog `id` that satisfies `range`. */
  catalog(id: string, range: string): Catalog | undefined;
  /** The highest version of the definition `id` that satisfies `range`. */
  definition(id: string, range: string): Definition | undefined;
  /** The highest version of the design system `id` that satisfies `range`. */
  design(id: string, range: string): Design | undefined;
}

export type RegistryDocumentKind = 'catalog' | 'definition' | 'design';

/** The kind of an OAD document from its marker key, or undefined. */
export function documentKind(doc: unknown): RegistryDocumentKind | undefined {
  if (!isObject(doc)) return undefined;
  if (Object.hasOwn(doc, 'oadCatalog')) return 'catalog';
  if (Object.hasOwn(doc, 'oadDesign')) return 'design';
  if (Object.hasOwn(doc, 'oad')) return 'definition';
  return undefined;
}

export class MemoryRegistry implements Registry {
  private readonly docs: Record<RegistryDocumentKind, Map<string, Map<string, unknown>>> = {
    catalog: new Map(),
    definition: new Map(),
    design: new Map(),
  };

  /**
   * Adds a catalog, definition or design system, keyed by its `id` and
   * `version`. A later document with the same id and version replaces the
   * earlier one. Throws a TypeError when the value is not a recognizable OAD
   * document with a string `id` and a semantic `version`.
   */
  add(doc: Catalog | Definition | Design): this {
    const kind = documentKind(doc);
    const id = isObject(doc) ? doc['id'] : undefined;
    const version = isObject(doc) ? doc['version'] : undefined;
    if (kind === undefined || typeof id !== 'string' || typeof version !== 'string' || parseVersion(version) === undefined) {
      throw new TypeError('MemoryRegistry.add expects a catalog, definition or design system with an id and a semantic version');
    }
    let versions = this.docs[kind].get(id);
    if (versions === undefined) {
      versions = new Map();
      this.docs[kind].set(id, versions);
    }
    versions.set(version, doc);
    return this;
  }

  /** Like `add`, but returns false instead of throwing for unrecognized documents. */
  tryAdd(doc: unknown): boolean {
    try {
      this.add(doc as Catalog);
      return true;
    } catch {
      return false;
    }
  }

  private find(kind: RegistryDocumentKind, id: string, range: string): unknown {
    if (typeof id !== 'string' || typeof range !== 'string') return undefined;
    const versions = this.docs[kind].get(id);
    if (versions === undefined) return undefined;
    const best = maxSatisfying([...versions.keys()], range);
    return best === undefined ? undefined : versions.get(best);
  }

  catalog(id: string, range: string): Catalog | undefined {
    return this.find('catalog', id, range) as Catalog | undefined;
  }

  definition(id: string, range: string): Definition | undefined {
    return this.find('definition', id, range) as Definition | undefined;
  }

  design(id: string, range: string): Design | undefined {
    return this.find('design', id, range) as Design | undefined;
  }

  /** Every version held for an id, in insertion order. */
  versions(kind: RegistryDocumentKind, id: string): string[] {
    return [...(this.docs[kind].get(id)?.keys() ?? [])];
  }

  /** Every document held, of one kind or of all kinds. */
  documents(kind?: RegistryDocumentKind): unknown[] {
    const kinds: RegistryDocumentKind[] = kind === undefined ? ['catalog', 'definition', 'design'] : [kind];
    const out: unknown[] = [];
    for (const k of kinds) for (const versions of this.docs[k].values()) out.push(...versions.values());
    return out;
  }
}
