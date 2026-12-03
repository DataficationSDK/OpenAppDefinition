/**
 * `oad asset`: the pictures a definition carries in its `assets` member.
 *
 *   add <file> <name> <picture file>   put a picture into the file
 *   remove <file> <name>               take one out
 *   list <file>                        list them, with the sizes every host accepts
 *   unpack <file>                      write the definition without picture data,
 *                                      and the pictures into a folder
 *   pack <file> --from <folder>        put pictures back from a folder, by digest
 *   clean <file> [<name>...]           remove the place where the pictures
 *                                      were taken from them
 *
 * Nothing here reaches the network: a picture is read from a regular file on
 * this computer, and `--source` only records, for people, the address the
 * picture came from. No command prints picture data. A file is rewritten the
 * way `oad patch` writes one: atomically, indented by two spaces, with
 * `assets` as its last member. A command that changes the definition (add,
 * remove) records the change in the history beside the file when there is
 * one, without picture data (clean too, when it rewrites the file itself);
 * unpack and pack change only where the bytes
 * are kept, which leaves the digest of the definition, and so its history,
 * as it is. The copies a file carries in `included` are written back
 * unchanged, after `assets`, and their own pictures stay in them.
 */
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ASSET_CREDIT_MAX_CHARS,
  ASSET_MAX_SIDE,
  FLOOR_ASSET_BYTES,
  FLOOR_ASSET_COUNT,
  FLOOR_ASSET_DATA_CHARS,
  FLOOR_ASSETS_DATA_CHARS,
  FLOOR_DEFINITION_BYTES,
  MAX_DOCUMENT_DEPTH,
  appendHistory,
  assetLocationWarning,
  assetsWithLocation,
  beyondFloor,
  definitionSize,
  digestBytesSync,
  isAssetName,
  locationRemovalSentence,
  makeAssetEntry,
  pictureShownSize,
  removePictureLocation,
  splitAssets,
  withoutAssetData,
} from '@openappdefinition/core';
import type { FloorExcess, History, HistoryAuthor } from '@openappdefinition/core';
import { MAX_FIT_INPUT_BYTES, fitAvailable, fitPicture, fitRefusal } from '@openappdefinition/authoring/fit-picture';
import type { FitRefusal, FitSettings } from '@openappdefinition/authoring/fit-picture';
import { UsageError, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { EXIT_OK, EXIT_PROBLEM, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { staleCopies, staleLine } from '../carried.ts';
import { checkDocument, counts, formatDiagnostic, kindOf, missingHint, plural, unsupportedVersion } from '../document.ts';
import { InputError, exists, historyPath, readBounded, readJsonFile, sameFile, writeAtomic } from '../files.ts';
import { bytesWords, count, definitionFileText, fileEnding, historyWithoutData, namesWithData, pictureWords, putTogether, takeApart, withCopies } from '../pictures.ts';
import type { CleanedPart, TakenApart } from '../pictures.ts';
import { inline, json } from '../text.ts';
import { cleanedLine, parseAuthor, serializeHistory, verifyHistory } from './patch.ts';

const HISTORY: OptionSpecs = { by: { value: true }, intent: { value: true } };

export const ASSET_ADD_OPTIONS: OptionSpecs = { help: {}, credit: { value: true }, source: { value: true }, replace: {}, 'no-shrink': {}, ...HISTORY };
export const ASSET_REMOVE_OPTIONS: OptionSpecs = { help: {}, ...HISTORY, registry: { value: true, repeat: true } };
export const ASSET_LIST_OPTIONS: OptionSpecs = { help: {}, json: {} };
export const ASSET_UNPACK_OPTIONS: OptionSpecs = { help: {}, to: { value: true }, out: { value: true }, force: {}, discard: {} };
export const ASSET_PACK_OPTIONS: OptionSpecs = { help: {}, from: { value: true }, out: { value: true } };
export const ASSET_CLEAN_OPTIONS: OptionSpecs = { help: {}, out: { value: true }, ...HISTORY };

/** Every option of every action, for the help. */
export const ASSET_OPTIONS: OptionSpecs = { ...ASSET_ADD_OPTIONS, ...ASSET_REMOVE_OPTIONS, ...ASSET_LIST_OPTIONS, ...ASSET_UNPACK_OPTIONS, ...ASSET_PACK_OPTIONS, ...ASSET_CLEAN_OPTIONS };

/** The most regular files `pack` looks through in its folder. */
export const MAX_PACK_FILES = 1000;

/** The most entries of any kind `pack` lists in its folder. */
export const MAX_PACK_ENTRIES = 10 * MAX_PACK_FILES;

const ACTIONS = ['add', 'remove', 'list', 'unpack', 'pack', 'clean'] as const;

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function assetCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const [action, ...rest] = argv;
  if (action === undefined) throw new UsageError('missing <action>: add, remove, list, unpack, pack or clean');
  switch (action) {
    case 'add': return addAsset(rest, ctx);
    case 'remove': return removeAsset(rest, ctx);
    case 'list': return listAssets(rest, ctx);
    case 'unpack': return unpackAssets(rest, ctx);
    case 'pack': return packAssets(rest, ctx);
    case 'clean': return cleanAssets(rest, ctx);
    default: throw new UsageError(`unknown action ${inline(JSON.stringify(action), 200)}; the actions are ${ACTIONS.join(', ')}`);
  }
}

// Reading the definition

interface Loaded {
  /** Absolute path of the file. */
  path: string;
  /** The file as given on the command line, safe to print. */
  label: string;
  /** The file as read. */
  doc: Obj;
  /** The file taken apart. */
  parts: TakenApart;
  /** The entries of `assets` in the definition without picture data; empty when it has none. */
  assets: Obj;
}

/** Reads a definition and takes it apart; refuses anything else, and a file whose picture data breaks the rules. */
async function readDefinition(ctx: Context, file: string): Promise<Loaded> {
  if (file === '-') throw new UsageError('give the definition as a file path, not standard input');
  const path = ctx.path(file);
  const label = shown(file);
  const doc = await readJsonFile(path, file);
  const version = unsupportedVersion(doc);
  if (version !== undefined) throw new InputError('document.version', `${label}: ${version}`);
  const kind = kindOf(doc, path);
  if (kind !== 'definition' || !isObj(doc)) throw new InputError('document.invalid', `${label}: this is ${kind === 'definition' ? 'not a JSON object' : `a ${kind}`}, not a definition`);
  const parts = takeApart(doc, label);
  const assets = (parts.definition as Obj)['assets'];
  if (assets !== undefined && !isObj(assets)) throw new InputError('schema.invalid', `${label}: its assets member is not an object of named pictures; oad validate says more`);
  return { path, label, doc, parts, assets: assets ?? {} };
}

/** The definition without picture data, with these entries as its `assets`; without the member when there are none. */
function withAssets(definition: unknown, assets: Obj): Obj {
  const out: Obj = { ...(definition as Obj) };
  if (Object.keys(assets).length === 0) delete out['assets'];
  else out['assets'] = assets;
  return out;
}

// Sizes every host accepts

/** A size beyond what every host accepts in words, as the result would have it. */
function excessWords(e: FloorExcess): string {
  switch (e.code) {
    case 'asset.countBeyondFloor': return `the app would have ${count(e.size)} pictures, and every host accepts at most ${count(e.floor)}`;
    case 'asset.totalBeyondFloor': return `the pictures together would take ${count(e.size)} characters of base64, ${count(e.size - e.floor)} more than the ${count(e.floor)} every host accepts for all the pictures of an app`;
    case 'asset.dataBeyondFloor': return `the data of one picture would be ${count(e.size)} characters of base64, more than the ${count(e.floor)} every host accepts for one picture`;
    default: return `without picture data the definition would be ${bytesWords(e.size)}, more than the ${bytesWords(e.floor)} every host accepts`;
  }
}

/** The sizes of `after` beyond what every host accepts that `before` was not beyond, or less far beyond. */
function worse(before: unknown, after: unknown): FloorExcess[] {
  const was = beyondFloor(before);
  return beyondFloor(after).filter((e) => !was.some((w) => w.code === e.code && w.pointer === e.pointer && w.size >= e.size));
}

// The history beside the file

interface HistoryPlan {
  sidecar: string;
  /** The history to extend, without picture data and verified against the file; absent when there is none. */
  history?: History;
  by?: HistoryAuthor;
  intent?: string;
  cleaned: number;
  cleanedOf: CleanedPart[];
}

/** The history beside a file that add or remove changes: it is extended, so it still reproduces the file, which needs who made the change. */
async function planHistory(ctx: Context, parsed: Parsed, loaded: Loaded): Promise<HistoryPlan> {
  const sidecar = historyPath(loaded.path);
  const byArg = one(parsed, 'by');
  const intent = one(parsed, 'intent');
  if (!(await exists(sidecar))) {
    if (byArg !== undefined || intent !== undefined) throw new UsageError('--by and --intent record the change in the history beside the file, and there is none');
    return { sidecar, cleaned: 0, cleanedOf: [] };
  }
  if (byArg === undefined) throw new UsageError(`a history is beside the file (${ctx.display(sidecar)}); give --by person:<id> or --by agent:<id> to record the change in it`);
  if (intent !== undefined && intent.trim() === '') throw new UsageError('--intent needs words');
  const by = parseAuthor(byArg);
  const read = (await readJsonFile(sidecar, ctx.display(sidecar), MAX_DOCUMENT_DEPTH + 8)) as History;
  const { history, cleaned, cleanedOf } = historyWithoutData(read);
  const verified = await verifyHistory(history, loaded.parts.definition, ctx.display(sidecar));
  if ('problem' in verified) throw new InputError('history.invalid', `${verified.problem}; it was not extended and nothing was written`);
  return { sidecar, history: verified.history, by, ...(intent !== undefined ? { intent } : {}), cleaned, cleanedOf };
}

/** Writes the definition, then the history extended by the change, and says so. */
async function writeWithHistory(ctx: Context, loaded: Loaded, plan: HistoryPlan, after: unknown, joined: unknown, intent: string): Promise<string[]> {
  let historyText: string | undefined;
  const lines: string[] = [];
  if (plan.history !== undefined) {
    const history = await appendHistory(plan.history, loaded.parts.definition, after, { by: plan.by!, intent: plan.intent ?? intent });
    historyText = serializeHistory(history);
    lines.push(`Updated the history ${ctx.display(plan.sidecar)} (${history.entries.length} entries).`);
    if (plan.cleaned > 0) lines.push(cleanedLine(plan.cleaned, plan.cleanedOf));
  }
  // The history is written last: if writing the definition fails, the history still matches the file as it is.
  await writeAtomic(loaded.path, definitionFileText(joined), loaded.label);
  if (historyText !== undefined) await writeAtomic(plan.sidecar, historyText, ctx.display(plan.sidecar), loaded.path);
  const stale = staleCopies(joined);
  if (stale !== undefined) lines.push(staleLine(loaded.label, stale));
  return lines;
}

// add

const SOURCE = /^[Hh][Tt][Tt][Pp][Ss]?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/;

function nameProblem(name: string): string {
  return `${inline(JSON.stringify(name), 100)} is not an asset name: a name starts with a lowercase letter, holds only the letters a to z and A to Z and the digits 0 to 9, is at most 64 characters long, and is not true, false, null or in`;
}

async function addAsset(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, ASSET_ADD_OPTIONS);
  expectPositionals(parsed, ['file', 'name', 'picture file']);
  const [file, name, picture] = parsed.positionals as [string, string, string];
  if (!isAssetName(name)) throw new UsageError(nameProblem(name));
  const credit = one(parsed, 'credit');
  if (credit !== undefined) {
    if ([...credit].length > ASSET_CREDIT_MAX_CHARS) throw new UsageError(`--credit is ${[...credit].length} characters; a credit is one line of at most ${ASSET_CREDIT_MAX_CHARS}`);
    if (/[\n\r\u2028\u2029]/.test(credit)) throw new UsageError('--credit is one line: it may not hold a line break');
  }
  const source = one(parsed, 'source');
  if (source !== undefined && !SOURCE.test(source)) throw new UsageError('--source is the absolute http or https address the picture came from, such as https://example.com/photo.jpg; it is recorded for people and never loaded');
  if (picture === '-') throw new UsageError('give the picture as a file path, not standard input');

  const loaded = await readDefinition(ctx, file);
  const old = Object.hasOwn(loaded.assets, name) ? loaded.assets[name] : undefined;
  if (old !== undefined && !parsed.flags.has('replace')) {
    throw new InputError('asset.exists', `${loaded.label} already has an asset named ${name} (${pictureWords(old, bytesOf(loaded, old))}); give --replace to put the new picture in its place`);
  }
  const pictureLabel = shown(picture);
  // A picture that does not fit (too many bytes or pixels, or a HEIC) is made to fit on a Mac, so a larger file is read there.
  const fitting: FitSettings = { enabled: !parsed.flags.has('no-shrink'), count, ...(ctx.io.testOnlyFit === undefined ? {} : { testOnly: ctx.io.testOnlyFit }) };
  const available = await fitAvailable(fitting);
  const read = await readBounded(ctx.path(picture), pictureLabel, available === 'ok' ? MAX_FIT_INPUT_BYTES : FLOOR_ASSET_BYTES, (size) => new InputError('asset.dataBeyondFloor', size === undefined
    ? `${pictureLabel}: the picture is larger than the ${bytesWords(FLOOR_ASSET_BYTES)} every host accepts for one picture, whose base64 is ${count(FLOOR_ASSET_DATA_CHARS)} characters; nothing was written`
    : refusalWords(pictureLabel, fitRefusal(size, { heif: false }, available === 'ok' ? 'input-too-large' : available, count))));
  const fit = await fitPicture(read, fitting);
  if (fit.kind === 'refused') throw new InputError(fit.code === 'not-carried' ? 'asset.unrecognized' : read.length > FLOOR_ASSET_BYTES ? 'asset.dataBeyondFloor' : 'asset.tooLarge', refusalWords(pictureLabel, fit));
  // The place where the picture was taken does not go into the app: it is removed before the digest is taken.
  const cleaned = removePictureLocation(fit.kind === 'fitted' ? fit.bytes : read);
  const bytes = cleaned.bytes;
  const removedSentence = locationRemovalSentence(cleaned);
  const made = makeAssetEntry(bytes);
  if (!made.ok) {
    const header = pictureShownSize(bytes);
    const why = made.code === 'asset.tooLarge' && header !== undefined
      ? `the picture is ${count(header.width)} by ${count(header.height)} pixels; every host accepts at most ${count(ASSET_MAX_SIDE)} pixels on each side`
      : made.code === 'asset.unrecognized' ? 'this is not a PNG, JPEG, WebP or GIF picture whose header can be read' : made.message;
    throw new InputError(made.code, `${pictureLabel}: ${why}; nothing was written`);
  }
  // The entry, with what it says first and the long text of the picture last.
  const entry: Obj = { ...made.entry };
  if (credit !== undefined) entry['credit'] = credit;
  if (source !== undefined) entry['source'] = source;

  const assets: Obj = { ...loaded.assets, [name]: entry };
  const after = withAssets(loaded.parts.definition, assets);
  const bytesByDigest = new Map(loaded.parts.bytes);
  bytesByDigest.set(made.entry.digest, bytes);
  const { definition: joined } = await putTogether(after, bytesByDigest, loaded.parts.included);
  const beyond = worse(loaded.doc, joined);
  if (beyond.length > 0) {
    throw new InputError(beyond[0]!.code, `${loaded.label}: ${name} is not ${old === undefined ? 'added' : 'replaced'}: ${beyond.map(excessWords).join('; ')}; nothing was written`);
  }
  const plan = await planHistory(ctx, parsed, loaded);
  const done = old === undefined ? 'Added' : 'Replaced';
  const lines = await writeWithHistory(ctx, loaded, plan, after, joined, `${done} the picture ${name}`);
  const what = pictureWords(entry, bytes.length);
  ctx.out((fit.kind === 'fitted' ? `${fit.sentence}\n` : '') +
    `${old === undefined ? `Added the picture ${name} to ${loaded.label}` : `Replaced the picture ${name} in ${loaded.label}`}: ${what}.\n` +
    (removedSentence !== undefined ? `${removedSentence}\n` : '') +
    `The app refers to it as "source": "asset:${name}", in the props of an image control.\n` +
    (lines.length > 0 ? `${lines.join('\n')}\n` : ''));
  return EXIT_OK;
}

