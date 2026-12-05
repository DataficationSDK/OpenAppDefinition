/**
 * Drafts on disk: one folder for each app a model writes for a person, with
 * its definition, its sample document, its history and the host's data
 * directory for it.
 *
 *     <drafts>/<name>/app.oad.json           the definition
 *     <drafts>/<name>/sample-data.json       the sample document, when the app has one
 *     <drafts>/<name>/app.oad.history.json   the history of its changes
 *     <drafts>/<name>/app.oad.base.json      the document a history starts from, after a roll-over
 *     <drafts>/<name>/.oad/                  the host's data directory for it
 *     <drafts>/.pictures/<hex>               the pictures the tools keep, by digest (pictures.ts)
 *
 * A draft's definition file is the whole app: it carries the bytes of each
 * of its pictures as the `data` of its asset, with `assets` written last, so
 * that the one file can be handed to someone else. Everything else works on
 * the definition without that `data`: it is taken apart as it is read, and
 * every check, patch, history entry, digest and result has none, so that no
 * result ever holds a picture. The file is put together again as it is
 * written, from the pictures the draft carried and the ones the tools keep.
 *
 * The drafts folder is the trusted root of every read: every look is given
 * it as `within`, and nothing a caller passes is joined into a path before
 * its name is checked. A definition is accepted only when a look opens it,
 * and a definition is checked only by a look, which runs in a thread it ends
 * at a time limit: nothing here checks a definition that a look has not
 * just opened. Every write is atomic, a change that fails at any step
 * leaves the draft as it was, and operations on one draft run one at a time.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, opendir, readdir, readFile, realpath, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { FLOOR_ASSET_COUNT, FLOOR_ASSETS_DATA_CHARS, PatchError, fixedText, digestBytesSync, readPictureHeader, appendHistory, applyPatch, createHistory, deepEqualJson, digest, isAssetName, makeAssetEntry, parsePointer, splitAssets, withoutAssetData, withoutIncluded, withIncluded, copyKind, carriedCopies, findDesign, MemoryRegistry, DEFAULT_MAX_INCLUDED, MAX_INCLUDED_CEILING } from '@openappdefinition/core';
import { loadRegistryFromDirectories } from '@openappdefinition/core/node';
import type { AssetEntry, AssetSource, History, HistoryAuthor, HistoryEntry, PatchOperation } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import { catalogsUsed } from '@openappdefinition/web';
import { lockPath, takeLock } from './drafts-lock.ts';
import { droppedWords, hasUnfinished, listUnfinished, moveUnfinished, readUnfinished, removeUnfinished, trimUnfinished, unfinishedWords, writeUnfinished } from './drafts-unfinished.ts';
import type { UnfinishedRecord } from './drafts-unfinished.ts';
import { checkInThread, explainInThread, threads, timeKey, undoInThread } from './drafts-explain.ts';
import type { Explained, ThreadOptions, Timed, ToldChange } from './drafts-explain.ts';
import { MAX_THREAD_WAIT_MS, WaitBudget } from './drafts-threads.ts';
import { DraftFileError, documentText, emptyContainer, entryKind, jsonFloor, measureJson, memberFloor, moveFile, oneMember, readBounded, readBytesBounded, readJsonBounded, removeFile, removeFolder, writeAtomic } from './drafts-files.ts';
import {
  BASE_FILE,
  HISTORY_FILE,
  MAX_HISTORY_BYTES,
  MAX_ROLLED_OVER,
  OUTSIDE_INTENT,
  RESTARTED_INTENT,
  STARTED_INTENT,
  TOOLS_AUTHOR,
  asideName,
  diffPointerWork,
  headDigest,
  historyFits,
  historyText,
  nowUtc,
  readHistory,
  setAside,
  wholeEntry,
} from './drafts-history.ts';
import { DraftIndex, NO_PARTS, appDigest, draftReader, findParts, includedDefinitions, invalidPartWords, partsWords, shadowedDrafts } from './drafts-parts.ts';
import { keptSameDigestWords, planUnpack } from './drafts-unpack.ts';
import type { PicturesHeld, UnpackChoices } from './drafts-unpack.ts';
import { carriedBoundsProblem, carriedChangeLine, copyWords, carriedLine, carriedPictureDigests, hasIncluded, joinCarried, shadowLine, splitCarried, withIncludedOf, withoutPictureData } from './drafts-carried.ts';
import type { IncludedDraft, Parts } from './drafts-parts.ts';
import { DEFAULT_TIMEOUT_MS, look } from './look.ts';
import type { LookOptions, LookResult } from './look.ts';
import { DEFAULT_DEFINITION_BYTES, DEFAULT_SIZES, DIFF_POINTERS, SAMPLE_BYTES, definitionLimitProblem, limitWords, sizeBounds, sizeWords } from './sizes.ts';
import type { SizeBounds } from './sizes.ts';
import { PictureStore } from './pictures.ts';
import { coverageLines, leftBehindLines } from './languages.ts';
import type { PictureStoreOptions } from './pictures.ts';
import { assetEntries, assetWords, base64Chars, bytesOfChars, carriedDataProblem, entryDigest, pictureBoundsProblem, unheldProblem, withPictures } from './drafts-assets.ts';

export { EXPLAIN_HEAP_MB, MAX_EXPLAINING, cleanIndented, cleanLines, threads, timeKey } from './drafts-explain.ts';
export type { Explained, Timed, ToldChange } from './drafts-explain.ts';
export { MAX_THREAD_WAIT_MS, THREAD_IDLE_MS } from './drafts-threads.ts';
export { MAX_HISTORY_BYTES, MAX_HISTORY_ENTRIES, MAX_ROLLED_OVER, OUTSIDE_INTENT, RESTARTED_INTENT, STARTED_INTENT, TOOLS_AUTHOR } from './drafts-history.ts';

/** Drafts a folder holds at most. */
export const MAX_DRAFTS = 200;
/** The largest definition at the default limit, as compact JSON, in bytes: see `DEFAULT_DEFINITION_BYTES`. A draft folder's own limit is `Drafts.sizes.definitionBytes`. */
export const MAX_DEFINITION_BYTES = DEFAULT_DEFINITION_BYTES;
/** The largest definition file `documentFile` gives at the default limit, in bytes: the definition written with indentation and room for pictures. */
export const MAX_DOCUMENT_BYTES = DEFAULT_SIZES.fileBytes;
/** The largest sample document, as compact JSON, in bytes, whatever the limit of a definition. */
export const MAX_SAMPLE_BYTES = SAMPLE_BYTES;
/** Operations of one patch, at most; and the bytes its copy operations may copy in all at the default limit. */
export const MAX_PATCH_OPERATIONS = 200;
export const MAX_PATCH_COPY_BYTES = DEFAULT_SIZES.patchCopyBytes;
/** The longest intent, in characters. */
export const MAX_INTENT = 2000;

/** An app's name as a list of apps gives it: in the default language, where `meta.name` names a text. */
function listedName(definition: Record<string, unknown>): string {
  const meta = definition['meta'];
  const name = isObj(meta) ? meta['name'] : undefined;
  if (typeof name !== 'string') return '';
  try {
    return fixedText(definition as never, name, null);
  } catch {
    return name;
  }
}

/** The coverage line of a result, for an app whose texts are in more than one language; nothing for any other. */
function languageFields(definition: unknown): { languages?: string[] } {
  const lines = coverageLines(definition);
  return lines.length === 0 ? {} : { languages: lines };
}
/** The longest draft name. */
export const MAX_DRAFT_NAME = 40;
/** How deep a definition, a sample or a patch value may nest. */
export const MAX_JSON_DEPTH = 256;
/** The longest JSON pointer a patch operation or a read takes. */
export const MAX_POINTER = 2000;
/** Why a change that gives an app another id is refused, in words for a model. */
export const ID_KEPT = "The change was not made: it gives the app another id, and nothing was written. An app's id is its identity: its data and the permissions the person allowed are kept under it, so these tools never change it. Leave id as it is. For an app with another id, create a new app under another name with create_app.";

export const DEFINITION_FILE = 'app.oad.json';

/** The refusal of a patch that addresses `included`, the copies a draft's file carries. */
export const INCLUDED_KEPT = "The patch addresses included, the copies of other apps this app's file carries, so nothing was written. They came with the file and are used as they came: a change never edits them, and a change of the app keeps them as they are. To change one, take the draft apart first with unpack_app, then change the draft it becomes; Download writes the one file with its copies again.";

/** The refusal of a definition an agent writes with `included`. */
export const INCLUDED_NOT_WRITTEN = "The definition has included, copies of other apps carried in its file, so nothing was made. Copies come only with a file someone hands over, through import_app. To include an app in an app, make it a draft of its own and name it under uses.definitions.";

/** Whether a definition names other documents under `uses.definitions` or `uses.design`, or carries copies: whether Download has a carried form to write for it. */
function refersOrCarries(value: unknown): boolean {
  if (!isObj(value)) return false;
  if (hasIncluded(value)) return true;
  const uses = value['uses'];
  return isObj(uses) && ((isObj(uses['definitions']) && Object.keys(uses['definitions']).length > 0) || uses['design'] !== undefined);
}

/** Whether a patch addresses `included` at the top of the definition, by its path or its `from`. */
function addressesIncluded(patch: readonly PatchOperation[]): boolean {
  if (!Array.isArray(patch)) return false;
  return patch.some((op) => {
    if (!isObj(op)) return false;
    const at = (p: unknown): boolean => typeof p === 'string' && (p === '/included' || p.startsWith('/included/'));
    return at(op['path']) || at((op as Record<string, unknown>)['from']);
  });
}
export const SAMPLE_FILE = 'sample-data.json';
export const DATA_FOLDER = '.oad';

const NAME = /^[a-z][a-z0-9-]*$/;
/** Entries of a draft's own folder the host reads the documents beside an app from, at most: past that it reads none (`MAX_CONFINED_ENTRIES` of the host). */
const MAX_BESIDE_ENTRIES = 2000;
/** Bytes of one document beside an app the host reads, at most. */
const MAX_BESIDE_BYTES = 16 * 1024 * 1024;
/** The names of the files beside an app the host reads as registry documents. */
const BESIDE_SUFFIXES = ['.oad.json', '.oadcatalog.json', '.oaddesign.json'];

/** Names a draft cannot have: the host searches a `catalogs` folder beside every app's folder for catalogs. */
const RESERVED = new Set(['catalogs']);
const PATCH_OPS = new Set(['add', 'remove', 'replace', 'move', 'copy', 'test']);
const OP_KEYS: Readonly<Record<string, readonly string[]>> = {
  add: ['op', 'path', 'value'],
  replace: ['op', 'path', 'value'],
  test: ['op', 'path', 'value'],
  remove: ['op', 'path'],
  move: ['op', 'from', 'path'],
  copy: ['op', 'from', 'path'],
};

/** Why `name` cannot name a draft, or undefined when it can. The name itself is never repeated. */
export function draftNameProblem(name: unknown): string | undefined {
  const rule = `a name is lower-case letters, digits and hyphens, starts with a letter and is at most ${MAX_DRAFT_NAME} characters, such as "water-tracker"`;
  if (typeof name !== 'string' || name === '') return `Give the app a name: ${rule}.`;
  if (name.length > MAX_DRAFT_NAME) return `The name is ${name.length} characters long; ${rule}.`;
  if (!NAME.test(name)) return `The name has a character a name may not hold; ${rule}.`;
  if (RESERVED.has(name)) return `The name "${name}" is kept for the host's own use; choose another.`;
  return undefined;
}

/** A refusal: nothing was written, and `message` says what to do. */
/**
 * Why a draft's work was refused, in a word that names the kind of refusal
 * and nothing of the draft: kept in the record of calls beside a refused
 * call. `checks` is a definition that does not pass its checks, `sample` a
 * sample document that could not be used, and `not-open` an app that did
 * not open for another reason.
 */
export type RefusalCode =
  | 'asset'
  | 'unconfirmed'
  | 'bad-input'
  | 'bad-name'
  | 'busy'
  | 'changed-meanwhile'
  | 'checks'
  | 'exists'
  | 'full'
  | 'id-changed'
  | 'in-use'
  | 'link'
  | 'no-change'
  | 'no-history'
  | 'not-a-definition'
  | 'not-an-app'
  | 'not-json'
  | 'not-oad-file'
  | 'not-open'
  | 'not-started'
  | 'not-timed'
  | 'nothing-to-undo'
  | 'parts'
  | 'patch'
  | 'sample'
  | 'stopping'
  | 'too-large'
  | 'too-slow'
  | 'undo-failed'
  | 'unfinished'
  | 'unknown-app'
  | 'unreadable'
  | 'unwritable';

export interface DraftRefusal {
  ok: false;
  code: RefusalCode;
  message: string;
  /** The checks' diagnostics, one line each (code, pointer, message), at most 40 and a line that counts the rest. */
  diagnostics?: string[];
  /** The look's result, when the look ran and the app did not open. */
  look?: LookResult;
  /** The lines that follow the diagnostics. */
  after?: string[];
  /** The definition was kept unfinished, as create_app gave it or as the patch left it: the app is not made. */
  kept?: true;
}

/** What `changeOrMend` gives when a patch mended a definition kept unfinished and the app was made: the result of `createDraft`. */
export interface MendResult {
  ok: true;
  made: CreateResult;
}

/** One definition kept unfinished, as `unfinishedDrafts` lists it. */
export interface UnfinishedSummary {
  name: string;
  /** The app's name and version as the kept definition gives them, cleaned. */
  app?: { name: string; version: string };
  /** How many diagnostics its last check found; undefined when the last check did not get as far as the diagnostics. */
  diagnostics?: number;
  /** Why the app was not made after the last change, when that was not its diagnostics. */
  problem?: string;
  /** Why it cannot be read, when it cannot. */
  unreadable?: string;
  /** An app of the same name is in the drafts folder too. */
  appToo: boolean;
}

/** The file Download writes for a draft, as `Drafts.documentFile` gives it. */
export interface DocumentFileRead {
  ok: true;
  /** The file's text, without the `data` of any picture. */
  text: string;
  /** The SHA-256 of the text, in hex. */
  digest: string;
  version: string;
  /** How many apps the file carries in `included`. */
  included: number;
  /** How many design systems the file carries in `included`. */
  designs: number;
  /** The `id`s of the catalogs the app and its copies use, other than the format's own, once each: no file carries a catalog. */
  catalogs: string[];
  /** Why the file does not carry the apps the app includes, when the carried form could not be written. */
  notCarried?: string;
}

/** What `createDraft` takes: a draft made by a model, or one made from a file someone else wrote (`fromFile`, with the SHA-256 of its bytes). */
export interface CreateInput {
  name: string;
  definition: unknown;
  sample?: unknown;
  intent: string;
  by: HistoryAuthor;
  fromFile?: { digest: string };
}

/** The intent recorded for a draft made from a file: where it came from, with the file's digest, then what the person asked for, within `MAX_INTENT`. */
export function fileIntent(digest: string, intent: string): string {
  const head = `Made from a file whose author these tools do not know (SHA-256 ${digest.slice(0, 64)}). Asked for: `;
  let out = head;
  for (const ch of intent) {
    if (out.length + ch.length > MAX_INTENT) break;
    out += ch;
  }
  return out;
}

export interface CreateResult {
  ok: true;
  name: string;
  app: { id: string; name: string; version: string };
  look: LookResult;
  /** The assets whose picture the definition did not carry and the tools do not hold: they will not show. */
  withoutPicture?: string[];
  /** For an app whose texts are in more than one language: the line that says how much of the default language each gives. */
  languages?: string[];
  /** For a file that carries copies of the apps it includes: what it carries, and which drafts of the folder those copies stand in front of. */
  carried?: string[];
}

/** What taking a draft apart did, for a model to pass on. */
export interface UnpackResult {
  ok: true;
  name: string;
  /** The copies that became drafts: each draft's name, and the copy's name, id and version. */
  made: { name: string; label: string }[];
  /** The copies a draft of the folder already held as they came; `added` names the assets whose picture the draft was without and holds from the copy now. */
  reused: { name: string; label: string; added: string[] }[];
  /** The copies dropped for a draft of the folder with that id and version (`keepExisting`); `which`, for a draft with the copy's digest, says how it differs. */
  dropped: { name: string; label: string; which?: string }[];
  /** The design systems that stay carried, and the drafts whose files carry them. */
  designs: { label: string; in: string[] }[];
  /** For a reference of the app that a copy answered, the draft that answers it now, when it is not that copy. */
  now: string[];
}

export interface ChangeResult {
  ok: true;
  name: string;
  version: string;
  previousVersion: string;
  /** False for a change of the sample alone. */
  definitionChanged: boolean;
  /** The version was left as it was by the patch and raised by the tools. */
  versionRaised: boolean;
  /** The version the tools raised is a new major one, since the change removes something others may rely on. */
  majorRaised?: boolean;
  /** The change removes something others may rely on, and the version the patch set does not raise the major number. */
  breaking?: boolean;
  sample: 'kept' | 'replaced' | 'removed' | 'added';
  /** The change in plain words, as `renderChange` gives it, cleaned. */
  explanation?: string;
  told: ToldChange[];
  /** Why what the change widens could not be worked out; the person must then be told to review the app. */
  toldUnknown?: string;
  /** The file differed from the end of its history (changed outside these tools, or a change not finished), and the difference was recorded first. */
  recordedOutside: boolean;
  /** The history was started again before this change: rolled over at its bounds, or because it could not be read or was missing. */
  historyStarted?: { why: 'rolled-over' | 'unreadable' | 'missing'; aside?: string; detail?: string };
  look: LookResult;
  /** For an app whose texts are in more than one language: the line that says how much of the default language each gives. */
  languages?: string[];
  /** The advice when the change gave new default words to keys whose translations it left as they were. */
  leftBehind?: string[];
  /** The line when the change left a copy the file carries that nothing reaches now, or a reference no copy answers any more. */
  carried?: string;
}

export interface UndoResult {
  ok: true;
  name: string;
  undone: { intent: string; version: string; by: HistoryAuthor; at: string };
  version: string;
  /**
   * The reversal was recorded as an entry of its own instead of removing the
   * last one: since it widens what the app may do, or since whether it does
   * could not be worked out (`recordedWhy`).
   */
  recorded: boolean;
  recordedWhy?: 'widens' | 'unknown';
  explanation?: string;
  told: ToldChange[];
  toldUnknown?: string;
  recordedOutside: boolean;
  look: LookResult;
  /** The assets that came back without their picture, since the tools no longer keep it: they will not show. */
  withoutPicture?: string[];
  /** For an app whose texts are in more than one language: the line that says how much of the default language each gives. */
  languages?: string[];
}

/** What `addAsset` takes: the draft, the asset's name, the picture's bytes, and what the entry records of it. */
export interface AddAssetInput {
  name: string;
  asset: string;
  bytes: Uint8Array;
  /** The absolute http or https address the picture came from, for people. */
  source?: string;
  /** One line that credits the author and the license. */
  credit?: string;
  /** Take the place of an asset of that name. */
  replace?: boolean;
  /** The request that led to the change; default a sentence of the tools' own that names the asset. */
  intent?: string;
  by: HistoryAuthor;
}

export interface AddAssetResult {
  ok: true;
  /** The change that put the entry in, as `changeDraft` gives it. */
  change: ChangeResult;
  /** The entry as the definition holds it, without its data. */
  entry: AssetEntry;
  /** An asset of that name was there before, and this one took its place. */
  replaced: boolean;
  /** The picture's size, in bytes. */
  bytes: number;
}

