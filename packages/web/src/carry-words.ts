/**
 * The facts and the words a page says about a saved file that carries copies
 * of what it includes: the catalogs it needs at hand, and why the copies
 * could not be written, in a person's words. The host's App info and the
 * playground's Save both use them, each naming its own place.
 */
import { DEFAULT_MAX_INCLUDED, isFormatId } from '@openappdefinition/core';
import type { CarryProblem, Registry } from '@openappdefinition/core';

type Entry = Record<string, unknown>;

function isRecord(value: unknown): value is Entry {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The `id`s of the catalogs a file's app and the copies it carries use
 * (`uses.catalogs`), other than the format's own, once each in order: the
 * app's first, then each copy's in the order the file holds them. A file
 * never carries a catalog, so each one must be at hand where it opens.
 */
export function catalogsUsed(file: unknown): string[] {
  const out: string[] = [];
  if (!isRecord(file)) return out;
  const copies = Array.isArray(file['included']) ? (file['included'] as unknown[]) : [];
  for (const doc of [file, ...copies]) {
    const uses = isRecord(doc) ? doc['uses'] : undefined;
    const catalogs = isRecord(uses) ? uses['catalogs'] : undefined;
    if (!isRecord(catalogs)) continue;
    for (const ref of Object.values(catalogs)) {
      const id = isRecord(ref) ? ref['id'] : undefined;
      if (typeof id === 'string' && !isFormatId(id) && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** Where the copies were looked for, as the words of a page name it. */
export interface CarryPlace {
  /** What holds the apps a reference is looked up in, as the subject of a sentence: `the playground`, `this computer`. */
  holder: string;
  /**
   * The most definitions one app may include, when it is a setting of this
   * place that its owner can raise (`maxIncluded`, `--max-included`): a
   * reason that is that limit then names it. Without it, a limit is said as
   * the one every host accepts.
   */
  maxIncluded?: number;
}

/** The value at a JSON Pointer of a document, or undefined. */
function at(doc: unknown, pointer: string): unknown {
  let here: unknown = doc;
  for (const token of pointer.split('/').slice(1)) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isRecord(here) || !Object.hasOwn(here, key)) return undefined;
    here = here[key];
  }
  return here;
}

/** The `id` and range of the reference a problem of `withIncluded` names, read where it is written: in the definition, a copy it carries, or a definition of the registry. */
function referenceOf(problem: CarryProblem, root: unknown, registry: Registry): { id: string; range: string } | undefined {
  const by = problem.reference;
  if (by === undefined || !isRecord(root)) return undefined;
  const same = (doc: unknown): boolean => isRecord(doc) && doc['id'] === by.id && doc['version'] === by.version && Object.hasOwn(doc, 'oad');
  const copies = Array.isArray(root['included']) ? (root['included'] as unknown[]) : [];
  let holder: unknown = same(root) ? root : copies.find(same);
  if (holder === undefined) {
    try {
      holder = registry.definition(by.id, by.version);
    } catch {
      holder = undefined;
    }
  }
  const ref = at(holder, by.pointer);
  if (!isRecord(ref) || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string') return undefined;
  return { id: ref['id'], range: ref['version'] };
}

/**
 * Why the copies could not be written, in a person's words: the first
 * problem core's `withIncluded` gave, said for what it is, with `place`
 * naming what holds the apps. Never a bare code, never core's own message.
 * Where the limit is the most definitions one app may include, and `place`
 * has that as a setting, the words end with the setting and how to raise
 * it, as the host's refusals do.
 */
export function carryReason(problems: readonly CarryProblem[], root: unknown, registry: Registry, place: CarryPlace): string {
  const p = problems[0];
  const shown = (s: string): string => (s.length > 80 ? `${s.slice(0, 79)}…` : s);
  const setting = place.maxIncluded;
  const raise = setting === undefined ? '' : ` (the setting maxIncluded is ${setting}, and --max-included raises it)`;
  switch (p?.code) {
    case 'carry.notFound': {
      const ref = referenceOf(p, root, registry);
      return ref === undefined ? `an app it includes is not one ${place.holder} has` : `${place.holder} has no app ${shown(ref.id)} that fits ${shown(ref.range)}`;
    }
    case 'carry.digestMismatch': {
      const ref = referenceOf(p, root, registry);
      return ref === undefined ? 'an app it includes is not the one its digest pins' : `the app ${shown(ref.id)} ${place.holder} has is not the one its digest pins`;
    }
    case 'carry.beyondLimit':
      return limitWords(p, setting, raise);
    case 'carry.conflict': {
      const c = p.conflict;
      if (c === undefined) return 'two different apps it includes have one name and version';
      return `two different ${c.kind === 'design' ? 'design systems' : 'apps'} call themselves ${shown(c.id)} ${shown(c.version)}`;
    }
    case 'carry.unsettled':
      return 'the versions of the apps it includes do not settle on one';
    default:
      return 'the apps it includes could not be put in the file';
  }
}

/** A size in force that the copies are beyond, chosen by the size the problem names (`measure`). */
function limitWords(p: CarryProblem, setting: number | undefined, raise: string): string {
  const size = typeof p.size === 'number' ? p.size : undefined;
  const limit = typeof p.limit === 'number' ? p.limit : undefined;
  switch (p.measure) {
    case 'definitions': {
      const most = limit ?? setting ?? DEFAULT_MAX_INCLUDED;
      return setting === undefined ? `it includes more than ${most} apps, the most every host accepts` : `it includes more than ${most} apps${raise}`;
    }
    case 'designs': {
      const counted = size === undefined || limit === undefined ? '' : ` ${size} design systems, more than the ${limit}`;
      return setting === undefined
        ? `the app and the apps it includes name${counted === '' ? ' more design systems than' : counted} every host accepts`
        : `the app and the apps it includes name${counted === '' ? ' more design systems than' : counted} this host takes${raise}`;
    }
    case 'assets':
      if (size !== undefined && limit !== undefined) return `the apps it includes have ${size} pictures together, ${size - limit} more than the ${limit} every host accepts`;
      break;
    case 'largestAssetData':
    case 'assetData':
      return 'the pictures of the apps it includes are larger than every host accepts';
    default:
      break;
  }
  return setting === undefined ? 'the apps it includes are larger than every host accepts' : 'the apps it includes are larger than this host takes';
}