/** A picture that does not fit and was not made to fit, in the words of this command. */
function refusalWords(label: string, r: FitRefusal): string {
  const what = r.what.charAt(0).toLowerCase() + r.what.slice(1);
  return `${label}: ${what}${r.why === '' ? '' : `; ${r.why}`}; nothing was written: ${r.todo}`;
}

/** The number of bytes of an entry's picture when the file carries it. */
function bytesOf(loaded: Loaded, entry: unknown): number | undefined {
  const digest = isObj(entry) ? entry['digest'] : undefined;
  return typeof digest === 'string' ? loaded.parts.bytes.get(digest)?.length : undefined;
}

// remove

async function removeAsset(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, ASSET_REMOVE_OPTIONS);
  expectPositionals(parsed, ['file', 'name']);
  const [file, name] = parsed.positionals as [string, string];
  const loaded = await readDefinition(ctx, file);
  if (!Object.hasOwn(loaded.assets, name)) {
    const names = Object.keys(loaded.assets);
    throw new InputError('asset.unknown', `${loaded.label} has no asset named ${inline(JSON.stringify(name), 100)}; ${names.length === 0 ? 'it has no assets' : `its assets are ${names.map((n) => inline(n, 80)).join(', ')}`}`);
  }
  const old = loaded.assets[name];
  const words = pictureWords(old, bytesOf(loaded, old));
  const assets: Obj = { ...loaded.assets };
  delete assets[name];
  const after = withAssets(loaded.parts.definition, assets);
  const { definition: joined } = await putTogether(after, loaded.parts.bytes, loaded.parts.included);

  // As with oad patch, a result that fails its checks is not written.
  const located = await registries(ctx, parsed).located(loaded.path, joined);
  const checked = checkDocument(joined, loaded.path, located.registry);
  if (!checked.ok) {
    const lines = checked.diagnostics.map((d) => formatDiagnostic(d, ctx.paintErr));
    const hint = missingHint(joined, checked.diagnostics, located.hints);
    if (hint !== undefined) lines.push(hint);
    const { errors, warnings } = counts(checked.diagnostics);
    const refers = checked.diagnostics.some((d) => d.code === 'asset.unknown') ? `; change what refers to asset:${inline(name, 80)} first, for example with oad patch` : '';
    ctx.err(`${lines.join('\n')}${lines.length > 0 ? '\n' : ''}oad: ${loaded.label}: the result fails its checks after removing the asset ${inline(name, 80)} (${plural(errors, 'error')}, ${plural(warnings, 'warning')})${refers}; nothing was written\n`);
    return EXIT_PROBLEM;
  }
  const plan = await planHistory(ctx, parsed, loaded);
  const lines = await writeWithHistory(ctx, loaded, plan, after, joined, `Removed the picture ${name}`);
  ctx.out(`Removed the picture ${inline(name, 80)} from ${loaded.label}: ${words}.\n${lines.length > 0 ? `${lines.join('\n')}\n` : ''}`);
  return EXIT_OK;
}