export interface DraftSummary {
  name: string;
  /** The app's name and version as its definition gives them, cleaned; undefined when the file cannot be read. */
  app?: { name: string; version: string };
  problem?: string;
}

export interface DraftsOptions {
  /** The drafts folder, an absolute path. It is made, readable by its owner only, when it does not exist. */
  folder: string;
  /**
   * The largest definition the drafts hold, in bytes as compact JSON in
   * UTF-8. Default `DEFAULT_DEFINITION_BYTES` (2.5 MiB), the size every host
   * accepts. The bounds of patches, files and histories follow from it: see
   * `sizeBounds`.
   */
  maxDefinitionBytes?: number;
  /** The time limit of each look, in milliseconds. Default: the look's own. */
  lookTimeoutMs?: number;
  /**
   * The time limit for working out what a change does, in milliseconds, in
   * the thread that does it. Default: the time limit of a look. When it is
   * reached, the change is still made, and its result says that what it
   * widens could not be worked out.
   */
  explainTimeoutMs?: number;
  /** How long an operation waits for a draft another live process holds, in milliseconds, before it is refused. Default 2000. */
  lockWaitMs?: number;
  /**
   * The entry of the threads that work out what a change does, take a change
   * back and time the checks of a version; for a test that stands in for
   * them. Default: the tools' own.
   */
  threadEntry?: URL;
  /** How old a draft's lock file must be, in milliseconds, to be taken over whoever holds it. Default ten minutes. */
  lockStaleMs?: number;
  /**
   * How long the jobs of one operation wait for the threads, in milliseconds,
   * all of them together, before the next is answered as busy. An operation
   * is all that runs inside one `exclusive`, with what it calls. Default
   * `MAX_THREAD_WAIT_MS`.
   */
  threadWaitMs?: number;
  /**
   * The longest the checks of a version may take for a start, in
   * milliseconds: a time over it that a thread took as the first job it ran
   * is taken once more in that thread, and only the second is kept. Default
   * 2000, the server's own bound.
   */
  maxStartCheckMs?: number;
  /** The bounds and the clock of the kept pictures; for a test. Default: those of pictures.ts. */
  pictures?: PictureStoreOptions;
  /**
   * The most apps one app includes in all, counting the parts of its parts
   * once each, whether they are drafts or copies a file carries (the setting
   * `maxIncluded`): a whole number from 0 to `MAX_INCLUDED_CEILING` (1024).
   * Default `DEFAULT_MAX_INCLUDED` (16). Every look, start and check of a
   * draft passes it to the loader.
   */
  maxIncluded?: number;
}

/** Why `value` cannot be the setting `maxIncluded`, or undefined when it can. */
export function maxIncludedProblem(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_INCLUDED_CEILING) {
    return `The most apps one app includes (maxIncluded) must be a whole number from 0 to ${MAX_INCLUDED_CEILING}.`;
  }
  return undefined;
}

/** The bound a start's checks are held to by default, in milliseconds. */
const DEFAULT_START_CHECK_MS = 2000;

/** What one operation holds: the drafts it runs exclusive of others, and what it may still wait for the threads. */
interface Held {
  names: ReadonlySet<string>;
  budget: WaitBudget;
}

/**
 * A private copy of a draft's definition and sample document, as they were
 * read at one moment, for one start: the copy is what is looked at, timed
 * and started, so that what starts is what was timed, whatever happens to
 * the draft's own files meanwhile. `dispose` removes it.
 */
export interface StartCopy {
  definition: string;
  sample: string | false;
  /** The digest of the definition copied. */
  digest: string;
  /** The key its time is kept under: see `timeKey`. */
  key: string;
  /** The definitions of the drafts it includes, as they were when it was copied: what the host is given with it. */
  included: unknown[];
  /** The key of those parts (see `appDigest`); empty when it includes none. */
  partsKey: string;
  /** The pictures of the draft and of the drafts it includes, for assets that come to the host without `data` (see `Drafts.pictureSource`). */
  pictures: AssetSource;
  dispose(): Promise<void>;
}

/** Drafts whose reading `pagePictures` keeps, at most. */
const MAX_PAGE_READS = 4;

/** The size, time of change and identity of each path, in one text; a path that cannot be read is written as missing. */
async function stampOf(paths: readonly string[]): Promise<string> {
  const out: string[] = [];
  for (const p of paths) {
    try {
      const s = await stat(p, { bigint: true });
      out.push(`${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`);
    } catch {
      out.push('missing');
    }
  }
  return out.join(',');
}

/** How many times of checks are kept for each draft, at most: one for each definition and sample document timed last. */
const MAX_TIMES_KEPT = 8;

type Refusable<T> = T | DraftRefusal;

function refusal(code: RefusalCode, message: string, extra: Partial<DraftRefusal> = {}): DraftRefusal {
  return { ok: false, code, message, ...extra };
}

/** Whether a write was made; a write the folder refuses is false, never thrown. */
async function written(write: () => Promise<void>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch {
    return false;
  }
}

