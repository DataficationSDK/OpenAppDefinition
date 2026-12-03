/**
 * Loading an app from files on disk: the definition, the registry it is
 * checked against, and the sample document for scripted providers.
 *
 * The registry holds, in this order (a later document replaces an earlier
 * one with the same id and version): the core catalog directory, the files
 * directly in the definition's folder whose names do not begin with a dot,
 * a `catalogs` folder beside the
 * definition's folder when there is one, the directories in `registry`, and
 * the local files named by a relative `source` hint of a `uses.definitions`
 * entry, or, when the caller gives them (`AppSource.included`), the included
 * definitions it found itself in place of the hints. The definition's own folder is not searched below its top level,
 * so running a definition kept in a large folder (a home directory) does
 * not read everything under it.
 *
 * A definition file may carry copies of what it refers to in its own
 * `included`. Linking looks a reference up there first; the load takes the
 * copies' pictures apart with the definition's own, holds the copies to the
 * sizes in force (`AppSource.maxIncluded`, and the bound on one definition
 * for their bytes together), follows no `source` hint of a reference a copy
 * answers, and never adds a copy to the registry, which answers the
 * references of other apps.
 *
 * A confined load (`AppSource.confined`) is for a definition no person has
 * read. Its options cannot widen what it reads: the app's folder is the
 * folder of the definition's real path, and must not be the root of the
 * file system, the home folder or a folder above it; the sample and every
 * included definition must lie inside that folder; a directory in
 * `registry` supplies registry documents found inside it and nothing else.
 * With `AppSource.within`, the folder the caller keeps its apps in, a
 * definition elsewhere is refused before anything is looked up for it.
 */