// list

interface Listed {
  name: string;
  type: unknown;
  width?: unknown;
  height?: unknown;
  digest: unknown;
  /** True when the file carries the picture. */
  inFile: boolean;
  /** The number of bytes of the picture, when the file carries it. */
  bytes?: number;
  /** The length of its base64 in the file, when the file carries it. */
  characters?: number;
  credit?: unknown;
  source?: unknown;
  /** True when the file carries the picture and the picture says where it was taken. */
  location?: boolean;
}

async function listAssets(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, ASSET_LIST_OPTIONS);
  expectPositionals(parsed, ['file']);
  const loaded = await readDefinition(ctx, parsed.positionals[0]!);
  const raw = isObj(loaded.doc['assets']) ? (loaded.doc['assets'] as Obj) : {};
  const located = new Set(assetsWithLocation(loaded.doc));
  const listed: Listed[] = Object.keys(loaded.assets).map((name) => {
    const entry = loaded.assets[name] as Obj;
    const data = isObj(raw[name]) ? (raw[name] as Obj)['data'] : undefined;
    const out: Listed = { name, type: entry['type'], digest: entry['digest'], inFile: typeof data === 'string' };
    for (const key of ['width', 'height', 'credit', 'source'] as const) if (Object.hasOwn(entry, key)) out[key] = entry[key];
    if (typeof data === 'string') {
      out.characters = data.length;
      out.bytes = bytesOf(loaded, entry);
      out.location = located.has(name);
    }
    return out;
  });
  const characters = listed.reduce((n, a) => n + (a.characters ?? 0), 0);
  const largest = listed.reduce<Listed | undefined>((m, a) => ((a.characters ?? 0) > (m?.characters ?? 0) ? a : m), undefined);
  const size = definitionSize(loaded.doc);
  const beyond = beyondFloor(loaded.doc);
  if (parsed.flags.has('json')) {
    ctx.out(json({
      file: parsed.positionals[0],
      assets: listed,
      totals: {
        assets: { count: listed.length, floor: FLOOR_ASSET_COUNT },
        characters: { count: characters, floor: FLOOR_ASSETS_DATA_CHARS },
        largest: largest === undefined ? null : { name: largest.name, characters: largest.characters, floor: FLOOR_ASSET_DATA_CHARS },
        definition: { bytes: size, floor: FLOOR_DEFINITION_BYTES },
      },
      beyondFloor: beyond,
      warnings: listed.filter((a) => a.location === true).map((a) => ({ name: a.name, message: assetLocationWarning(a.name) })),
    }));
    return EXIT_OK;
  }
  const lines: string[] = [];
  if (listed.length === 0) lines.push(`${loaded.label} carries no pictures.`);
  else lines.push(`${loaded.label} has ${plural(listed.length, 'asset')}:`);
  for (const a of listed) {
    const words = pictureWords(loaded.assets[a.name], a.bytes);
    lines.push(`  ${inline(a.name, 80)}: ${words}${a.inFile ? '' : '; its picture is not in this file'}`);
    if (typeof a.credit === 'string') lines.push(`    credit: ${inline(a.credit, 400)}`);
    if (typeof a.source === 'string') lines.push(`    source: ${inline(a.source, 2000)}`);
    if (a.location === true) lines.push(`    warning: ${assetLocationWarning(inline(a.name, 80))}`);
  }
  const percent = (n: number, of: number): string => (n > 0 && n * 1000 < of ? 'less than 0.1%' : `${Math.floor((n / of) * 1000) / 10}%`);
  lines.push('Against what every host accepts:');
  lines.push(`  assets: ${count(listed.length)} of ${count(FLOOR_ASSET_COUNT)}`);
  lines.push(`  picture data together: ${count(characters)} of ${count(FLOOR_ASSETS_DATA_CHARS)} characters of base64 (${percent(characters, FLOOR_ASSETS_DATA_CHARS)})`);
  if (largest !== undefined) lines.push(`  largest picture: ${inline(largest.name, 80)}, ${count(largest.characters!)} of ${count(FLOOR_ASSET_DATA_CHARS)} characters of base64 (${percent(largest.characters!, FLOOR_ASSET_DATA_CHARS)})`);
  lines.push(`  the definition without picture data: ${count(size)} of ${count(FLOOR_DEFINITION_BYTES)} bytes (${percent(size, FLOOR_DEFINITION_BYTES)})`);
  for (const e of beyond) lines.push(`  beyond what every host accepts: ${inline(e.message, 400)}`);
  ctx.out(`${lines.join('\n')}\n`);
  return EXIT_OK;
}

