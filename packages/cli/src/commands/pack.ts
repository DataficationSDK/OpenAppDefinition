/**
 * `oad pack` and `oad unpack`: the one file that holds an app and copies of
 * the apps and design systems it includes, and taking that file apart again.
 *
 * `pack` resolves the references of an app as the other commands do (the
 * file's own folder, a `catalogs` folder beside it, each `--registry` folder,
 * and relative `source` hints as `oad run` follows them) and writes the app
 * with `included` set to exactly what they reach, through core's
 * `withIncluded`. Nothing else in the app changes, so its digest stays the
 * same. The default never writes over the source file: a file that carries
 * copies answers its references from them, so in the folder where its parts
 * are built the next edit of a part would seem to do nothing. `--in-place`
 * asks for it by name.
 *
 * `unpack` is the one step that takes a file apart. It checks everything
 * first and writes nothing when anything is refused; it never writes over
 * other content, and it says which other apps of the target folder would
 * resolve to a copy it is about to add before it adds one.
 */
import { lstat, mkdir, readFile, stat, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative } from 'node:path';
import {
  DEFAULT_MAX_INCLUDED,
  MAX_PART_DEPTH,
  carriedCopies,
  compareVersions,
  copyKind,
  digestSync,
  documentKind,
  findDefinition,
  findDesign,
  isFormatId,
  satisfies,
  splitAssets,
  withIncluded,
  withoutIncluded,
} from '@openappdefinition/core';
import type { CarriedCopies, CarriedEntry, CarryProblem, MissingPicture } from '@openappdefinition/core';
import { UsageError, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { carriesCopies, copyFileEnding, copyFileStem, copyWords, maxIncludedOf, staleCopies } from '../carried.ts';
import { EXIT_CONSENT, EXIT_OK, EXIT_PROBLEM, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { checkDocument, counts, formatDiagnostic, kindOf, missingHint, plural, unsupportedVersion } from '../document.ts';
import { InputError, readJsonFile, sameFile, writeAtomic } from '../files.ts';
import { assetsLast, definitionFileText, namesWithData, putTogether, takeApart, withCopies } from '../pictures.ts';
import { documentsIn } from '../registry.ts';
import type { Located, LocatedDocument, Registries } from '../registry.ts';
import { inline, json } from '../text.ts';

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function own(value: unknown, key: string): unknown {
  return isObj(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

/** The digest of a document as pins take it, or empty when it has none. */
function digestOf(doc: unknown): string {
  try {
    return digestSync(doc);
  } catch {
    return '';
  }
}

/** The kind, `id` and `version` of a registry document, when it is a definition or a design system. */
function labelOf(doc: unknown): { kind: 'definition' | 'design'; id: string; version: string } | undefined {
  const kind = documentKind(doc);
  const id = own(doc, 'id');
  const version = own(doc, 'version');
  if ((kind !== 'definition' && kind !== 'design') || typeof id !== 'string' || typeof version !== 'string') return undefined;
  return { kind, id, version };
}

/** Reads a definition file named on the command line, or prints why it is not one and gives undefined. */
async function readApp(ctx: Context, file: string, path: string): Promise<Obj | undefined> {
  let doc: unknown;
  try {
    doc = await readJsonFile(path, file);
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return undefined;
    }
    throw error;
  }
  const version = unsupportedVersion(doc);
  if (version !== undefined) {
    ctx.err(`oad: ${shown(file)}: ${version}\n`);
    return undefined;
  }
  const kind = kindOf(doc, path);
  if (kind !== 'definition' || !isObj(doc)) {
    ctx.err(`oad: ${shown(file)}: this is ${kind === 'definition' ? 'not a JSON object' : `a ${kind}`}, not a definition\n`);
    return undefined;
  }
  return doc;
}

// pack

export const PACK_OPTIONS: OptionSpecs = {
  help: {},
  json: {},
  out: { value: true },
  'in-place': {},
  'dry-run': {},
  fresh: {},
  'max-included': { value: true },
  registry: { value: true, repeat: true },
};

/** Where a written copy came from. */
type Source = { carried: true } | { file: string } | { carriedIn: string } | { unknown: true };

interface PackedCopy extends CarriedEntry {
  from: Source;
}

interface PackOutcome {
  file: string;
  out?: string;
  written: boolean;
  inPlace?: boolean;
  dryRun?: boolean;
  /** The digest of the app, which the written file has too. */
  digest: string;
  carried: PackedCopy[];
  /** Copies the file carried that no reference reaches now. */
  dropped: { kind: string; id: string; version: string }[];
  /** Copies the file already carried that are kept although a file of a folder holds other content for that id. */
  keptOverFolder: { kind: string; id: string; version: string; folder: { path: string; version: string; why: 'other content' | 'higher version'; range?: string } }[];
  missingPictures: (MissingPicture & { from?: string })[];
  /** The catalogs the app and its copies use, other than the format's own: no file carries a catalog, so a host that opens the file needs them. */
  catalogs: string[];
  /** Design systems named by the app or a copy that were not found, and so are not carried. */
  designsNotFound: { id: string; range: string; pointer: string; in?: { id: string; version: string } }[];
}

export async function packCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, PACK_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  if (file === '-') throw new UsageError('pack reads a file, not standard input; give a file path');
  const inPlace = parsed.flags.has('in-place');
  const dryRun = parsed.flags.has('dry-run');
  const outArg = one(parsed, 'out');
  if (outArg !== undefined && inPlace) throw new UsageError('give --out or --in-place, not both');
  if (outArg === '-') throw new UsageError('--out names a file; the file that holds the app and its copies is written to a file, never printed');
  if (outArg === undefined && !inPlace && !dryRun) {
    throw new UsageError(`give --out <file> for the file that holds the app and copies of what it includes (--in-place writes it over ${shown(file)} itself, and --dry-run lists what it would hold)`);
  }
  const maxIncluded = maxIncludedOf(parsed) ?? DEFAULT_MAX_INCLUDED;
  const fresh = parsed.flags.has('fresh');
  const path = ctx.path(file);
  const outPath = outArg === undefined ? undefined : ctx.path(outArg);
  if (outPath !== undefined && (outPath === path || (await sameFile(outPath, path)))) {
    throw new UsageError(`--out names ${shown(file)} itself; a file that carries copies answers its references from them, so writing over the source is asked for with --in-place`);
  }
  const target = inPlace ? path : outPath;
  const targetLabel = inPlace ? shown(file) : outArg === undefined ? undefined : shown(outArg);

  const doc = await readApp(ctx, file, path);
  if (doc === undefined) return EXIT_PROBLEM;
  try {
    takeApart(doc, shown(file));
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return EXIT_PROBLEM;
    }
    throw error;
  }
  const input = fresh ? withoutIncluded(doc) : doc;
  const located = await registries(ctx, parsed).located(path, input);
  const result = withIncluded(input, located.registry, { maxIncluded });
  if (!result.ok) return packRefused(ctx, parsed, file, doc, located, fresh, result.problems);

  // Each copy with its pictures after what a person reads, so the same content is written as the same bytes from any source.
  const copies = (own(result.definition, 'included') as unknown[] | undefined)?.map((c) => assetsLast(c));
  const written = withCopies(result.definition, copies) as Obj;
  const label = (c: CarriedEntry): string => copyWords(c, 'the design system ');
  for (const [i, copy] of (copies ?? []).entries()) {
    if (copyKind(copy) !== 'definition') continue;
    const problem = splitAssets(copy).problems[0];
    if (problem !== undefined) {
      const entry = result.carried[i]!;
      const from = sourceWords(ctx, sourceOf(entry, doc, located, fresh));
      return packFailed(ctx, parsed, file, [`the picture data of the asset ${inline(problem.name, 80)} of ${label(entry)} (${from}) cannot be used: ${inline(problem.message, 400)} (${problem.code}); oad validate lists every problem`]);
    }
  }
  const checked = checkDocument(written, path, located.registry);
  if (!checked.ok) {
    const lines = checked.diagnostics.filter((d) => d.severity === 'error').map((d) => formatDiagnostic(d, ctx.paintErr));
    const hint = missingHint(written, checked.diagnostics, located.hints);
    if (hint !== undefined) lines.push(hint);
    const { errors } = counts(checked.diagnostics);
    if (parsed.flags.has('json')) {
      ctx.out(json({ file, written: false, problems: checked.diagnostics.filter((d) => d.severity === 'error') }));
      return EXIT_PROBLEM;
    }
    ctx.err(`${lines.join('\n')}\noad: ${shown(file)}: the app fails its checks (${plural(errors, 'error')}), so it is not written with copies; nothing was written\n`);
    return EXIT_PROBLEM;
  }

  const outcome: PackOutcome = {
    file,
    written: false,
    digest: digestOf(written),
    carried: result.carried.map((c) => ({ ...c, from: sourceOf(c, doc, located, fresh) })),
    dropped: [],
    keptOverFolder: [],
    catalogs: [],
    designsNotFound: [],
    missingPictures: result.missingPictures.map((m) => {
      const entry = result.carried.find((c) => c.kind === 'definition' && c.id === m.id && c.version === m.version);
      const from = entry === undefined ? undefined : sourceOf(entry, doc, located, fresh);
      return from !== undefined && 'file' in from ? { ...m, from: from.file } : { ...m };
    }),
  };
  if (targetLabel !== undefined) outcome.out = targetLabel;
  outcome.catalogs = catalogsUsed(written);
  outcome.designsNotFound = (staleCopies(written)?.unanswered ?? []).filter((u) => u.kind === 'design').map(({ kind: _kind, ...rest }) => rest);
  if (inPlace) outcome.inPlace = true;
  if (dryRun) outcome.dryRun = true;
  const kept = (k: string, id: string, version: string): boolean => result.carried.some((c) => c.kind === k && c.id === id && c.version === version);
  for (const c of carriedCopies(doc).copies) if (!kept(c.kind, c.id, c.version)) outcome.dropped.push({ kind: c.kind, id: c.id, version: c.version });
  if (!fresh) outcome.keptOverFolder = keptOverFolder(written, result.carried, outcome.carried, located);

  if (!dryRun) {
    await writeAtomic(target!, definitionFileText(written), targetLabel);
    outcome.written = true;
  }
  if (parsed.flags.has('json')) {
    ctx.out(json(outcome));
    return EXIT_OK;
  }
  ctx.out(packLines(ctx, outcome).join('\n') + '\n');
  return EXIT_OK;
}

/** Where a carried entry was read from: among the copies the file already carried, a file of a folder, or the copies another file of a folder carries. */
function sourceOf(entry: CarriedEntry, doc: unknown, located: Located, fresh: boolean): Source {
  const same = (d: unknown): boolean => {
    const l = labelOf(d);
    return l !== undefined && l.kind === entry.kind && l.id === entry.id && l.version === entry.version && digestOf(d) === entry.digest;
  };
  if (!fresh && carriedCopies(doc).copies.some((c) => same(c.document))) return { carried: true };
  for (let i = located.documents.length - 1; i >= 0; i--) {
    const d = located.documents[i]!;
    if (same(d.doc)) return { file: d.path };
  }
  for (const d of located.documents) {
    if (carriedCopies(d.doc).copies.some((c) => same(c.document))) return { carriedIn: d.path };
  }
  return { unknown: true };
}

/** A path for output: relative to the working directory, also when it lies outside it, as a person would type it. */
function nearPath(ctx: Context, path: string): string {
  const rel = relative(ctx.io.cwd, path);
  return inline(rel === '' || isAbsolute(rel) ? path : rel, 1000);
}

function sourceWords(ctx: Context, source: Source): string {
  if ('carried' in source) return 'already carried in the file';
  if ('file' in source) return `from ${nearPath(ctx, source.file)}`;
  if ('carriedIn' in source) return `carried in ${nearPath(ctx, source.carriedIn)}`;
  return 'from where the references reached it';
}

/**
 * For each copy the file already carried and keeps: a file of a folder that
 * holds that `id` with other content, either the same version with another
 * digest or a higher version that fits a reference to it.
 */
function keptOverFolder(written: Obj, carried: readonly CarriedEntry[], packed: readonly PackedCopy[], located: Located): PackOutcome['keptOverFolder'] {
  const ranges = new Map<string, Set<string>>();
  const note = (kind: string, id: unknown, range: unknown): void => {
    if (typeof id !== 'string' || typeof range !== 'string') return;
    const key = `${kind} ${id}`;
    if (!ranges.has(key)) ranges.set(key, new Set());
    ranges.get(key)!.add(range);
  };
  for (const d of [written, ...((own(written, 'included') as unknown[] | undefined) ?? [])]) {
    const uses = own(d, 'uses');
    note('design', own(own(uses, 'design'), 'id'), own(own(uses, 'design'), 'version'));
    const defs = own(uses, 'definitions');
    if (isObj(defs)) for (const ref of Object.values(defs)) note('definition', own(ref, 'id'), own(ref, 'version'));
  }
  const out: PackOutcome['keptOverFolder'] = [];
  carried.forEach((entry, i) => {
    if (!('carried' in packed[i]!.from)) return;
    const others = located.documents.filter((d) => {
      const l = labelOf(d.doc);
      return l !== undefined && l.kind === entry.kind && l.id === entry.id;
    });
    // The highest version that fits a reference is what --fresh would take, so it is named first.
    let best: { path: string; version: string; range: string } | undefined;
    for (const d of others) {
      const v = String(own(d.doc, 'version'));
      if (compareVersions(v, entry.version) <= 0) continue;
      const range = [...(ranges.get(`${entry.kind} ${entry.id}`) ?? [])].find((r) => satisfies(v, r));
      if (range === undefined) continue;
      if (best === undefined || compareVersions(v, best.version) > 0) best = { path: d.path, version: v, range };
    }
    if (best !== undefined) {
      out.push({ kind: entry.kind, id: entry.id, version: entry.version, folder: { path: best.path, version: best.version, why: 'higher version', range: best.range } });
      return;
    }
    const sameVersion = others.filter((d) => own(d.doc, 'version') === entry.version && digestOf(d.doc) !== entry.digest);
    if (sameVersion.length > 0) out.push({ kind: entry.kind, id: entry.id, version: entry.version, folder: { path: sameVersion[sameVersion.length - 1]!.path, version: entry.version, why: 'other content' } });
  });
  return out;
}

/** The ids of the catalogs the app and its copies use, other than the format's own, once each in order. */
function catalogsUsed(written: Obj): string[] {
  const out: string[] = [];
  for (const d of [written, ...((own(written, 'included') as unknown[] | undefined) ?? [])]) {
    const catalogs = own(own(d, 'uses'), 'catalogs');
    if (!isObj(catalogs)) continue;
    for (const ref of Object.values(catalogs)) {
      const id = own(ref, 'id');
      if (typeof id === 'string' && !isFormatId(id) && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** What the file holds, in words: `the app and the 2 apps it includes`. */
function holdsWords(carried: readonly CarriedEntry[]): string {
  const apps = carried.filter((c) => c.kind === 'definition').length;
  const designs = carried.length - apps;
  if (carried.length === 0) return 'the app; it includes nothing, so nothing is carried';
  const appWords = apps === 1 ? 'the app it includes' : `the ${apps} apps it includes`;
  const designWords = designs === 1 ? '1 design system' : `${designs} design systems`;
  if (apps === 0) return designs === 1 ? 'the app and its design system' : `the app and ${designWords}`;
  return designs === 0 ? `the app and ${appWords}` : `the app, ${appWords} and ${designWords}`;
}

function packLines(ctx: Context, o: PackOutcome): string[] {
  const lines: string[] = [];
  const holds = holdsWords(o.carried);
  if (o.dryRun === true) lines.push(`Dry run: nothing was written. The file would hold ${holds}.`);
  // The file as a person would write it: `a/../b` is said as `b`, and a relative path stays relative.
  else lines.push(`${ctx.paintOut('green', 'Wrote')} ${normalize(o.out ?? shown(o.file))}: ${holds}.`);
  const names = o.carried.map((c) => (c.kind === 'design' ? `design ${copyWords(c)}` : copyWords(c)));
  const width = Math.max(0, ...names.map((n) => n.length));
  o.carried.forEach((c, i) => lines.push(`  ${names[i]!.padEnd(width)}  ${sourceWords(ctx, c.from)}`));
  for (const d of o.dropped) lines.push(`Dropped ${d.kind === 'design' ? 'the design system ' : ''}${copyWords(d)}: the file carried it, and no reference reaches it now.`);
  for (const k of o.keptOverFolder) {
    const folder = k.folder.why === 'other content'
      ? `${nearPath(ctx, k.folder.path)} holds ${copyWords(k)} with other content`
      : `${nearPath(ctx, k.folder.path)} holds ${inline(k.id, 200)} ${inline(k.folder.version, 80)}, a higher version that fits ${inline(k.folder.range ?? '', 80)}`;
    lines.push(`note: the copy of ${k.kind === 'design' ? 'the design system ' : ''}${copyWords(k)} the file already carried is kept, and ${folder}; oad pack ${shown(o.file)} --fresh takes what the folders hold instead`);
  }
  for (const m of o.missingPictures) {
    const where = m.from === undefined ? 'the file it came from' : nearPath(ctx, m.from);
    lines.push(`note: the picture of the asset ${inline(m.name, 80)} of ${copyWords(m)} is not in the file: ${where} names it by digest without its bytes; put it in there with oad asset pack, then pack again`);
  }
  for (const d of o.designsNotFound) {
    lines.push(`note: the design system ${inline(d.id, 200)} ${inline(d.range, 80)}, named at ${inline(d.pointer, 200)}${d.in === undefined ? '' : ` of ${copyWords(d.in)}`}, was not found, so it is not carried; a host that does not have it draws the app in its default look`);
  }
  const catalogs = o.catalogs.map((c) => inline(c, 200));
  const alone = o.carried.length === 0 ? 'Its'
    : catalogs.length === 0 ? 'The file opens alone; its'
    : `The file opens alone where the host has the ${catalogs.length === 1 ? 'catalog' : 'catalogs'} it uses, which no file carries (${catalogs.join(', ')}); its`;
  lines.push(`${alone} digest is the app's (${o.digest}).`);
  if (o.inPlace === true && o.written) {
    lines.push(`${shown(o.file)} now answers its references from the copies it carries, so an edit of a part's own file changes nothing in it until it is packed again; oad unpack takes the copies out again.`);
  }
  return lines;
}

/** Prints why nothing was written and gives the exit status of a problem. */
function packFailed(ctx: Context, parsed: Parsed, file: string, reasons: readonly string[], problems?: readonly CarryProblem[]): number {
  if (parsed.flags.has('json')) {
    ctx.out(json({ file, written: false, problems: problems ?? reasons.map((message) => ({ message })) }));
    return EXIT_PROBLEM;
  }
  if (reasons.length === 1) ctx.err(`oad: ${shown(file)}: ${reasons[0]!}; nothing was written\n`);
  else ctx.err(`oad: ${shown(file)}: the file cannot hold copies of what the app includes:\n${reasons.map((r) => `  - ${r}`).join('\n')}\nNothing was written.\n`);
  return EXIT_PROBLEM;
}

/** The refusals of the writer, each in its own words with what the command line adds: where a document came from and how to raise a size. */
function packRefused(ctx: Context, parsed: Parsed, file: string, doc: Obj, located: Located, fresh: boolean, problems: readonly CarryProblem[]): number {
  const reasons = problems.map((p) => {
    let words = inline(p.message, 2000);
    if (p.code === 'carry.notFound' && p.reference !== undefined) {
      const ref = referenceAt(doc, located, p.reference);
      const id = own(ref, 'id');
      const range = own(ref, 'version');
      if (fresh && typeof id === 'string' && typeof range === 'string' && carriedCopies(doc).definition(id, range) !== undefined) {
        words += '; the file carried a copy of it, which --fresh leaves aside';
      } else {
        words += '; none of the folders searched holds it, and --registry <dir> adds a folder to search';
      }
    }
    // The count of apps and the count of design systems both follow the setting maxIncluded.
    if (p.code === 'carry.beyondLimit' && (p.measure === 'definitions' || p.measure === 'designs')) words += '; --max-included <n> raises it';
    if (p.code === 'carry.conflict' && p.conflict !== undefined) {
      const c = p.conflict;
      const where = c.reached.map((r) => {
        const entry: CarriedEntry = { kind: c.kind, id: c.id, version: c.version, digest: r.digest };
        return sourceWords(ctx, sourceOf(entry, doc, located, fresh));
      });
      words += ` (the first ${where[0] ?? ''}, the other ${where[1] ?? ''})`;
    }
    return words;
  });
  return packFailed(ctx, parsed, file, reasons, problems);
}

/** The reference a problem of the writer names, read from the document that holds it. */
function referenceAt(doc: Obj, located: Located, reference: { id: string; version: string; pointer: string }): unknown {
  const holders: unknown[] = [doc, ...carriedCopies(doc).copies.map((c) => c.document), ...located.documents.map((d) => d.doc)];
  const holder = holders.find((h) => own(h, 'id') === reference.id && own(h, 'version') === reference.version) ?? doc;
  const tokens = reference.pointer.split('/').slice(1).map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'));
  let at: unknown = holder;
  for (const t of tokens) at = own(at, t);
  return at;
}

// unpack

export const UNPACK_OPTIONS: OptionSpecs = {
  help: {},
  json: {},
  out: { value: true },
  'keep-existing': {},
  yes: {},
  registry: { value: true, repeat: true },
};

/** One file `unpack` writes or keeps. */
interface Step {
  what: 'app' | 'definition' | 'design';
  id: string;
  version: string;
  /** Where it is written or kept. */
  path: string;
  /** `write` a new file, `rewrite` the file being unpacked, `keep` a file of the folder with the same content, `keepOther` a file of the folder with other content (with --keep-existing). */
  action: 'write' | 'rewrite' | 'keep' | 'keepOther';
  text?: string;
  /** For `keepOther`: how the folder's document differs from the copy. */
  differs?: Difference;
}

/** How a document of the folder differs from the carried copy of the same kind, `id` and version. */
interface Difference {
  /** The digest of the folder's document, when it is another than the copy's. */
  digest?: string;
  /** The assets whose picture the copy holds and the folder's document is without. */
  missingPictures?: string[];
  /** True when the folder's document carries copies of its own, which it answers its references from. */
  carriesCopies?: true;
}

/** Why the step is refused, with the facts `--json` gives beside the words. */
interface Refusal {
  message: string;
  facts?: Obj;
}

/**
 * A reference of the app, or of a part as it resolves after the step, that
 * resolves to something other than the copy the file carried for it.
 */
interface Elsewhere {
  kind: 'definition' | 'design';
  id: string;
  range: string;
  pointer: string;
  /** The part that holds the reference, as it resolves after the step; absent for the app's own. */
  in?: { id: string; version: string };
  /** The version of the copy the file carried for it. */
  carried: string;
  /** What it resolves to after the step, and the file that holds it (`carried` when it is a copy that file carries). */
  resolvesTo: { version: string; digest: string; path: string; carried?: true };
}

/** Another app of the folder whose reference would resolve to a copy about to be added. */
interface Affected {
  path: string;
  pointer: string;
  id: string;
  range: string;
  /** The version it resolves to now, when it resolves. */
  now?: string;
  copy: string;
}

export async function unpackCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, UNPACK_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  if (file === '-') throw new UsageError('unpack reads a file, not standard input; give a file path');
  const outArg = one(parsed, 'out');
  if (outArg === undefined) throw new UsageError('--out <folder> is required: the folder the app and each of its copies are written into, made when missing');
  if (outArg === '-') throw new UsageError('--out names a folder');
  const keepExisting = parsed.flags.has('keep-existing');
  const path = ctx.path(file);
  const folder = ctx.path(outArg);
  const regs = registries(ctx, parsed);

  const doc = await readApp(ctx, file, path);
  if (doc === undefined) return EXIT_PROBLEM;
  if (!carriesCopies(doc)) {
    if (parsed.flags.has('json')) ctx.out(json({ file, out: outArg, carried: 0, written: [], kept: [] }));
    else ctx.out(`${shown(file)} carries no copies; there is nothing to take apart, and nothing was written.\n`);
    return EXIT_OK;
  }
  const checked = checkDocument(doc, path, (await regs.located(path, doc)).registry);
  const { errors } = counts(checked.diagnostics);
  if (errors > 0) {
    return unpackRefused(ctx, parsed, file, [{ message: `the file fails its checks (${plural(errors, 'error')}), so it is not taken apart; oad validate ${shown(file)} lists them` }]);
  }
  let folderIsThere = false;
  try {
    const info = await stat(folder);
    if (!info.isDirectory()) throw new UsageError(`${shown(outArg)}: not a folder`);
    folderIsThere = true;
  } catch (error) {
    if (error instanceof UsageError) throw error;
  }

  let parts;
  try {
    parts = takeApart(doc, shown(file));
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return EXIT_PROBLEM;
    }
    throw error;
  }
  const app = (await putTogether(parts.definition, parts.bytes)).definition;
  const appText = definitionFileText(app);
  const appId = String(own(doc, 'id'));
  const appVersion = String(own(doc, 'version'));
  const inFolder: LocatedDocument[] = folderIsThere ? await documentsIn(folder) : [];
  const problems: Refusal[] = [];
  const steps: Step[] = [];

  // The app, under the name of the file being unpacked.
  const appName = basename(path);
  const appPath = join(folder, appName);
  const taken = new Set<string>([appName.toLowerCase()]);
  const there = await lstat(appPath).catch(() => undefined);
  if (there === undefined) steps.push({ what: 'app', id: appId, version: appVersion, path: appPath, action: 'write', text: appText });
  else if (await sameFile(appPath, path)) steps.push({ what: 'app', id: appId, version: appVersion, path: appPath, action: 'rewrite', text: appText });
  else if (there.isFile() && (await readFile(appPath, 'utf8').catch(() => undefined)) === appText) steps.push({ what: 'app', id: appId, version: appVersion, path: appPath, action: 'keep' });
  else problems.push({ message: `${nearPath(ctx, appPath)} is already in the folder and holds something else; nothing is written over it` });

  for (const copy of carriedCopies(doc).copies) {
    if (isFormatId(copy.id)) continue;
    const digest = digestOf(copy.document);
    const words = copyWords(copy);
    const same = inFolder.filter((d) => {
      const l = labelOf(d.doc);
      return l !== undefined && l.kind === copy.kind && l.id === copy.id && l.version === copy.version;
    });
    if (same.length > 0) {
      const compared = same.map((d) => ({ d, differs: differenceFrom(d.doc, copy.document, digest) }));
      const other = compared.find((c) => c.differs !== undefined);
      if (other === undefined) {
        steps.push({ what: copy.kind, id: copy.id, version: copy.version, path: same[same.length - 1]!.path, action: 'keep' });
      } else if (keepExisting) {
        steps.push({ what: copy.kind, id: copy.id, version: copy.version, path: other.d.path, action: 'keepOther', differs: other.differs! });
      } else {
        const what = `${copy.kind === 'design' ? 'the design system ' : ''}${words}`;
        problems.push({
          message: otherContentWords(nearPath(ctx, other.d.path), what, other.differs!, digest),
          facts: { path: nearPath(ctx, other.d.path), kind: copy.kind, id: copy.id, version: copy.version, digest, differs: other.differs },
        });
      }
      continue;
    }
    const stem = copyFileStem(copy.id, copy.version, digest);
    const ending = copyFileEnding(copy.document);
    let name = `${stem}${ending}`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem}-${n}${ending}`;
    taken.add(name.toLowerCase());
    const target = join(folder, name);
    if ((await lstat(target).catch(() => undefined)) !== undefined) {
      problems.push({ message: `${nearPath(ctx, target)} is already in the folder and holds something else; nothing is written over it` });
      continue;
    }
    steps.push({ what: copy.kind, id: copy.id, version: copy.version, path: target, action: 'write', text: definitionFileText(copy.document) });
  }
  if (problems.length > 0) return unpackRefused(ctx, parsed, file, problems);

  // Other apps of the folder whose references would resolve to a copy about to be added.
  const affected: Affected[] = [];
  const added = steps.filter((s) => s.what !== 'app' && s.action === 'write');
  if (folderIsThere && added.length > 0) {
    // What a reference resolves to now, as pack and run find it: the folders, and the source hints of the app that holds it.
    const resolving = new Map<string, Located['registry']>();
    const registryOf = async (d: LocatedDocument): Promise<Located['registry']> => {
      let found = resolving.get(d.path);
      if (found === undefined) {
        found = (await regs.located(d.path, d.doc)).registry;
        resolving.set(d.path, found);
      }
      return found;
    };
    for (const d of inFolder) {
      if (labelOf(d.doc)?.kind !== 'definition' || d.path === appPath || (await sameFile(d.path, path))) continue;
      const own_ = carriedCopies(d.doc);
      const uses = own(d.doc, 'uses');
      const refs: { kind: 'definition' | 'design'; pointer: string; ref: unknown }[] = [{ kind: 'design', pointer: '/uses/design', ref: own(uses, 'design') }];
      const defs = own(uses, 'definitions');
      if (isObj(defs)) for (const [alias, ref] of Object.entries(defs)) refs.push({ kind: 'definition', pointer: `/uses/definitions/${alias.replace(/~/g, '~0').replace(/\//g, '~1')}`, ref });
      for (const { kind, pointer, ref } of refs) {
        const id = own(ref, 'id');
        const range = own(ref, 'version');
        if (typeof id !== 'string' || typeof range !== 'string') continue;
        if ((kind === 'design' ? own_.design(id, range) : own_.definition(id, range)) !== undefined) continue;
        const fits = added.filter((s) => s.what === kind && s.id === id && satisfies(s.version, range));
        if (fits.length === 0) continue;
        const copy = fits.reduce((a, b) => (compareVersions(a.version, b.version) >= 0 ? a : b));
        const registry = await registryOf(d);
        const now = kind === 'design' ? registry.design(id, range) : registry.definition(id, range);
        const nowVersion = typeof own(now, 'version') === 'string' ? (own(now, 'version') as string) : undefined;
        if (nowVersion !== undefined && compareVersions(nowVersion, copy.version) >= 0) continue;
        affected.push({ path: d.path, pointer, id, range, ...(nowVersion !== undefined ? { now: nowVersion } : {}), copy: copy.version });
      }
    }
  }
  const affectedLines = affected.map((a) => `  ${nearPath(ctx, a.path)}: ${inline(a.id, 200)} ${inline(a.range, 80)} at ${inline(a.pointer, 200)} would resolve to the copy ${inline(a.id, 200)} ${inline(a.copy, 80)}, where it resolves to ${a.now === undefined ? 'nothing' : inline(a.now, 80)} now`);
  if (affected.length > 0 && !parsed.flags.has('yes')) {
    if (parsed.flags.has('json')) {
      ctx.out(json({ file, out: outArg, written: [], kept: [], affected }));
      return EXIT_CONSENT;
    }
    ctx.err(`oad: taking ${shown(file)} apart into ${shown(outArg)} changes what other apps of the folder are made of:\n${affectedLines.join('\n')}\nNothing was written. If that is what you want, run the command again with --yes.\n`);
    return EXIT_CONSENT;
  }

  // Everything was checked; now the files. The copies first, the app last, and the new files taken away again when one cannot be written.
  if (!folderIsThere) {
    try {
      await mkdir(folder, { recursive: true });
    } catch (error) {
      throw new UsageError(`cannot make the folder ${shown(outArg)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const order = [...steps.filter((s) => s.what !== 'app'), ...steps.filter((s) => s.what === 'app')];
  const created: string[] = [];
  try {
    for (const s of order) {
      if (s.action !== 'write' && s.action !== 'rewrite') continue;
      await writeAtomic(s.path, s.text!, nearPath(ctx, s.path), s.action === 'write' ? path : undefined);
      if (s.action === 'write') created.push(s.path);
    }
  } catch (error) {
    for (const p of created) await unlink(p).catch(() => undefined);
    throw error;
  }

  // What the app runs with now that it resolves its references where every command looks, with the folder as it is after the writes.
  const keptOther = new Set(steps.filter((s) => s.action === 'keepOther').map((s) => s.path));
  regs.forget();
  const elsewhere = await resolvesElsewhere(regs, appStepPath(steps) ?? appPath, app, doc, keptOther);

  if (parsed.flags.has('json')) {
    const show = (s: Step): Obj => ({ path: nearPath(ctx, s.path), kind: s.what, id: s.id, version: s.version, action: s.action, ...(s.differs !== undefined ? { differs: s.differs } : {}) });
    const resolves = elsewhere.map((e) => ({ ...e, resolvesTo: { ...e.resolvesTo, path: nearPath(ctx, e.resolvesTo.path) } }));
    ctx.out(json({ file, out: outArg, written: steps.filter((s) => s.action === 'write' || s.action === 'rewrite').map(show), kept: steps.filter((s) => s.action === 'keep' || s.action === 'keepOther').map(show), ...(affected.length > 0 ? { affected } : {}), ...(resolves.length > 0 ? { resolvesElsewhere: resolves } : {}) }));
    return EXIT_OK;
  }
  const lines: string[] = [];
  if (affected.length > 0) lines.push(`Other apps of the folder now resolve to a copy written here (--yes):`, ...affectedLines);
  for (const s of steps) {
    const at = nearPath(ctx, s.path);
    const what = s.what === 'design' ? `the design system ${copyWords(s)}` : copyWords(s);
    switch (s.action) {
      case 'write': lines.push(s.what === 'app' ? `Wrote ${at}: the app, without the copies it carried.` : `Wrote ${at}: ${what}.`); break;
      case 'rewrite': lines.push(`Wrote ${at} again without the copies it carried: the same definition, with the same digest.`); break;
      case 'keep': lines.push(s.what === 'app' ? `Kept ${at}: it already holds the app without its copies.` : `Kept ${at}: it already holds ${what}, the same content.`); break;
      case 'keepOther': lines.push(keptOtherLine(at, what, s.differs ?? {})); break;
    }
  }
  for (const e of elsewhere) lines.push(elsewhereLine(ctx, e));
  const appStep = steps.find((s) => s.what === 'app');
  if (appStep !== undefined) lines.push(`oad pack ${nearPath(ctx, appStep.path)} --out <file> writes the one file again.`);
  ctx.out(`${lines.join('\n')}\n`);
  return EXIT_OK;
}

function unpackRefused(ctx: Context, parsed: Parsed, file: string, problems: readonly Refusal[]): number {
  if (parsed.flags.has('json')) {
    ctx.out(json({ file, written: [], kept: [], problems: problems.map((p) => ({ message: p.message, ...p.facts })) }));
    return EXIT_PROBLEM;
  }
  if (problems.length === 1) ctx.err(`oad: ${shown(file)}: ${problems[0]!.message}; nothing was written\n`);
  else ctx.err(`oad: ${shown(file)} is not taken apart:\n${problems.map((p) => `  - ${p.message}`).join('\n')}\nNothing was written.\n`);
  return EXIT_PROBLEM;
}

/** The path the app is written to or kept at. */
function appStepPath(steps: readonly Step[]): string | undefined {
  return steps.find((s) => s.what === 'app')?.path;
}

/**
 * How a document of the folder differs from a carried copy of the same kind,
 * `id` and version, or undefined when it is the same content: the same
 * digest, the bytes of every picture the copy holds, and no copies of its
 * own. A digest covers neither the `data` of pictures nor `included`, so an
 * equal digest alone does not say it. A picture is compared by whether its
 * bytes are there: the entry of each asset, digest included, is covered by
 * the digest of the document, so where both hold bytes they are the same.
 */
function differenceFrom(folderDoc: unknown, copy: unknown, copyDigest: string): Difference | undefined {
  const digest = digestOf(folderDoc);
  if (digest !== copyDigest) return { digest };
  const held = new Set(namesWithData(folderDoc));
  const missing = namesWithData(copy).filter((name) => !held.has(name));
  const copies = carriesCopies(folderDoc);
  if (missing.length === 0 && !copies) return undefined;
  return { ...(missing.length > 0 ? { missingPictures: missing } : {}), ...(copies ? { carriesCopies: true as const } : {}) };
}

/** `a`, `a and b`, `a, b and c`. */
function andList(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
}

/** `the picture of the asset coin`, `the pictures of the assets coin and star`. */
function picturesWords(names: readonly string[]): string {
  const s = names.length === 1 ? '' : 's';
  return `the picture${s} of the asset${s} ${andList(names.map((n) => inline(n, 80)))}`;
}

/** Why a document of the folder with the copy's kind, `id` and version is not taken for the copy. */
function otherContentWords(at: string, what: string, d: Difference, copyDigest: string): string {
  const hint = "give --keep-existing to keep the folder's and run the app with it";
  if (d.digest !== undefined) return `${at} already holds ${what} with other content (digest ${d.digest}) than the copy the file carries (digest ${copyDigest}); ${hint}`;
  const but: string[] = [];
  if (d.missingPictures !== undefined) but.push(`without ${picturesWords(d.missingPictures)}, which the copy holds`);
  if (d.carriesCopies === true) but.push('it carries copies of its own and answers its references from them, not from the copies the file carries');
  return `${at} already holds ${what} with the same digest as the copy the file carries, but ${but.join(', and ')}; ${hint}`;
}

/** The line for a document of the folder kept, with `--keep-existing`, in place of a copy with other content. */
function keptOtherLine(at: string, what: string, d: Difference): string {
  if (d.digest !== undefined || (d.missingPictures === undefined && d.carriesCopies !== true)) {
    return `Kept ${at}: it holds ${what} with other content than the copy the file carried, which was not written; the app now runs with the one in the folder.`;
  }
  const which: string[] = [];
  if (d.missingPictures !== undefined) which.push(`is without ${picturesWords(d.missingPictures)}`);
  if (d.carriesCopies === true) which.push('answers its references from the copies it carries');
  return `Kept ${at}: it holds ${what} with the same digest as the copy the file carried, which was not written; the app now runs with the one in the folder, which ${which.join(' and ')}.`;
}

/** The note for a reference that resolves to something other than the copy the file carried. */
function elsewhereLine(ctx: Context, e: Elsewhere): string {
  const holder = e.in === undefined ? 'the app' : copyWords(e.in);
  const how = compareVersions(e.resolvesTo.version, e.carried) > 0 ? 'a higher version that fits' : 'with other content';
  const where = `${e.resolvesTo.carried === true ? 'carried in' : 'in'} ${nearPath(ctx, e.resolvesTo.path)}`;
  return `note: the reference to ${e.kind === 'design' ? 'the design system ' : ''}${inline(e.id, 200)} ${inline(e.range, 80)} at ${inline(e.pointer, 200)} of ${holder} now resolves to ${inline(e.resolvesTo.version, 80)} ${where}, ${how}, not to the copy ${inline(e.carried, 80)} the file carried, so the app runs with that one`;
}

/**
 * The references of the app, and of each part as it resolves, that resolve
 * to something other than the copy the file carried for them, looked up as
 * every command looks them up (the app's folder, a `catalogs` folder beside
 * it, each `--registry` folder, relative `source` hints). A reference that
 * resolves to a document kept with `--keep-existing`, or that such a
 * document answers from its own copies, is left to the line that says the
 * app runs with that document.
 */
async function resolvesElsewhere(regs: Registries, appPath: string, app: unknown, doc: unknown, keptOther: ReadonlySet<string>): Promise<Elsewhere[]> {
  const located = await regs.located(appPath, app);
  const fileCopies = carriedCopies(doc);
  const out: Elsewhere[] = [];
  const seen = new Set<unknown>([app]);
  const queue: { doc: unknown; scope: CarriedCopies; path: string; in?: { id: string; version: string }; depth: number }[] = [{ doc: app, scope: carriedCopies(app), path: appPath, depth: 0 }];
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!;
    const uses = own(at.doc, 'uses');
    const refs: { kind: 'definition' | 'design'; pointer: string; ref: unknown }[] = [{ kind: 'design', pointer: '/uses/design', ref: own(uses, 'design') }];
    const defs = own(uses, 'definitions');
    if (isObj(defs)) for (const [alias, ref] of Object.entries(defs)) refs.push({ kind: 'definition', pointer: `/uses/definitions/${alias.replace(/~/g, '~0').replace(/\//g, '~1')}`, ref });
    for (const { kind, pointer, ref } of refs) {
      const id = own(ref, 'id');
      const range = own(ref, 'version');
      if (typeof id !== 'string' || typeof range !== 'string' || isFormatId(id)) continue;
      const found = kind === 'design' ? findDesign(at.scope, located.registry, id, range) : findDefinition(at.scope, located.registry, id, range);
      if (found === undefined) continue;
      const version = String(own(found.document, 'version'));
      const path = found.carried !== undefined ? at.path : isObj(found.document) ? located.pathOf.get(found.document) : undefined;
      if (kind === 'definition' && path !== undefined && !seen.has(found.document) && at.depth < MAX_PART_DEPTH) {
        seen.add(found.document);
        queue.push({ doc: found.document, scope: found.scope, path, in: { id, version }, depth: at.depth + 1 });
      }
      const carried = kind === 'design' ? fileCopies.design(id, range) : fileCopies.definition(id, range);
      if (carried === undefined || path === undefined || keptOther.has(path)) continue;
      const digest = digestOf(found.document);
      if (version === carried.version && digest === digestOf(carried.document)) continue;
      out.push({
        kind, id, range, pointer,
        ...(at.in !== undefined ? { in: at.in } : {}),
        carried: carried.version,
        resolvesTo: { version, digest, path, ...(found.carried !== undefined ? { carried: true as const } : {}) },
      });
    }
  }
  return out;
}