import { lstat, open, opendir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { constants, existsSync, statSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { DEFAULT_MAX_INCLUDED, MAX_INCLUDED_CEILING, MemoryRegistry, carriedCopies, catalogTypeContext, check, definitionSize, documentKind, includedSize, parseAssetRef, validateValue } from '@openappdefinition/core';
import type { AssetEntry, AssetSource, Definition, Diagnostic, Linked } from '@openappdefinition/core';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectories } from '@openappdefinition/core/node';
import { PERSON_SAMPLES, treeBindings, validateSample } from '@openappdefinition/providers';
import type { SampleProblem, TreeBinding } from '@openappdefinition/providers';
import type { SampleDocument } from '@openappdefinition/providers';
import type { Principal } from '@openappdefinition/runtime';
import { AssetBytes, takeApartAssets } from '@openappdefinition/web';
import { HostError, messageOf } from './errors.ts';
import { MAX_PAGE_LANGUAGES, localeSaid } from './place.ts';
import { limitWords, sizeWords } from './text.ts';
import { readConfig } from './assemble.ts';

export interface AppSource {
  /** Path of the definition file. */
  definition: string;
  /** Extra directories searched for catalogs, design systems and included definitions. The core catalog directory and the definition's own folder are always searched. */
  registry?: string[];
  /** Path of a sample document for scripted providers, or false for none. Default: `sample-data.json` beside the definition when it exists. */
  sample?: string | false;
  /** Directory for state, grants and the audit log. Default: `.oad` in the working directory. */
  data?: string;
  /**
   * The people who share the instance. The first is its owner, who answers
   * the app's requests; the others are admitted as members with the roles
   * given. Each has one device unless `devices` names more. A person no
   * longer listed is dismissed when the host starts. Default: `person`.
   */
  people?: PersonSpec[];
  /** The short form for one owner. Default `{ id: 'local-user', name: 'You' }`. Not together with `people`. */
  person?: { id: string; name?: string };
  /** The owner's roles, with `person` (with `people`, each person's own `roles`). Default: every role the definition declares. */
  roles?: string[];
  /**
   * Values for capability configuration the definition leaves out, by alias
   * and field (`http.baseUrl`; a part's `part.alias.field`). The runtime
   * checks each against the contract and reports it as supplied by the host.
   */
  config?: Record<string, unknown>;
  /**
   * Capabilities to leave unbound, by alias (or `part.alias` for a part's own
   * capability), as on a device that lacks them: `capabilities.<alias>.available`
   * is false, and leaving out a required one fails the load.
   */
  without?: string[];
  /**
   * The languages of the person in front of this host, in their order of
   * preference (BCP 47 tags in canonical form, at most 8): the languages of a
   * session whose page says none of its own, and of what the host prints in
   * the terminal. Default: the locale of this process alone. An app with
   * `localization` is shown in the language chosen from them; one without is
   * unchanged. Never an agent's session, which reads the app's default
   * language.
   */
  languages?: string[];
  /**
   * Read only what belongs to the app, whatever the other options say. The
   * app's folder is the folder of the definition's real path (symbolic links
   * resolved); the load is refused with `host.options` when that folder, or
   * a directory in `registry`, is the root of the file system, the home
   * folder or a folder above it. The sample must lie inside the app's folder,
   * or the load stops with `host.options`. A `source` hint is followed only
   * when it lies inside the app's folder both as written and by its real
   * path; any other hint is passed over with a warning, and one that lies
   * outside as written is not looked up at all. A directory in `registry`
   * supplies the registry documents found inside it (at most
   * `MAX_CONFINED_ENTRIES` entries looked at and `MAX_CONFINED_DEPTH`
   * folders deep) and makes nothing else readable. The `catalogs` folder
   * beside the app's folder is searched only when it is not a symbolic link.
   * Messages name files as the options give them or by their base name, and
   * never quote a file. Default false.
   */
  confined?: boolean;
  /**
   * With `confined` only: the absolute path of the folder the caller keeps
   * its apps in, the one option of a confined load that is trusted. A
   * definition whose path, as written, does not lie inside it (as written or
   * by its real path) is refused with `host.options` before anything is
   * looked up for it; the app's folder must lie inside its real path or be
   * it, and so must every directory in `registry` (inside, not the folder
   * itself). A load with `within` reads nothing outside that folder except
   * the core catalog. The folder, by its real path, must not be the root of
   * the file system, the home folder or a folder above it. At most 4096
   * characters.
   */
  within?: string;
  /**
   * The definitions the definition includes, at every depth, as the caller
   * found them: for a caller that keeps its apps in a store of its own and
   * finds each included definition there by its id and version. They are
   * added to the registry last, so that each replaces a document of the same
   * id and version found on disk, and with them no `source` hint is
   * followed. Each must be a definition with an id and a version; at most
   * `maxIncluded`. A confined load takes them as given: the caller vouches
   * for where it read them.
   *
   * These are not the copies a definition file carries in its own
   * `included`: those are read from the file itself, serve that file alone,
   * and are never added to the registry.
   */
  included?: readonly unknown[];
  /**
   * The most definitions the app may include in all, counting the parts of
   * its parts once each, whether the file carries them or they are found
   * elsewhere: a whole number from 0 to `MAX_INCLUDED_CEILING` (1024).
   * Default `DEFAULT_MAX_INCLUDED` (16). It also bounds what a file carries
   * in `included`: at most this many definitions and one design system more,
   * and `AppSource.included`. A load beyond it is refused with words that
   * name the number in force.
   */
  maxIncluded?: number;
  /**
   * Bytes of pictures held elsewhere, for assets that came without `data`:
   * for a caller that keeps an app's pictures apart from its definition. The
   * bytes the load took from the documents it read are looked at first. An
   * answer is checked against the entry (digest and type) before it is used,
   * once for each digest, and bytes that do not fit are never shown.
   */
  assetSource?: AssetSource;
}

/**
 * The most definitions `AppSource.included` gives at any setting: the
 * largest value `maxIncluded` takes (`MAX_INCLUDED_CEILING`, 1024). A load
 * holds the list to the setting in force, `DEFAULT_MAX_INCLUDED` (16) unless
 * `AppSource.maxIncluded` says otherwise.
 */
export const MAX_INCLUDED_DEFINITIONS = MAX_INCLUDED_CEILING;

/** An app read from disk and checked, ready to be loaded on a host. */
export interface LoadedSource {
  /** Absolute path of the definition file. */
  path: string;
  definition: Definition;
  linked: Linked;
  registry: MemoryRegistry;
  /** The sample document, or undefined when none is used. */
  sample: SampleDocument | undefined;
  /** Absolute path of the sample document in use. */
  samplePath?: string;
  /** Absolute path of the data directory. */
  dataDir: string;
  /** The owner. */
  person: Principal;
  /** Everyone who shares the instance, the owner first, checked. */
  people: Person[];
  /** Capability configuration the host supplies, checked for shape. */
  config: Record<string, unknown>;
  /** Capabilities left unbound, as `AppSource.without` named them. */
  without: string[];
  /** `AppSource.languages`, checked; undefined when none were given. */
  languages?: string[];
  /** Problems that did not stop the load: unreadable registry files, sample entries that do not fit. */
  warnings: string[];
  /** Warnings of the definition's checks. */
  diagnostics: Diagnostic[];
  /**
   * The bytes of the pictures the documents carried, by digest: the `data`
   * the load took out of the definition and of every definition it added to
   * the registry. `definition`, `linked` and the registry hold no `data`.
   */
  assetBytes: ReadonlyMap<string, Uint8Array>;
  /** `AppSource.assetSource`, when the caller gave one. */
  assetSource?: AssetSource;
  /** The setting `maxIncluded` in force for this load. */
  maxIncluded: number;
}

const SUFFIXES = ['.oad.json', '.oadcatalog.json', '.oaddesign.json'];

/**
 * Whether a file directly in the app's folder is a document beside the app:
 * it has the suffix of one, and its name does not begin with a dot. A file
 * whose name begins with a dot is hidden, and is a program's own (a copy it
 * keeps for a while, an editor's lock), not a document the person put there.
 */
function besideTheApp(name: string): boolean {
  return !name.startsWith('.') && SUFFIXES.some((s) => name.endsWith(s));
}

/** A file's name, a key or a pointer inside a warning, written as a JSON string, so that nothing in it reads as the warning's own words. */
function q(text: string): string {
  return JSON.stringify(text);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A key of a sample document where a problem names it: the section (`alias`) and the operation (`op`), and the document they are in. */
interface SampleKey {
  alias: string;
  op?: string;
  doc: Record<string, unknown>;
}

/** What the hint of a dotted key says, as the sample's check words it. */
const DOTTED_HINT = '; a dotted key names a part capability its parent does not map, as <part>.<alias>';

/**
 * A problem of the sample document in words, with every key of the sample
 * it names written as a JSON string: a section, an operation, and a
 * property or a pointer inside an operation's output. The problem's own
 * words are matched against what each key it may name would give; one that
 * matches none is given as it is, since it names no key.
 */
function sampleWords(p: SampleProblem, keys: SampleKey[], bindings: TreeBinding[]): string {
  const m = p.message;
  for (const k of keys) {
    if (k.op === undefined) {
      if (m === `a sample document has no section ${k.alias}; answers for one person go under ${PERSON_SAMPLES}`) return `a sample document has no section ${q(k.alias)}; answers for one person go under ${PERSON_SAMPLES}`;
      for (const hint of ['', DOTTED_HINT]) if (m === `the definition declares no capability ${k.alias} that a provider is connected for${hint}`) return `the definition declares no capability ${q(k.alias)} that a provider is connected for${hint}`;
      continue;
    }
    const op = k.op;
    const matches = k.alias.includes('.') ? bindings.filter((b) => b.path.length > 0 && [...b.path, b.alias].join('.') === k.alias) : bindings.filter((b) => b.alias === k.alias);
    for (const b of matches) {
      const where = b.path.length === 0 ? '' : ` (in part ${b.path.join('.')})`;
      if (m === `the contract ${b.contractId}${where} has no operation ${op}`) return `the contract ${b.contractId}${where} has no operation ${q(op)}`;
      const operation = b.contract.interface.operations?.[op];
      if (operation === undefined || operation.output === undefined) continue;
      const entry = k.doc[k.alias];
      const issue = validateValue(catalogTypeContext(b.catalog), operation.output, isRecord(entry) ? entry[op] : undefined)[0];
      if (issue === undefined) continue;
      const head = `the output does not match ${typeof operation.output === 'string' ? operation.output : 'the output type'}${where}: `;
      if (m !== `${head}${issue.pointer === '' ? '' : `${issue.pointer}: `}${issue.message}`) continue;
      const property = /^property (.*) is not allowed$/s.exec(issue.message);
      return `${head}${issue.pointer === '' ? '' : `at ${q(issue.pointer)}: `}${property === null ? issue.message : `property ${q(property[1]!)} is not allowed`}`;
    }
  }
  return m;
}

/** The problems of a sample document as warnings, each naming where it is by the sample's keys written as one JSON string. */
function sampleWarnings(linked: Linked, sample: unknown): string[] {
  const problems = validateSample(linked, sample);
  if (problems.length === 0) return [];
  const bindings = treeBindings(linked);
  // Where each key of the sample lies, by the path a problem names it with.
  const at = new Map<string, SampleKey[]>();
  const put = (path: string, key: SampleKey): void => void at.set(path, [...(at.get(path) ?? []), key]);
  const walk = (doc: Record<string, unknown>, prefix: string): void => {
    for (const [alias, entry] of Object.entries(doc)) {
      put(`${prefix}${alias}`, { alias, doc });
      if (isRecord(entry)) for (const op of Object.keys(entry)) put(`${prefix}${alias}.${op}`, { alias, op, doc });
    }
  };
  if (isRecord(sample)) {
    walk(sample, '');
    const byPerson = sample[PERSON_SAMPLES];
    if (isRecord(byPerson)) for (const [id, doc] of Object.entries(byPerson)) if (isRecord(doc)) walk(doc, `${PERSON_SAMPLES}.${id}.`);
  }
  return problems.map((p) => `sample document: ${p.path === '' ? '' : `${q(p.path)}: `}${sampleWords(p, at.get(p.path) ?? [], bindings)}`);
}
/** The largest sample document, catalog or other document read beside a definition, in bytes. */
const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;
/**
 * The largest definition a host takes by default, in bytes as compact JSON
 * in UTF-8: 16 MiB, as large as a definition file could be before the limit
 * was a setting (`RunLimits.definitionBytes`). Every host takes at least
 * 2.5 MiB.
 */
export const DEFAULT_DEFINITION_BYTES = 16 * 1024 * 1024;
/** The room a definition file keeps for the pictures an app may carry, in bytes: 2.5 MiB of picture text, with the names of 64 entries, rounded up. */
const PICTURE_ROOM_BYTES = 3 * 1024 * 1024;

/**
 * The largest definition file read for a limit of `definitionBytes`: room
 * for the app and room for the copies it carries in `included`, which
 * together may be as large as one more app (their bytes are held to the
 * same `definitionBytes`, their pictures to the sizes of one app's
 * pictures). Each room is three times `definitionBytes`, for it written
 * with indentation, with the room for pictures.
 */
export function definitionFileBytes(definitionBytes: number): number {
  return 2 * (3 * definitionBytes + PICTURE_ROOM_BYTES);
}

/** How a refusal for the setting `maxIncluded` ends: the number in force and how to raise it. */
function maxIncludedWords(maxIncluded: number): string {
  return `the setting maxIncluded is ${maxIncluded}, and --max-included raises it`;
}

/**
 * Refuses, before anything else is done with it, a definition whose
 * `included` holds more entries than a file may carry at `maxIncluded`:
 * `maxIncluded` definitions and one design system more. The sizes of what it
 * holds are judged once its pictures are taken apart (`checkIncludedSize`).
 */
function checkIncludedCount(definition: object, name: string, maxIncluded: number): void {
  const included = (definition as { included?: unknown }).included;
  if (!Array.isArray(included)) return;
  const most = 2 * maxIncluded + 1;
  if (included.length > most) {
    throw new HostError('host.definition', `The definition ${name} has ${included.length} entries in included, ${included.length - most} more than the ${most} this host takes: ${maxIncluded} apps and ${maxIncluded + 1} design systems (${maxIncludedWords(maxIncluded)}).`);
  }
}

/**
 * Refuses a definition whose carried copies are beyond the sizes in force:
 * more definitions than `maxIncluded`, more design systems than one more
 * than that, or, without the `data` of their pictures, more bytes together
 * than `limit`, the bound on one definition. Their pictures are held to the
 * sizes every host accepts where they are taken apart (`takeApart`). Each
 * refusal names the size found and by how much it passes the bound.
 */
function checkIncludedSize(definition: object, name: string, maxIncluded: number, limit: number): void {
  if (!Array.isArray((definition as { included?: unknown }).included)) return;
  const size = includedSize(definition);
  if (size.definitions > maxIncluded) {
    throw new HostError('host.definition', `The definition ${name} carries ${size.definitions} apps in included, ${size.definitions - maxIncluded} more than the ${maxIncluded} this host takes (${maxIncludedWords(maxIncluded)}).`);
  }
  if (size.designs > maxIncluded + 1) {
    throw new HostError('host.definition', `The definition ${name} carries ${size.designs} design systems in included, ${size.designs - maxIncluded - 1} more than the ${maxIncluded + 1} this host takes: one for the app and one for each app it may include (${maxIncludedWords(maxIncluded)}).`);
  }
  if (size.bytes > limit) {
    throw new HostError('host.definition', `Without the data of their pictures, the copies the definition ${name} carries in included are ${sizeWords(size.bytes)} as compact JSON, ${sizeWords(size.bytes - limit)} more than the ${limitWords(limit)} this host takes.`);
  }
}

/**
 * The definitions an app includes in all, counting the parts of its parts
 * once each by id and version, whether its file carries them or they were
 * found elsewhere.
 */
function includedCount(linked: Linked): number {
  const seen = new Set<string>();
  const visited = new Set<Linked>();
  const visit = (l: Linked): void => {
    if (visited.has(l)) return;
    visited.add(l);
    for (const part of Object.values(l.parts)) {
      seen.add(`${String(part.definition.id)}\u0000${String(part.definition.version)}`);
      visit(part);
    }
  };
  visit(linked);
  return seen.size;
}

/** How large a definition a load takes. */
export interface LoadBounds {
  /** The largest definition, in bytes as compact JSON in UTF-8. Default `DEFAULT_DEFINITION_BYTES`. */
  definitionBytes?: number;
}

/**
 * Refuses a definition larger than `limit`, measured as every host measures
 * it (core section 18.1): its JSON without insignificant white space and
 * without the `data` of its assets, in UTF-8. The pictures have bounds of
 * their own (`takeApart`), and the file bound keeps room for them.
 */
function checkDefinitionSize(definition: object, limit: number, name: string): void {
  let bytes: number;
  try {
    bytes = definitionSize(definition);
  } catch {
    return;
  }
  if (bytes > limit) throw new HostError('host.definition', `The definition ${name} is ${sizeWords(bytes)} as compact JSON, more than the ${limitWords(limit)} this host takes.`);
}

/**
 * The definition a load reads, taken apart: refused with `host.definition`
 * when its pictures are more than every host accepts (count, each, all
 * together) or the `data` of one breaks a rule, in words that name the
 * picture and never hold any of its `data`. The bytes go to `pictures`.
 */
function takeApart(definition: object, name: string, pictures: Map<string, Uint8Array>): object {
  const taken = takeApartAssets(definition, `The definition ${name}`);
  if (!taken.ok) throw new HostError('host.definition', taken.message);
  for (const [digest, bytes] of taken.bytes) if (!pictures.has(digest)) pictures.set(digest, bytes);
  return taken.definition;
}

/**
 * A registry document taken apart as it comes in: a definition loses the
 * `data` of its pictures, whose bytes go to `pictures`; one whose pictures
 * are refused is left out, with a warning that names it as `name` does.
 * Other documents pass as they are. Undefined when left out.
 */
function admit(doc: unknown, name: string, pictures: Map<string, Uint8Array>, warnings: string[]): unknown {
  if (documentKind(doc) !== 'definition') return doc;
  const taken = takeApartAssets(doc, name);
  if (!taken.ok) {
    warnings.push(`${taken.message.replace(/\.$/, '')}; it was left out`);
    return undefined;
  }
  for (const [digest, bytes] of taken.bytes) if (!pictures.has(digest)) pictures.set(digest, bytes);
  return taken.definition;
}

/** The names of assets a definition refers to with a literal `asset:<name>` anywhere outside its `assets`. */
function namedAssets(definition: unknown): Set<string> {
  const out = new Set<string>();
  let budget = 1_000_000;
  const visit = (value: unknown, depth: number): void => {
    if (budget-- <= 0 || depth > 64) return;
    if (typeof value === 'string') {
      const name = parseAssetRef(value);
      if (name !== undefined) out.add(name);
    } else if (Array.isArray(value)) for (const v of value) visit(v, depth + 1);
    else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) visit(v, depth + 1);
  };
  if (definition !== null && typeof definition === 'object') for (const [k, v] of Object.entries(definition)) if (k !== 'assets') visit(v, 0);
  return out;
}

/**
 * One warning for each picture the app or a part names that has no bytes
 * here, neither carried nor given by the asset source: where it is drawn,
 * the control shows its alternative.
 */
async function missingPictures(linked: Linked, pictures: AssetBytes): Promise<string[]> {
  const out: string[] = [];
  const seen = new Set<Linked>();
  const visit = async (l: Linked, path: string[]): Promise<void> => {
    if (seen.has(l) || out.length >= 64) return;
    seen.add(l);
    const assets = l.definition.assets as Record<string, unknown> | undefined;
    if (assets !== null && typeof assets === 'object') {
      for (const name of namedAssets(l.definition)) {
        const entry = Object.hasOwn(assets, name) ? (assets[name] as AssetEntry) : undefined;
        if (entry === undefined || entry === null || typeof entry !== 'object' || typeof entry.digest !== 'string') continue;
        if ((await pictures.get(entry)) !== undefined) continue;
        out.push(`the picture ${q(name)}${path.length === 0 ? '' : ` of the part ${path.join('.')}`} has no bytes here, so its alternative is shown in its place`);
      }
    }
    for (const [name, part] of Object.entries(l.parts)) await visit(part, [...path, name]);
  };
  await visit(linked, []);
  return out;
}
const MAX_SOURCE_HINTS = 32;

export const DEFAULT_PERSON = Object.freeze({ id: 'local-user', name: 'You' });

/** One person who shares the instance, as the caller names them. */
export interface PersonSpec {
  id: string;
  name: string;
  /** Roles of the definition the person holds. The owner's default is every declared role; a member's, none. */
  roles?: string[];
  /** The devices the person uses, each with an address of its own. Default one, `browser`. */
  devices?: string[];
}

/** A person as the host keeps them: checked, with their principal. */
export interface Person {
  id: string;
  name: string;
  /** Undefined for the owner when no roles were named (every declared role). */
  roles: string[] | undefined;
  devices: string[];
  owner: boolean;
  principal: Principal;
}

/** Most people one host serves, and most devices per person. */
export const MAX_PEOPLE = 64;
export const MAX_DEVICES = 8;
const NAME_PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ROLE = /^[a-z][a-zA-Z0-9]{0,63}$/;

function readRoles(value: unknown, who: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64 || !value.every((r) => typeof r === 'string' && ROLE.test(r))) {
    throw new HostError('host.options', `${who}'s roles must be a list of role names, such as manager.`);
  }
  return [...new Set(value as string[])];
}