// unpack

async function unpackAssets(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, ASSET_UNPACK_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  const to = one(parsed, 'to');
  const outArg = one(parsed, 'out');
  const force = parsed.flags.has('force');
  const discard = parsed.flags.has('discard');
  if (outArg === '-') throw new UsageError('--out names a file');
  if (force && to === undefined) throw new UsageError('--force replaces pictures already in the folder, so it is used only with --to');
  const outPath = outArg === undefined ? undefined : ctx.path(outArg);
  const inPlace = outPath === undefined || outPath === ctx.path(file) || (await sameFile(outPath, ctx.path(file)));
  if (discard && (to !== undefined || !inPlace)) throw new UsageError('--discard is used only when <file> itself is rewritten without --to');
  if (inPlace && to === undefined && !discard) {
    throw new UsageError(`rewriting ${shown(file)} without its picture data throws the pictures away: give --to <folder> to keep them there, --out <file> to write the definition elsewhere, or --discard to throw them away`);
  }

  const loaded = await readDefinition(ctx, file);
  const carried = namesWithData(loaded.doc);
  const target = outPath ?? loaded.path;
  const targetLabel = outArg === undefined ? loaded.label : shown(outArg);
  if (carried.length === 0 && inPlace) {
    ctx.out(`${loaded.label} carries no picture data; nothing was written.\n`);
    return EXIT_OK;
  }

  const lines: string[] = [];
  if (to !== undefined) {
    // A file name is made only from an asset name, which holds letters and digits alone, so it never leaves the folder.
    const unnamed = carried.find((name) => !isAssetName(name));
    if (unnamed !== undefined) throw new InputError('schema.invalid', `${loaded.label}: ${inline(JSON.stringify(unnamed), 100)} is not an asset name, so no file is named after it; oad validate says more; nothing was written`);
    const folder = ctx.path(to);
    const folderLabel = shown(to);
    try {
      const info = await stat(folder);
      if (!info.isDirectory()) throw new UsageError(`${folderLabel}: not a folder`);
    } catch (error) {
      if (error instanceof UsageError) throw error;
      await mkdir(folder, { recursive: true }).catch((e: unknown) => {
        throw new UsageError(`cannot make the folder ${folderLabel}: ${e instanceof Error ? e.message : String(e)}`);
      });
    }
    // One file for each picture, named after its asset. Names that differ only in letter case get a number, so they stay apart on any file system.
    const taken = new Set<string>();
    const writes: { path: string; shownName: string; bytes: Uint8Array; entry: unknown }[] = [];
    for (const name of carried) {
      const entry = loaded.assets[name];
      const digest = (entry as Obj)['digest'] as string;
      const ending = fileEnding(entry);
      let fileName = `${name}.${ending}`;
      for (let n = 2; taken.has(fileName.toLowerCase()); n++) fileName = `${name}-${n}.${ending}`;
      taken.add(fileName.toLowerCase());
      writes.push({ path: join(folder, fileName), shownName: fileName, bytes: loaded.parts.bytes.get(digest)!, entry });
    }
    const present: string[] = [];
    for (const w of writes) {
      let info;
      try {
        info = await lstat(w.path);
      } catch {
        continue;
      }
      if (info.isDirectory()) throw new InputError('document.invalid', `${folderLabel} holds a folder named ${w.shownName}, where the picture would go; nothing was written`);
      present.push(w.shownName);
    }
    if (present.length > 0 && !force) {
      throw new InputError('document.invalid', `${folderLabel} already holds ${present.join(', ')}; give --force to replace ${present.length === 1 ? 'it' : 'them'}; nothing was written`);
    }
    // The pictures are written first: if one cannot be, the file still carries them all.
    for (const w of writes) {
      await writeAtomic(w.path, w.bytes, join(folderLabel, w.shownName));
      lines.push(`Wrote ${join(folderLabel, w.shownName)}: ${pictureWords(w.entry, w.bytes.length)}.`);
    }
  }
  const bare = withCopies(loaded.parts.definition, loaded.parts.included);
  const saved = definitionFileText(loaded.doc).length - definitionFileText(bare).length;
  await writeAtomic(target, definitionFileText(bare), targetLabel);
  const which = carried.length === 1 ? 'its one picture' : `its ${carried.length} pictures`;
  lines.push(`Wrote ${targetLabel} without the data of ${carried.length === 0 ? 'any picture' : which}${carried.length === 0 ? '' : `, ${bytesWords(saved)} smaller`}.`);
  if (discard) lines.push(`The pictures were discarded; ${targetLabel} still names them by digest.`);
  else if (to !== undefined && carried.length > 0) lines.push(`oad asset pack ${targetLabel} --from ${shown(to)} puts them back.`);
  ctx.out(`${lines.join('\n')}\n`);
  return EXIT_OK;
}