/** The refusal for a write the folder did not take: nothing of the change was kept. */
function unwritable(folder: string, creating = false): DraftRefusal {
  if (creating) return refusal('unwritable', `The app could not be written to the drafts folder (${terminalText(folder, 300)}), so nothing was made. The person can check that the folder can be written to.`);
  return refusal('unwritable', `The change could not be written to the drafts folder (${terminalText(folder, 300)}), so the app was left as it was. The person can check that the folder can be written to.`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Whether `path` is a folder, not a link, that holds no entries at all: in the drafts folder, such a folder is not an app, and its name is free. */
async function emptyFolder(path: string): Promise<boolean> {
  if ((await entryKind(path)) !== 'folder') return false;
  try {
    const dir = await opendir(path);
    try {
      return (await dir.read()) === null;
    } finally {
      await dir.close().catch(() => {});
    }
  } catch {
    return false;
  }
}

/** The diagnostics of a look as lines, each with its code, pointer and message, at most `max` and a count of the rest. */
export function diagnosticLines(diagnostics: readonly unknown[], max = 40): string[] {
  const lines = diagnostics.slice(0, max).map((d) => {
    const o = isObj(d) ? d : {};
    const code = terminalText(o['code'] ?? 'problem', 120);
    const pointer = terminalText(o['pointer'] === '' ? '(the whole document)' : (o['pointer'] ?? ''), 300);
    return `${code} at ${pointer}: ${terminalText(o['message'] ?? '', 600)}`;
  });
  if (diagnostics.length > max) lines.push(`and ${diagnostics.length - max} more diagnostics`);
  return lines;
}

/**
 * How old a private copy in a draft's folder must be, in milliseconds, for a
 * start, a change or a reversal to remove it: ten minutes, far longer than
 * any of them keeps one. Only a process that was ended before it could
 * remove its copy leaves one that long.
 */
export const STALE_COPY_MS = 10 * 60_000;
/** Private copies removed at most by one start, change or reversal. */
export const MAX_STALE_REMOVED = 64;
/** Entries of a draft's folder looked at, at most, for private copies to remove. */
const MAX_SWEPT_ENTRIES = 2000;
/** The name of a private copy of a draft's file, as a start, a change or a reversal makes one. */
const COPY_NAME = /^\.(?:start|candidate)-[0-9a-f]{16}\.(?:oad|sample)\.json$/;

/**
 * Removes private copies older than `STALE_COPY_MS` from a draft's folder,
 * by their time of last change, so that one another process made a moment
 * ago is never touched: at most `MAX_STALE_REMOVED` at a time. A copy that
 * cannot be removed is left; nothing else in the folder is touched.
 */
async function removeStaleCopies(folder: string): Promise<void> {
  const now = Date.now();
  let seen = 0;
  let removed = 0;
  try {
    for await (const entry of await opendir(folder)) {
      if (++seen > MAX_SWEPT_ENTRIES || removed >= MAX_STALE_REMOVED) break;
      if (!entry.isFile() || !COPY_NAME.test(entry.name)) continue;
      const path = join(folder, entry.name);
      try {
        const s = await lstat(path);
        if (!s.isFile() || now - s.mtimeMs < STALE_COPY_MS) continue;
        removed++;
        await removeFile(path);
      } catch {
        // A copy that cannot be removed now is tried again by the next start or change.
      }
    }
  } catch {
    // A folder that cannot be read is no reason to refuse the work.
  }
}

/** A private copy of a draft's file, by its path, and the path of the draft's own file it stands for. */
type CopyOf = readonly [copy: string, own: string];

/** `text` with each private copy named as the draft's own file: by its path, and by its base name, as a look names a file of its folder. */
function ownNames(text: string, copies: readonly CopyOf[]): string {
  let out = text;
  for (const [copy, own] of copies) out = out.split(copy).join(own).split(basename(copy)).join(basename(own));
  return out;
}

/** `value` with every text in it named as `ownNames` does; `value` itself when no text names a copy. */
function withOwnNames<T>(value: T, copies: readonly CopyOf[]): T {
  if (copies.length === 0) return value;
  const json = JSON.stringify(value) ?? '';
  if (!copies.some(([copy]) => json.includes(basename(copy)))) return value;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return ownNames(v, copies);
    if (Array.isArray(v)) return v.map(walk);
    if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/**
 * What a refused look was for, to say it: the draft, the definition looked
 * at in words, and the work refused. A start writes nothing; a change or a
 * reversal that is refused writes nothing either.
 */
interface LookFor {
  name: string;
  what: string;
  work: 'start' | 'create' | 'mend' | 'change' | 'undo';
}

/**
 * Why a look did not open the app, as a refusal that says what to do next.
 * A look that failed on reading the sample document blames the sample, not
 * the definition. The look's words must already name the draft's own files.
 */
function lookRefusal(result: LookResult, tried: LookFor, parts: Parts = NO_PARTS): DraftRefusal {
  const outcome = tried.work === 'start' ? 'the app was not started' : tried.work === 'mend' ? 'the app was not made' : 'nothing was written';
  if (result.diagnostics !== undefined && result.diagnostics.length > 0) {
    // An included draft that does not pass its checks is named, with what to fix first.
    const invalid = invalidPartWords(result.diagnostics, parts, outcome);
    if (invalid !== undefined) return refusal('parts', invalid, { diagnostics: diagnosticLines(result.diagnostics), look: result });
    const fix = tried.work === 'start' ? 'Fix each diagnostic below with change_app and open the app again' : 'Fix each diagnostic below and try again';
    return refusal('checks', `${tried.what} does not pass its checks, so ${outcome}. ${fix}; the guide topic "mistakes" explains the common ones.`, { diagnostics: diagnosticLines(result.diagnostics), look: result });
  }
  const failure = terminalText(result.failure ?? 'the look gave no reason', 1500);
  // Every way the host refuses a sample document names its file, and nothing else a look refuses does.
  if (result.failure !== undefined && result.failure.includes(SAMPLE_FILE)) {
    const replace = 'A change_app with the patch [] and a new sample replaces it, and one with null as sample removes it';
    const words: Record<LookFor['work'], string> = {
      start: `The sample document of "${tried.name}" as it is now could not be used, so ${outcome}: ${failure} ${replace}.`,
      create: `The sample document could not be used, so ${outcome}: ${failure}`,
      mend: `The sample document of "${tried.name}" could not be used with this definition, so ${outcome}: ${failure} ${replace}.`,
      change: `The sample document of "${tried.name}" could not be used with the changed definition, so ${outcome}: ${failure} Call change_app again with a new sample to replace it, or with null as sample to remove it.`,
      undo: `The sample document of "${tried.name}" could not be used with the app as it was before the last change, so ${outcome}: ${failure} ${replace}; then call undo_change again.`,
    };
    return refusal('sample', words[tried.work], { look: result });
  }
  return refusal('not-open', `${tried.what} did not open, so ${outcome}: ${failure}`, { look: result });
}

/** What a thread that loads a definition is given of its parts: the definitions included and their key; nothing when there are none. */
function partsInput(p: Parts | { included: unknown[]; partsKey: string }): { included?: unknown[]; parts?: string } {
  const included = 'drafts' in p ? includedDefinitions(p) : p.included;
  const key = 'drafts' in p ? p.key : p.partsKey;
  // An app that includes no draft may still carry copies in its file: the key names them.
  if (included.length === 0) return key === '' ? {} : { parts: key };
  return { included, parts: key };
}

function inputProblem(field: string, problem: string): DraftRefusal {
  return refusal('bad-input', `${field} ${problem}`);
}

/** Checks a JSON object given as input: its shape, its size and its depth. */
/**
 * How large a value is as compact JSON, in a person's words: its size when it
 * can be written out within `cap` bytes, and "more than" the cap otherwise,
 * so that a value far past a limit is never written out to be measured.
 */
function jsonSizeWords(value: unknown, cap: number): string {
  if (jsonFloor(value, cap).fit === 'ok') {
    try {
      const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
      if (bytes <= cap) return sizeWords(bytes);
    } catch {
      // Not JSON data: said as more than the cap below.
    }
  }
  return `more than ${limitWords(cap)}`;
}

function checkObject(value: unknown, field: string, max: number): Refusable<{ ok: true; text: string }> {
  if (!isObj(value)) return inputProblem(field, 'must be a JSON object.');
  const m = measureJson(value, max, MAX_JSON_DEPTH);
  if (m.fit === 'large') return inputProblem(field, `is ${jsonSizeWords(value, 4 * max)} as JSON, more than the ${limitWords(max)} a draft holds. Make it smaller.`);
  if (m.fit === 'deep') return inputProblem(field, `is nested more than ${MAX_JSON_DEPTH} levels deep.`);
  if (m.fit !== 'ok') return inputProblem(field, 'holds a value that is not JSON data.');
  return { ok: true, text: m.text };
}

function checkIntent(intent: unknown): DraftRefusal | undefined {
  if (typeof intent !== 'string' || intent.trim() === '') return inputProblem('intent', 'must say in a sentence what the person asked for, such as "Count glasses of water against a daily goal".');
  if (intent.length > MAX_INTENT) return inputProblem('intent', `is ${intent.length} characters long; it is at most ${MAX_INTENT}.`);
  return undefined;
}

function checkAuthor(by: unknown): HistoryAuthor | DraftRefusal {
  if (!isObj(by) || (by['kind'] !== 'person' && by['kind'] !== 'agent') || typeof by['id'] !== 'string' || by['id'] === '' || by['id'].length > 200) return refusal('bad-input', 'The author of a change must be { kind: "person" | "agent", id } with an id of at most 200 characters.');
  return { kind: by['kind'], id: by['id'] };
}

/** Why a patch cannot be used, checked by shape and count before anything of it is applied. */
function checkPatch(patch: unknown, sizes: SizeBounds): DraftRefusal | undefined {
  if (!Array.isArray(patch)) return inputProblem('patch', 'must be a list of JSON Patch operations, such as [{ "op": "replace", "path": "/meta/name", "value": "Water" }].');
  if (patch.length > MAX_PATCH_OPERATIONS) return inputProblem('patch', `has ${patch.length} operations; a patch has at most ${MAX_PATCH_OPERATIONS}. Make the change in smaller steps.`);
  for (let i = 0; i < patch.length; i++) {
    const op: unknown = patch[i];
    if (!isObj(op) || typeof op['op'] !== 'string' || !PATCH_OPS.has(op['op'])) return inputProblem('patch', `operation ${i} must be an object whose op is add, remove, replace, move, copy or test.`);
    const keys = OP_KEYS[op['op']]!;
    for (const k of Object.keys(op)) if (!keys.includes(k)) return inputProblem('patch', `operation ${i} (${op['op']}) has a member ${terminalText(k, 40)} it does not take; it takes ${keys.join(', ')}.`);
    for (const k of keys) if (!Object.hasOwn(op, k)) return inputProblem('patch', `operation ${i} (${op['op']}) needs ${k}.`);
    for (const k of ['path', 'from']) {
      if (!keys.includes(k)) continue;
      const v = op[k];
      if (typeof v !== 'string' || v.length > MAX_POINTER) return inputProblem('patch', `operation ${i}: ${k} must be a JSON pointer of at most ${MAX_POINTER} characters, such as "/state/goal".`);
    }
  }
  const m = measureJson(patch, sizes.patchBytes, MAX_JSON_DEPTH);
  if (m.fit !== 'ok') return inputProblem('patch', m.fit === 'large' ? `is ${jsonSizeWords(patch, 2 * sizes.patchBytes)} as JSON, more than the ${limitWords(sizes.patchBytes)} a patch may be. Make the change in smaller steps.` : m.fit === 'deep' ? `holds a value nested more than ${MAX_JSON_DEPTH} levels deep.` : 'holds a value that is not JSON data.');
  return undefined;
}

/** The value at a parsed pointer, by own members only; undefined when there is none. */
function valueAt(doc: unknown, tokens: readonly string[]): unknown {
  let cur: unknown = doc;
  for (const t of tokens) {
    if (Array.isArray(cur)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(t)) return undefined;
      cur = cur[Number(t)];
    } else if (isObj(cur)) {
      if (!Object.hasOwn(cur, t)) return undefined;
      cur = cur[t];
    } else return undefined;
  }
  return cur;
}

/**
 * The members of every object and list a change at `tokens` copies: the
 * document and each container on the way to the parent of what it changes,
 * as far as they exist. Counting an object's members takes a step for each.
 */
function chainMembers(doc: unknown, tokens: readonly string[]): number {
  let n = 0;
  let cur: unknown = doc;
  for (let j = 0; j < tokens.length; j++) {
    if (Array.isArray(cur)) n += cur.length;
    else if (isObj(cur)) n += Object.keys(cur).length;
    else break;
    if (j < tokens.length - 1) cur = valueAt(cur, [tokens[j]!]);
  }
  return n;
}

function pointerTokens(pointer: string): string[] | undefined {
  try {
    return parsePointer(pointer);
  } catch {
    return undefined;
  }
}

/**
 * The work of copying one member of an object or list, in the units of
 * `SizeBounds.patchWork`, the work a patch may cost to keep its bounds. Core's `applyPatch` copies every object and list on the
 * path of an operation, member by member, which costs about as much for each
 * member as `jsonFloor` walking this many bytes; so a patch within its work
 * copies at most `patchWork / MEMBER_COPY_WORK` members.
 */
export const MEMBER_COPY_WORK = 64;

/**
 * The most a history entry's diff may write as JSON pointers, in
 * characters, as `diffPointerWork` sums it over both versions: see
 * `DIFF_POINTERS`. A change past it, or past `DIFF_WORK`, is recorded as the
 * whole document. Under them the diff takes a few hundred milliseconds and a
 * few tens of MiB at worst.
 */
export const MAX_DIFF_POINTERS = DIFF_POINTERS;

/**
 * Applies a checked patch one operation at a time, holding the document to
 * the bounds of a definition after every operation, so that no sequence of
 * operations makes it grow past them. The value a copy or a move takes is
 * measured before the operation is made, and refused unless it fits; what
 * copy operations copy is also bounded in all. The size is followed as the
 * floor `jsonFloor` gives, changed by the floor of what each operation puts
 * in and takes out, so each operation costs the size of the parts it
 * touches and not of the whole document; how deep the document nests is the
 * depth at which each operation puts its value plus the value's own depth.
 * The members of the objects and lists each operation copies are counted as
 * work too; `copiedMembers` is their number.
 */
export function applyBounded(doc: unknown, patch: readonly PatchOperation[], sizes: SizeBounds = DEFAULT_SIZES): Refusable<{ ok: true; document: unknown; copiedMembers: number }> {
  const maxBytes = sizes.definitionBytes;
  const maxWork = sizes.patchWork;
  const maxCopy = sizes.patchCopyBytes;
  const holds = `the ${limitWords(maxBytes)} a draft holds`;
  let cur = doc;
  let copied = 0;
  let work = 0;
  let copiedMembers = 0;
  const start = jsonFloor(doc, maxBytes);
  if (start.fit !== 'ok') return refusal('too-large', `The definition is ${jsonSizeWords(doc, 4 * maxBytes)} as JSON, more than ${holds}, so no patch is applied to it.`);
  let size = start.size;
  for (let i = 0; i < patch.length; i++) {
    const op = patch[i]!;
    const where = terminalText('path' in op ? op.path : '', 200) || '(the whole document)';
    const named = `operation ${i} (${op.op} ${where})`;
    const no = (why: string): DraftRefusal => refusal('patch', `The patch was not applied: ${named} ${why} Nothing was written.`);
    /** The floor and depth of a part, its walk counted as work; a part that does not fit refuses the patch. */
    const measure = (value: unknown, limit = maxBytes): { size: number; depth: number } | DraftRefusal => {
      const f = jsonFloor(value, Math.min(limit, maxWork - work));
      if (f.fit === 'not-json') return no('takes a value that is not JSON data.');
      if (f.fit !== 'ok') return work + limit > maxWork ? no('would take more work to check than one patch may: it puts in, takes out or moves large parts again and again. Make the change in smaller steps.') : no(`puts in a value larger than ${holds} as JSON.`);
      work += f.size;
      return { size: f.size, depth: f.depth };
    };
    const tokens = pointerTokens(op.path);
    const fromTokens = op.op === 'copy' || op.op === 'move' ? pointerTokens(op.from) : [];
    if (tokens === undefined || fromTokens === undefined) return no(`has ${tokens === undefined ? 'a path' : 'a from'} that is not a JSON pointer; a pointer starts with a slash, such as "/state/goal".`);
    // A copy or a move: the value it takes is measured before anything of it is made.
    let taken: { size: number; depth: number } | undefined;
    if (op.op === 'copy' || op.op === 'move') {
      const value = valueAt(cur, fromTokens);
      if (value !== undefined) {
        if (op.op === 'copy') {
          const m = measureJson(value, Math.min(maxCopy - copied, maxBytes), MAX_JSON_DEPTH);
          if (m.fit === 'large') return no(`would copy more than ${limitWords(maxCopy)}, with the copies before it, the most one patch copies.`);
          if (m.fit === 'deep') return no(`copies a value nested more than ${MAX_JSON_DEPTH} levels deep.`);
          if (m.fit !== 'ok') return no('copies a value that is not JSON data.');
          copied += Buffer.byteLength(m.text, 'utf8');
        }
        const t = measure(value);
        if ('ok' in t) return t;
        if (tokens.length + t.depth > MAX_JSON_DEPTH) return no(`would nest the definition more than ${MAX_JSON_DEPTH} levels deep, more than a draft holds.`);
        taken = t;
      }
    }
    // Core's applyPatch copies every object and list on the way to what an operation changes, member by member: those
    // members are counted as work before each copy is made, and a patch that would pass its work is refused first.
    const spend = (members: number): DraftRefusal | undefined => {
      if (work + members * MEMBER_COPY_WORK > maxWork) return no('does too much work on a large object or list, with any operations before it: each operation copies every object and list on its path, and these have many members. Replace the object or list once with all the changes in its value, or split the patch into smaller patches.');
      work += members * MEMBER_COPY_WORK;
      copiedMembers += members;
      return undefined;
    };
    const sameplace = JSON.stringify(fromTokens) === JSON.stringify(tokens);
    // A move takes the value out at from first: what is left is worked out here to follow the size, and is copied too.
    let left: unknown;
    if (op.op === 'move' && taken !== undefined && !sameplace) {
      const over = spend(chainMembers(cur, fromTokens));
      if (over !== undefined) return over;
      try {
        left = applyPatch(cur, [{ op: 'remove', path: op.from }]);
      } catch {
        // The move itself fails the same way below, with its own words.
        left = undefined;
      }
    }
    const copies =
      op.op === 'add' || op.op === 'replace' || op.op === 'remove' || op.op === 'copy'
        ? chainMembers(cur, tokens)
        : op.op === 'move' && left !== undefined
          ? chainMembers(cur, fromTokens) + chainMembers(left, tokens)
          : 0;
    const over = spend(copies);
    if (over !== undefined) return over;
    // The parts the operation takes out, as they are before it is made.
    const parentOf = (d: unknown, t: readonly string[]): unknown => valueAt(d, t.slice(0, -1));
    const key = tokens[tokens.length - 1] ?? '';
    let next: unknown;
    try {
      next = applyPatch(cur, [op]);
    } catch (e) {
      const why = e instanceof PatchError ? e.message.replace(/^operation 0: /, '') : 'it could not be applied';
      return refusal('patch', `The patch was not applied: ${named} failed: ${terminalText(why, 400)}. Nothing was written. Read the app with read_app to see the paths as they are now.`);
    }
    /** How the floor changes when `value` (of floor `put`) is put at `tokens` of `into`; a first member brings no comma. */
    const putDelta = (into: unknown, put: number): number | DraftRefusal => {
      const parent = parentOf(into, tokens);
      const first = emptyContainer(parent) ? 1 : 0;
      if (Array.isArray(parent)) return put + memberFloor(key, true) - first;
      if (isObj(parent) && Object.hasOwn(parent, key)) {
        const old = measure(parent[key]);
        return 'ok' in old ? old : put - old.size;
      }
      return put + memberFloor(key, false) - first;
    };
    let placed: number | undefined;
    if (op.op === 'add' || op.op === 'replace' || op.op === 'copy') {
      const put = op.op === 'copy' ? taken : measure(op.value);
      if (put === undefined) return no('takes a value that is not there.');
      if ('ok' in put) return put;
      if (tokens.length === 0) size = put.size;
      else if (op.op === 'replace') {
        const old = measure(valueAt(cur, tokens));
        if ('ok' in old) return old;
        size += put.size - old.size;
      } else {
        const d = putDelta(cur, put.size);
        if (typeof d !== 'number') return d;
        size += d;
      }
      placed = tokens.length + put.depth;
    } else if (op.op === 'remove') {
      if (tokens.length === 0) return no('removes the whole definition.');
      const old = measure(valueAt(cur, tokens));
      if ('ok' in old) return old;
      const parent = parentOf(cur, tokens);
      size -= old.size + memberFloor(key, Array.isArray(parent)) - (oneMember(parent) ? 1 : 0);
    } else if (op.op === 'move' && left !== undefined && taken !== undefined) {
      // A move takes the value out at from and puts it in at path of what is left: the value's own floor cancels.
      const fromKey = fromTokens[fromTokens.length - 1] ?? '';
      const fromParent = parentOf(cur, fromTokens);
      size -= memberFloor(fromKey, Array.isArray(fromParent)) - (oneMember(fromParent) ? 1 : 0);
      if (tokens.length === 0) size = taken.size;
      else {
        const d = putDelta(left, 0);
        if (typeof d !== 'number') return d;
        size += d;
      }
      placed = tokens.length + taken.depth;
    }
    if (size > maxBytes) return no(`would make the definition at least ${sizeWords(size)} as JSON, more than ${holds}.`);
    if (placed !== undefined && placed > MAX_JSON_DEPTH) return no(`would nest the definition more than ${MAX_JSON_DEPTH} levels deep, more than a draft holds.`);
    cur = next;
  }
  return { ok: true, document: cur, copiedMembers };
}

/** The version with its last number raised by one: 1.0.0 becomes 1.0.1. Undefined for a version without a number. */
export function raiseVersion(version: string): string | undefined {
  const m = /(\d+)(\D*)$/.exec(version);
  if (m === null) return undefined;
  const next = (BigInt(m[1]!) + 1n).toString();
  return `${version.slice(0, m.index)}${next}${m[2]!}`;
}

const SEMVER = /^(0|[1-9]\d{0,15})\.(0|[1-9]\d{0,15})\.(0|[1-9]\d{0,15})(?:-([0-9A-Za-z.-]{1,100}))?(?:\+[0-9A-Za-z.-]{1,100})?$/;

/** Semver order of two versions: negative, zero or positive; undefined when either is not a semantic version. */
export function compareVersions(a: string, b: string): number | undefined {
  const x = SEMVER.exec(a);
  const y = SEMVER.exec(b);
  if (x === null || y === null) return undefined;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d;
  }
  const [p, q] = [x[4], y[4]];
  if (p === q) return 0;
  if (p === undefined) return 1;
  if (q === undefined) return -1;
  const ps = p.split('.');
  const qs = q.split('.');
  for (let i = 0; i < Math.max(ps.length, qs.length); i++) {
    const [u, v] = [ps[i], qs[i]];
    if (u === undefined) return -1;
    if (v === undefined) return 1;
    const [nu, nv] = [/^\d+$/.test(u), /^\d+$/.test(v)];
    if (nu && nv && Number(u) !== Number(v)) return Number(u) - Number(v);
    if (nu !== nv) return nu ? -1 : 1;
    if (u !== v) return u < v ? -1 : 1;
  }
  return 0;
}

/** The highest of `current` and the semantic versions in `others`; `current` itself when it is not a semantic version. */
export function highestVersion(current: string, others: readonly string[]): string {
  let best = current;
  if (compareVersions(current, current) === undefined) return current;
  for (const v of others) if ((compareVersions(v, best) ?? 0) > 0) best = v;
  return best;
}

/** The next major version of a semantic version: 1.4.2 becomes 2.0.0. Undefined for a version that is not one. */
export function raiseMajor(version: string): string | undefined {
  const m = SEMVER.exec(version);
  return m === null ? undefined : `${BigInt(m[1]!) + 1n}.0.0`;
}

/** Whether the major number of `version` is above that of `previous`; false when either is not a version. */
export function majorAbove(version: string, previous: string): boolean {
  const a = SEMVER.exec(version);
  const b = SEMVER.exec(previous);
  return a !== null && b !== null && BigInt(a[1]!) > BigInt(b[1]!);
}

interface DraftFiles {
  folder: string;
  definition: string;
  sample: string;
  history: string;
  base: string;
  data: string;
}

/** A definition as read from a draft: its value, its digest and its version. */
interface Current {
  value: Record<string, unknown>;
  digest: string;
  version: string;
  /** The file's text as it was read, with the pictures it carries. */
  text: string;
  /** The bytes of the pictures the file carries, by digest. */
  bytes: ReadonlyMap<string, Uint8Array>;
}

/** The drafts in one folder. Open it with `openDrafts`. */
export class Drafts {
  /** The drafts folder, by its real path. */
  readonly folder: string;
  /** The bounds of this folder's drafts, which follow from its limit of a definition. */
  readonly sizes: Readonly<SizeBounds>;
  private readonly lookTimeoutMs: number | undefined;
  /** The digest of the last definition a look opened in this process, for each draft. */
  private readonly looked = new Map<string, string>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly held = new AsyncLocalStorage<Held>();
  private listCache = new Map<string, { key: string; summary: DraftSummary }>();
  private readonly explainTimeoutMs: number;
  private explainsRunning = 0;
  /** For each draft whose lock file this store holds, whether it still does. */
  private readonly locks = new Map<string, () => Promise<boolean>>();
  private readonly lockWaitMs: number | undefined;
  private readonly lockStaleMs: number | undefined;
  private readonly threadEntry: URL | undefined;
  /** How long the checks of a definition with its sample document took in a thread, for each draft, by the key of what was timed; or that they could not be timed in time. */
  private readonly checkTimes = new Map<string, Map<string, number | 'not-in-time'>>();
  /** For each draft, the digest of its definition and the key of its files as this store read them last for a start or a look. */
  private readonly lastRead = new Map<string, { digest: string; key: string }>();
  private readonly threadWaitMs: number | undefined;
  private readonly maxStartCheckMs: number;
  /** Aborted once the store's threads are ended: each still running is ended at once, and none is started after. */
  private readonly ending = new AbortController();
  /** The id of each draft's definition, for finding the drafts an app includes. */
  private readonly index: DraftIndex;
  /** The pictures kept for the whole drafts folder. */
  readonly pictures: PictureStore;
  /** The most apps one app includes in all (the setting `maxIncluded`). */
  readonly maxIncluded: number;

  constructor(folder: string, options: DraftsOptions) {
    this.folder = folder;
    this.sizes = sizeBounds(options.maxDefinitionBytes ?? DEFAULT_DEFINITION_BYTES);
    this.lookTimeoutMs = options.lookTimeoutMs;
    this.explainTimeoutMs = options.explainTimeoutMs ?? options.lookTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.lockWaitMs = options.lockWaitMs;
    this.lockStaleMs = options.lockStaleMs;
    this.threadEntry = options.threadEntry;
    this.threadWaitMs = options.threadWaitMs;
    this.maxStartCheckMs = options.maxStartCheckMs ?? DEFAULT_START_CHECK_MS;
    const most = options.maxIncluded ?? DEFAULT_MAX_INCLUDED;
    const mostProblem = maxIncludedProblem(most);
    if (mostProblem !== undefined) throw new TypeError(mostProblem);
    this.maxIncluded = most;
    this.index = new DraftIndex(folder, this.sizes, most);
    this.pictures = new PictureStore(folder, options.pictures);
  }

  /** What `pagePictures` read last, by draft, most recently used last. */
  private readonly pageRead = new Map<string, { stamp: string; partFiles: string[]; definition: Record<string, unknown>; parts: Parts; source: AssetSource }>();

  /**
   * The text of a draft's file for `definition`: put together with the
   * pictures of `own` and of the kept pictures, `assets` last. `missing`
   * names the entries left without their picture.
   */
  private async fileOf(definition: Record<string, unknown>, own: ReadonlyMap<string, Uint8Array> = new Map()): Promise<{ text: string; missing: string[] }> {
    const sources = [(d: string) => own.get(d), (d: string) => this.pictures.get(d)];
    const joined = await withPictures(definition, sources);
    // The copies the file carries go back with their pictures, after the app's own, and `included` last.
    if (!hasIncluded(joined.definition)) return { text: documentText(joined.definition, this.sizes.fileBytes), missing: joined.missing };
    // A file that carries copies has the room of the copies too.
    const carried = (await joinCarried(joined.definition, sources)).definition;
    return { text: documentText(withIncludedOf(carried, carried), this.sizes.definitionFileBytes), missing: joined.missing };
  }

  /** Whether the bytes of the picture with `digest` are in `own` or kept. */
  private heldIn(own: ReadonlyMap<string, Uint8Array>): (digest: string) => Promise<boolean> {
    return async (d) => own.has(d) || (await this.pictures.has(d));
  }

  /** The bytes of each picture `definition` names that `own` or the kept pictures hold, by digest. */
  private async picturesOf(definition: unknown, own: ReadonlyMap<string, Uint8Array> = new Map()): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    for (const entry of Object.values(assetEntries(definition))) {
      const d = entryDigest(entry);
      if (d === undefined || out.has(d)) continue;
      const bytes = own.get(d) ?? (await this.pictures.get(d));
      if (bytes !== undefined) out.set(d, bytes);
    }
    return out;
  }

  /**
   * The drafts `definition` includes, as they are now, found in this drafts
   * folder (see drafts-parts.ts); a refusal that says why they cannot be,
   * and that `outcome` followed. `owner` is the draft the definition is of.
   */
  async partsOf(definition: unknown, owner: string, outcome = 'nothing was written'): Promise<Refusable<{ ok: true; parts: Parts }>> {
    const found = await findParts(this.index, definition, owner);
    return found.ok ? found : refusal('parts', partsWords(found, outcome));
  }

  /**
   * What a draft's file carries, for a model: the line that names the
   * copies, and the sentence for copies that stand in front of other drafts
   * with their id. Empty when the file carries nothing.
   */
  async carriedLines(name: string, definition: Record<string, unknown>, parts: Parts): Promise<string[]> {
    if (!hasIncluded(definition)) return [];
    const lines: string[] = [];
    const line = carriedLine(definition, name);
    if (line !== undefined) lines.push(line);
    const shadow = shadowLine(await shadowedDrafts(this.index, definition, parts, name), name);
    if (shadow !== undefined) lines.push(shadow);
    return lines;
  }

  /** The sentence for copies a draft's file carries that stand in front of other drafts, for an answer that opens or reads it; undefined when there are none or it cannot be read. */
  async shadowOf(name: string): Promise<string | undefined> {
    const cur = await this.current(this.files(name), name);
    if (!cur.ok || !hasIncluded(cur.current.value)) return undefined;
    const found = await this.partsOf(cur.current.value, name);
    if (!found.ok) return undefined;
    return shadowLine(await shadowedDrafts(this.index, cur.current.value, found.parts, name), name);
  }

  /**
   * Where this store's jobs run, how long each waits for a thread (inside an
   * `exclusive`, what is left of the operation's budget), and the time over
   * which a thread's first timing is taken again.
   */
  private threadOptions(): ThreadOptions {
    const budget = this.held.getStore()?.budget;
    return {
      signal: this.ending.signal,
      retimeOverMs: this.maxStartCheckMs,
      ...(this.threadEntry === undefined ? {} : { entry: this.threadEntry }),
      ...(this.threadWaitMs === undefined ? {} : { waitMs: this.threadWaitMs }),
      ...(budget === undefined ? {} : { budget }),
    };
  }

  /**
   * How long the checks of the definition with `digest` and a sample
   * document took in a thread of this process, in milliseconds;
   * 'not-in-time' when that thread was ended, or failed, before it said;
   * undefined when nothing is known. `key` names the sample document as
   * `timeKey` does; left out, it is the one this store read last with this
   * definition, for a start, by `ensureLooked`, or as a change it made
   * wrote it. The host checks a
   * definition and its sample again on the caller's thread as it starts it,
   * for about as long.
   */
  checkTime(name: string, digest: string, key?: string): number | 'not-in-time' | undefined {
    const read = this.lastRead.get(name);
    const k = key ?? (read !== undefined && read.digest === digest ? read.key : undefined);
    if (k === undefined || !k.startsWith(`${digest} `)) return undefined;
    return this.checkTimes.get(name)?.get(k);
  }

  /**
   * Keeps what a thread said of a timing asked for the files whose key is
   * `asked`: a time only when the thread loaded what it was asked to, and
   * 'not-in-time' when it was ended or failed before it said. A job that got
   * no thread in time, or was stopped by closing, is not a timing of
   * anything, and nothing is kept. Gives what is known of `asked` now.
   */
  private keepTime(name: string, asked: string, timed: Timed): number | Exclude<Timed, { ms: number }> {
    let kept: number | 'not-in-time';
    if (typeof timed === 'object') {
      if (timed.key !== asked) return 'changed';
      kept = timed.ms;
    } else if (timed === 'not-in-time') kept = timed;
    else return timed;
    let times = this.checkTimes.get(name);
    if (times === undefined) {
      times = new Map();
      this.checkTimes.set(name, times);
    }
    times.delete(asked);
    times.set(asked, kept);
    for (const old of times.keys()) {
      if (times.size <= MAX_TIMES_KEPT) break;
      times.delete(old);
    }
    return kept;
  }

  /**
   * Makes a private copy of the draft's definition and sample document as
   * they are now, in the draft's folder, for one start, and makes sure a look
   * opened that definition, looking at the copy when none has: the host
   * loads only a definition a look has opened. The caller disposes of it.
   */
  async copyForStart(name: string): Promise<Refusable<{ ok: true; copy: StartCopy }>> {
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const cur = await this.current(at.files, name);
      if (!cur.ok) return cur;
      const found = await this.partsOf(cur.current.value, name, 'the app was not started');
      if (!found.ok) return found;
      const parts = found.parts;
      const read = await this.sampleText(at.files, name);
      if (typeof read === 'object') return read;
      const sampleText = read === false ? undefined : read;
      await removeStaleCopies(at.files.folder);
      const suffix = randomBytes(8).toString('hex');
      const definition = join(at.files.folder, `.start-${suffix}.oad.json`);
      const sample = sampleText === undefined ? false : join(at.files.folder, `.start-${suffix}.sample.json`);
      const dispose = async (): Promise<void> => {
        await removeFile(definition).catch(() => {});
        if (sample !== false) await removeFile(sample).catch(() => {});
      };
      const copied = (await written(() => writeAtomic(definition, cur.current.text))) && (sample === false || (await written(() => writeAtomic(sample, sampleText!))));
      if (!copied) {
        await dispose();
        return refusal('unwritable', `The app "${name}" was not started: its files could not be copied for the start in the drafts folder (${terminalText(this.folder, 300)}). The person can check that the folder can be written to.`);
      }
      // An app with parts is known by its parts too: a change of one is looked at, timed and started as a change of the app.
      const digestNow = appDigest(cur.current.digest, parts);
      if (this.looked.get(name) !== digestNow) {
        const result = await this.lookAt(definition, sample, { acts: [] }, at.files, parts);
        if (!result.ok) {
          await dispose();
          return lookRefusal(result, { name, what: `The definition of "${name}" as it is now`, work: 'start' }, parts);
        }
        this.looked.set(name, digestNow);
      }
      const key = timeKey(digestNow, sampleText);
      this.lastRead.set(name, { digest: digestNow, key });
      const pictures = this.pictureSource([name, ...parts.drafts.map((d) => d.name)]);
      return { ok: true, copy: { definition, sample, digest: digestNow, key, included: includedDefinitions(parts), partsKey: parts.key, pictures, dispose } };
    });
  }

  /**
   * How long the checks of a start copy take: the time kept for exactly
   * those files, or, when none is kept, a timing of the copy in a thread,
   * within the time limit of working out a change. A copy whose earlier
   * timing could not finish in time is timed again when `again`. The result
   * is 'busy' when the timing got no thread in time, 'closed' when the store
   * closed, and 'changed' when the thread did not load what it was given.
   */
  async timeStart(name: string, copy: StartCopy, again: boolean): Promise<number | Exclude<Timed, { ms: number }>> {
    return this.exclusive(name, async () => {
      const known = this.checkTimes.get(name)?.get(copy.key);
      if (typeof known === 'number' || (known === 'not-in-time' && !again)) return known;
      const files = this.files(name);
      const timed = await checkInThread({ definition: copy.definition, sample: copy.sample, within: this.folder, data: files.data, maxDefinitionBytes: this.sizes.definitionBytes, maxIncluded: this.maxIncluded, ...partsInput(copy) }, this.explainTimeoutMs, this.threadOptions());
      return this.keepTime(name, copy.key, timed);
    });
  }

  /**
   * Ends at once every thread this store runs to work out a change, time
   * checks or take a change back, and starts none after: the work each did
   * ends as not done. For a server that closes, so that the process does not
   * stay alive for a thread until its time limit.
   */
  endThreads(): void {
    this.ending.abort();
    threads.endIdle();
  }

  /** How many threads of this store are working out what a change does, now. */
  get explaining(): number {
    return this.explainsRunning;
  }

  /**
   * Runs `fn` while no other operation on the draft `name` runs; a second
   * one waits for the first. Calls of this store made inside `fn` for the
   * same name do not wait again. What runs inside the outermost `exclusive`
   * is one operation: its jobs wait for the threads `threadWaitMs` in all,
   * however many it runs, so that one call waits for them once. `waitMs`
   * gives an outermost one a budget of its own instead, such as none for
   * work that is tried again by itself soon and must not hold the draft
   * while it waits.
   */
  async exclusive<T>(name: string, fn: () => Promise<T>, waitMs?: number): Promise<T> {
    const held = this.held.getStore();
    if (held?.names.has(name) === true) return fn();
    const previous = this.tails.get(name) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = previous.then(() => mine);
    this.tails.set(name, tail);
    await previous;
    try {
      return await this.held.run({ names: new Set([...(held?.names ?? []), name]), budget: held?.budget ?? new WaitBudget(waitMs ?? this.threadWaitMs ?? MAX_THREAD_WAIT_MS) }, fn);
    } finally {
      release();
      if (this.tails.get(name) === tail) this.tails.delete(name);
    }
  }

  /**
   * Runs `fn` as a caller that holds no draft: for work that is set up
   * inside a draft's `exclusive` and goes on after it, such as a timer. What
   * `fn` starts waits for a draft like any other caller.
   */
  detached<T>(fn: () => T): T {
    return this.held.exit(fn);
  }

  /** The paths of a draft's files. The name must have been checked. */
  files(name: string): DraftFiles {
    // Nothing is joined into a path before its name is checked.
    if (draftNameProblem(name) !== undefined) throw new Error('A draft name was used before it was checked.');
    const folder = join(this.folder, name);
    return { folder, definition: join(folder, DEFINITION_FILE), sample: join(folder, SAMPLE_FILE), history: join(folder, HISTORY_FILE), base: join(folder, BASE_FILE), data: join(folder, DATA_FOLDER) };
  }

  /** The draft's folder, checked: it exists, it is a folder and not a link, and none of its files is a link. */
  private async existing(name: unknown): Promise<Refusable<{ ok: true; name: string; files: DraftFiles }>> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal('bad-name', problem);
    const files = this.files(name as string);
    const kind = await entryKind(files.folder);
    if (kind === 'missing') return (await hasUnfinished(this.folder, name as string)) ? refusal('unfinished', unfinishedWords(name as string)) : refusal('unknown-app', `There is no app named "${name as string}". list_apps lists the apps there are; create_app makes a new one.`);
    if (kind === 'link') return refusal('link', `The folder of "${name as string}" is a symbolic link, and the tools do not follow links. The person can replace it with the folder itself.`);
    if (kind !== 'folder') return refusal('not-an-app', `"${name as string}" in the drafts folder is not a folder, so it is not an app.`);
    for (const [label, path] of [[DEFINITION_FILE, files.definition], [SAMPLE_FILE, files.sample], [HISTORY_FILE, files.history], [BASE_FILE, files.base], [DATA_FOLDER, files.data]] as const) {
      if ((await entryKind(path)) === 'link') return refusal('link', `${label} of "${name as string}" is a symbolic link, and the tools do not follow links. The person can replace it with the file itself.`);
    }
    return { ok: true, name: name as string, files };
  }

  /** The definition of a draft as it is on disk, with its bounds checked. */
  private async current(files: DraftFiles, name: string, withDigest = true): Promise<Refusable<{ ok: true; current: Current }>> {
    let read;
    try {
      read = await readJsonBounded(files.definition, this.sizes.definitionFileBytes, `${DEFINITION_FILE} of "${name}"`);
    } catch (e) {
      return refusal('unreadable', `${e instanceof DraftFileError ? e.message : 'The definition could not be read.'} The person can fix the file by hand.`);
    }
    if (read === undefined) {
      // An empty folder is not an app, and create_app takes its name.
      if (await emptyFolder(files.folder)) return (await hasUnfinished(this.folder, name)) ? refusal('unfinished', unfinishedWords(name)) : refusal('unknown-app', `There is no app named "${name}": its folder in the drafts folder is empty. create_app makes an app under this name.`);
      return refusal('not-an-app', `The app "${name}" has no ${DEFINITION_FILE}. The person may have removed it; create the app again under another name.`);
    }
    if (!isObj(read.value)) return refusal('unreadable', `${DEFINITION_FILE} of "${name}" does not hold a JSON object. The person can fix the file by hand.`);
    // The pictures the file carries are taken apart from the definition, and one that breaks the rules of an asset is refused, by name.
    const split = splitAssets(read.value);
    const bad = split.problems[0];
    if (bad !== undefined) return refusal('unreadable', `${DEFINITION_FILE} of "${name}" carries a picture that cannot be used: the asset ${assetWords(bad.name)} (${bad.code}): ${bad.message}. The person can fix the file by hand.`);
    // So are the pictures of the copies it carries, which are passed around without them too.
    const carried = splitCarried(split.definition);
    if (carried.problem !== undefined) return refusal('unreadable', `${DEFINITION_FILE} of "${name}" carries a copy of ${terminalText(carried.problem.id, 120)} ${terminalText(carried.problem.version, 40)} with a picture that cannot be used: the asset ${assetWords(carried.problem.name)} (${carried.problem.code}): ${carried.problem.message}. The person can fix the file by hand.`);
    const value = carried.definition;
    const bytes = new Map(split.bytes);
    for (const [d, b] of carried.bytes) if (!bytes.has(d)) bytes.set(d, b);
    // A definition is measured without the data of its assets and without the copies it carries, as every host measures it.
    const m = measureJson(withoutIncluded(value), this.sizes.definitionBytes, MAX_JSON_DEPTH);
    if (m.fit === 'large') return refusal('too-large', `${DEFINITION_FILE} of "${name}" is ${jsonSizeWords(value, this.sizes.fileBytes)} as compact JSON, more than the ${limitWords(this.sizes.definitionBytes)} a draft holds.`);
    if (m.fit !== 'ok') return refusal('too-large', `${DEFINITION_FILE} of "${name}" is nested more than ${MAX_JSON_DEPTH} levels deep, or holds a value that is not JSON data, more than a draft holds.`);
    return { ok: true, current: { value, digest: withDigest ? await digest(value) : '', version: typeof value['version'] === 'string' ? value['version'] : '', text: read.text, bytes } };
  }

  private async hasSample(files: DraftFiles): Promise<boolean> {
    return (await entryKind(files.sample)) === 'file';
  }

  private lookOptions(options: LookOptions = {}): LookOptions {
    const own = { maxDefinitionBytes: this.sizes.definitionBytes, ...options };
    return this.lookTimeoutMs === undefined ? own : { timeoutMs: this.lookTimeoutMs, ...own };
  }

  /**
   * Looks at a definition file of a draft, within the drafts folder. When the
   * files looked at are private copies of the draft `of`, every word of the
   * result names the draft's own file in place of a copy, since the copies
   * are not the person's files and are gone once the work is done.
   */
  private async lookAt(definition: string, sample: string | false, options?: LookOptions, of?: DraftFiles, parts: Parts = NO_PARTS, more?: ReadonlyMap<string, Uint8Array>): Promise<LookResult> {
    // The drafts it includes come without the data of their assets: their pictures go with them, by digest.
    const pictures = parts.drafts.length === 0 ? new Map<string, Uint8Array>() : await this.partPictures(parts, more);
    const result = await look({ definition, sample, within: this.folder, maxIncluded: this.maxIncluded, ...(parts.drafts.length === 0 ? {} : { included: includedDefinitions(parts) }), ...(pictures.size === 0 ? {} : { pictures }) }, this.lookOptions(options));
    if (of === undefined) return result;
    const copies: CopyOf[] = [];
    if (definition !== of.definition) copies.push([definition, of.definition]);
    if (sample !== false && sample !== of.sample) copies.push([sample, of.sample]);
    return withOwnNames(result, copies);
  }

  /** The digest of the last definition a look opened for `name` in this process. */
  lookedDigest(name: string): string | undefined {
    return this.looked.get(name);
  }

  /**
   * Makes sure a look opened the draft's definition as it is now, looking at
   * it when none has: the one condition under which the host may load it.
   */
  async ensureLooked(name: string): Promise<Refusable<{ ok: true; digest: string; key: string; look?: LookResult }>> {
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const cur = await this.current(at.files, name);
      if (!cur.ok) return cur;
      const found = await this.partsOf(cur.current.value, name, 'the app was not started');
      if (!found.ok) return found;
      const sample = await this.sampleText(at.files, name);
      if (typeof sample === 'object') return sample;
      const seen = appDigest(cur.current.digest, found.parts);
      // The key of the files as they were read here, which `checkTime` takes when it is given none.
      const key = timeKey(seen, sample === false ? undefined : sample);
      this.lastRead.set(name, { digest: seen, key });
      if (this.looked.get(name) === seen) return { ok: true, digest: seen, key };
      const result = await this.lookAt(at.files.definition, (await this.hasSample(at.files)) ? at.files.sample : false, { acts: [] }, undefined, found.parts);
      if (!result.ok) return lookRefusal(result, { name, what: `The definition of "${name}" as it is now`, work: 'start' }, found.parts);
      this.looked.set(name, seen);
      return { ok: true, digest: seen, key, look: result };
    });
  }

  /** The text of a draft's sample document as it is now, false when it has none, or a refusal when it cannot be read. */
  private async sampleText(files: DraftFiles, name: string): Promise<string | false | DraftRefusal> {
    try {
      if (!(await this.hasSample(files))) return false;
      return (await readBounded(files.sample, this.sizes.fileBytes, `${SAMPLE_FILE} of "${name}"`)) ?? false;
    } catch (e) {
      return refusal('unreadable', `${e instanceof DraftFileError ? e.message : `${SAMPLE_FILE} of "${name}" could not be read.`} The person can fix the file by hand.`);
    }
  }

  /** Creates a draft: checks the input, looks at the definition in a folder of its own inside the drafts folder, and moves it into place with a new history. */
  async createDraft(input: CreateInput): Promise<CreateResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal('bad-name', problem);
    const name = input.name;
    return this.exclusive(name, () => this.exclusive('\0create', () => this.withLock(name, () => this.create(name, input), true)));
  }

  /**
   * Runs `fn` holding the draft's lock file, which holds across processes,
   * and releases it however `fn` ends. A lock another live process holds is
   * waited for a short while, then refused.
   */
  private async withLock<T>(name: string, fn: () => Promise<T | DraftRefusal>, creating = false): Promise<T | DraftRefusal> {
    const lock = await takeLock(lockPath(this.folder, name), { waitMs: this.lockWaitMs, staleMs: this.lockStaleMs });
    if (!lock.ok) {
      if (lock.why === 'unwritable') return unwritable(this.folder, creating);
      const who = lock.holder.pid === undefined ? 'another process' : `another process (${lock.holder.pid})`;
      return refusal('in-use', `"${name}" is being changed right now by ${who} on the same drafts folder, such as a second chat app with these tools. Nothing was done; try again in a moment.`);
    }
    this.locks.set(name, lock.held);
    try {
      return await fn();
    } finally {
      this.locks.delete(name);
      await lock.release();
    }
  }

  /** What a draft's definition and history files hold now, to tell later whether either changed. */
  private async snapshot(files: DraftFiles): Promise<string> {
    const one = async (path: string, max: number): Promise<string> => {
      try {
        const text = await readBounded(path, max, path);
        return text === undefined ? 'missing' : createHash('sha256').update(text).digest('hex');
      } catch (e) {
        return `unreadable ${e instanceof DraftFileError ? e.code : ''}`;
      }
    };
    return `${await one(files.definition, this.sizes.fileBytes)} ${await one(files.history, this.sizes.historyBytes)}`;
  }

  /**
   * Checked right before the first write of an operation: the draft's lock
   * is still this one, and its definition and history are what the operation
   * started from. Otherwise nothing is written.
   */
  private async stillAsRead(name: string, files: DraftFiles, start: string): Promise<DraftRefusal | undefined> {
    const held = this.locks.get(name);
    if ((held === undefined || (await held())) && (await this.snapshot(files)) === start) return undefined;
    return refusal('changed-meanwhile', `"${name}" changed while this change was made, by another process on the same drafts folder or in its files, so nothing was written. Read it with read_app and try again.`);
  }

  /**
   * Makes the app: for create_app and import_app (`how` 'create'), and for a
   * patch that mends a definition kept unfinished (`how` 'mend'), by the
   * same steps. A definition an agent gave create_app that does not pass its
   * checks is kept unfinished in place of any kept under its name before; a
   * definition from a file never is. Once the app is made, a definition kept
   * unfinished under its name is gone.
   */
  private async create(name: string, input: CreateInput, how: 'create' | 'mend' = 'create'): Promise<CreateResult | DraftRefusal> {
    // A draft made from a file is recorded as the tools' own doing: the file's author is not known to them.
    const by = input.fromFile === undefined ? checkAuthor(input.by) : TOOLS_AUTHOR;
    if ('ok' in by) return by;
    const intentProblem = checkIntent(input.intent);
    if (intentProblem !== undefined) return intentProblem;
    // A file someone else wrote may carry its pictures: they are checked and taken apart from it. A definition an agent writes carries none.
    let given = input.definition;
    let own: ReadonlyMap<string, Uint8Array> = new Map();
    if (input.fromFile !== undefined) {
      const split = splitAssets(input.definition);
      const bad = split.problems[0];
      if (bad !== undefined) return refusal('asset', `The file carries a picture that cannot be used, so nothing was made: the asset ${assetWords(bad.name)} (${bad.code}): ${bad.message}. Ask the person for a file whose pictures are whole.`);
      // The copies the file carries come with it as they are, their pictures taken apart as the app's own are.
      // Measured with their pictures, as every host measures them.
      const beyondCarried = carriedBoundsProblem(split.definition, this.sizes.definitionBytes, this.maxIncluded, 'nothing was made');
      if (beyondCarried !== undefined) return refusal('too-large', beyondCarried);
      const carried = splitCarried(split.definition);
      if (carried.problem !== undefined) return refusal('asset', `The file carries a copy of ${terminalText(carried.problem.id, 120)} ${terminalText(carried.problem.version, 40)} with a picture that cannot be used, so nothing was made: the asset ${assetWords(carried.problem.name)} (${carried.problem.code}): ${carried.problem.message}. Ask the person for a file whose pictures are whole.`);
      given = carried.definition;
      const both = new Map(split.bytes);
      for (const [d, b] of carried.bytes) if (!both.has(d)) both.set(d, b);
      own = both;
    } else {
      const carried = carriedDataProblem(input.definition, 'nothing was made');
      if (carried !== undefined) return refusal('asset', carried);
      // Copies of other apps come only in a file: an app an agent writes includes drafts of their own.
      if (hasIncluded(input.definition)) return refusal('bad-input', INCLUDED_NOT_WRITTEN);
    }
    const def = checkObject(withoutIncluded(given), 'definition', this.sizes.definitionBytes);
    if (!def.ok) return def;
    if (input.fromFile === undefined) {
      const unheld = await unheldProblem(given, {}, this.heldIn(own), 'nothing was made');
      if (unheld !== undefined) return refusal('asset', unheld);
    }
    const pictures = await this.picturesOf(given, own);
    const beyond = pictureBoundsProblem(given, (d) => pictures.get(d)?.length, 'nothing was made');
    if (beyond !== undefined) return refusal('asset', beyond);
    let sampleText: string | undefined;
    if (input.sample !== undefined) {
      const s = checkObject(input.sample, 'sample', this.sizes.sampleBytes);
      if (!s.ok) return s;
      sampleText = documentText(input.sample, this.sizes.fileBytes);
    }
    const files = this.files(name);
    const kind = await entryKind(files.folder);
    if (kind !== 'missing' && !(await emptyFolder(files.folder))) {
      if (kind !== 'folder') return refusal('exists', `Something that is not an app is in the way under the name "${name}" in the drafts folder, so nothing was made. Choose another name.`);
      if ((await entryKind(files.definition)) === 'missing') return refusal('exists', `A folder named "${name}" in the drafts folder holds no app the tools can read. Choose another name.`);
      return refusal('exists', `An app named "${name}" exists already. Change it with change_app, or choose another name.`);
    }
    // A file someone else wrote never takes the name of a definition kept unfinished.
    if (input.fromFile !== undefined && (await hasUnfinished(this.folder, name))) return refusal('exists', `"${name}" is the name of a definition kept unfinished, so nothing was made. Choose another name.`);
    // An empty folder is not an app, so it is not counted; one of this name is replaced by the app.
    let count = 0;
    for (const other of await this.names()) if (other !== name && !(await emptyFolder(join(this.folder, other)))) count++;
    if (count >= MAX_DRAFTS) return refusal('full', `The drafts folder holds ${count} apps, the most it keeps. The person can remove apps they no longer want from ${terminalText(this.folder, 300)}.`);

    const found = await this.partsOf(given, name);
    if (!found.ok) return found;
    const parts = found.parts;
    const staging = join(this.folder, `.new-${randomBytes(8).toString('hex')}`);
    try {
      await mkdir(staging, { mode: 0o700 });
    } catch {
      return unwritable(this.folder, true);
    }
    try {
      const definition = given as Record<string, unknown>;
      // The file is the whole app, with its pictures; everything else is without them.
      const file = await this.fileOf(definition, pictures);
      if (!(await written(() => writeAtomic(join(staging, DEFINITION_FILE), file.text)))) return unwritable(this.folder, true);
      if (sampleText !== undefined && !(await written(() => writeAtomic(join(staging, SAMPLE_FILE), sampleText)))) return unwritable(this.folder, true);
      const result = await this.lookAt(join(staging, DEFINITION_FILE), sampleText === undefined ? false : join(staging, SAMPLE_FILE), undefined, undefined, parts);
      if (!result.ok) {
        const refused = lookRefusal(result, { name, what: 'The definition', work: how }, parts);
        if (how === 'create' && input.fromFile === undefined && refused.code === 'checks') return await this.keepUnfinished(name, { definition, sample: input.sample, intent: input.intent, by }, refused);
        return refused;
      }
      const history = createHistory(String(definition['id']));
      history.entries.push(await wholeEntry(definition, by, input.fromFile === undefined ? input.intent : fileIntent(input.fromFile.digest, input.intent), nowUtc(), 'add'));
      const historyFile = historyText(history, this.sizes.historyBytes);
      if (historyFile === undefined) return refusal('too-large', `The app was not made: its history would be larger than the ${limitWords(this.sizes.historyBytes)} a history holds. Make the definition smaller.`);
      if (!(await written(() => writeAtomic(join(staging, HISTORY_FILE), historyFile)))) return unwritable(this.folder, true);
      const appeared = refusal('changed-meanwhile', `An app named "${name}" appeared while this one was checked. Choose another name.`);
      if ((await entryKind(files.folder)) !== 'missing' && !(await emptyFolder(files.folder))) return appeared;
      // Every picture that comes in is kept, so that a change that removes it can be taken back.
      for (const bytes of own.values()) {
        const kept = await this.pictures.put(bytes);
        if (!kept.ok) return refusal(kept.code === 'unwritable' ? 'unwritable' : 'full', kept.message);
      }
      // A folder that is still empty is replaced by the new one in the same step; one that has filled meanwhile is not.
      try {
        await rename(staging, files.folder);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        return code === 'ENOTEMPTY' || code === 'EEXIST' ? appeared : unwritable(this.folder, true);
      }
      // The app is made: a definition kept unfinished under its name is gone in the same step, under the same lock.
      await removeUnfinished(this.folder, name);
      this.looked.set(name, appDigest(await digest(definition), parts));
      return {
        ok: true,
        name,
        app: { id: terminalText(result.app?.id ?? definition['id'], 120), name: terminalText(result.app?.name ?? '', 120), version: terminalText(result.app?.version ?? definition['version'], 40) },
        look: result,
        ...(file.missing.length === 0 ? {} : { withoutPicture: file.missing }),
        ...languageFields(definition),
        ...(hasIncluded(definition) ? { carried: await this.carriedLines(name, definition, parts) } : {}),
      };
    } finally {
      await removeFolder(staging).catch(() => {});
    }
  }

  /**
   * The history to extend for a change from `current`: the one on disk when
   * it can be read, with an entry the tools record first when it does not end
   * at the file; otherwise a new one started from the file as it stands.
   */
  private async historyFor(files: DraftFiles, current: Current): Promise<{ history: History; recordedOutside: boolean; started?: { why: 'unreadable' | 'missing'; detail?: string }; aside?: 'unreadable' }> {
    const read = await readHistory(files.folder, current.value['id'], this.sizes.historyBytes);
    if (read.state !== 'ok') {
      const history = createHistory(String(current.value['id']));
      const intent = read.state === 'missing' ? STARTED_INTENT : RESTARTED_INTENT;
      // The tools start the history of their own accord, so the entry is theirs, as the entry for a difference found on disk is.
      history.entries.push(await wholeEntry(current.value, TOOLS_AUTHOR, intent, nowUtc(), 'add'));
      return read.state === 'missing' ? { history, recordedOutside: false, started: { why: 'missing' } } : { history, recordedOutside: false, started: { why: 'unreadable', detail: read.why }, aside: 'unreadable' };
    }
    const history = read.history;
    if ((await headDigest(history)) === current.digest) return { history, recordedOutside: false };
    // The file was changed outside these tools, or a change was not finished: the difference is recorded first, as a patch that replaces the whole document.
    const entry = await wholeEntry(current.value, TOOLS_AUTHOR, OUTSIDE_INTENT, nowUtc(), 'replace');
    return { history: { ...history, entries: [...history.entries, entry] }, recordedOutside: true };
  }

  /**
   * Extends `history` from `before` to `after`, rolling it over first when
   * the entry would take it past its bounds: the full history is moved aside,
   * `before` becomes the base document, and a new history starts from it.
   */
  private async extend(history: History, before: Current, after: Record<string, unknown>, meta: { by: HistoryAuthor; intent: string }): Promise<Refusable<{ ok: true; history: History; rolled: boolean }>> {
    const at = nowUtc();
    // Core's diff compares each part again at every level above it, and writes a pointer for each part it changes that
    // escapes every key above it again: past either bound, the entry records the whole document instead.
    const cost = (v: unknown): number => {
      const f = jsonFloor(v, this.sizes.patchBytes);
      return f.fit === 'ok' ? f.size * Math.max(1, f.depth) : Infinity;
    };
    // No entry holds a copy the file carries: the history is of the definition without them.
    const was = withoutIncluded(before.value);
    after = withoutIncluded(after);
    const wholePatch: PatchOperation[] = [{ op: 'replace', path: '', value: after }];
    let entry: HistoryEntry | undefined;
    if (Math.max(cost(was), cost(after)) <= this.sizes.diffWork && diffPointerWork(was, after, this.sizes.diffPointers) <= this.sizes.diffPointers) {
      const diffed = await appendHistory(history, was, after, { by: meta.by, intent: meta.intent, at });
      const last = diffed.entries[diffed.entries.length - 1]!;
      // An entry is never larger than the one that records the whole document: past it, the entry is that one.
      entry = Buffer.byteLength(JSON.stringify(last.patch), 'utf8') <= Buffer.byteLength(JSON.stringify(wholePatch), 'utf8') ? last : { ...last, patch: wholePatch };
    }
    entry ??= await wholeEntry(after, meta.by, meta.intent, at, 'replace');
    const whole: HistoryEntry = { ...entry, patch: wholePatch };
    const appended: History = { ...history, entries: [...history.entries, entry] };
    if (historyFits(appended, this.sizes.historyBytes)) return { ok: true, history: appended, rolled: false };
    const base = createHistory(String(before.value['id']), { version: before.version, digest: before.digest });
    // The new history is held to the bounds too: with the whole document when the entry alone is too large.
    for (const one of [entry, whole]) {
      const rolled: History = { ...base, entries: [one] };
      if (historyFits(rolled, this.sizes.historyBytes)) return { ok: true, history: rolled, rolled: true };
    }
    return refusal('too-large', `The change was not made: its entry in the history would be larger than the ${limitWords(this.sizes.historyBytes)} a history holds, so nothing was written. Make the definition smaller.`);
  }

  /** Writes the files of a change in order, putting back what was written when a later step fails. */
  private async commit(files: DraftFiles, steps: { write: () => Promise<void>; undo: () => Promise<void> }[]): Promise<DraftRefusal | undefined> {
    const done: (() => Promise<void>)[] = [];
    for (const step of steps) {
      try {
        await step.write();
        done.push(step.undo);
      } catch {
        for (const undo of done.reverse()) await undo().catch(() => {});
        return unwritable(files.folder);
      }
    }
    return undefined;
  }

  /** How to put a file back as it was: its old text written again, or the file removed when there was none. */
  private async restorer(path: string, max: number): Promise<() => Promise<void>> {
    let old: string | undefined;
    try {
      old = await readBounded(path, max, path);
    } catch {
      old = undefined;
    }
    return old === undefined ? () => removeFile(path) : () => writeAtomic(path, old);
  }

  /** The steps that roll a history over or move an unreadable one aside, and write the new one. */
  private async historySteps(files: DraftFiles, history: History, before: Current, rolled: boolean, aside: 'unreadable' | undefined): Promise<Refusable<{ ok: true; steps: { write: () => Promise<void>; undo: () => Promise<void> }[]; asideName?: string }>> {
    // A history larger than its bound is never written, whatever made it.
    const text = historyText(history, this.sizes.historyBytes);
    if (text === undefined) return refusal('too-large', `The change was not made: the history would be larger than the ${limitWords(this.sizes.historyBytes)} it holds, so nothing was written. Make the definition smaller.`);
    const steps: { write: () => Promise<void>; undo: () => Promise<void> }[] = [];
    // At most MAX_ROLLED_OVER histories set aside for each reason are kept: the oldest go once the new history is in place.
    const prune = (why: 'rolled-over' | 'unreadable'): { write: () => Promise<void>; undo: () => Promise<void> } => ({
      write: async () => {
        const kept = await setAside(files.folder, why);
        for (const old of kept.slice(0, Math.max(0, kept.length - MAX_ROLLED_OVER))) await removeFile(join(files.folder, old)).catch(() => {});
      },
      undo: async () => {},
    });
    let named: string | undefined;
    const now = new Date();
    if (aside !== undefined && (await entryKind(files.history)) !== 'missing') {
      named = await asideName(files.folder, 'unreadable', now);
      const to = join(files.folder, named);
      steps.push({ write: () => moveFile(files.history, to), undo: () => moveFile(to, files.history) });
    }
    if (rolled) {
      const putBase = await this.restorer(files.base, this.sizes.fileBytes);
      // A history already set aside as unreadable is not moved again.
      if (named === undefined) {
        named = await asideName(files.folder, 'rolled-over', now);
        const to = join(files.folder, named);
        steps.push({ write: () => moveFile(files.history, to), undo: () => moveFile(to, files.history) });
      }
      steps.push({ write: () => writeAtomic(files.base, documentText(withoutIncluded(before.value), this.sizes.fileBytes)), undo: putBase });
      steps.push({ write: () => writeAtomic(files.history, text), undo: async () => {} });
      steps.push(prune('rolled-over'));
      if (aside !== undefined) steps.push(prune('unreadable'));
      return { ok: true, steps, asideName: named };
    }
    const putHistory = await this.restorer(files.history, this.sizes.historyBytes);
    steps.push({ write: () => writeAtomic(files.history, text), undo: aside !== undefined ? () => removeFile(files.history) : putHistory });
    if (named !== undefined) steps.push(prune('unreadable'));
    return named === undefined ? { ok: true, steps } : { ok: true, steps, asideName: named };
  }

  /**
   * What a change from `before` to the candidate file does, in plain words,
   * and what of it the person must be told. Both definitions are loaded only
   * after a look opened each in this process, and the work is done in a
   * thread of its own, ended at its time limit; this thread only waits.
   */
  private async explain(name: string, files: DraftFiles, before: Current, candidate: string, afterSample: string | false, afterDigest: string, majorIfBreaking: boolean, afterParts: Parts): Promise<Explained> {
    // The version before is compared with the drafts it includes as they are now; when they cannot be found, it does not load, and nothing is compared.
    const found = await this.partsOf(before.value, name);
    const beforeParts = found.ok ? found.parts : NO_PARTS;
    if (!found.ok || this.looked.get(name) !== appDigest(before.digest, beforeParts)) {
      const seen = found.ok ? await this.lookAt(files.definition, (await this.hasSample(files)) ? files.sample : false, { acts: [] }, undefined, beforeParts) : undefined;
      if (seen === undefined || !seen.ok) {
        // Nothing is compared, but the version after is still timed: a start of it costs as much.
        const timed = await checkInThread({ definition: candidate, sample: afterSample, within: this.folder, data: files.data, maxDefinitionBytes: this.sizes.definitionBytes, maxIncluded: this.maxIncluded, ...partsInput(afterParts) }, this.explainTimeoutMs, this.threadOptions());
        if (timed === 'busy') return { told: [], busy: true };
        return { told: [], toldUnknown: 'the definition as it was before this change did not pass its checks, so what the change widens could not be worked out', timed };
      }
      this.looked.set(name, appDigest(before.digest, beforeParts));
    }
    this.explainsRunning++;
    try {
      const after = partsInput(afterParts);
      return await explainInThread(
        {
          before: files.definition,
          after: candidate,
          afterSample,
          within: this.folder,
          data: files.data,
          maxDefinitionBytes: this.sizes.definitionBytes,
          beforeDigest: before.digest,
          afterDigest,
          majorIfBreaking,
          ...(beforeParts.drafts.length === 0 ? {} : { beforeIncluded: includedDefinitions(beforeParts) }),
          ...(after.included === undefined ? {} : { afterIncluded: after.included, afterParts: after.parts! }),
        },
        this.explainTimeoutMs,
        this.threadOptions(),
      );
    } finally {
      this.explainsRunning--;
    }
  }

  /**
   * A private copy, at `to`, of the sample document a candidate is looked at,
   * timed and compared with: the candidate's own when the change gives one,
   * none when it removes it, and otherwise a copy of the draft's, so that the
   * time of the candidate is kept for the sample it was timed with. Gives its
   * path and text, or a refusal when the draft's cannot be read or copied.
   */
  private async candidateSample(files: DraftFiles, name: string, to: string): Promise<Refusable<{ ok: true; path: string | false; text: string | undefined }>> {
    const read = await this.sampleText(files, name);
    if (typeof read === 'object') return read;
    if (read === false) return { ok: true, path: false, text: undefined };
    if (!(await written(() => writeAtomic(to, read)))) return unwritable(files.folder);
    return { ok: true, path: to, text: read };
  }

  /** The refusal of a change or a reversal whose work got no thread in time; nothing was written. */
  private busyRefusal(what: 'change' | 'undo', name: string): DraftRefusal {
    return what === 'change'
      ? refusal('busy', `The change was not made, and nothing was written: the tools were busy with other work, so what the change does could not be worked out now. Call change_app again with the same patch in a moment.`)
      : refusal('busy', `Nothing was taken back: the tools were busy with other work, so taking back the last change of "${name}" could not be worked out now. Call undo_change again in a moment.`);
  }

  /** Changes a draft by a JSON Patch, and its sample when one is given (`null` removes it). */
  async changeDraft(input: { name: string; patch: unknown; intent: string; by: HistoryAuthor; sample?: unknown }): Promise<ChangeResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal('bad-name', problem);
    return this.exclusive(input.name, () => this.withLock(input.name, () => this.change(input)));
  }

  /**
   * Keeps a definition given to create_app that did not pass its checks, in
   * place of any kept under its name, and answers with the refusal of its
   * checks in the words of a definition kept. When it cannot be written, the
   * refusal is the one of its checks as it was, since nothing was kept.
   */
  private async keepUnfinished(name: string, kept: { definition: Record<string, unknown>; sample?: unknown; intent: string; by: HistoryAuthor }, refused: DraftRefusal): Promise<DraftRefusal> {
    const now = nowUtc();
    const record: UnfinishedRecord = {
      intent: kept.intent,
      by: kept.by,
      kept: now,
      changed: now,
      changes: 0,
      diagnostics: refused.diagnostics ?? [],
      diagnosticCount: refused.look?.diagnostics?.length ?? refused.diagnostics?.length ?? 0,
      definition: kept.definition,
      ...(isObj(kept.sample) ? { sample: kept.sample } : {}),
    };
    if (!(await writeUnfinished(this.folder, name, record, this.sizes))) return refused;
    const dropped = droppedWords(await trimUnfinished(this.folder, name));
    return {
      ...refused,
      message: `The definition did not pass its checks, so the app is not made yet. It is kept, unfinished, as "${name}":`,
      after: [
        `Mend these with change_app on "${name}": a patch of the places named is enough, and the whole definition need not be sent again. When a change passes the checks, the app is made, and the result is the one create_app gives when it succeeds. The guide topic "mistakes" explains the common diagnostics.`,
        ...(dropped === undefined ? [] : [dropped]),
      ],
      kept: true,
    };
  }

  /**
   * change_app: changes the app named, as `changeDraft` does; or, for the
   * name of a definition kept unfinished, mends it with the patch (`mend`).
   * When an app of that name is in the drafts folder too, put there by
   * other means, nothing is changed: the unfinished one is kept under a name
   * of its own (`setAside`), so that a patch meant for one never changes the
   * other.
   */
  async changeOrMend(input: { name: string; patch: unknown; intent: string; by: HistoryAuthor; sample?: unknown }): Promise<ChangeResult | MendResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal('bad-name', problem);
    const name = input.name;
    return this.exclusive(name, () =>
      this.withLock(name, async () => {
        if (!(await hasUnfinished(this.folder, name))) return this.change(input);
        const files = this.files(name);
        if ((await entryKind(files.folder)) !== 'missing' && !(await emptyFolder(files.folder))) return this.setAside(name);
        // Making the app counts the apps of the folder, as create_app does, one maker at a time.
        return this.exclusive('\0create', () => this.mend(input));
      }),
    );
  }

  /**
   * Applies a patch to a definition kept unfinished, by the rules and bounds
   * of any patch: one that cannot be applied changes nothing. One that
   * applies is kept whether or not the definition then passes its checks,
   * and the checks run as create_app runs them, by the same steps: when they
   * pass, the app is made as create_app would make it, its history starting
   * with the intent and the author given to create_app, and the unfinished
   * copy is gone. A patch that changes nothing, with no sample, checks the
   * definition again as it is. Its id may change, since nothing is kept
   * under the id of a definition that is not an app.
   */
  private async mend(input: { name: string; patch: unknown; intent: string; by: HistoryAuthor; sample?: unknown }): Promise<MendResult | DraftRefusal> {
    const name = input.name;
    // The caller is checked as the author of any change is; the app records the author given to create_app.
    const caller = checkAuthor(input.by);
    if ('ok' in caller) return caller;
    const intentProblem = checkIntent(input.intent);
    if (intentProblem !== undefined) return intentProblem;
    const patchProblem = checkPatch(input.patch, this.sizes);
    if (patchProblem !== undefined) return patchProblem;
    if (input.sample !== undefined && input.sample !== null) {
      const s = checkObject(input.sample, 'sample', this.sizes.sampleBytes);
      if (!s.ok) return s;
    }
    const read = await readUnfinished(this.folder, name, this.sizes);
    if (!read.ok) {
      if (read.why === 'missing') return refusal('unknown-app', `There is no app named "${name}". list_apps lists the apps there are; create_app makes a new one.`);
      return refusal('unreadable', `The unfinished definition "${name}" could not be read (${terminalText(read.message, 300)}), so nothing was changed. create_app under this name replaces it.`);
    }
    const record = read.record;
    const before = record.definition;
    const included = `The patch gives the definition included, copies of other apps that come only in a file someone hands over, so nothing was written and the unfinished definition "${name}" is as it was. To include an app in an app, make it a draft of its own and name it under uses.definitions.`;
    if (addressesIncluded(input.patch as PatchOperation[])) return refusal('patch', included);
    const applied = applyBounded(before, input.patch as PatchOperation[], this.sizes);
    if (!applied.ok) return applied;
    const after = applied.document;
    if (!isObj(after)) return refusal('patch', 'The patch leaves something other than a JSON object, which is not a definition. Nothing was written.');
    if (hasIncluded(after)) return refusal('patch', included);
    const size = measureJson(after, this.sizes.definitionBytes, MAX_JSON_DEPTH);
    if (size.fit === 'large') return refusal('too-large', `The patch makes the definition ${jsonSizeWords(after, 2 * this.sizes.patchBytes)} as JSON, more than the ${limitWords(this.sizes.definitionBytes)} a draft holds. Nothing was written.`);
    if (size.fit !== 'ok') return refusal('too-large', `The patch makes the definition nested more than ${MAX_JSON_DEPTH} levels deep, or holds a value that is not JSON data, more than a draft holds. Nothing was written.`);
    // A picture's bytes come in only through add_asset, on an app; an entry written by hand names a picture the tools hold.
    const carried = carriedDataProblem(after, 'nothing was written');
    if (carried !== undefined) return refusal('asset', carried);
    const unheld = await unheldProblem(after, before, this.heldIn(new Map()), 'nothing was written');
    if (unheld !== undefined) return refusal('asset', unheld);
    const pictures = await this.picturesOf(after);
    const beyond = pictureBoundsProblem(after, (d) => pictures.get(d)?.length, 'nothing was written');
    if (beyond !== undefined) return refusal('asset', beyond);
    const sample = input.sample === undefined ? record.sample : input.sample === null ? undefined : (input.sample as Record<string, unknown>);
    const changed = !deepEqualJson(before, after) || (input.sample !== undefined && !deepEqualJson(record.sample ?? null, sample ?? null));

    const made = await this.create(name, { name, definition: after, ...(sample === undefined ? {} : { sample }), intent: record.intent, by: record.by }, 'mend');
    if (made.ok) return { ok: true, made };

    const checks = made.code === 'checks';
    const next: UnfinishedRecord = {
      intent: record.intent,
      by: record.by,
      kept: record.kept,
      changed: nowUtc(),
      changes: record.changes + (changed ? 1 : 0),
      diagnostics: checks ? (made.diagnostics ?? []) : [],
      ...(checks ? { diagnosticCount: made.look?.diagnostics?.length ?? made.diagnostics?.length ?? 0 } : { problem: terminalText(made.message, 1500) }),
      definition: after,
      ...(sample === undefined ? {} : { sample }),
    };
    if (!(await writeUnfinished(this.folder, name, next, this.sizes))) {
      return refusal('unwritable', `The app is not made, and the patch could not be kept in the drafts folder (${terminalText(this.folder, 300)}), so the unfinished definition "${name}" is as it was. The person can check that the folder can be written to.`);
    }
    if (checks) {
      const head = changed ? `The app is not made yet: the patch was kept, but the definition of "${name}" still does not pass its checks, so it stays unfinished:` : `The app is not made yet: the definition of "${name}", checked again as it is, still does not pass its checks, so it stays unfinished:`;
      return refusal('checks', head, {
        diagnostics: made.diagnostics ?? [],
        ...(made.look === undefined ? {} : { look: made.look }),
        after: [`Mend these with change_app on "${name}"; one mend often brings the next diagnostic to light. When a change passes the checks, the app is made, and the result is the one create_app gives when it succeeds.`],
        kept: true,
      });
    }
    const head = changed ? `The app is not made yet: the patch was kept, and "${name}" stays unfinished. ${made.message}` : `The app is not made yet, and "${name}" stays unfinished. ${made.message}`;
    return refusal(made.code, head, { ...(made.look === undefined ? {} : { look: made.look }), after: [`Once that is mended, change_app on "${name}" with the patch [] checks the definition again.`], kept: true });
  }

  /**
   * For the name of both an app and a definition kept unfinished: moves the
   * unfinished one to a name of its own, free among the apps and the
   * definitions kept unfinished, and changes nothing else. Its record and
   * its time of last change go with it.
   */
  private async setAside(name: string): Promise<DraftRefusal> {
    const taken = new Set<string>([...(await this.names()), ...(await listUnfinished(this.folder)).map((e) => e.name), ...RESERVED]);
    for (let i = 2; i < 100; i++) {
      const suffix = `-${i}`;
      const other = `${name.slice(0, MAX_DRAFT_NAME - suffix.length).replace(/-+$/, '')}${suffix}`;
      if (taken.has(other) || draftNameProblem(other) !== undefined) continue;
      const lock = await takeLock(lockPath(this.folder, other), { waitMs: 0, ...(this.lockStaleMs === undefined ? {} : { staleMs: this.lockStaleMs }) });
      if (!lock.ok) continue;
      try {
        if ((await entryKind(this.files(other).folder)) !== 'missing') continue;
        if (await moveUnfinished(this.folder, name, other)) {
          return refusal('exists', `Nothing was changed: an app named "${name}" is in the drafts folder now, put there by other means while a definition of the same name was kept unfinished. So that a patch meant for one never changes the other, the unfinished definition is kept now as "${other}": mend it with change_app on "${other}". "${name}" is the app: read_app shows it, and change_app changes it.`);
        }
      } finally {
        await lock.release();
      }
    }
    return refusal('exists', `Nothing was changed: an app named "${name}" is in the drafts folder now beside a definition of the same name kept unfinished, and the unfinished one could not be kept under a name of its own. So that a patch meant for one never changes the other, change_app on "${name}" changes neither until the person removes the file ${terminalText(join(this.folder, '.unfinished', `${name}.json`), 400)} or the app.`);
  }

  /** The definition kept unfinished under `name`, as it is now. */
  async unfinishedDraft(name: string): Promise<{ ok: true; record: UnfinishedRecord } | DraftRefusal> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal('bad-name', problem);
    return this.exclusive(name, async () => {
      const read = await readUnfinished(this.folder, name, this.sizes);
      if (read.ok) return read;
      if (read.why === 'missing') return refusal('unknown-app', `There is no app named "${name}". list_apps lists the apps there are; create_app makes a new one.`);
      return refusal('unreadable', `The unfinished definition "${name}" could not be read (${terminalText(read.message, 300)}). create_app under this name replaces it.`);
    });
  }

  /** Whether a definition is kept unfinished under `name`. */
  async isUnfinished(name: string): Promise<boolean> {
    return draftNameProblem(name) === undefined && (await hasUnfinished(this.folder, name));
  }

  /** One summary for each definition kept unfinished, by name: at most `MAX_UNFINISHED` unless others put more there. */
  async unfinishedDrafts(): Promise<UnfinishedSummary[]> {
    const apps = new Set(await this.names());
    const out: UnfinishedSummary[] = [];
    for (const { name } of await listUnfinished(this.folder)) {
      const read = await readUnfinished(this.folder, name, this.sizes);
      const appToo = apps.has(name) && !(await emptyFolder(join(this.folder, name)));
      if (!read.ok) {
        if (read.why === 'unreadable') out.push({ name, unreadable: terminalText(read.message, 300), appToo });
        continue;
      }
      const d = read.record.definition;
      out.push({
        name,
        app: { name: terminalText(listedName(d), 120), version: terminalText(typeof d['version'] === 'string' ? d['version'] : '', 40) },
        ...(read.record.diagnosticCount === undefined ? {} : { diagnostics: read.record.diagnosticCount }),
        ...(read.record.problem === undefined ? {} : { problem: read.record.problem }),
        appToo,
      });
    }
    return out;
  }

  private async change(input: { name: string; patch: unknown; intent: string; by: HistoryAuthor; sample?: unknown }): Promise<ChangeResult | DraftRefusal> {
    const by = checkAuthor(input.by);
    if ('ok' in by) return by;
    const intentProblem = checkIntent(input.intent);
    if (intentProblem !== undefined) return intentProblem;
    const patchProblem = checkPatch(input.patch, this.sizes);
    if (patchProblem !== undefined) return patchProblem;
    let sampleText: string | undefined;
    if (input.sample !== undefined && input.sample !== null) {
      const s = checkObject(input.sample, 'sample', this.sizes.sampleBytes);
      if (!s.ok) return s;
      sampleText = documentText(input.sample, this.sizes.fileBytes);
    }
    const at = await this.existing(input.name);
    if (!at.ok) return at;
    const { files, name } = at;
    const start = await this.snapshot(files);
    const cur = await this.current(files, name);
    if (!cur.ok) return cur;
    const before = cur.current;
    // The copies the file carries are cargo: the patch works on the definition without them, and they are put back as they came.
    if (addressesIncluded(input.patch as PatchOperation[])) return refusal('patch', INCLUDED_KEPT);
    const applied = applyBounded(withoutIncluded(before.value), input.patch as PatchOperation[], this.sizes);
    if (!applied.ok) return applied;
    const patched = applied.document;
    if (!isObj(patched)) return refusal('patch', 'The patch leaves something other than a JSON object, which is not a definition. Nothing was written.');
    if (hasIncluded(patched)) return refusal('patch', INCLUDED_KEPT);
    let after: Record<string, unknown> = withIncludedOf(patched, before.value);
    // The result is compared, not the patch's paths: a patch that replaces the whole document can change the id too.
    if (!deepEqualJson(before.value['id'], after['id'])) return refusal('id-changed', ID_KEPT);
    const size = measureJson(withoutIncluded(after), this.sizes.definitionBytes, MAX_JSON_DEPTH);
    if (size.fit === 'large') return refusal('too-large', `The patch makes the definition ${jsonSizeWords(withoutIncluded(after), 2 * this.sizes.patchBytes)} as JSON, more than the ${limitWords(this.sizes.definitionBytes)} a draft holds. Nothing was written.`);
    if (size.fit !== 'ok') return refusal('too-large', `The patch makes the definition nested more than ${MAX_JSON_DEPTH} levels deep, more than a draft holds. Nothing was written.`);
    const hadSample = await this.hasSample(files);
    const definitionChanged = !deepEqualJson(before.value, after);
    if (!definitionChanged && (input.sample === undefined || (input.sample === null && !hadSample))) return refusal('no-change', 'The patch changes nothing in the definition, and the sample is left as it is, so there is nothing to change. Read the app with read_app to see it as it is.');
    // A picture's bytes come in only through add_asset; an entry written by hand names a picture the tools hold.
    const carried = carriedDataProblem(after, 'nothing was written');
    if (carried !== undefined) return refusal('asset', carried);
    const unheld = await unheldProblem(after, before.value, this.heldIn(before.bytes), 'nothing was written');
    if (unheld !== undefined) return refusal('asset', unheld);
    const pictures = await this.picturesOf(after, before.bytes);
    const beyond = pictureBoundsProblem(after, (d) => pictures.get(d)?.length, 'nothing was written');
    if (beyond !== undefined) return refusal('asset', beyond);
    // The pictures the file carries now are kept, so that taking this change back can bring back one it removes.
    if (definitionChanged) for (const bytes of before.bytes.values()) await this.pictures.put(bytes);
    // The history is read first: a version the tools raise is above every version it holds.
    const base = await this.historyFor(files, before);
    let versionRaised = false;
    let major: string | undefined;
    if (definitionChanged && deepEqualJson(before.value['version'], after['version']) && typeof after['version'] === 'string') {
      const highest = highestVersion(after['version'], [...base.history.entries.map((e) => e.version), ...(base.history.base === undefined ? [] : [base.history.base.version])]);
      const raised = raiseVersion(highest);
      if (raised !== undefined) {
        after = { ...after, version: raised };
        versionRaised = true;
        major = raiseMajor(highest);
      }
    }
    let definition = after as Record<string, unknown>;
    // The drafts the changed definition includes, as they are now.
    const found = await this.partsOf(definition, name);
    if (!found.ok) return found;
    const parts = found.parts;
    await removeStaleCopies(files.folder);
    const suffix = randomBytes(8).toString('hex');
    const candidate = join(files.folder, `.candidate-${suffix}.oad.json`);
    const candidateSample = join(files.folder, `.candidate-${suffix}.sample.json`);
    try {
      // The candidate is a private copy even when the definition is not changed: what is timed is what was read.
      const candidateText = definitionChanged ? (await this.fileOf(definition, pictures)).text : before.text;
      if (!(await written(() => writeAtomic(candidate, candidateText)))) return unwritable(files.folder);
      if (sampleText !== undefined && !(await written(() => writeAtomic(candidateSample, sampleText)))) return unwritable(files.folder);
      // The sample the candidate is started with: the new one, none, or a private copy of the one kept.
      let sampleForLook: string | false = sampleText !== undefined ? candidateSample : false;
      let keptSampleText = sampleText;
      if (sampleText === undefined && input.sample !== null) {
        const copied = await this.candidateSample(files, name, candidateSample);
        if (!copied.ok) return copied;
        sampleForLook = copied.path;
        keptSampleText = copied.text;
      }
      let result = await this.lookAt(definitionChanged ? candidate : files.definition, sampleForLook, undefined, files, parts);
      if (!result.ok) return lookRefusal(result, { name, what: definitionChanged ? 'The changed definition' : 'The definition with the new sample', work: 'change' }, parts);
      let afterDigest = await digest(definition);
      const sample: ChangeResult['sample'] = sampleText !== undefined ? (hadSample ? 'replaced' : 'added') : input.sample === null && hadSample ? 'removed' : 'kept';
      const steps: { write: () => Promise<void>; undo: () => Promise<void> }[] = [];
      if (sample === 'replaced' || sample === 'added' || sample === 'removed') {
        const putSample = await this.restorer(files.sample, this.sizes.fileBytes);
        steps.push({ write: () => (sampleText !== undefined ? moveFile(candidateSample, files.sample) : removeFile(files.sample)), undo: putSample });
      }
      if (!definitionChanged) {
        // A start checks the sample against the definition: with a new sample, that is timed anew.
        const timed = await checkInThread({ definition: candidate, sample: sampleForLook, within: this.folder, data: files.data, maxDefinitionBytes: this.sizes.definitionBytes, maxIncluded: this.maxIncluded, ...partsInput(parts) }, this.explainTimeoutMs, this.threadOptions());
        const moved = await this.stillAsRead(name, files, start);
        if (moved !== undefined) return moved;
        const failed = await this.commit(files, steps);
        if (failed !== undefined) return failed;
        const seen = appDigest(before.digest, parts);
        this.looked.set(name, seen);
        // Without a thread in time nothing was timed, and a start times it.
        this.keepTime(name, timeKey(seen, keptSampleText), timed);
        this.lastRead.set(name, { digest: seen, key: timeKey(seen, keptSampleText) });
        return { ok: true, name, version: before.version, previousVersion: before.version, definitionChanged: false, versionRaised: false, sample, told: [], recordedOutside: false, look: result };
      }
      const explained = await this.explain(name, files, before, candidate, sampleForLook, afterDigest, major !== undefined, parts);
      if (explained.busy === true) return this.busyRefusal('change', name);
      const timedKey = timeKey(appDigest(afterDigest, parts), keptSampleText);
      let majorRaised = false;
      if (explained.breaking === true && major !== undefined) {
        // The change removes what others may rely on: the major number goes up instead, and that version is looked at as every version is.
        definition = { ...definition, version: major };
        const raisedText = (await this.fileOf(definition, pictures)).text;
        if (!(await written(() => writeAtomic(candidate, raisedText)))) return unwritable(files.folder);
        result = await this.lookAt(candidate, sampleForLook, undefined, files, parts);
        if (!result.ok) return lookRefusal(result, { name, what: 'The changed definition', work: 'change' }, parts);
        afterDigest = await digest(definition);
        majorRaised = true;
      }
      // The time is kept for the candidate as it was timed; a version whose major number was raised after is timed as it starts.
      this.keepTime(name, timedKey, explained.timed ?? 'not-in-time');
      const extended = await this.extend(base.history, before, definition, { by, intent: input.intent });
      if (!extended.ok) return extended;
      const putDefinition = await this.restorer(files.definition, this.sizes.definitionFileBytes);
      steps.push({ write: () => moveFile(candidate, files.definition), undo: putDefinition });
      const hist = await this.historySteps(files, extended.history, before, extended.rolled, base.aside);
      if (!hist.ok) return hist;
      steps.push(...hist.steps);
      const moved = await this.stillAsRead(name, files, start);
      if (moved !== undefined) return moved;
      const failed = await this.commit(files, steps);
      if (failed !== undefined) return failed;
      this.looked.set(name, appDigest(afterDigest, parts));
      this.lastRead.set(name, { digest: appDigest(afterDigest, parts), key: timeKey(appDigest(afterDigest, parts), keptSampleText) });
      const out: ChangeResult = {
        ok: true,
        name,
        version: typeof definition['version'] === 'string' ? definition['version'] : '',
        previousVersion: before.version,
        definitionChanged: true,
        versionRaised,
        sample,
        told: explained.told,
        recordedOutside: base.recordedOutside && !extended.rolled,
        look: result,
      };
      if (majorRaised) out.majorRaised = true;
      else if (explained.breaking === true) out.breaking = true;
      if (explained.explanation !== undefined) out.explanation = explained.explanation;
      if (explained.toldUnknown !== undefined) out.toldUnknown = explained.toldUnknown;
      Object.assign(out, languageFields(definition));
      const behind = leftBehindLines(before.value, definition);
      if (behind.length > 0) out.leftBehind = behind;
      if (hasIncluded(before.value)) {
        const was = await this.partsOf(before.value, name);
        const line = carriedChangeLine(before.value, was.ok ? was.parts : undefined, definition, parts);
        if (line !== undefined) out.carried = line;
      }
      // A history set aside as unreadable is named as such, even when the new one was also rolled over.
      if (base.started !== undefined) out.historyStarted = { ...base.started, ...(hist.asideName === undefined ? {} : { aside: hist.asideName }) };
      else if (extended.rolled) out.historyStarted = { why: 'rolled-over', ...(hist.asideName === undefined ? {} : { aside: hist.asideName }) };
      return out;
    } finally {
      await removeFile(candidate).catch(() => {});
      await removeFile(candidateSample).catch(() => {});
    }
  }

  /**
   * Takes back the last recorded change of the definition, never the first
   * entry. A reversal that widens what the app may do is recorded as an entry
   * of its own; any other removes the last entry, so the history ends at the
   * file as it was before that change.
   */
  async undoDraft(input: { name: string; by: HistoryAuthor }): Promise<UndoResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal('bad-name', problem);
    return this.exclusive(input.name, () => this.withLock(input.name, () => this.undo(input)));
  }

  private async undo(input: { name: string; by: HistoryAuthor }): Promise<UndoResult | DraftRefusal> {
    const by = checkAuthor(input.by);
    if ('ok' in by) return by;
    const at = await this.existing(input.name);
    if (!at.ok) return at;
    const { files, name } = at;
    const start = await this.snapshot(files);
    const cur = await this.current(files, name);
    if (!cur.ok) return cur;
    const current = cur.current;
    const read = await readHistory(files.folder, current.value['id'], this.sizes.historyBytes);
    if (read.state === 'missing') return refusal('no-history', `"${name}" has no history, so there is no change to take back. The next change starts one.`);
    if (read.state === 'unreadable') return refusal('unreadable', `The history of "${name}" could not be read (${read.why}), so there is no change to take back. The next change keeps it aside and starts a new one.`);
    let history = read.history;
    let recordedOutside = false;
    if ((await headDigest(history)) !== current.digest) {
      history = { ...history, entries: [...history.entries, await wholeEntry(current.value, TOOLS_AUTHOR, OUTSIDE_INTENT, nowUtc(), 'replace')] };
      recordedOutside = true;
    }
    if (history.entries.length <= 1) {
      const first = history.entries[0];
      // Started by the tools; a history written before they recorded such an entry as theirs names the person.
      const startedBy = first !== undefined && ((first.by.kind === TOOLS_AUTHOR.kind && first.by.id === TOOLS_AUTHOR.id) || first.by.kind === 'person');
      const restarted = first !== undefined && startedBy && (first.intent === RESTARTED_INTENT || first.intent === STARTED_INTENT);
      return refusal('nothing-to-undo',
        history.base !== undefined
          ? `There is nothing to take back: the history of "${name}" was started again from a saved copy of the app at its last change, because it had reached its bounds, and that change is where it starts. The earlier history is kept beside it.`
          : restarted && first.intent === RESTARTED_INTENT
            ? `There is nothing to take back: the history of "${name}" was started again from the file as it stood, because the earlier history could not be read, and the file as it stood then is where it starts. The earlier history is kept beside it; a change made before then cannot be taken back with these tools.`
            : restarted
              ? `There is nothing to take back: "${name}" had no history, so one was started from the file as it stood, and that is where it starts. A change made before then cannot be taken back with these tools.`
              : `There is nothing to take back: "${name}" has not been changed since it was created.`,
      );
    }
    let baseDoc: unknown;
    if (history.base !== undefined) {
      try {
        // The tools write the base document without pictures; one written by hand is read the same way.
        const read = (await readJsonBounded(files.base, this.sizes.fileBytes, BASE_FILE))?.value;
        baseDoc = read === undefined ? undefined : withoutAssetData(read);
      } catch {
        baseDoc = undefined;
      }
      if (baseDoc === undefined) return refusal('unreadable', `The saved copy the history of "${name}" starts from (${BASE_FILE}) is missing or cannot be read, so the last change cannot be taken back.`);
    }
    const last = history.entries[history.entries.length - 1]!;
    // Replaying the history checks the digest after every entry, so it runs in a thread of its own, within its time limit.
    // The history is of the definition without the copies its file carries; they are put back unchanged.
    const undone = await undoInThread({ history, current: withoutIncluded(current.value), ...(baseDoc === undefined ? {} : { base: withoutIncluded(baseDoc) }) }, this.explainTimeoutMs, this.threadOptions());
    if (!undone.ok) {
      if (undone.why === 'busy') return this.busyRefusal('undo', name);
      if (undone.why === 'replay') return refusal('undo-failed', `The history of "${name}" does not rebuild the app as it was, so the last change cannot be taken back. Make the change you want with change_app instead.`);
      if (undone.why === 'limit') return refusal('undo-failed', `Taking back the last change of "${name}" replays its history, which did not finish within the time limit of ${this.explainTimeoutMs} ms, so nothing was taken back. Make the change you want with change_app instead.`);
      return refusal('undo-failed', `Taking back the last change of "${name}" stopped before it was worked out${undone.why === 'memory' ? ', since it ran out of memory' : ''}, so nothing was taken back. Make the change you want with change_app instead.`);
    }
    const document = isObj(undone.document) ? withIncludedOf(undone.document, current.value) : undone.document;
    const fit = isObj(document) ? measureJson(withoutIncluded(document), this.sizes.definitionBytes, MAX_JSON_DEPTH).fit : 'not-json';
    if (fit === 'large') return refusal('undo-failed', `The app as it was before the last change is ${jsonSizeWords(document, this.sizes.fileBytes)} as JSON, more than the ${limitWords(this.sizes.definitionBytes)} a draft holds, so the change cannot be taken back.`);
    if (!isObj(document) || fit !== 'ok') return refusal('undo-failed', `The app as it was before the last change is not a definition a draft holds, so the change cannot be taken back.`);
    if (!deepEqualJson(current.value['id'], document['id'])) return refusal('id-changed', `Taking back the last change of "${name}" would give the app another id, so nothing was taken back. An app's id is its identity: its data and the permissions the person allowed are kept under it, so these tools never change it. Make the change you want with change_app instead, leaving id as it is.`);
    await removeStaleCopies(files.folder);
    const suffix = randomBytes(8).toString('hex');
    const candidate = join(files.folder, `.candidate-${suffix}.oad.json`);
    const candidateSample = join(files.folder, `.candidate-${suffix}.sample.json`);
    try {
      // A picture the change removed comes back from the kept pictures; one no longer kept comes back without it.
      const file = await this.fileOf(document, current.bytes);
      if (!(await written(() => writeAtomic(candidate, file.text)))) return unwritable(files.folder);
      // The sample is looked at, timed and compared with as a private copy, so that the time is kept for the sample it was timed with.
      const sampleNow = await this.candidateSample(files, name, candidateSample);
      if (!sampleNow.ok) return sampleNow;
      // The version brought back includes the drafts as they are now, not as they were when it was current.
      const found = await this.partsOf(document, name);
      if (!found.ok) return found;
      const parts = found.parts;
      const result = await this.lookAt(candidate, sampleNow.path, undefined, files, parts);
      if (!result.ok) return lookRefusal(result, { name, what: 'The app as it was before the last change', work: 'undo' }, parts);
      const afterDigest = await digest(document);
      const explained = await this.explain(name, files, current, candidate, sampleNow.path, afterDigest, false, parts);
      if (explained.busy === true) return this.busyRefusal('undo', name);
      const seen = appDigest(afterDigest, parts);
      this.keepTime(name, timeKey(seen, sampleNow.text), explained.timed ?? 'not-in-time');
      // A reversal is recorded when it widens what the app may do, and when that could not be worked out.
      const recordedWhy: UndoResult['recordedWhy'] = explained.told.length > 0 ? 'widens' : explained.toldUnknown !== undefined ? 'unknown' : undefined;
      const widens = recordedWhy !== undefined;
      let next: History;
      let rolled = false;
      if (widens) {
        const intent = `Took back: ${last.intent}`.slice(0, MAX_INTENT);
        const extended = await this.extend(history, current, document, { by, intent });
        if (!extended.ok) return extended;
        next = extended.history;
        rolled = extended.rolled;
      } else next = undone.history;
      const steps: { write: () => Promise<void>; undo: () => Promise<void> }[] = [];
      const putDefinition = await this.restorer(files.definition, this.sizes.definitionFileBytes);
      steps.push({ write: () => moveFile(candidate, files.definition), undo: putDefinition });
      const hist = await this.historySteps(files, next, current, rolled, undefined);
      if (!hist.ok) return hist;
      steps.push(...hist.steps);
      const moved = await this.stillAsRead(name, files, start);
      if (moved !== undefined) return moved;
      const failed = await this.commit(files, steps);
      if (failed !== undefined) return failed;
      this.looked.set(name, seen);
      this.lastRead.set(name, { digest: seen, key: timeKey(seen, sampleNow.text) });
      const out: UndoResult = {
        ok: true,
        name,
        undone: { intent: terminalText(last.intent, MAX_INTENT), version: terminalText(last.version, 40), by: { kind: last.by.kind, id: terminalText(last.by.id, 64) }, at: terminalText(last.at, 40) },
        version: typeof document['version'] === 'string' ? document['version'] : '',
        recorded: widens,
        ...(recordedWhy === undefined ? {} : { recordedWhy }),
        told: explained.told,
        recordedOutside,
        look: result,
      };
      if (explained.explanation !== undefined) out.explanation = explained.explanation;
      if (explained.toldUnknown !== undefined) out.toldUnknown = explained.toldUnknown;
      // An asset that was without its picture before the reversal too is not one that came back without it.
      const nowEntries = assetEntries(current.value);
      const cameBackWithout = file.missing.filter((n) => !(Object.hasOwn(nowEntries, n) && entryDigest(nowEntries[n]) === entryDigest(assetEntries(document)[n])));
      if (cameBackWithout.length > 0) out.withoutPicture = cameBackWithout;
      Object.assign(out, languageFields(document));
      return out;
    } finally {
      await removeFile(candidate).catch(() => {});
      await removeFile(candidateSample).catch(() => {});
    }
  }

  /**
   * Adds a picture to a draft as an asset: the bytes are judged by what they
   * are, held to the bounds every host accepts, kept, and the entry is put in
   * by a change like any other, with its history, look and explanation.
   */
  async addAsset(input: AddAssetInput): Promise<AddAssetResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal('bad-name', problem);
    const asset = input.asset;
    if (!isAssetName(asset)) {
      return refusal('asset', 'The asset name cannot be used, so nothing was added: an asset name is a lower-case letter followed by letters and digits, at most 64 characters, such as "headerPhoto", and not true, false, null or in.');
    }
    const bytes = input.bytes;
    const made = makeAssetEntry(bytes);
    if (!made.ok) {
      if (made.code === 'asset.unrecognized') return refusal('asset', 'The bytes are not a PNG, JPEG, WebP or GIF picture whose header can be read, so nothing was added: give a picture of one of those four types.');
      if (made.code === 'asset.tooLarge') return refusal('asset', `${made.message.replace(/^the/, 'The')}, so nothing was added: use a smaller version of it.`);
      return refusal('asset', `The picture is ${bytes.length} bytes, more than the ${bytesOfChars(1_048_576)} bytes (1048576 characters of base64) every host accepts for one picture, so nothing was added: use a smaller version of it.`);
    }
    const entry: AssetEntry = { ...made.entry, ...(input.source === undefined ? {} : { source: input.source }), ...(input.credit === undefined ? {} : { credit: input.credit }) };
    const intent = input.intent ?? `Add the picture ${assetWords(asset)}`;
    return this.exclusive(input.name, () =>
      this.withLock(input.name, async () => {
        const at = await this.existing(input.name);
        if (!at.ok) return at;
        const cur = await this.current(at.files, at.name);
        if (!cur.ok) return cur;
        const entries = assetEntries(cur.current.value);
        const had = Object.hasOwn(entries, asset);
        if (had && input.replace !== true) {
          return refusal('asset', `The app already has an asset named ${assetWords(asset)}, so nothing was added: give replace: true to put this picture in its place, or choose another name.`);
        }
        const count = Object.keys(entries).length + (had ? 0 : 1);
        if (count > FLOOR_ASSET_COUNT) {
          return refusal('asset', `The app has ${count - 1} assets, the most every host accepts, so nothing was added: remove one it does not use with change_app, or replace one.`);
        }
        const pictures = await this.picturesOf(cur.current.value, cur.current.bytes);
        let total = base64Chars(bytes.length);
        for (const [other, e] of Object.entries(entries)) {
          const d = other === asset ? undefined : entryDigest(e);
          const held = d === undefined ? undefined : pictures.get(d);
          if (held !== undefined) total += base64Chars(held.length);
        }
        if (total > FLOOR_ASSETS_DATA_CHARS) {
          return refusal('asset', `With this picture the pictures of the app would come to ${total} characters of base64, more than the ${FLOOR_ASSETS_DATA_CHARS} (${bytesOfChars(FLOOR_ASSETS_DATA_CHARS)} bytes of pictures) every host accepts for all of them together, so nothing was added: use a smaller version of it, or remove a picture the app does not use.`);
        }
        const kept = await this.pictures.put(bytes);
        if (!kept.ok) return refusal(kept.code === 'unwritable' ? 'unwritable' : 'full', kept.message);
        const value = cur.current.value;
        const patch: PatchOperation[] = isObj(value['assets'])
          ? [{ op: had ? 'replace' : 'add', path: `/assets/${asset}`, value: entry }]
          : [{ op: Object.hasOwn(value, 'assets') ? 'replace' : 'add', path: '/assets', value: { [asset]: entry } }];
        const changed = await this.change({ name: at.name, patch, intent, by: input.by });
        if (!changed.ok) {
          if (changed.code === 'no-change') return refusal('no-change', `The app already has this picture as ${assetWords(asset)}, with the same source and credit, so nothing changed.`);
          return changed;
        }
        return { ok: true, change: changed, entry, replaced: had, bytes: bytes.length };
      }),
    );
  }

  /** Looks at a draft as it is now. */
  async lookDraft(name: string, options: LookOptions = {}): Promise<LookResult | DraftRefusal> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal('bad-name', problem);
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const cur = await this.current(at.files, name);
      if (!cur.ok) return cur;
      const found = await this.partsOf(cur.current.value, name, 'it was not opened');
      if (!found.ok) return found;
      const result = await this.lookAt(at.files.definition, (await this.hasSample(at.files)) ? at.files.sample : false, options, undefined, found.parts);
      if (result.ok) this.looked.set(name, appDigest(cur.current.digest, found.parts));
      // An included draft that does not pass its checks is named, with what to fix first.
      const invalid = result.ok ? undefined : invalidPartWords(result.diagnostics ?? [], found.parts, 'it was not opened');
      if (invalid !== undefined) return refusal('parts', invalid, { diagnostics: diagnosticLines(result.diagnostics ?? []), look: result });
      return result;
    });
  }

  /**
   * The file Download writes for a draft, for the page in the chat to put
   * its pictures in and save: the carried form, as core's `withIncluded`
   * writes it, with `included` holding a copy of every app the draft's
   * references reach (found as the draft finds them: the copies its file
   * carries first, then the drafts) and the design systems they name. The
   * text leaves out the `data` of every picture, the app's own and the
   * copies', so that it stays within what one answer of the page's tools
   * carries; the page puts each in by digest. `included` is the number of
   * apps the file carries, `designs` the number of design systems, and
   * `catalogs` the catalogs the app and its copies use other than the
   * format's own (`catalogsUsed`), which no file carries. When the carried form cannot be written, as the
   * host's Download does, the file is the app without `included` (the same
   * digest), and `notCarried` says why. `digest` is the SHA-256 of the
   * text. What was written is kept while the files it came from are
   * unchanged, so a page that reads it in many parts works it out once.
   */
  async documentFile(name: string): Promise<DocumentFileRead | DraftRefusal> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal('bad-name', problem);
    const kept = this.documentRead.get(name);
    if (kept !== undefined && (await stampOf([this.folder, this.files(name).definition, ...kept.partFiles])) === kept.stamp) return kept.file;
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const before = await stampOf([this.folder, at.files.definition]);
      const stored = await this.storedDocument(name, at.files);
      if (!stored.ok) return stored;
      // An app that names no other document and carries none is saved as it is stored.
      if (!refersOrCarries(stored.value)) {
        const file: DocumentFileRead = { ok: true, text: stored.text, digest: stored.digest, version: stored.version, included: 0, designs: 0, catalogs: catalogsUsed(stored.value) };
        this.documentRead.delete(name);
        this.documentRead.set(name, { stamp: before, partFiles: [], file });
        return file;
      }
      const cur = await this.current(at.files, name, false);
      if (!cur.ok) return cur;
      const value = cur.current.value;
      const found = await this.partsOf(value, name, 'the file could not carry the apps it includes');
      const partFiles = found.ok ? found.parts.drafts.map((d) => this.files(d.name).definition) : [];
      const stamp = partFiles.length === 0 ? before : `${before},${await stampOf(partFiles)}`;
      const written = found.ok ? await this.carriedForm(name, value, found.parts, cur.current.bytes) : { ok: false as const, reason: found.message };
      const definition = written.ok ? written.definition : withoutIncluded(value);
      // Nothing to carry, and nothing carried before: the file as it is stored.
      const text = written.ok && !hasIncluded(definition) && !hasIncluded(value) ? stored.text : documentText(withoutPictureData(definition), this.sizes.definitionFileBytes);
      const file: DocumentFileRead = {
        ok: true,
        text,
        digest: text === stored.text ? stored.digest : createHash('sha256').update(text, 'utf8').digest('hex'),
        version: stored.version,
        included: written.ok ? written.included : 0,
        designs: written.ok ? written.designs : 0,
        catalogs: catalogsUsed(definition),
        ...(written.ok ? {} : { notCarried: terminalText(written.reason, 300) }),
      };
      this.documentRead.delete(name);
      this.documentRead.set(name, { stamp, partFiles, file });
      while (this.documentRead.size > MAX_PAGE_READS) this.documentRead.delete(this.documentRead.keys().next().value!);
      return file;
    });
  }

  /**
   * A draft's definition file as it is stored: its text, the SHA-256 of
   * its bytes, its version and its value. A file that carries pictures is
   * given without the `data` of its assets, written as the tools write a
   * definition, and the digest is of that text. A file larger than
   * `sizes.definitionFileBytes`, or one that is not UTF-8 text, is refused.
   */
  private async storedDocument(name: string, files: DraftFiles): Promise<{ ok: true; text: string; digest: string; version: string; value: unknown } | DraftRefusal> {
    let bytes: Buffer | undefined;
    try {
      bytes = await readBytesBounded(files.definition, this.sizes.definitionFileBytes, `${DEFINITION_FILE} of "${name}"`);
    } catch (e) {
      return refusal(e instanceof DraftFileError && e.code === 'too-large' ? 'too-large' : 'unreadable', e instanceof DraftFileError ? e.message : 'The definition could not be read.');
    }
    if (bytes === undefined) return refusal('not-an-app', `The app "${name}" has no ${DEFINITION_FILE}.`);
    let text: string;
    try {
      // A byte order mark at the start is kept, so that the text is the file's bytes exactly and matches its digest.
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return refusal('unreadable', `${DEFINITION_FILE} of "${name}" is not UTF-8 text.`);
    }
    let version = '';
    let value: unknown;
    try {
      value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) as unknown;
      if (isObj(value) && typeof value['version'] === 'string') version = terminalText(value['version'], 40);
    } catch {
      // A file that is not JSON is still the file: it is given as it is, with no version.
    }
    // The pictures are not given out with the text: it is the definition without them.
    if (Object.values(assetEntries(value)).some((e) => isObj(e) && Object.hasOwn(e, 'data'))) {
      const without = documentText(withoutAssetData(value), this.sizes.fileBytes);
      return { ok: true, text: without, digest: createHash('sha256').update(without, 'utf8').digest('hex'), version, value };
    }
    return { ok: true, text, digest: createHash('sha256').update(bytes).digest('hex'), version, value };
  }

  /** What `documentFile` wrote last, by draft, most recently used last. */
  private readonly documentRead = new Map<string, { stamp: string; partFiles: string[]; file: DocumentFileRead }>();

  /**
   * The carried form of a draft's definition (`withIncluded`), its parts as
   * the draft finds them, within the setting `maxIncluded` and the bytes of
   * one definition, each copy with the pictures the tools hold for it.
   */
  private async carriedForm(name: string, value: Record<string, unknown>, parts: Parts, own: ReadonlyMap<string, Uint8Array>): Promise<{ ok: true; definition: Record<string, unknown>; included: number; designs: number } | { ok: false; reason: string }> {
    const registry = new MemoryRegistry();
    for (const d of parts.drafts) registry.tryAdd(d.definition);
    // The design systems the person keeps beside the drafts, where every look of a draft finds them too.
    for (const design of await this.keptDesigns()) registry.tryAdd(design);
    const options = { maxIncluded: this.maxIncluded, maxDefinitionBytes: this.sizes.definitionBytes };
    try {
      let written = withIncluded(value, registry, { ...options, pictures: own });
      if (written.ok && written.missingPictures.length > 0) {
        // The pictures of copies that came from the drafts: from the kept pictures and the drafts' own files, by digest.
        const more = new Map(own);
        const source = this.pictureSource([name, ...parts.drafts.map((d) => d.name)]);
        for (const m of written.missingPictures) {
          if (more.has(m.digest)) continue;
          const got = await source.get(m.digest);
          if (got !== undefined) more.set(m.digest, got.bytes);
        }
        if (more.size > own.size) written = withIncluded(value, registry, { ...options, pictures: more });
      }
      if (!written.ok) return { ok: false, reason: written.problems[0]?.message ?? 'the apps it includes could not be put in the file' };
      return { ok: true, definition: written.definition, included: written.carried.filter((c) => c.kind === 'definition').length, designs: written.carried.filter((c) => c.kind === 'design').length };
    } catch {
      return { ok: false, reason: 'the apps it includes could not be put in the file' };
    }
  }

  /**
   * The design system the draft's definition names under `uses.design`,
   * other than one of the format's own, and whether the app as the host runs
   * it finds that design system: carried in the definition's own `included`,
   * in a file directly in the draft's own folder (`designsBeside`), or in the
   * `catalogs` folder beside the drafts. The host's Download in the browser
   * writes the file from the same registry, so `found` is also whether that
   * file holds it. Undefined when the definition names none, or names one of
   * the format's own. An app whose design system is not found is drawn with
   * the default look.
   */
  async designNamed(definition: unknown, name: string): Promise<{ id: string; version: string; found: boolean } | undefined> {
    const uses = isObj(definition) ? definition['uses'] : undefined;
    const ref = isObj(uses) ? uses['design'] : undefined;
    if (!isObj(ref) || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string' || ref['id'].startsWith('org.openappdefinition.')) return undefined;
    const id = ref['id'];
    const version = ref['version'];
    let found = false;
    try {
      const registry = new MemoryRegistry();
      for (const design of await this.designsBeside(this.files(name).folder)) registry.tryAdd(design);
      for (const design of await this.keptDesigns()) registry.tryAdd(design);
      found = findDesign(carriedCopies(definition), registry, id, version) !== undefined;
    } catch {
      found = false;
    }
    return { id, version, found };
  }

  /**
   * The design systems directly in a draft's own folder, read as the host
   * reads the documents beside an app it loads confined to the drafts folder:
   * the folder by its real path; none when it holds more than
   * `MAX_BESIDE_ENTRIES` entries; only names that do not begin with a dot and
   * end in `.oad.json`, `.oadcatalog.json` or `.oaddesign.json`; each a
   * regular file, not a link, whose real path lies inside the folder, of at
   * most `MAX_BESIDE_BYTES`; never a folder below it. The draft's own
   * definition is a definition, so it is not read again.
   */
  private async designsBeside(folder: string): Promise<unknown[]> {
    let root: string;
    try {
      root = await realpath(folder);
    } catch {
      return [];
    }
    const names: string[] = [];
    try {
      for await (const entry of await opendir(root)) {
        if (names.length >= MAX_BESIDE_ENTRIES) return [];
        names.push(entry.name);
      }
    } catch {
      return [];
    }
    const out: unknown[] = [];
    for (const name of names.sort()) {
      if (name.startsWith('.') || name === DEFINITION_FILE || !BESIDE_SUFFIXES.some((x) => name.endsWith(x))) continue;
      try {
        const path = join(root, name);
        const s = await lstat(path);
        if (!s.isFile() || s.size > MAX_BESIDE_BYTES) continue;
        const real = await realpath(path);
        if (!real.startsWith(root + sep)) continue;
        const value = JSON.parse(await readFile(real, 'utf8')) as unknown;
        if (copyKind(value) === 'design') out.push(value);
      } catch {
        // A file that cannot be read or is not JSON is passed over, as the host passes it over with a warning.
      }
    }
    return out;
  }

  /** The design systems in the `catalogs` folder beside the drafts, which a look of a draft finds; none when there is no such folder. */
  private async keptDesigns(): Promise<unknown[]> {
    const folder = join(this.folder, 'catalogs');
    if ((await entryKind(folder)) !== 'folder') return [];
    try {
      const found = await loadRegistryFromDirectories([folder], { onError: () => {} });
      return found.documents().filter((d) => copyKind(d) === 'design');
    } catch {
      return [];
    }
  }

  /**
   * What the page in the chat finds a draft's pictures in: the draft's
   * present definition without the `data` of its assets, the drafts it
   * includes as they are now, and a source of the bytes of their pictures
   * (`pictureSource`). What was read is kept for the next call while the
   * files it came from are unchanged (their size, time and identity, and
   * those of the drafts folder, where a new draft may change which one a
   * part names), so a page that reads a picture in many parts reads the
   * draft once.
   */
  async pagePictures(name: string): Promise<Refusable<{ ok: true; definition: Record<string, unknown>; parts: Parts; source: AssetSource }>> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal('bad-name', problem);
    const kept = this.pageRead.get(name);
    if (kept !== undefined && (await stampOf([this.folder, this.files(name).definition, ...kept.partFiles])) === kept.stamp) {
      this.pageRead.delete(name);
      this.pageRead.set(name, kept);
      return { ok: true, definition: kept.definition, parts: kept.parts, source: kept.source };
    }
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      // The stamp of the draft's own file is taken before it is read, so that a change made while it is read is seen by the next call.
      const before = await stampOf([this.folder, at.files.definition]);
      const cur = await this.current(at.files, name, false);
      if (!cur.ok) return cur;
      const found = await this.partsOf(cur.current.value, name, 'the picture was not shown');
      if (!found.ok) return found;
      const partFiles = found.parts.drafts.map((d) => this.files(d.name).definition);
      const stamp = partFiles.length === 0 ? before : `${before},${await stampOf(partFiles)}`;
      const source = this.pictureSource([name, ...found.parts.drafts.map((d) => d.name)]);
      const read = { stamp, partFiles, definition: cur.current.value, parts: found.parts, source };
      this.pageRead.delete(name);
      this.pageRead.set(name, read);
      while (this.pageRead.size > MAX_PAGE_READS) this.pageRead.delete(this.pageRead.keys().next().value!);
      return { ok: true, definition: read.definition, parts: read.parts, source };
    });
  }

  /**
   * The bytes of pictures by digest, for a host that runs a draft or a page
   * that shows it: the pictures the tools keep first, then those the files
   * of the drafts `names` carry, read when asked. Every answer is the bytes
   * whose digest is the one asked for, with the media type their header
   * names.
   */
  pictureSource(names: readonly string[]): AssetSource {
    return {
      get: async (digest: string) => {
        let bytes = await this.pictures.get(digest);
        for (const n of names) {
          if (bytes !== undefined) break;
          if (draftNameProblem(n) !== undefined) continue;
          const cur = await this.current(this.files(n), n, false);
          if (cur.ok) bytes = cur.current.bytes.get(digest);
        }
        if (bytes === undefined || digestBytesSync(bytes) !== digest) return undefined;
        return { type: readPictureHeader(bytes)?.type ?? '', bytes };
      },
    };
  }

  /** The bytes of the pictures the drafts of `parts` name, by digest, from the pictures kept, their own files and then `more`, each checked against its digest: for a look, which takes them as data. */
  private async partPictures(parts: Parts, more: ReadonlyMap<string, Uint8Array> = new Map()): Promise<Map<string, Uint8Array>> {
    const out = new Map<string, Uint8Array>();
    for (const d of parts.drafts) {
      const source = this.pictureSource([d.name]);
      // The pictures of the draft, and of the copies its own file carries.
      const digests = [...Object.values(assetEntries(d.definition)).map(entryDigest), ...carriedPictureDigests(d.definition)];
      for (const digest of digests) {
        if (digest === undefined || out.has(digest)) continue;
        const got = await source.get(digest);
        if (got !== undefined) out.set(digest, got.bytes);
        else {
          const given = more.get(digest);
          if (given !== undefined && digestBytesSync(given) === digest) out.set(digest, given);
        }
      }
    }
    return out;
  }

  /** The definition of a draft as it is on disk. */
  async readDraft(name: string): Promise<{ ok: true; definition: Record<string, unknown>; version: string; digest: string } | DraftRefusal> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal('bad-name', problem);
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const cur = await this.current(at.files, name);
      if (!cur.ok) return cur;
      return { ok: true, definition: cur.current.value, version: cur.current.version, digest: cur.current.digest };
    });
  }

  /**
   * Takes a draft apart (see drafts-unpack.ts): the draft is kept without
   * the copies its file carries, and each carried definition becomes a
   * draft of its own, with a history that starts with it. Everything is
   * worked out first; when anything is refused, nothing changes. The
   * draft's definition, and so its digest and history, stay as they are.
   */
  async unpackDraft(input: { name: string; by: HistoryAuthor } & UnpackChoices): Promise<UnpackResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal('bad-name', problem);
    const by = checkAuthor(input.by);
    if ('ok' in by) return by;
    const name = input.name;
    return this.exclusive(name, () => this.exclusive('\0create', () => this.withLock(name, () => this.unpack(name, input, by))));
  }

  private async unpack(name: string, choices: UnpackChoices, by: HistoryAuthor): Promise<UnpackResult | DraftRefusal> {
    const at = await this.existing(name);
    if (!at.ok) return at;
    const { files } = at;
    const start = await this.snapshot(files);
    const cur = await this.current(files, name);
    if (!cur.ok) return cur;
    const value = cur.current.value;
    if (!hasIncluded(value)) return refusal('no-change', `"${name}" carries no copies of other apps in its file, so there is nothing to take apart, and nothing was changed.`);
    // Every other draft as it is now: what a copy may be reused for, refused by, or stand in front of. The names of definitions kept unfinished are not given to a copy.
    const read = draftReader(this.index);
    const others: IncludedDraft[] = [];
    let count = 0;
    for (const other of await this.names()) {
      if (other === name) continue;
      if (!(await emptyFolder(join(this.folder, other)))) count++;
      const r = await read(other);
      if (r.ok) others.push(r.draft);
    }
    // Whether a draft holds a picture: kept by the tools, or in its own file.
    const ownBytes = new Map<string, ReadonlyMap<string, Uint8Array>>();
    const held: PicturesHeld = {
      bytes: cur.current.bytes,
      holds: async (draft, d) => {
        if (await this.pictures.has(d)) return true;
        let own = ownBytes.get(draft);
        if (own === undefined) {
          const c = draftNameProblem(draft) === undefined ? await this.current(this.files(draft), draft, false) : undefined;
          own = c?.ok === true ? c.current.bytes : new Map<string, Uint8Array>();
          ownBytes.set(draft, own);
        }
        return own.has(d);
      },
    };
    const planned = await planUnpack(name, value, others, choices, { maxIncluded: this.maxIncluded, maxDrafts: MAX_DRAFTS, maxName: MAX_DRAFT_NAME, reserved: new Set([...RESERVED, ...(await listUnfinished(this.folder)).map((e) => e.name)]), count: count + 1 }, held);
    if (!planned.ok) return refusal(planned.code, planned.message);
    const plan = planned.plan;
    // Each new draft is put together beside the folder's drafts and checked as a draft of its own, as one that is made or
    // imported is, before anything is written: its parts are found among the drafts as they will be after the step.
    const staged: { m: (typeof plan.made)[number]; staging: string }[] = [];
    const unstage = async (): Promise<void> => {
      for (const s of staged) await removeFolder(s.staging).catch(() => {});
    };
    const at0 = nowUtc();
    const newDrafts: IncludedDraft[] = [];
    for (const m of plan.made) newDrafts.push({ name: m.name, id: m.copy.id, version: m.copy.version, digest: await digest(m.definition), definition: m.definition, bytes: JSON.stringify(withoutIncluded(m.definition)).length });
    for (const m of plan.made) {
      const staging = join(this.folder, `.new-${randomBytes(8).toString('hex')}`);
      try {
        await mkdir(staging, { mode: 0o700 });
        staged.push({ m, staging });
        const file = await this.fileOf(m.definition, cur.current.bytes);
        const history = createHistory(m.copy.id);
        history.entries.push(await wholeEntry(m.definition, by, `Taken out of the file of "${name}", which carried it.`, at0, 'add'));
        const historyFile = historyText(history, this.sizes.historyBytes);
        const ok = historyFile !== undefined && (await written(() => writeAtomic(join(staging, DEFINITION_FILE), file.text))) && (await written(() => writeAtomic(join(staging, HISTORY_FILE), historyFile)));
        if (!ok) throw new Error('unwritable');
      } catch {
        await unstage();
        return unwritable(this.folder, true);
      }
      const notADraft = (first: string): DraftRefusal =>
        refusal('checks', `Nothing was changed: the copy of ${copyWords(m.copy)} that the file of "${name}" carries does not pass the checks of a draft of its own, so it cannot become the draft "${m.name}"; its first problem is ${terminalText(first, 600).replace(/[.]+$/u, '')}. The copies came with the file as they are, and the person can fix the file by hand.`);
      const found = await findParts(this.index, m.definition, m.name, newDrafts.filter((n) => n.name !== m.name));
      if (!found.ok) {
        await unstage();
        return notADraft(found.problem);
      }
      const result = await this.lookAt(join(staging, DEFINITION_FILE), false, undefined, undefined, found.parts, cur.current.bytes);
      if (!result.ok) {
        await unstage();
        const first = result.diagnostics !== undefined && result.diagnostics.length > 0 ? diagnosticLines(result.diagnostics, 1)[0]! : (result.failure ?? 'the look gave no reason').split(staging).join(`the new draft "${m.name}"`);
        return notADraft(first);
      }
    }
    const moved = await this.stillAsRead(name, files, start);
    if (moved !== undefined) {
      await unstage();
      return moved;
    }
    // The pictures of the copies are kept, as those of a file that comes in are: a draft reused for a copy holds those it was without from here.
    for (const bytes of cur.current.bytes.values()) {
      const kept = await this.pictures.put(bytes);
      if (!kept.ok) {
        await unstage();
        return refusal(kept.code === 'unwritable' ? 'unwritable' : 'full', kept.message);
      }
    }
    const placed: string[] = [];
    const undo = async (): Promise<void> => {
      for (const folder of placed) await removeFolder(folder).catch(() => {});
      await unstage();
    };
    for (const { m, staging } of staged) {
      const target = this.files(m.name);
      if ((await entryKind(target.folder)) !== 'missing' && !(await emptyFolder(target.folder))) {
        await undo();
        return refusal('changed-meanwhile', `A draft named "${m.name}" appeared while "${name}" was taken apart, so nothing was changed. Try again.`);
      }
      try {
        await rename(staging, target.folder);
        placed.push(target.folder);
      } catch {
        await undo();
        return unwritable(this.folder, true);
      }
    }
    // The app's own file last: the same definition, without the copies that are drafts now.
    const putDefinition = await this.restorer(files.definition, this.sizes.definitionFileBytes);
    const text = (await this.fileOf(plan.app, cur.current.bytes)).text;
    if (!(await written(() => writeAtomic(files.definition, text)))) {
      await putDefinition().catch(() => {});
      await undo();
      return unwritable(files.folder);
    }
    return {
      ok: true,
      name,
      made: plan.made.map((m) => ({ name: m.name, label: copyWords(m.copy) })),
      reused: plan.reused.map((r) => ({ name: r.draft, label: copyWords(r.copy), added: r.added })),
      dropped: plan.dropped.map((d) => ({ name: d.draft, label: copyWords(d.copy), ...(d.same === undefined ? {} : { which: keptSameDigestWords(d.same) }) })),
      designs: plan.designs.map((d) => ({ label: copyWords(d.copy), in: d.in })),
      now: plan.now,
    };
  }

  /** Whether a draft has a sample document, for a caller that runs it. The name must have been checked. */
  async sampleOf(name: string): Promise<string | false> {
    const files = this.files(name);
    return (await this.hasSample(files)) ? files.sample : false;
  }

  /** Checks a draft's folder and files as every operation does; for a caller that runs it. */
  async check(name: string): Promise<Refusable<{ ok: true; files: DraftFiles }>> {
    const at = await this.existing(name);
    return at.ok ? { ok: true, files: at.files } : at;
  }

  /** The names of the drafts in the folder, sorted: folders with a valid name that are not links. */
  async names(): Promise<string[]> {
    const entries = await readdir(this.folder, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && draftNameProblem(e.name) === undefined)
      .map((e) => e.name)
      .sort();
  }

  /** One summary for each draft: its name, and its app's name and version. */
  async listDrafts(): Promise<DraftSummary[]> {
    const out: DraftSummary[] = [];
    const cache = new Map<string, { key: string; summary: DraftSummary }>();
    for (const name of await this.names()) {
      const files = this.files(name);
      let key = '';
      try {
        const s = await stat(files.definition);
        key = `${s.ino}:${s.size}:${s.mtimeMs}`;
      } catch {
        key = 'missing';
      }
      // A folder with nothing in it is not an app.
      if (key === 'missing' && (await emptyFolder(files.folder))) continue;
      const cached = this.listCache.get(name);
      if (cached !== undefined && cached.key === key) {
        cache.set(name, cached);
        out.push(cached.summary);
        continue;
      }
      // A list needs no digest, which would take the longest of the work on each definition.
      const cur = await this.current(files, name, false);
      const summary: DraftSummary = cur.ok
        ? { name, app: { name: terminalText(listedName(cur.current.value), 120), version: terminalText(cur.current.version, 40) } }
        : { name, problem: terminalText(cur.message, 300) };
      cache.set(name, { key, summary });
      out.push(summary);
    }
    this.listCache = cache;
    return out;
  }
}