/** The people of `AppSource`, checked: the owner first. */
export function peopleOf(source: Pick<AppSource, 'people' | 'person' | 'roles'>): Person[] {
  if (source.people !== undefined && source.person !== undefined) throw new HostError('host.options', 'Give either people or person, not both.');
  if (source.people !== undefined && source.roles !== undefined) throw new HostError('host.options', "With people, give each person's roles in their entry.");
  const list: unknown[] = source.people !== undefined ? (source.people as unknown[]) : [{ ...(source.person ?? DEFAULT_PERSON), ...(source.roles === undefined ? {} : { roles: source.roles }) }];
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PEOPLE) throw new HostError('host.options', `people must list from 1 to ${MAX_PEOPLE} people, the owner first.`);
  const out: Person[] = [];
  for (const [i, raw] of list.entries()) {
    const principal = personOf(raw as AppSource['person']);
    const p = raw as { roles?: unknown; devices?: unknown; name?: unknown };
    const who = principal.name ?? principal.id;
    if (!NAME_PART.test(principal.id)) throw new HostError('host.options', 'A person id must be letters, digits, dots, hyphens or underscores, at most 64 characters, such as ana or ana.lima.');
    if (out.some((o) => o.id === principal.id)) throw new HostError('host.options', `Two people have the id ${principal.id}.`);
    const devices = p.devices === undefined ? ['browser'] : p.devices;
    if (!Array.isArray(devices) || devices.length === 0 || devices.length > MAX_DEVICES || !devices.every((d) => typeof d === 'string' && NAME_PART.test(d)) || new Set(devices).size !== devices.length) {
      throw new HostError('host.options', `${who}'s devices must be a list of 1 to ${MAX_DEVICES} different names, such as laptop or phone.`);
    }
    out.push({ id: principal.id, name: principal.name ?? principal.id, roles: readRoles(p.roles, who) ?? (i === 0 ? undefined : []), devices: [...(devices as string[])], owner: i === 0, principal });
  }
  return out;
}

