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
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, realpath, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { PatchError, appendHistory, applyPatch, createHistory, deepEqualJson, digest, parsePointer, undoLast } from '@openappdefinition/core';
import type { History, HistoryAuthor, PatchOperation } from '@openappdefinition/core';
import { DEFAULT_PERSON, loadSource, terminalText } from '@openappdefinition/host';
import { explainChange, renderChange, renderText } from '@openappdefinition/inspect';
import type { Change, ChangeExplanation, Line } from '@openappdefinition/inspect';
import { DraftFileError, documentText, entryKind, measureJson, moveFile, readBounded, readJsonBounded, removeFile, removeFolder, writeAtomic } from './drafts-files.ts';
import {
  BASE_FILE,
  HISTORY_FILE,
  MAX_HISTORY_BYTES,
  MAX_HISTORY_ENTRIES,
  MAX_ROLLED_OVER,
  OUTSIDE_INTENT,
  asideName,
  headDigest,
  historyBytes,
  nowUtc,
  readHistory,
  rolledOver,
  wholeEntry,
} from './drafts-history.ts';
import { MAX_LOOK_FILE_BYTES, look } from './look.ts';
import type { LookOptions, LookResult } from './look.ts';

export { MAX_HISTORY_BYTES, MAX_HISTORY_ENTRIES, MAX_ROLLED_OVER, OUTSIDE_INTENT } from './drafts-history.ts';

/** Drafts a folder holds at most. */
export const MAX_DRAFTS = 200;
/** The largest definition and sample document, as compact JSON, in bytes. */
export const MAX_DEFINITION_BYTES = 1024 * 1024;
export const MAX_SAMPLE_BYTES = 1024 * 1024;
/** Operations of one patch, at most; and the bytes its copy operations may copy in all. */
export const MAX_PATCH_OPERATIONS = 200;
export const MAX_PATCH_COPY_BYTES = 1024 * 1024;
/** The longest intent, in characters. */
export const MAX_INTENT = 2000;
/** The longest draft name. */
export const MAX_DRAFT_NAME = 40;
/** How deep a definition, a sample or a patch value may nest. */
export const MAX_JSON_DEPTH = 256;
/** The longest JSON pointer a patch operation or a read takes. */
export const MAX_POINTER = 2000;

export const DEFINITION_FILE = 'app.oad.json';
export const SAMPLE_FILE = 'sample-data.json';
export const DATA_FOLDER = '.oad';

const NAME = /^[a-z][a-z0-9-]*$/;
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
export interface DraftRefusal {
  ok: false;
  message: string;
  /** The checks' diagnostics, one line each (code, pointer, message), at most 40 and a line that counts the rest. */
  diagnostics?: string[];
  /** The look's result, when the look ran and the app did not open. */
  look?: LookResult;
}

/** A change the person must be told about: it widens what the app may do, or adds or alters what it does outside itself. */
export interface ToldChange {
  text: string;
  details: string[];
  /** It concerns a permission, which the person allows or declines in the app's page. */
  permission: boolean;
  widens: boolean;
  outside: boolean;
}

export interface CreateResult {
  ok: true;
  name: string;
  app: { id: string; name: string; version: string };
  look: LookResult;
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
  sample: 'kept' | 'replaced' | 'removed' | 'added';
  /** The change in plain words, as `renderChange` gives it, cleaned. */
  explanation?: string;
  told: ToldChange[];
  /** Why what the change widens could not be worked out; the person must then be told to review the app. */
  toldUnknown?: string;
  /** The file had been changed by hand, and that change was recorded first, as the person's. */
  recordedOutside: boolean;
  /** The history was started again before this change: rolled over at its bounds, or because it could not be read or was missing. */
  historyStarted?: { why: 'rolled-over' | 'unreadable' | 'missing'; aside?: string; detail?: string };
  look: LookResult;
}

export interface UndoResult {
  ok: true;
  name: string;
  undone: { intent: string; version: string; by: HistoryAuthor; at: string };
  version: string;
  /** The reversal widens what the app may do, so it was recorded as an entry of its own instead of removing the last one. */
  recorded: boolean;
  explanation?: string;
  told: ToldChange[];
  toldUnknown?: string;
  recordedOutside: boolean;
  look: LookResult;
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
  /** The id of the person the drafts belong to, recorded as the author of a change made by hand. Default: the host's default owner. */
  owner?: string;
  /** The time limit of each look, in milliseconds. Default: the look's own. */
  lookTimeoutMs?: number;
}

type Refusable<T> = T | DraftRefusal;