/** Whether `folder` is the root of the file system, the home folder or a folder above it. */
function tooWide(folder: string): boolean {
  if (parse(folder).root === folder) return true;
  const home = resolve(homedir());
  return home === folder || home.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

/** Opens the drafts in a folder, making the folder (readable by its owner only) when it does not exist. */
export async function openDrafts(options: DraftsOptions): Promise<Drafts> {
  if (options === null || typeof options !== 'object' || typeof options.folder !== 'string' || !isAbsolute(options.folder) || options.folder.length > 4000) {
    throw new Error('The drafts folder must be given as an absolute path.');
  }
  if (options.maxDefinitionBytes !== undefined) {
    const problem = definitionLimitProblem(options.maxDefinitionBytes);
    if (problem !== undefined) throw new Error(problem);
  }
  if (options.maxIncluded !== undefined) {
    const problem = maxIncludedProblem(options.maxIncluded);
    if (problem !== undefined) throw new Error(problem);
  }
  const written = resolve(options.folder);
  if ((await entryKind(written)) === 'missing') await mkdir(written, { recursive: true, mode: 0o700 });
  const real = await realpath(written);
  if (!(await stat(real)).isDirectory()) throw new Error(`The drafts folder ${terminalText(written, 300)} is not a folder.`);
  if (tooWide(real)) throw new Error(`The drafts folder ${terminalText(written, 300)} is the root, the home folder or a folder above it; choose a folder of its own, such as ${join(homedir(), 'oad-drafts')}.`);
  return new Drafts(real, options);
}