/** The person principal for `AppSource.person`. */
export function personOf(person: AppSource['person']): Principal {
  const p = person ?? DEFAULT_PERSON;
  if (p === null || typeof p !== 'object' || typeof p.id !== 'string' || p.id.trim() === '' || p.id.length > 200) {
    throw new HostError('host.options', 'person needs an id: a non-empty text of at most 200 characters.');
  }
  if (p.name !== undefined && (typeof p.name !== 'string' || p.name.length > 200)) throw new HostError('host.options', "person's name must be a text of at most 200 characters.");
  return { id: p.id, kind: 'person', ...(p.name === undefined ? {} : { name: p.name }), roles: [], onBehalfOf: null };
}

async function readJsonFile(path: string, what: string, code: 'host.definition' | 'host.sample', maxBytes = MAX_DOCUMENT_BYTES): Promise<unknown> {
  let s;
  try {
    s = await stat(path);
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === 'ENOENT';
    throw new HostError(code, missing ? `The ${what} ${path} does not exist.` : `The ${what} ${path} could not be read: ${messageOf(e)}`, { cause: e });
  }
  if (!s.isFile()) throw new HostError(code, `The ${what} ${path} is not a file.`);
  if (s.size > maxBytes) throw new HostError(code, `The ${what} ${path} is ${sizeWords(s.size)}, more than the ${limitWords(maxBytes)} this host reads.`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
  } catch (e) {
    throw new HostError(code, `The ${what} ${path} could not be read as UTF-8 text: ${messageOf(e)}`, { cause: e });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    throw new HostError(code, `The ${what} ${path} is not valid JSON: ${messageOf(e)}`, { cause: e });
  }
}

/**
 * The definition a load read, as the registry document of its own file: the
 * file is not read a second time, so a file larger than the documents read
 * beside it (one that carries copies, say) is in the registry all the same.
 */
interface OwnFile {
  path: string;
  definition: unknown;
}

function addOwn(registry: MemoryRegistry, own: OwnFile, name: string, warnings: string[]): void {
  if (!registry.tryAdd(own.definition)) warnings.push(`${q(name)} is not a catalog, definition or design system with an id and a version`);
}

async function addTopLevel(registry: MemoryRegistry, dir: string, warnings: string[], pictures: Map<string, Uint8Array>, own?: OwnFile): Promise<void> {
  let names: string[];
  try {
    names = (await readdir(dir)).sort();
  } catch (e) {
    warnings.push(`the folder ${q(dir)} could not be read: ${messageOf(e)}`);
    return;
  }
  for (const name of names) {
    if (!besideTheApp(name)) continue;
    const path = join(dir, name);
    if (own !== undefined && path === own.path) {
      addOwn(registry, own, path, warnings);
      continue;
    }
    try {
      const s = await stat(path);
      if (!s.isFile() || s.size > MAX_DOCUMENT_BYTES) continue;
      const doc = admit(JSON.parse(await readFile(path, 'utf8')) as unknown, q(path), pictures, warnings);
      if (doc !== undefined && !registry.tryAdd(doc)) warnings.push(`${q(path)} is not a catalog, definition or design system with an id and a version`);
    } catch (e) {
      warnings.push(`${q(path)} could not be read: ${messageOf(e)}`);
    }
  }
}

/** A `source` hint that names an address rather than a file. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Whether a reference of `uses.definitions` is answered by a copy the file
 * of the document that holds it carries: then it is looked up nowhere else,
 * and no file is read for its `source` hint.
 */
function answeredByCopy(carried: ReturnType<typeof carriedCopies>, ref: unknown): boolean {
  if (ref === null || typeof ref !== 'object') return false;
  const { id, version } = ref as { id?: unknown; version?: unknown };
  return typeof id === 'string' && typeof version === 'string' && carried.definition(id, version) !== undefined;
}

/**
 * Whether the registry already holds a document of the kind, `id` and
 * version of `doc`. A file a `source` hint names is added only when it does
 * not: what the folders and the registry directories gave, or an earlier
 * hint, is never replaced by what a hint names. Another version of that `id`
 * is added as any document is.
 */
function heldAlready(registry: MemoryRegistry, doc: unknown): boolean {
  const kind = documentKind(doc);
  if (kind === undefined) return false;
  const { id, version } = doc as { id?: unknown; version?: unknown };
  return typeof id === 'string' && typeof version === 'string' && registry.versions(kind, id).includes(version);
}

/**
 * Adds the files named by relative `source` hints of `uses.definitions`,
 * following the hints of what they add. A file that holds a document of a
 * kind, `id` and version the registry already has is passed over in
 * silence, and its own hints are not followed.
 */
async function addSourceHints(registry: MemoryRegistry, definition: unknown, base: string, warnings: string[], pictures: Map<string, Uint8Array>): Promise<void> {
  const seen = new Set<string>();
  const queue: { doc: unknown; base: string }[] = [{ doc: definition, base }];
  while (queue.length > 0 && seen.size < MAX_SOURCE_HINTS) {
    const { doc, base: dir } = queue.shift()!;
    const defs = (doc as { uses?: { definitions?: unknown } } | null)?.uses?.definitions;
    if (defs === null || typeof defs !== 'object') continue;
    const carried = carriedCopies(doc);
    for (const ref of Object.values(defs as Record<string, unknown>)) {
      if (answeredByCopy(carried, ref)) continue;
      const source = (ref as { source?: unknown } | null)?.source;
      // Only a relative reference to a definition file; anything with a scheme is a fetch this host does not make.
      if (typeof source !== 'string' || source === '' || SCHEME.test(source) || isAbsolute(source) || !source.endsWith('.oad.json')) continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(source);
      } catch {
        continue;
      }
      const path = resolve(dir, decoded);
      if (seen.has(path) || seen.size >= MAX_SOURCE_HINTS) continue;
      seen.add(path);
      try {
        const s = statSync(path);
        if (!s.isFile() || s.size > MAX_DOCUMENT_BYTES) continue;
        const read = JSON.parse(await readFile(path, 'utf8')) as unknown;
        if (heldAlready(registry, read)) continue;
        const included = admit(read, `the included definition ${q(path)}`, pictures, warnings);
        if (included === undefined) continue;
        if (registry.tryAdd(included)) queue.push({ doc: included, base: dirname(path) });
        else warnings.push(`${q(path)} is not a definition with an id and a version`);
      } catch (e) {
        warnings.push(`the included definition ${q(path)} could not be read: ${messageOf(e)}`);
      }
    }
  }
}

/**
 * Builds the registry for a definition at `path`. Throws `host.registry` for
 * a listed directory that cannot be read. Every definition added is taken
 * apart as it comes in: the bytes of its pictures go to `pictures`, and one
 * whose pictures are refused is left out with a warning.
 */