// clean

async function cleanAssets(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, ASSET_CLEAN_OPTIONS);
  expectPositionals(parsed, ['file'], true);
  const [file, ...asked] = parsed.positionals as [string, ...string[]];
  const outArg = one(parsed, 'out');
  if (outArg === '-') throw new UsageError('--out names a file');
  const outPath = outArg === undefined ? undefined : ctx.path(outArg);
  const inPlace = outPath === undefined || outPath === ctx.path(file) || (await sameFile(outPath, ctx.path(file)));
  // The history beside <file> records the changes of <file>; a copy written elsewhere has none of its own.
  if (!inPlace && (one(parsed, 'by') !== undefined || one(parsed, 'intent') !== undefined)) {
    throw new UsageError('--by and --intent record the change in the history beside the file, and with --out the file itself is not changed');
  }
  const loaded = await readDefinition(ctx, file);
  const unknown = asked.find((n) => !Object.hasOwn(loaded.assets, n));
  if (unknown !== undefined) {
    const names = Object.keys(loaded.assets);
    throw new InputError('asset.unknown', `${loaded.label} has no asset named ${inline(JSON.stringify(unknown), 100)}; ${names.length === 0 ? 'it has no assets' : `its assets are ${names.map((n) => inline(n, 80)).join(', ')}`}; nothing was written`);
  }
  const names = asked.length > 0 ? [...new Set(asked)] : Object.keys(loaded.assets);
  const carried = new Set(namesWithData(loaded.doc));
  const lines: string[] = [];
  const assets: Obj = { ...loaded.assets };
  const bytesByDigest = new Map(loaded.parts.bytes);
  const cleaned: string[] = [];
  for (const name of names) {
    const entry = loaded.assets[name] as Obj;
    const digest = entry['digest'];
    const bytes = carried.has(name) && typeof digest === 'string' ? loaded.parts.bytes.get(digest) : undefined;
    if (bytes === undefined) {
      lines.push(`${inline(name, 80)}: its picture is not in this file, so nothing was done.`);
      continue;
    }
    const removal = removePictureLocation(bytes);
    const sentence = locationRemovalSentence(removal);
    if (removal.bytes === bytes) {
      lines.push(`${inline(name, 80)}: its picture does not say where it was taken; it is as it was.`);
      continue;
    }
    const made = makeAssetEntry(removal.bytes);
    if (!made.ok) {
      lines.push(`${inline(name, 80)}: its picture could not be read once its hidden data was removed (${made.message}); it is as it was.`);
      continue;
    }
    assets[name] = { ...entry, digest: made.entry.digest };
    bytesByDigest.set(made.entry.digest, removal.bytes);
    cleaned.push(name);
    const what = sentence ?? 'An empty GPS record was removed from the picture.';
    lines.push(`${inline(name, 80)}: ${what} Its digest is now ${made.entry.digest}.`);
  }
  const after = withAssets(loaded.parts.definition, assets);
  const { definition: joined } = await putTogether(after, bytesByDigest, loaded.parts.included);
  if (!inPlace) {
    await writeAtomic(outPath!, definitionFileText(cleaned.length > 0 ? joined : loaded.doc), shown(outArg!));
    lines.push(`Wrote ${shown(outArg!)}; ${loaded.label} is as it was.`);
  } else if (cleaned.length === 0) {
    lines.push('Nothing was written.');
  } else {
    const plan = await planHistory(ctx, parsed, loaded);
    const historyLines = await writeWithHistory(ctx, loaded, plan, after, joined, `Removed the place where the picture${cleaned.length === 1 ? '' : 's'} ${cleaned.join(', ')} ${cleaned.length === 1 ? 'was' : 'were'} taken`);
    lines.push(`Wrote ${loaded.label}.`, ...historyLines);
  }
  ctx.out(`${lines.join('\n')}\n`);
  return EXIT_OK;
}