function refusal(message: string, extra: Partial<DraftRefusal> = {}): DraftRefusal {
  return { ok: false, message, ...extra };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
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

/** Why a look did not open the app, as a refusal that says what to do next. */
function lookRefusal(result: LookResult, what: string): DraftRefusal {
  if (result.diagnostics !== undefined && result.diagnostics.length > 0) {
    return refusal(`${what} does not pass its checks, so nothing was written. Fix each diagnostic below and try again; the guide topic "mistakes" explains the common ones.`, { diagnostics: diagnosticLines(result.diagnostics), look: result });
  }
  return refusal(`${what} did not open, so nothing was written: ${terminalText(result.failure ?? 'the look gave no reason', 1500)}`, { look: result });
}

function inputProblem(field: string, problem: string): DraftRefusal {
  return refusal(`${field} ${problem}`);
}

/** Checks a JSON object given as input: its shape, its size and its depth. */
function checkObject(value: unknown, field: string, max: number): Refusable<{ ok: true; text: string }> {
  if (!isObj(value)) return inputProblem(field, 'must be a JSON object.');
  const m = measureJson(value, max, MAX_JSON_DEPTH);
  if (m.fit === 'large') return inputProblem(field, `is larger than ${max} bytes as JSON, the most a draft holds. Make it smaller.`);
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
  if (!isObj(by) || (by['kind'] !== 'person' && by['kind'] !== 'agent') || typeof by['id'] !== 'string' || by['id'] === '' || by['id'].length > 200) return refusal('The author of a change must be { kind: "person" | "agent", id } with an id of at most 200 characters.');
  return { kind: by['kind'], id: by['id'] };
}

/** Why a patch cannot be used, checked by shape and count before anything of it is applied. */
function checkPatch(patch: unknown): DraftRefusal | undefined {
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
  const m = measureJson(patch, 2 * MAX_DEFINITION_BYTES, MAX_JSON_DEPTH);
  if (m.fit !== 'ok') return inputProblem('patch', m.fit === 'large' ? `is larger than ${2 * MAX_DEFINITION_BYTES} bytes as JSON. Make the change in smaller steps.` : m.fit === 'deep' ? `holds a value nested more than ${MAX_JSON_DEPTH} levels deep.` : 'holds a value that is not JSON data.');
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
 * Applies a checked patch one operation at a time. What its copy operations
 * copy is measured first and bounded in all, so a patch cannot make a
 * document grow beyond what its own text and that bound allow.
 */
function applyBounded(doc: unknown, patch: readonly PatchOperation[]): Refusable<{ ok: true; document: unknown }> {
  let cur = doc;
  let copied = 0;
  for (let i = 0; i < patch.length; i++) {
    const op = patch[i]!;
    const where = terminalText('path' in op ? op.path : '', 200) || '(the whole document)';
    if (op.op === 'copy') {
      let tokens: string[] | undefined;
      try {
        tokens = parsePointer(op.from);
      } catch {
        tokens = undefined;
      }
      if (tokens === undefined) {
        return refusal(`The patch was not applied: operation ${i} (copy to ${where}): from is not a JSON pointer. Nothing was written.`);
      }
      const m = measureJson(valueAt(cur, tokens), MAX_PATCH_COPY_BYTES - copied, MAX_JSON_DEPTH);
      if (m.fit === 'large') return refusal(`The patch was not applied: its copy operations copy more than ${MAX_PATCH_COPY_BYTES} bytes in all. Nothing was written.`);
      if (m.fit === 'ok') copied += Buffer.byteLength(m.text, 'utf8');
    }
    try {
      cur = applyPatch(cur, [op]);
    } catch (e) {
      const why = e instanceof PatchError ? e.message.replace(/^operation 0: /, '') : 'it could not be applied';
      return refusal(`The patch was not applied: operation ${i} (${op.op} ${where}) failed: ${terminalText(why, 400)}. Nothing was written. Read the app with read_app to see the paths as they are now.`);
    }
  }
  return { ok: true, document: cur };
}

/** The version with its last number raised by one: 1.0.0 becomes 1.0.1. Undefined for a version without a number. */
export function raiseVersion(version: string): string | undefined {
  const m = /(\d+)(\D*)$/.exec(version);
  if (m === null) return undefined;
  const next = (BigInt(m[1]!) + 1n).toString();
  return `${version.slice(0, m.index)}${next}${m[2]!}`;
}

/** One line cleaned for a terminal, its leading indentation kept. */
export function cleanIndented(line: string, max = 1000): string {
  const indent = /^ {0,40}/.exec(line)![0];
  return `${indent}${terminalText(line.slice(indent.length), max)}`;
}

/** Text of several lines, each cleaned with its indentation kept, cut to `maxLines` lines and `maxChars` characters. */
export function cleanLines(text: string, maxLines: number, maxChars: number): string {
  const lines = text.split('\n').map((l) => cleanIndented(l));
  let out = lines.slice(0, maxLines).join('\n');
  if (out.length > maxChars) out = `${out.slice(0, maxChars)}\n[the rest of the explanation was cut]`;
  else if (lines.length > maxLines) out += `\n[${lines.length - maxLines} more lines were cut]`;
  return out;
}

/** The details of a change as lines, a nested one indented under its parent, at most 16. */
function detailLines(details: readonly Line[]): string[] {
  const out: string[] = [];
  const walk = (lines: readonly Line[], depth: number): void => {
    for (const d of lines) {
      if (out.length >= 16) return;
      out.push(`${'  '.repeat(depth)}${terminalText(renderText(d.text), 400)}`);
      if (depth < 2 && d.children !== undefined) walk(d.children, depth + 1);
    }
  };
  walk(details, 0);
  return out;
}

function toldOf(change: ChangeExplanation): ToldChange[] {
  return [...change.permissions, ...change.changes]
    .filter((c: Change) => c.widens || c.outside)
    .slice(0, 50)
    .map((c) => ({
      text: terminalText(renderText(c.text), 600),
      details: detailLines(c.details),
      permission: c.permission,
      widens: c.widens,
      outside: c.outside,
    }));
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
}

/** The drafts in one folder. Open it with `openDrafts`. */
export class Drafts {
  /** The drafts folder, by its real path. */
  readonly folder: string;
  readonly owner: string;
  private readonly lookTimeoutMs: number | undefined;
  /** The digest of the last definition a look opened in this process, for each draft. */
  private readonly looked = new Map<string, string>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly held = new AsyncLocalStorage<ReadonlySet<string>>();
  private listCache = new Map<string, { key: string; summary: DraftSummary }>();

  constructor(folder: string, options: DraftsOptions) {
    this.folder = folder;
    this.owner = options.owner ?? DEFAULT_PERSON.id;
    this.lookTimeoutMs = options.lookTimeoutMs;
  }

  /**
   * Runs `fn` while no other operation on the draft `name` runs; a second
   * one waits for the first. Calls of this store made inside `fn` for the
   * same name do not wait again.
   */
  async exclusive<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const held = this.held.getStore();
    if (held?.has(name) === true) return fn();
    const previous = this.tails.get(name) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const tail = previous.then(() => mine);
    this.tails.set(name, tail);
    await previous;
    try {
      return await this.held.run(new Set([...(held ?? []), name]), fn);
    } finally {
      release();
      if (this.tails.get(name) === tail) this.tails.delete(name);
    }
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
    if (problem !== undefined) return refusal(problem);
    const files = this.files(name as string);
    const kind = await entryKind(files.folder);
    if (kind === 'missing') return refusal(`There is no app named "${name as string}". list_apps lists the apps there are; create_app makes a new one.`);
    if (kind === 'link') return refusal(`The folder of "${name as string}" is a symbolic link, and the tools do not follow links. The person can replace it with the folder itself.`);
    if (kind !== 'folder') return refusal(`"${name as string}" in the drafts folder is not a folder, so it is not an app.`);
    for (const [label, path] of [[DEFINITION_FILE, files.definition], [SAMPLE_FILE, files.sample], [HISTORY_FILE, files.history], [BASE_FILE, files.base], [DATA_FOLDER, files.data]] as const) {
      if ((await entryKind(path)) === 'link') return refusal(`${label} of "${name as string}" is a symbolic link, and the tools do not follow links. The person can replace it with the file itself.`);
    }
    return { ok: true, name: name as string, files };
  }

  /** The definition of a draft as it is on disk, with its bounds checked. */
  private async current(files: DraftFiles, name: string): Promise<Refusable<{ ok: true; current: Current }>> {
    let read;
    try {
      read = await readJsonBounded(files.definition, MAX_LOOK_FILE_BYTES, `${DEFINITION_FILE} of "${name}"`);
    } catch (e) {
      return refusal(`${e instanceof DraftFileError ? e.message : 'The definition could not be read.'} The person can fix the file by hand.`);
    }
    if (read === undefined) return refusal(`The app "${name}" has no ${DEFINITION_FILE}. The person may have removed it; create the app again under another name.`);
    if (!isObj(read.value)) return refusal(`${DEFINITION_FILE} of "${name}" does not hold a JSON object. The person can fix the file by hand.`);
    const m = measureJson(read.value, MAX_DEFINITION_BYTES, MAX_JSON_DEPTH);
    if (m.fit !== 'ok') return refusal(`${DEFINITION_FILE} of "${name}" is larger than ${MAX_DEFINITION_BYTES} bytes as JSON or nested too deeply, more than a draft holds.`);
    const value = read.value;
    return { ok: true, current: { value, digest: await digest(value), version: typeof value['version'] === 'string' ? value['version'] : '' } };
  }

  private async hasSample(files: DraftFiles): Promise<boolean> {
    return (await entryKind(files.sample)) === 'file';
  }

  private lookOptions(options: LookOptions = {}): LookOptions {
    return this.lookTimeoutMs === undefined ? options : { timeoutMs: this.lookTimeoutMs, ...options };
  }

  /** Looks at a definition file of a draft, within the drafts folder. */
  private lookAt(definition: string, sample: string | false, options?: LookOptions): Promise<LookResult> {
    return look({ definition, sample, within: this.folder }, this.lookOptions(options));
  }

  /** The digest of the last definition a look opened for `name` in this process. */
  lookedDigest(name: string): string | undefined {
    return this.looked.get(name);
  }

  /**
   * Makes sure a look opened the draft's definition as it is now, looking at
   * it when none has: the one condition under which the host may load it.
   */
  async ensureLooked(name: string): Promise<Refusable<{ ok: true; digest: string; look?: LookResult }>> {
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const cur = await this.current(at.files, name);
      if (!cur.ok) return cur;
      if (this.looked.get(name) === cur.current.digest) return { ok: true, digest: cur.current.digest };
      const result = await this.lookAt(at.files.definition, (await this.hasSample(at.files)) ? at.files.sample : false, { acts: [] });
      if (!result.ok) return lookRefusal(result, `The definition of "${name}" as it is now`);
      this.looked.set(name, cur.current.digest);
      return { ok: true, digest: cur.current.digest, look: result };
    });
  }

  /** Creates a draft: checks the input, looks at the definition in a folder of its own inside the drafts folder, and moves it into place with a new history. */
  async createDraft(input: { name: string; definition: unknown; sample?: unknown; intent: string; by: HistoryAuthor }): Promise<CreateResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal(problem);
    const name = input.name;
    return this.exclusive(name, () => this.exclusive('\0create', () => this.create(name, input)));
  }

  private async create(name: string, input: { definition: unknown; sample?: unknown; intent: string; by: HistoryAuthor }): Promise<CreateResult | DraftRefusal> {
    const by = checkAuthor(input.by);
    if ('ok' in by) return by;
    const intentProblem = checkIntent(input.intent);
    if (intentProblem !== undefined) return intentProblem;
    const def = checkObject(input.definition, 'definition', MAX_DEFINITION_BYTES);
    if (!def.ok) return def;
    let sampleText: string | undefined;
    if (input.sample !== undefined) {
      const s = checkObject(input.sample, 'sample', MAX_SAMPLE_BYTES);
      if (!s.ok) return s;
      sampleText = documentText(input.sample, MAX_LOOK_FILE_BYTES);
    }
    const files = this.files(name);
    if ((await entryKind(files.folder)) !== 'missing') return refusal(`An app named "${name}" exists already. Change it with change_app, or choose another name.`);
    const count = (await this.names()).length;
    if (count >= MAX_DRAFTS) return refusal(`The drafts folder holds ${count} apps, the most it keeps. The person can remove apps they no longer want from ${terminalText(this.folder, 300)}.`);

    const staging = join(this.folder, `.new-${randomBytes(8).toString('hex')}`);
    await mkdir(staging, { mode: 0o700 });
    try {
      const definition = input.definition as Record<string, unknown>;
      await writeAtomic(join(staging, DEFINITION_FILE), documentText(definition, MAX_LOOK_FILE_BYTES));
      if (sampleText !== undefined) await writeAtomic(join(staging, SAMPLE_FILE), sampleText);
      const result = await this.lookAt(join(staging, DEFINITION_FILE), sampleText === undefined ? false : join(staging, SAMPLE_FILE));
      if (!result.ok) return lookRefusal(result, 'The definition');
      const history = createHistory(String(definition['id']));
      history.entries.push(await wholeEntry(definition, by, input.intent, nowUtc(), 'add'));
      await writeAtomic(join(staging, HISTORY_FILE), documentText(history, MAX_HISTORY_BYTES));
      if ((await entryKind(files.folder)) !== 'missing') return refusal(`An app named "${name}" appeared while this one was checked. Choose another name.`);
      await rename(staging, files.folder);
      this.looked.set(name, await digest(definition));
      return {
        ok: true,
        name,
        app: { id: terminalText(result.app?.id ?? definition['id'], 120), name: terminalText(result.app?.name ?? '', 120), version: terminalText(result.app?.version ?? definition['version'], 40) },
        look: result,
      };
    } finally {
      await removeFolder(staging).catch(() => {});
    }
  }

  /**
   * The history to extend for a change from `current`: the one on disk when
   * it can be read, with an entry by the person first when it does not end
   * at the file; otherwise a new one started from the file as it stands.
   */
  private async historyFor(files: DraftFiles, current: Current): Promise<{ history: History; recordedOutside: boolean; started?: { why: 'unreadable' | 'missing'; detail?: string }; aside?: 'unreadable' }> {
    const read = await readHistory(files.folder, current.value['id']);
    const owner: HistoryAuthor = { kind: 'person', id: this.owner };
    if (read.state !== 'ok') {
      const history = createHistory(String(current.value['id']));
      const intent = read.state === 'missing' ? 'Started the history from the file as it stood, which had none' : 'Started the history again from the file as it stood, because the earlier one could not be read; it is kept beside it';
      history.entries.push(await wholeEntry(current.value, owner, intent, nowUtc(), 'add'));
      return read.state === 'missing' ? { history, recordedOutside: false, started: { why: 'missing' } } : { history, recordedOutside: false, started: { why: 'unreadable', detail: read.why }, aside: 'unreadable' };
    }
    const history = read.history;
    if ((await headDigest(history)) === current.digest) return { history, recordedOutside: false };
    // The person changed the file by hand: their change is recorded first, as a patch that replaces the whole document.
    const entry = await wholeEntry(current.value, owner, OUTSIDE_INTENT, nowUtc(), 'replace');
    return { history: { ...history, entries: [...history.entries, entry] }, recordedOutside: true };
  }

  /**
   * Extends `history` from `before` to `after`, rolling it over first when
   * the entry would take it past its bounds: the full history is moved aside,
   * `before` becomes the base document, and a new history starts from it.
   */
  private async extend(history: History, before: Current, after: Record<string, unknown>, meta: { by: HistoryAuthor; intent: string }): Promise<{ history: History; rolled: boolean }> {
    const appended = await appendHistory(history, before.value, after, { by: meta.by, intent: meta.intent, at: nowUtc() });
    if (appended.entries.length <= MAX_HISTORY_ENTRIES && historyBytes(appended) <= MAX_HISTORY_BYTES) return { history: appended, rolled: false };
    const base = createHistory(String(before.value['id']), { version: before.version, digest: before.digest });
    return { history: await appendHistory(base, before.value, after, { by: meta.by, intent: meta.intent, at: nowUtc() }), rolled: true };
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
        return refusal(`The change could not be written to the drafts folder (${terminalText(files.folder, 300)}), so the app was left as it was. The person can check that the folder can be written to.`);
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
  private async historySteps(files: DraftFiles, history: History, before: Current, rolled: boolean, aside: 'unreadable' | undefined): Promise<{ steps: { write: () => Promise<void>; undo: () => Promise<void> }[]; asideName?: string }> {
    const steps: { write: () => Promise<void>; undo: () => Promise<void> }[] = [];
    let named: string | undefined;
    const now = new Date();
    if (aside !== undefined && (await entryKind(files.history)) !== 'missing') {
      named = await asideName(files.folder, 'unreadable', now);
      const to = join(files.folder, named);
      steps.push({ write: () => moveFile(files.history, to), undo: () => moveFile(to, files.history) });
    }
    if (rolled) {
      named = await asideName(files.folder, 'rolled-over', now);
      const to = join(files.folder, named);
      const putBase = await this.restorer(files.base, MAX_LOOK_FILE_BYTES);
      steps.push({ write: () => moveFile(files.history, to), undo: () => moveFile(to, files.history) });
      steps.push({ write: () => writeAtomic(files.base, documentText(before.value, MAX_LOOK_FILE_BYTES)), undo: putBase });
      // At most MAX_ROLLED_OVER are kept: the oldest go once the new history is in place.
      steps.push({ write: () => writeAtomic(files.history, documentText(history, MAX_HISTORY_BYTES)), undo: async () => {} });
      steps.push({
        write: async () => {
          const kept = await rolledOver(files.folder);
          for (const old of kept.slice(0, Math.max(0, kept.length - MAX_ROLLED_OVER))) await removeFile(join(files.folder, old)).catch(() => {});
        },
        undo: async () => {},
      });
      return { steps, asideName: named };
    }
    const putHistory = await this.restorer(files.history, MAX_HISTORY_BYTES);
    steps.push({ write: () => writeAtomic(files.history, documentText(history, MAX_HISTORY_BYTES)), undo: aside !== undefined ? () => removeFile(files.history) : putHistory });
    return named === undefined ? { steps } : { steps, asideName: named };
  }

  /**
   * What a change from `before` to the candidate file does, in plain words,
   * and what of it the person must be told. Both definitions are loaded only
   * after a look opened each in this process.
   */
  private async explain(name: string, files: DraftFiles, before: Current, candidate: string, afterDigest: string): Promise<{ explanation?: string; told: ToldChange[]; toldUnknown?: string }> {
    if (this.looked.get(name) !== before.digest) {
      const seen = await this.lookAt(files.definition, (await this.hasSample(files)) ? files.sample : false, { acts: [] });
      if (!seen.ok) return { told: [], toldUnknown: 'the definition as it was before this change did not pass its checks, so what the change widens could not be worked out' };
      this.looked.set(name, before.digest);
    }
    try {
      const source = (definition: string) => ({ definition, sample: false as const, confined: true, within: this.folder, data: files.data });
      const was = await loadSource(source(files.definition));
      const now = await loadSource(source(candidate));
      if ((await digest(was.definition)) !== before.digest || (await digest(now.definition)) !== afterDigest) {
        return { told: [], toldUnknown: 'the files changed while the change was worked out, so what it widens could not be told' };
      }
      const change = explainChange(was.linked, now.linked);
      return { explanation: cleanLines(renderChange(change), 120, 8000), told: toldOf(change) };
    } catch {
      return { told: [], toldUnknown: 'the change could not be compared with the definition before it' };
    }
  }

  /** Changes a draft by a JSON Patch, and its sample when one is given (`null` removes it). */
  async changeDraft(input: { name: string; patch: unknown; intent: string; by: HistoryAuthor; sample?: unknown }): Promise<ChangeResult | DraftRefusal> {
    const problem = draftNameProblem(input?.name);
    if (problem !== undefined) return refusal(problem);
    return this.exclusive(input.name, () => this.change(input));
  }

  private async change(input: { name: string; patch: unknown; intent: string; by: HistoryAuthor; sample?: unknown }): Promise<ChangeResult | DraftRefusal> {
    const by = checkAuthor(input.by);
    if ('ok' in by) return by;
    const intentProblem = checkIntent(input.intent);
    if (intentProblem !== undefined) return intentProblem;
    const patchProblem = checkPatch(input.patch);
    if (patchProblem !== undefined) return patchProblem;
    let sampleText: string | undefined;
    if (input.sample !== undefined && input.sample !== null) {
      const s = checkObject(input.sample, 'sample', MAX_SAMPLE_BYTES);
      if (!s.ok) return s;
      sampleText = documentText(input.sample, MAX_LOOK_FILE_BYTES);
    }
    const at = await this.existing(input.name);
    if (!at.ok) return at;
    const { files, name } = at;
    const cur = await this.current(files, name);
    if (!cur.ok) return cur;
    const before = cur.current;
    const applied = applyBounded(before.value, input.patch as PatchOperation[]);
    if (!applied.ok) return applied;
    let after = applied.document;
    if (!isObj(after)) return refusal('The patch leaves something other than a JSON object, which is not a definition. Nothing was written.');
    const size = measureJson(after, MAX_DEFINITION_BYTES, MAX_JSON_DEPTH);
    if (size.fit !== 'ok') return refusal(`The patch makes the definition larger than ${MAX_DEFINITION_BYTES} bytes as JSON or nested too deeply, more than a draft holds. Nothing was written.`);
    const hadSample = await this.hasSample(files);
    const definitionChanged = !deepEqualJson(before.value, after);
    if (!definitionChanged && (input.sample === undefined || (input.sample === null && !hadSample))) return refusal('The patch changes nothing in the definition, and the sample is left as it is, so there is nothing to change. Read the app with read_app to see it as it is.');
    let versionRaised = false;
    if (definitionChanged && deepEqualJson(before.value['version'], after['version']) && typeof after['version'] === 'string') {
      const raised = raiseVersion(after['version']);
      if (raised !== undefined) {
        after = { ...after, version: raised };
        versionRaised = true;
      }
    }
    const definition = after as Record<string, unknown>;
    const suffix = randomBytes(8).toString('hex');
    const candidate = join(files.folder, `.candidate-${suffix}.oad.json`);
    const candidateSample = join(files.folder, `.candidate-${suffix}.sample.json`);
    const sampleForLook: string | false = sampleText !== undefined ? candidateSample : input.sample === null ? false : hadSample ? files.sample : false;
    try {
      if (definitionChanged) await writeAtomic(candidate, documentText(definition, MAX_LOOK_FILE_BYTES));
      if (sampleText !== undefined) await writeAtomic(candidateSample, sampleText);
      const result = await this.lookAt(definitionChanged ? candidate : files.definition, sampleForLook);
      if (!result.ok) return lookRefusal(result, definitionChanged ? 'The changed definition' : 'The definition with the new sample');
      const afterDigest = await digest(definition);
      const sample: ChangeResult['sample'] = sampleText !== undefined ? (hadSample ? 'replaced' : 'added') : input.sample === null && hadSample ? 'removed' : 'kept';
      const steps: { write: () => Promise<void>; undo: () => Promise<void> }[] = [];
      if (sample === 'replaced' || sample === 'added' || sample === 'removed') {
        const putSample = await this.restorer(files.sample, MAX_LOOK_FILE_BYTES);
        steps.push({ write: () => (sampleText !== undefined ? moveFile(candidateSample, files.sample) : removeFile(files.sample)), undo: putSample });
      }
      if (!definitionChanged) {
        const failed = await this.commit(files, steps);
        if (failed !== undefined) return failed;
        this.looked.set(name, before.digest);
        return { ok: true, name, version: before.version, previousVersion: before.version, definitionChanged: false, versionRaised: false, sample, told: [], recordedOutside: false, look: result };
      }
      const explained = await this.explain(name, files, before, candidate, afterDigest);
      const base = await this.historyFor(files, before);
      const extended = await this.extend(base.history, before, definition, { by, intent: input.intent });
      const putDefinition = await this.restorer(files.definition, MAX_LOOK_FILE_BYTES);
      steps.push({ write: () => moveFile(candidate, files.definition), undo: putDefinition });
      const hist = await this.historySteps(files, extended.history, before, extended.rolled, base.aside);
      steps.push(...hist.steps);
      const failed = await this.commit(files, steps);
      if (failed !== undefined) return failed;
      this.looked.set(name, afterDigest);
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
      if (explained.explanation !== undefined) out.explanation = explained.explanation;
      if (explained.toldUnknown !== undefined) out.toldUnknown = explained.toldUnknown;
      if (extended.rolled) out.historyStarted = { why: 'rolled-over', ...(hist.asideName === undefined ? {} : { aside: hist.asideName }) };
      else if (base.started !== undefined) out.historyStarted = { ...base.started, ...(hist.asideName === undefined ? {} : { aside: hist.asideName }) };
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
    if (problem !== undefined) return refusal(problem);
    return this.exclusive(input.name, () => this.undo(input));
  }

  private async undo(input: { name: string; by: HistoryAuthor }): Promise<UndoResult | DraftRefusal> {
    const by = checkAuthor(input.by);
    if ('ok' in by) return by;
    const at = await this.existing(input.name);
    if (!at.ok) return at;
    const { files, name } = at;
    const cur = await this.current(files, name);
    if (!cur.ok) return cur;
    const current = cur.current;
    const read = await readHistory(files.folder, current.value['id']);
    if (read.state === 'missing') return refusal(`"${name}" has no history, so there is no change to take back. The next change starts one.`);
    if (read.state === 'unreadable') return refusal(`The history of "${name}" could not be read (${read.why}), so there is no change to take back. The next change keeps it aside and starts a new one.`);
    let history = read.history;
    let recordedOutside = false;
    if ((await headDigest(history)) !== current.digest) {
      history = { ...history, entries: [...history.entries, await wholeEntry(current.value, { kind: 'person', id: this.owner }, OUTSIDE_INTENT, nowUtc(), 'replace')] };
      recordedOutside = true;
    }
    if (history.entries.length <= 1) {
      return refusal(
        history.base !== undefined
          ? `There is nothing to take back: the history of "${name}" was started again from a saved copy of the app at its last change, because it had reached its bounds, and that change is where it starts. The earlier history is kept beside it.`
          : `There is nothing to take back: "${name}" has not been changed since it was created.`,
      );
    }
    let baseDoc: unknown;
    if (history.base !== undefined) {
      try {
        baseDoc = (await readJsonBounded(files.base, MAX_LOOK_FILE_BYTES, BASE_FILE))?.value;
      } catch {
        baseDoc = undefined;
      }
      if (baseDoc === undefined) return refusal(`The saved copy the history of "${name}" starts from (${BASE_FILE}) is missing or cannot be read, so the last change cannot be taken back.`);
    }
    const last = history.entries[history.entries.length - 1]!;
    let undone;
    try {
      undone = await undoLast(history, current.value, baseDoc);
    } catch {
      return refusal(`The history of "${name}" does not rebuild the app as it was, so the last change cannot be taken back. Make the change you want with change_app instead.`);
    }
    const document = undone.document;
    if (!isObj(document) || measureJson(document, MAX_DEFINITION_BYTES, MAX_JSON_DEPTH).fit !== 'ok') return refusal(`The app as it was before the last change is not a definition a draft holds, so the change cannot be taken back.`);
    const candidate = join(files.folder, `.candidate-${randomBytes(8).toString('hex')}.oad.json`);
    try {
      await writeAtomic(candidate, documentText(document, MAX_LOOK_FILE_BYTES));
      const result = await this.lookAt(candidate, (await this.hasSample(files)) ? files.sample : false);
      if (!result.ok) return lookRefusal(result, 'The app as it was before the last change');
      const afterDigest = await digest(document);
      const explained = await this.explain(name, files, current, candidate, afterDigest);
      const widens = explained.told.length > 0 || explained.toldUnknown !== undefined;
      let next: History;
      let rolled = false;
      if (widens) {
        const intent = `Took back: ${last.intent}`.slice(0, MAX_INTENT);
        const extended = await this.extend(history, current, document, { by, intent });
        next = extended.history;
        rolled = extended.rolled;
      } else next = undone.history;
      const steps: { write: () => Promise<void>; undo: () => Promise<void> }[] = [];
      const putDefinition = await this.restorer(files.definition, MAX_LOOK_FILE_BYTES);
      steps.push({ write: () => moveFile(candidate, files.definition), undo: putDefinition });
      steps.push(...(await this.historySteps(files, next, current, rolled, undefined)).steps);
      const failed = await this.commit(files, steps);
      if (failed !== undefined) return failed;
      this.looked.set(name, afterDigest);
      const out: UndoResult = {
        ok: true,
        name,
        undone: { intent: terminalText(last.intent, MAX_INTENT), version: terminalText(last.version, 40), by: { kind: last.by.kind, id: terminalText(last.by.id, 64) }, at: terminalText(last.at, 40) },
        version: typeof document['version'] === 'string' ? document['version'] : '',
        recorded: widens,
        told: explained.told,
        recordedOutside,
        look: result,
      };
      if (explained.explanation !== undefined) out.explanation = explained.explanation;
      if (explained.toldUnknown !== undefined) out.toldUnknown = explained.toldUnknown;
      return out;
    } finally {
      await removeFile(candidate).catch(() => {});
    }
  }

  /** Looks at a draft as it is now. */
  async lookDraft(name: string, options: LookOptions = {}): Promise<LookResult | DraftRefusal> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal(problem);
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const cur = await this.current(at.files, name);
      if (!cur.ok) return cur;
      const result = await this.lookAt(at.files.definition, (await this.hasSample(at.files)) ? at.files.sample : false, options);
      if (result.ok) this.looked.set(name, cur.current.digest);
      return result;
    });
  }

  /** The definition of a draft as it is on disk. */
  async readDraft(name: string): Promise<{ ok: true; definition: Record<string, unknown>; version: string; digest: string } | DraftRefusal> {
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refusal(problem);
    return this.exclusive(name, async () => {
      const at = await this.existing(name);
      if (!at.ok) return at;
      const cur = await this.current(at.files, name);
      if (!cur.ok) return cur;
      return { ok: true, definition: cur.current.value, version: cur.current.version, digest: cur.current.digest };
    });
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
      const cached = this.listCache.get(name);
      if (cached !== undefined && cached.key === key) {
        cache.set(name, cached);
        out.push(cached.summary);
        continue;
      }
      const cur = await this.current(files, name);
      const summary: DraftSummary = cur.ok
        ? { name, app: { name: terminalText(isObj(cur.current.value['meta']) ? cur.current.value['meta']['name'] : '', 120), version: terminalText(cur.current.version, 40) } }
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
  const written = resolve(options.folder);
  if ((await entryKind(written)) === 'missing') await mkdir(written, { recursive: true, mode: 0o700 });
  const real = await realpath(written);
  if (!(await stat(real)).isDirectory()) throw new Error(`The drafts folder ${terminalText(written, 300)} is not a folder.`);
  if (tooWide(real)) throw new Error(`The drafts folder ${terminalText(written, 300)} is the root, the home folder or a folder above it; choose a folder of its own, such as ${join(homedir(), 'oad-drafts')}.`);
  return new Drafts(real, options);
}