export async function buildRegistry(path: string, definition: unknown, extra: readonly string[], warnings: string[], hints = true, pictures: Map<string, Uint8Array> = new Map()): Promise<MemoryRegistry> {
  const listed = extra.map((d) => resolve(d));
  for (const dir of listed) {
    try {
      const s = await stat(dir);
      if (!s.isDirectory()) throw new Error('it is not a directory');
      await readdir(dir);
    } catch (e) {
      throw new HostError('host.registry', `The registry directory ${dir} could not be read: ${messageOf(e)}`, { cause: e });
    }
  }
  const folder = dirname(path);
  const catalogs = join(dirname(folder), 'catalogs');
  const before = [CORE_CATALOG_DIRECTORY];
  let core: MemoryRegistry;
  try {
    core = await loadRegistryFromDirectories(before, { onError: (file, e) => warnings.push(`${q(file)} could not be read: ${messageOf(e)}`) });
  } catch (e) {
    throw new HostError('host.registry', `The core catalog could not be read: ${messageOf(e)}`, { cause: e });
  }
  const registry = new MemoryRegistry();
  const copy = (from: MemoryRegistry): void => {
    for (const doc of from.documents()) {
      const d = doc as { id?: unknown; version?: unknown };
      const admitted = admit(doc, `the definition ${q(`${String(d.id)} ${String(d.version)}`)} in the registry directories`, pictures, warnings);
      if (admitted !== undefined) registry.tryAdd(admitted);
    }
  };
  copy(core);
  await addTopLevel(registry, folder, warnings, pictures, { path: resolve(path), definition });
  const after: string[] = [];
  if (existsSync(catalogs) && statSync(catalogs).isDirectory() && resolve(catalogs) !== resolve(folder)) after.push(catalogs);
  after.push(...listed);
  if (after.length > 0) copy(await loadRegistryFromDirectories(after, { onError: (file, e) => warnings.push(`${q(file)} could not be read: ${messageOf(e)}`) }));
  if (hints) await addSourceHints(registry, definition, folder, warnings, pictures);
  return registry;
}

// A confined load. Every helper below names files only as the options give
// them or by a path inside the folder they were found in, and never repeats
// what a file holds or what the file system said about it.

/** Most entries a confined load looks at in one directory it searches for registry documents, its folders included. */
export const MAX_CONFINED_ENTRIES = 2000;
/** Most levels of folders below such a directory that a confined load enters. */
export const MAX_CONFINED_DEPTH = 8;
/** Longest part of a `source` hint that a warning repeats. */
const MAX_SHOWN_HINT = 200;
/** The version of the documents this host reads. */
const OAD_VERSION = '0.2';
/** Opens a file without following a final symbolic link and without waiting for a writer when it is a pipe. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function isMissing(e: unknown): boolean {
  return (e as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/** Whether `path` lies inside `folder`, below it and not the folder itself. Both are absolute and normalized. */