// pack

/** A regular file of the folder read without following a link: its bytes when they could be a wanted picture, or why it is passed over. */
async function readCandidate(path: string, wantedTypes: ReadonlySet<string>): Promise<Uint8Array | 'large' | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  } catch {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    if (info.size > FLOOR_ASSET_BYTES) return 'large';
    // The first bytes say which kind of picture it could be; a file of another kind is not read further.
    const head = new Uint8Array(12);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const type = typeFromSignature(head.subarray(0, bytesRead));
    if (type === undefined || !wantedTypes.has(type)) return undefined;
    const buffer = new Uint8Array(FLOOR_ASSET_BYTES + 1);
    let total = 0;
    for (;;) {
      const { bytesRead: n } = await handle.read(buffer, total, buffer.length - total, total);
      if (n === 0) break;
      total += n;
      if (total > FLOOR_ASSET_BYTES) return 'large';
    }
    return buffer.slice(0, total);
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/** The type a picture of these first bytes would have, from its signature alone. */
function typeFromSignature(b: Uint8Array): string | undefined {
  const at = (i: number, text: string): boolean => [...text].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b.length >= 8 && b[0] === 0x89 && at(1, 'PNG')) return 'image/png';
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length >= 12 && at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (b.length >= 6 && (at(0, 'GIF87a') || at(0, 'GIF89a'))) return 'image/gif';
  return undefined;
}