function within(path: string, folder: string): boolean {
  return path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

/** The home folders of the person running the process: as the environment names it and as the account names it, each also by its real path. */
async function homeFolders(): Promise<string[]> {
  const out: string[] = [];
  const add = async (dir: string | undefined): Promise<void> => {
    if (typeof dir !== 'string' || dir === '') return;
    const at = resolve(dir);
    out.push(at);
    try {
      out.push(await realpath(at));
    } catch {
      // A home folder that cannot be resolved is still refused by its name.
    }
  };
  await add(homedir());
  try {
    await add(userInfo().homedir);
  } catch {
    // Some systems have no account entry for the process.
  }
  return out;
}

/**
 * What `folder` is when it is too wide to be the folder of one app or of
 * its registry documents: the root of the file system, the home folder or a
 * folder above it. Undefined when it is narrower. Compared without regard
 * to case, so a file system that ignores case is not a way around it.
 */
function tooWide(folder: string, homes: readonly string[]): string | undefined {
  if (parse(folder).root === folder) return 'the root of the file system';
  const f = folder.toLowerCase();
  for (const home of homes) {
    const h = home.toLowerCase();
    if (h === f) return 'the home folder';
    if (within(h, f)) return 'a folder above the home folder';
  }
  return undefined;
}

/** Longest `within` a load accepts. */
const MAX_WITHIN_LENGTH = 4096;

/** The folder `within` names, as written and by its real path; refused when it is missing, not a folder, or too wide. */
async function keptIn(written: string, homes: readonly string[]): Promise<{ written: string; real: string }> {
  const at = resolve(written);
  let real: string;
  try {
    real = await realpath(at);
  } catch (e) {
    throw new HostError('host.options', `within names ${written}, which ${isMissing(e) ? 'does not exist' : 'could not be read'}.`);
  }
  const wide = tooWide(real, homes) ?? tooWide(at, homes);
  if (wide !== undefined) throw new HostError('host.options', `within names ${written}, which is ${wide}. Name the folder the apps are kept in.`);
  if (!(await isRealDirectory(real))) throw new HostError('host.options', `within names ${written}, which is not a folder.`);
  return { written: at, real };
}

type Inside = { bytes: Buffer } | { problem: 'missing' | 'not a file' | 'too large' | 'unreadable'; size?: number };

/** Reads a regular file by its real path, at most `maxBytes`; a link, a pipe, a device or a folder is not read. */
async function readInside(real: string, maxBytes = MAX_DOCUMENT_BYTES): Promise<Inside> {
  try {
    const s = await lstat(real);
    if (!s.isFile()) return { problem: 'not a file' };
    if (s.size > maxBytes) return { problem: 'too large', size: s.size };
  } catch (e) {
    return { problem: isMissing(e) ? 'missing' : 'unreadable' };
  }
  let handle: FileHandle;
  try {
    handle = await open(real, OPEN_FLAGS);
  } catch (e) {
    return { problem: isMissing(e) ? 'missing' : 'unreadable' };
  }
  try {
    if (!(await handle.stat()).isFile()) return { problem: 'not a file' };
    const chunks: Buffer[] = [];
    const chunk = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) return { problem: 'too large' };
      chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
    return { bytes: Buffer.concat(chunks, total) };
  } catch {
    return { problem: 'unreadable' };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** The definition or the sample of a confined load, by its real path, named `name` in every message. */
async function readConfinedJson(real: string, what: string, name: string, code: 'host.definition' | 'host.sample', maxBytes = MAX_DOCUMENT_BYTES): Promise<unknown> {
  const read = await readInside(real, maxBytes);
  if ('problem' in read) {
    const large = `is ${read.size === undefined ? `more than the ${limitWords(maxBytes)}` : `${sizeWords(read.size)}, more than the ${limitWords(maxBytes)}`} this host reads`;
    const why = { missing: 'does not exist', 'not a file': 'is not a file', 'too large': large, unreadable: 'could not be read' }[read.problem];
    throw new HostError(code, `The ${what} ${name} ${why}.`);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes);
  } catch {
    throw new HostError(code, `The ${what} ${name} could not be read as UTF-8 text.`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HostError(code, `The ${what} ${name} is not valid JSON.`);
  }
}

/** Adds a registry document read by its real path, named `name` in warnings. The document, or undefined when it was not added. */
/**
 * Reads one registry document of a confined load and adds it, giving back
 * what was added. With `hint`, the document is named by a `source` hint, and
 * one of a kind, `id` and version the registry already has is passed over in
 * silence (`heldAlready`).
 */
async function addConfinedDocument(registry: MemoryRegistry, real: string, name: string, kind: string, warnings: string[], pictures: Map<string, Uint8Array>, hint = false): Promise<unknown> {
  const read = await readInside(real);
  if ('problem' in read) {
    if (read.problem === 'too large') warnings.push(`${q(name)} is more than the ${limitWords(MAX_DOCUMENT_BYTES)} this host reads and was not read`);
    else if (read.problem !== 'not a file') warnings.push(`${q(name)} could not be read`);
    return undefined;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(read.bytes.toString('utf8')) as unknown;
  } catch {
    warnings.push(`${q(name)} is not valid JSON`);
    return undefined;
  }
  if (hint && heldAlready(registry, doc)) return undefined;
  const admitted = admit(doc, q(name), pictures, warnings);
  if (admitted === undefined) return undefined;
  if (!registry.tryAdd(admitted)) {
    warnings.push(`${q(name)} is not ${kind} with an id and a version`);
    return undefined;
  }
  return admitted;
}

/** The entries of a folder, sorted by name, looking at no more than `budget` of them: `'too many'` when it holds more. */
async function listBounded(dir: string, budget: number): Promise<Dirent[] | 'too many' | 'unreadable'> {
  const out: Dirent[] = [];
  try {
    for await (const entry of await opendir(dir)) {
      if (out.length >= budget) return 'too many';
      out.push(entry);
    }
  } catch {
    return 'unreadable';
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Folders never searched for registry documents: dependency trees and hidden folders. */
function skipped(name: string): boolean {
  return name === 'node_modules' || name.startsWith('.');
}

/**
 * The registry documents below the real folder `root`, in path order, as
 * the registry walk finds them: symbolic links are not followed, and
 * `node_modules` and hidden folders are not entered. The walk stops with a
 * warning once it would look at more than `MAX_CONFINED_ENTRIES` entries or
 * enter a folder more than `MAX_CONFINED_DEPTH` levels below `root`; what it
 * found before is kept.
 */
async function walkBounded(root: string, what: string, name: (inside: string) => string, warnings: string[]): Promise<string[]> {
  const files: string[] = [];
  let left = MAX_CONFINED_ENTRIES;
  const visit = async (dir: string, depth: number): Promise<boolean> => {
    const entries = await listBounded(dir, left);
    if (entries === 'unreadable') {
      warnings.push(dir === root ? `${what} could not be read` : `the folder ${q(name(relative(root, dir)))} could not be read`);
      return true;
    }
    if (entries === 'too many') {
      warnings.push(`the search of ${what} stopped after ${MAX_CONFINED_ENTRIES} entries, so what lies beyond them was not read`);
      return false;
    }
    left -= entries.length;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipped(entry.name)) continue;
        if (depth >= MAX_CONFINED_DEPTH) {
          warnings.push(`the search of ${what} stopped at a folder more than ${MAX_CONFINED_DEPTH} levels deep, so what lies beyond it was not read`);
          return false;
        }
        if (!(await visit(path, depth + 1))) return false;
      } else if (entry.isFile() && SUFFIXES.some((s) => entry.name.endsWith(s))) files.push(path);
    }
    return true;
  };
  await visit(root, 0);
  return files;
}

/** Adds the registry documents of the walk of `dir`, each read only when its real path lies inside the real path of `dir`. */
async function addWalked(registry: MemoryRegistry, dir: string, what: string, name: (inside: string) => string, warnings: string[], pictures: Map<string, Uint8Array>): Promise<void> {
  let root: string;
  try {
    root = await realpath(dir);
  } catch {
    warnings.push(`${what} could not be read`);
    return;
  }
  for (const file of await walkBounded(root, what, name, warnings)) {
    const shown = name(relative(root, file));
    let real: string;
    try {
      real = await realpath(file);
    } catch {
      warnings.push(`${q(shown)} could not be read`);
      continue;
    }
    if (!within(real, root)) {
      warnings.push(`${q(shown)} leads outside ${what} and was not read`);
      continue;
    }
    await addConfinedDocument(registry, real, shown, 'a catalog, definition or design system', warnings, pictures);
  }
}

/** The registry documents directly in the app's folder, each read only when its real path lies inside that folder. */
async function addConfinedTopLevel(registry: MemoryRegistry, folder: string, warnings: string[], pictures: Map<string, Uint8Array>, own?: OwnFile): Promise<void> {
  const entries = await listBounded(folder, MAX_CONFINED_ENTRIES);
  if (entries === 'unreadable') {
    warnings.push("the app's folder could not be read");
    return;
  }
  if (entries === 'too many') {
    warnings.push(`the app's folder holds more than ${MAX_CONFINED_ENTRIES} entries, so the documents beside the definition were not read; put the definition in a folder of its own`);
    return;
  }
  for (const { name } of entries) {
    if (!besideTheApp(name)) continue;
    let real: string;
    try {
      real = await realpath(join(folder, name));
    } catch {
      continue;
    }
    if (!within(real, folder)) {
      warnings.push(`${q(name)} lies outside the app's folder and was not read`);
      continue;
    }
    if (own !== undefined && real === own.path) {
      addOwn(registry, own, name, warnings);
      continue;
    }
    await addConfinedDocument(registry, real, name, 'a catalog, definition or design system', warnings, pictures);
  }
}

/**
 * Adds the files named by relative `source` hints, following the hints of
 * what they add. A hint whose path, made absolute against the folder of the
 * document that holds it, lies outside the app's folder is passed over
 * before anything on disk is looked up for it; one inside is read only when
 * its real path lies inside too.
 */
async function addConfinedHints(registry: MemoryRegistry, definition: unknown, folder: string, warnings: string[], pictures: Map<string, Uint8Array>): Promise<void> {
  const seen = new Set<string>();
  const queue: { doc: unknown; base: string }[] = [{ doc: definition, base: folder }];
  while (queue.length > 0 && seen.size < MAX_SOURCE_HINTS) {
    const { doc, base } = queue.shift()!;
    const defs = (doc as { uses?: { definitions?: unknown } } | null)?.uses?.definitions;
    if (defs === null || typeof defs !== 'object') continue;
    const carried = carriedCopies(doc);
    for (const ref of Object.values(defs as Record<string, unknown>)) {
      if (seen.size >= MAX_SOURCE_HINTS) break;
      if (answeredByCopy(carried, ref)) continue;
      const source = (ref as { source?: unknown } | null)?.source;
      if (typeof source !== 'string' || source === '') continue;
      const shown = source.length > MAX_SHOWN_HINT ? `${source.slice(0, MAX_SHOWN_HINT)}...` : source;
      const passOver = (why: string): void => {
        warnings.push(`the included definition ${q(shown)} ${why} and was not read`);
      };
      if (SCHEME.test(source) || isAbsolute(source)) {
        // Counted with the hints, so that a definition cannot fill the warnings.
        if (seen.has(`\0${source}`)) continue;
        seen.add(`\0${source}`);
        passOver(SCHEME.test(source) ? 'is an address, not a file in the app\'s folder,' : "is not a path relative to the app's folder,");
        continue;
      }
      if (!source.endsWith('.oad.json')) continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(source);
      } catch {
        continue;
      }
      const path = resolve(base, decoded);
      if (seen.has(path)) continue;
      seen.add(path);
      if (!within(path, folder)) {
        passOver("lies outside the app's folder");
        continue;
      }
      let real: string;
      try {
        real = await realpath(path);
      } catch (e) {
        warnings.push(`the included definition ${q(shown)} ${isMissing(e) ? 'does not exist' : 'could not be read'}`);
        continue;
      }
      if (!within(real, folder)) {
        passOver("leads outside the app's folder");
        continue;
      }
      const included = await addConfinedDocument(registry, real, `the included definition ${shown}`, 'a definition', warnings, pictures, true);
      if (included !== undefined) queue.push({ doc: included, base: dirname(real) });
    }
  }
}

/** Whether `path` is a folder itself, not a symbolic link to one. */
async function isRealDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** A directory of `registry` as the options give it and by its real path. */
interface Listed {
  written: string;
  real: string;
}

/** The registry of a confined load, in the order `buildRegistry` uses. With `kept`, the real path of `within`, the catalogs folder beside the app is searched only when it lies inside it. */
async function confinedRegistry(folder: string, definition: unknown, listed: readonly Listed[], warnings: string[], kept: string | undefined, hints: boolean, pictures: Map<string, Uint8Array>, ownPath?: string): Promise<MemoryRegistry> {
  try {
    await realpath(CORE_CATALOG_DIRECTORY);
  } catch {
    throw new HostError('host.registry', 'The core catalog could not be read.');
  }
  const registry = new MemoryRegistry();
  const copy = (from: MemoryRegistry): void => {
    for (const doc of from.documents()) registry.tryAdd(doc);
  };
  const core = new MemoryRegistry();
  await addWalked(core, CORE_CATALOG_DIRECTORY, 'the core catalog', (inside) => basename(inside), warnings, pictures);
  copy(core);
  await addConfinedTopLevel(registry, folder, warnings, pictures, ownPath === undefined ? undefined : { path: ownPath, definition });
  const after = new MemoryRegistry();
  const catalogs = join(dirname(folder), 'catalogs');
  if (catalogs !== folder && (kept === undefined || within(catalogs, kept)) && (await isRealDirectory(catalogs))) await addWalked(after, catalogs, 'the catalogs folder beside the app', (inside) => basename(inside), warnings, pictures);
  for (const dir of listed) await addWalked(after, dir.real, `the registry directory ${dir.written}`, (inside) => join(dir.written, inside), warnings, pictures);
  copy(after);
  if (hints) await addConfinedHints(registry, definition, folder, warnings, pictures);
  return registry;
}

function describeDiagnostics(diagnostics: readonly Diagnostic[]): string {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const shown = (errors.length > 0 ? errors : diagnostics).slice(0, 20);
  const lines = shown.map((d) => `  ${d.code} at ${d.pointer === '' ? '(the document)' : d.pointer}: ${d.message}`);
  const more = (errors.length > 0 ? errors : diagnostics).length - shown.length;
  if (more > 0) lines.push(`  and ${more} more`);
  return lines.join('\n');
}

const CAPABILITY_NAME = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*){0,16}$/;

/** The person's languages as `AppSource.languages` gives them: each a tag in canonical form, as a page's are checked. */
function readLanguages(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PAGE_LANGUAGES || !value.every((t) => typeof t === 'string' && localeSaid(t) === t)) {
    throw new HostError('host.options', `languages must be a list of 1 to ${MAX_PAGE_LANGUAGES} language tags in their canonical form, such as ar-EG or en.`);
  }
  return [...new Set(value as string[])];
}

function readWithout(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64 || !value.every((n) => typeof n === 'string' && n.length <= 256 && CAPABILITY_NAME.test(n))) {
    throw new HostError('host.options', 'without must be a list of capability aliases, such as camera, or part.alias for a part.');
  }
  return [...new Set(value as string[])];
}

/** The same error, carrying the warnings the load had noted before it failed. */
function withWarnings(e: unknown, warnings: readonly string[]): unknown {
  if (!(e instanceof HostError) || e.warnings !== undefined) return e;
  return new HostError(e.code, e.message, { ...(e.cause === undefined ? {} : { cause: e.cause }), ...(e.diagnostics === undefined ? {} : { diagnostics: e.diagnostics }), warnings: [...warnings] });
}

/** What a load read from disk, before the checks. */
interface Read {
  definition: object;
  registry: MemoryRegistry;
  warnings: string[];
  sample: SampleDocument | undefined;
  samplePath: string | undefined;
  /** How messages name the definition. */
  name: string;
}

/** Reads the definition, its registry and its sample as a load that is not confined does. */
async function readOpen(source: AppSource, path: string, limit: number, maxIncluded: number, pictures: Map<string, Uint8Array>): Promise<Read> {
  const read = await readJsonFile(path, 'definition file', 'host.definition', definitionFileBytes(limit));
  if (read === null || typeof read !== 'object' || Array.isArray(read)) throw new HostError('host.definition', `The definition file ${path} does not hold a definition object.`);
  checkIncludedCount(read, `file ${path}`, maxIncluded);
  const definition = takeApart(read, `file ${path}`, pictures);
  checkDefinitionSize(definition, limit, `file ${path}`);
  checkIncludedSize(definition, `file ${path}`, maxIncluded, limit);
  const warnings: string[] = [];
  const registry = await buildRegistry(path, definition, source.registry ?? [], warnings, source.included === undefined, pictures);

  let sample: SampleDocument | undefined;
  let samplePath: string | undefined;
  try {
    if (source.sample !== false) {
      const explicit = typeof source.sample === 'string';
      const candidate = explicit ? resolve(source.sample as string) : join(dirname(path), 'sample-data.json');
      if (explicit || existsSync(candidate)) {
        const value = await readJsonFile(candidate, 'sample document', 'host.sample');
        if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HostError('host.sample', `The sample document ${candidate} does not hold an object.`);
        sample = value as SampleDocument;
        samplePath = candidate;
      }
    }
  } catch (e) {
    throw withWarnings(e, warnings);
  }
  return { definition, registry, warnings, sample, samplePath, name: path };
}

/** Reads the definition, its registry and its sample as a confined load does. */
async function readConfined(source: AppSource, path: string, limit: number, maxIncluded: number, pictures: Map<string, Uint8Array>): Promise<Read> {
  const homes = await homeFolders();
  const name = source.definition;
  const kept = source.within === undefined ? undefined : await keptIn(source.within, homes);
  // A definition that lies elsewhere as written is not looked up at all.
  if (kept !== undefined && !within(path, kept.written) && !within(path, kept.real)) {
    throw new HostError('host.options', `The definition file ${name} lies outside the folder the apps are kept in (within), so it was not opened.`);
  }
  // Every folder is judged before any file is read.
  const listed: Listed[] = [];
  for (const written of source.registry ?? []) {
    const refuse = (wide: string): HostError => new HostError('host.options', `The registry directory ${written} is ${wide}, which is too wide to search. Name a folder that holds only registry documents.`);
    const elsewhere = (): HostError => new HostError('host.options', `The registry directory ${written} lies outside the folder the apps are kept in (within), so it was not searched.`);
    const at = resolve(written);
    if (kept !== undefined && !within(at, kept.written) && !within(at, kept.real)) throw elsewhere();
    const wide = tooWide(at, homes);
    if (wide !== undefined) throw refuse(wide);
    let real: string;
    try {
      real = await realpath(at);
    } catch (e) {
      throw new HostError('host.registry', `The registry directory ${written} ${isMissing(e) ? 'does not exist' : 'could not be read'}.`);
    }
    const wideReal = tooWide(real, homes);
    if (wideReal !== undefined) throw refuse(wideReal);
    if (kept !== undefined && !within(real, kept.real)) throw elsewhere();
    if (!(await isRealDirectory(real))) throw new HostError('host.registry', `The registry directory ${written} is not a directory.`);
    if (!listed.some((l) => l.real === real)) listed.push({ written, real });
  }
  const notOwn = (wide: string): HostError => new HostError('host.options', `The definition file ${name} is in ${wide}, which is not a folder of the app's own, so it was not read. Put the definition in a folder of its own.`);
  const wide = tooWide(dirname(path), homes);
  if (wide !== undefined) throw notOwn(wide);
  let real: string;
  try {
    real = await realpath(path);
  } catch (e) {
    throw new HostError('host.definition', `The definition file ${name} ${isMissing(e) ? 'does not exist' : 'could not be read'}.`);
  }
  // The app's folder is the folder of the definition's real path.
  const folder = dirname(real);
  const wideReal = tooWide(folder, homes);
  if (wideReal !== undefined) throw notOwn(wideReal);
  // The same real path is checked here and read below.
  if (kept !== undefined && folder !== kept.real && !within(folder, kept.real)) {
    throw new HostError('host.options', `The definition file ${name} leads outside the folder the apps are kept in (within), so it was not opened.`);
  }
  const read = await readConfinedJson(real, 'definition file', name, 'host.definition', definitionFileBytes(limit));
  if (read === null || typeof read !== 'object' || Array.isArray(read)) throw new HostError('host.definition', `The definition file ${name} does not hold a definition object.`);
  // The checks of a document that is not a definition would repeat what it holds.
  if ((read as { oad?: unknown }).oad !== OAD_VERSION) throw new HostError('host.definition', `The definition file ${name} is not an OAD ${OAD_VERSION} definition: its oad field is not "${OAD_VERSION}".`);
  checkIncludedCount(read, `file ${name}`, maxIncluded);
  const definition = takeApart(read, `file ${name}`, pictures);
  checkDefinitionSize(definition, limit, `file ${name}`);
  checkIncludedSize(definition, `file ${name}`, maxIncluded, limit);
  const warnings: string[] = [];
  const registry = await confinedRegistry(folder, definition, listed, warnings, kept?.real, source.included === undefined, pictures, real);

  let sample: SampleDocument | undefined;
  let samplePath: string | undefined;
  try {
    if (source.sample !== false) {
      const explicit = typeof source.sample === 'string';
      const shown = explicit ? (source.sample as string) : 'sample-data.json';
      const candidate = explicit ? resolve(source.sample as string) : join(folder, 'sample-data.json');
      const outside = (): HostError => new HostError('host.options', `The sample document ${shown} lies outside the app's folder, so it was not read.`);
      // A path that lies elsewhere as written is not looked up.
      if (explicit && !within(candidate, folder) && !within(candidate, dirname(path))) throw outside();
      let at: string | undefined;
      try {
        at = await realpath(candidate);
      } catch (e) {
        if (explicit) throw new HostError('host.sample', `The sample document ${shown} ${isMissing(e) ? 'does not exist' : 'could not be read'}.`);
      }
      if (at !== undefined) {
        if (!within(at, folder)) throw outside();
        const value = await readConfinedJson(at, 'sample document', shown, 'host.sample');
        if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new HostError('host.sample', `The sample document ${shown} does not hold an object.`);
        sample = value as SampleDocument;
        samplePath = candidate;
      }
    }
  } catch (e) {
    throw withWarnings(e, warnings);
  }
  return { definition, registry, warnings, sample, samplePath, name };
}