async function packAssets(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, ASSET_PACK_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  const from = one(parsed, 'from');
  if (from === undefined) throw new UsageError('--from <folder> is required: the folder that holds the pictures');
  const outArg = one(parsed, 'out');
  if (outArg === '-') throw new UsageError('--out names a file');
  const loaded = await readDefinition(ctx, file);
  const target = outArg === undefined ? loaded.path : ctx.path(outArg);
  const targetLabel = outArg === undefined ? loaded.label : shown(outArg);
  const folder = ctx.path(from);
  const folderLabel = shown(from);

  // The assets without their picture in the file, after the bytes the file carries under other names are put in.
  const start = await putTogether(loaded.parts.definition, loaded.parts.bytes, loaded.parts.included);
  const wanted = new Map<string, string[]>();
  const types = new Set<string>();
  for (const name of start.missing) {
    const entry = loaded.assets[name] as Obj;
    const digest = entry['digest'];
    if (typeof digest !== 'string') continue;
    wanted.set(digest, [...(wanted.get(digest) ?? []), name]);
    if (typeof entry['type'] === 'string') types.add(entry['type']);
  }
  if (start.missing.length === 0) {
    if (outArg !== undefined) await writeAtomic(target, definitionFileText(start.definition), targetLabel);
    ctx.out(`Every asset of ${loaded.label} has its picture in the file; ${outArg === undefined ? 'nothing was written' : `wrote ${targetLabel}`}.\n`);
    return EXIT_OK;
  }

  // The folder is listed one entry at a time, and the listing stops at its bounds.
  const names: string[] = [];
  const tooMany = (what: string): InputError => new InputError('document.invalid', `${folderLabel} holds more than ${what}, and pack looks through at most ${count(MAX_PACK_FILES)} files: keep the pictures in a folder of their own; nothing was written`);
  try {
    const info = await stat(folder);
    if (!info.isDirectory()) throw new UsageError(`${folderLabel}: not a folder`);
    let entries = 0;
    for await (const d of await opendir(folder)) {
      if (++entries > MAX_PACK_ENTRIES) throw tooMany(`${count(MAX_PACK_ENTRIES)} entries`);
      if (d.isFile()) names.push(d.name);
      if (names.length > MAX_PACK_FILES) throw tooMany(`${count(MAX_PACK_FILES)} files`);
    }
  } catch (error) {
    if (error instanceof UsageError || error instanceof InputError) throw error;
    throw new UsageError(`cannot read the folder ${folderLabel}: ${(error as { code?: string }).code === 'ENOENT' ? 'no such folder' : error instanceof Error ? error.message : String(error)}`);
  }
  names.sort();
  const found = new Map<string, Uint8Array>();
  const foundIn = new Map<string, string>();
  let large = 0;
  for (const name of names) {
    if (found.size === wanted.size) break;
    const read = await readCandidate(join(folder, name), types);
    if (read === 'large') large++;
    if (read === undefined || read === 'large') continue;
    const digest = digestBytesSync(read);
    if (wanted.has(digest) && !found.has(digest)) {
      found.set(digest, read);
      foundIn.set(digest, name);
    }
  }

  const all = new Map(loaded.parts.bytes);
  for (const [digest, bytes] of found) all.set(digest, bytes);
  let joined = (await putTogether(loaded.parts.definition, all, loaded.parts.included)).definition as Obj;
  // Bytes with the right digest that do not fit what their entry says (its type or size) are not put in.
  const misfit = new Map<string, string>();
  for (const problem of splitAssets(joined).problems) misfit.set(problem.name, problem.message);
  if (misfit.size > 0) {
    const assets = { ...(joined['assets'] as Obj) };
    for (const name of misfit.keys()) assets[name] = (withoutAssetData({ assets: { [name]: assets[name] } }) as { assets: Obj }).assets[name];
    joined = { ...joined, assets };
  }
  const carriedNow = new Set(namesWithData(joined));
  const filled = start.missing.filter((n) => carriedNow.has(n));
  const still = start.missing.filter((n) => !carriedNow.has(n));
  const beyond = worse(loaded.doc, joined);
  if (beyond.length > 0) {
    throw new InputError(beyond[0]!.code, `${loaded.label}: the pictures found are not put in: ${beyond.map(excessWords).join('; ')}; nothing was written`);
  }

  const lines: string[] = [];
  for (const name of filled) {
    const entry = loaded.assets[name] as Obj;
    const digest = entry['digest'] as string;
    const fromFile = foundIn.get(digest);
    const bytes = all.get(digest)!;
    lines.push(`Put in ${inline(name, 80)}${fromFile === undefined ? ', the same picture as another asset of the file' : ` from ${shown(join(from, fromFile))}`}: ${pictureWords(entry, bytes.length)}.`);
  }
  if (filled.length > 0) {
    await writeAtomic(target, definitionFileText(joined), targetLabel);
    lines.push(`Wrote ${targetLabel}.`);
  } else {
    lines.push('Nothing was written.');
  }
  const out = [lines.join('\n')];
  if (still.length > 0) {
    const why = (name: string): string => misfit.has(name) ? `its bytes in the folder are not what its entry says: ${inline(misfit.get(name)!, 300)}` : `no regular file in ${folderLabel} has its digest`;
    const stillLines = still.map((n) => `  ${inline(n, 80)}: ${why(n)}`);
    if (large > 0) stillLines.push(`  (${plural(large, 'file')} larger than the ${bytesWords(FLOOR_ASSET_BYTES)} every host accepts for one picture ${large === 1 ? 'was' : 'were'} passed over)`);
    ctx.err(`oad: ${plural(still.length, 'asset')} of ${filled.length > 0 ? targetLabel : loaded.label} ${still.length === 1 ? 'is' : 'are'} still without ${still.length === 1 ? 'its picture' : 'their pictures'}:\n${stillLines.join('\n')}\n`);
  }
  ctx.out(`${out.join('\n')}\n`);
  return still.length > 0 ? EXIT_PROBLEM : EXIT_OK;
}