/** Reads and checks an app from disk. Every failure is a `HostError` with a message a person can act on. */
export async function loadSource(source: AppSource, bounds: LoadBounds = {}): Promise<LoadedSource> {
  const limit = bounds.definitionBytes ?? DEFAULT_DEFINITION_BYTES;
  if (!Number.isSafeInteger(limit) || limit < 1) throw new HostError('host.options', 'definitionBytes must be a whole number of bytes of at least 1.');
  if (source === null || typeof source !== 'object' || typeof source.definition !== 'string' || source.definition === '') {
    throw new HostError('host.options', 'Name the definition file to run.');
  }
  if (source.registry !== undefined && (!Array.isArray(source.registry) || !source.registry.every((d) => typeof d === 'string' && d !== ''))) {
    throw new HostError('host.options', 'registry must be a list of directory paths.');
  }
  if (source.sample !== undefined && source.sample !== false && (typeof source.sample !== 'string' || source.sample === '')) {
    throw new HostError('host.options', 'sample must be the path of a sample document, or false for none.');
  }
  if (source.data !== undefined && (typeof source.data !== 'string' || source.data === '')) throw new HostError('host.options', 'data must be a directory path.');
  if (source.confined !== undefined && typeof source.confined !== 'boolean') throw new HostError('host.options', 'confined must be true or false.');
  if (source.within !== undefined) {
    if (source.confined !== true) throw new HostError('host.options', 'within needs confined: true; it names the folder a confined load keeps to.');
    if (typeof source.within !== 'string' || source.within.length > MAX_WITHIN_LENGTH || !isAbsolute(source.within) || source.within.includes('\0')) {
      throw new HostError('host.options', `within must be the absolute path of a folder, at most ${MAX_WITHIN_LENGTH} characters.`);
    }
  }
  const maxIncluded = source.maxIncluded ?? DEFAULT_MAX_INCLUDED;
  if (typeof maxIncluded !== 'number' || !Number.isInteger(maxIncluded) || maxIncluded < 0 || maxIncluded > MAX_INCLUDED_CEILING) {
    throw new HostError('host.options', `maxIncluded must be a whole number from 0 to ${MAX_INCLUDED_CEILING}.`);
  }
  const included = source.included;
  if (included !== undefined) {
    if (!Array.isArray(included)) throw new HostError('host.options', `included must be a list of at most ${maxIncluded} definitions.`);
    if (included.length > maxIncluded) throw new HostError('host.options', `included lists ${included.length} definitions, ${included.length - maxIncluded} more than the ${maxIncluded} this host takes (${maxIncludedWords(maxIncluded)}).`);
    for (const doc of included) {
      const d = doc as { oad?: unknown; id?: unknown; version?: unknown } | null;
      if (d === null || typeof d !== 'object' || Array.isArray(d) || d.oad !== OAD_VERSION || typeof d.id !== 'string' || typeof d.version !== 'string') {
        throw new HostError('host.options', `Each of included must be an OAD ${OAD_VERSION} definition with an id and a version.`);
      }
    }
  }
  const without = readWithout(source.without);
  const languages = readLanguages(source.languages);
  const people = peopleOf(source);
  const person = people[0]!.principal;
  const config = readConfig(source.config);
  const path = resolve(source.definition);
  const confined = source.confined === true;
  if (source.assetSource !== undefined && (source.assetSource === null || typeof source.assetSource !== 'object' || typeof source.assetSource.get !== 'function')) {
    throw new HostError('host.options', 'assetSource must be an object with a get function that gives the bytes for a digest.');
  }
  const pictures = new Map<string, Uint8Array>();
  const { definition, registry, warnings, sample, samplePath, name: named } = confined ? await readConfined(source, path, limit, maxIncluded, pictures) : await readOpen(source, path, limit, maxIncluded, pictures);
  for (const doc of included ?? []) {
    const id = String((doc as { id: string }).id);
    const admitted = admit(doc, `the included definition ${q(id)}`, pictures, warnings);
    if (admitted === undefined) continue;
    if (!registry.tryAdd(admitted)) throw withWarnings(new HostError('host.options', `An included definition, ${q(id)}, has no semantic version.`), warnings);
  }

  try {
    let checked: ReturnType<typeof check>;
    try {
      checked = check(definition, registry);
    } catch (e) {
      throw new HostError('host.definition', confined ? `The definition ${named} could not be checked.` : `The definition ${named} could not be checked: ${messageOf(e)}`, confined ? {} : { cause: e });
    }
    if (!checked.ok || checked.linked === undefined) {
      throw new HostError('host.definition', `The definition ${named} does not pass its checks:\n${describeDiagnostics(checked.diagnostics)}`, { diagnostics: checked.diagnostics });
    }
    const linked = checked.linked;
    const count = includedCount(linked);
    if (count > maxIncluded) {
      throw new HostError('host.definition', `The app ${named} includes ${count} apps in all, counting the parts of its parts once each, ${count - maxIncluded} more than the ${maxIncluded} this host takes (${maxIncludedWords(maxIncluded)}).`);
    }
    const bindings = treeBindings(linked);
    const declared = bindings.map((b) => [...b.path, b.alias].join('.'));
    // Configuration only for a capability the app declares, and only for a field its contract has.
    for (const key of Object.keys(config)) {
      const at = key.lastIndexOf('.');
      const capability = key.slice(0, at);
      const field = key.slice(at + 1);
      const binding = bindings.find((b) => [...b.path, b.alias].join('.') === capability);
      if (binding === undefined) {
        throw new HostError('host.options', `The configuration value ${key} is for ${capability}, which is not a capability of this app. It declares: ${declared.length === 0 ? 'none' : declared.join(', ')}.`);
      }
      const fields = Object.keys((binding.contract.interface as { config?: Record<string, unknown> }).config ?? {}).sort();
      if (!fields.includes(field)) {
        throw new HostError('host.options', `The configuration value ${key} names ${field}, which the capability ${capability} has no setting for. Its settings are: ${fields.length === 0 ? 'none' : fields.join(', ')}.`);
      }
    }
    for (const name of without) {
      const known = name.includes('.') ? declared.includes(name) : declared.some((d) => d === name || d.endsWith(`.${name}`));
      if (!known) throw new HostError('host.options', `without names ${name}, which is not a capability of this app. It declares: ${declared.length === 0 ? 'none' : declared.join(', ')}.`);
    }
    if (sample !== undefined) {
      warnings.push(...sampleWarnings(linked, sample));
    }
    warnings.push(...(await missingPictures(linked, new AssetBytes(new Map(pictures), source.assetSource))));
    return {
      path,
      definition: linked.definition,
      linked,
      registry,
      sample,
      ...(samplePath === undefined ? {} : { samplePath }),
      dataDir: resolve(source.data ?? '.oad'),
      person,
      people,
      config,
      without,
      ...(languages === undefined ? {} : { languages }),
      warnings,
      diagnostics: checked.diagnostics.filter((d) => d.severity !== 'error'),
      assetBytes: pictures,
      ...(source.assetSource === undefined ? {} : { assetSource: source.assetSource }),
      maxIncluded,
    };
  } catch (e) {
    throw withWarnings(e, warnings);
  }
}
