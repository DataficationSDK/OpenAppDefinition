/**
 * `oad validate <file>...`: check documents and report their diagnostics. A
 * definition that carries copies of what it includes is checked with them, and
 * a line names each copy with its place in the file, so that a finding inside
 * one can be found. With `--costs`, a definition that passes its checks has
 * its first screen drawn once in memory, and an expression that used more
 * than 80 percent of its cost budget, or ran out of it, is a warning.
 */
import { assetLocationWarning, assetsWithLocation, escapePointerToken, languageCoverage } from '@openappdefinition/core';
import type { Diagnostic, Linked, Registry } from '@openappdefinition/core';
import { UsageError, expectPositionals, parseArgs } from '../args.ts';
import type { OptionSpecs } from '../args.ts';
import { EXIT_OK, EXIT_PROBLEM, EXIT_USAGE, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { carriedLine, copiesOf } from '../carried.ts';
import type { CopyName } from '../carried.ts';
import { checkDocument, checkSidecar, counts, formatDiagnostic, inputDiagnostic, kindOf, missingHint, plural, sidecarKind } from '../document.ts';
import { InputError, readCapped, parseJson } from '../files.ts';
import { inline, json } from '../text.ts';

export const VALIDATE_OPTIONS: OptionSpecs = {
  help: {},
  json: {},
  strict: {},
  costs: {},
  registry: { value: true, repeat: true },
};

interface FileResult {
  file: string;
  kind: string | null;
  ok: boolean;
  errors: number;
  warnings: number;
  diagnostics: Diagnostic[];
  /** Set when the file could not be read at all. */
  unreadable?: string;
  /** For a definition whose `localization.strings` holds more than one language: how many of the default language's keys each has a text for. */
  languages?: LanguageCount[];
  /** For a definition that carries copies of what it includes: each copy, with its place in the file. */
  carried?: CopyName[];
  /** With `--costs`, for a definition that passed its checks: whether its first screen was drawn, why not, and how many evaluations were counted. */
  costs?: { drawn: boolean; why?: string; evaluations: number };
}

/** The host's check of what expressions cost, loaded only when `--costs` is given. */
type CostsModule = typeof import('@openappdefinition/host/costs');

/**
 * The warnings of an expression that used more than 80 percent of its
 * budget, or ran out of it, when the first screen of a definition that
 * passed its checks was drawn once in memory, and what the drawing found.
 */
async function costDiagnostics(costs: CostsModule, linked: Linked, registry: Registry): Promise<{ diagnostics: Diagnostic[]; found: NonNullable<FileResult['costs']> }> {
  const r = await costs.firstScreenCosts(linked, registry);
  const found = { drawn: r.drawn, ...(r.why === undefined ? {} : { why: r.why }), evaluations: r.evaluations };
  return { diagnostics: r.warnings.map((w) => ({ code: 'expression.cost', severity: 'warning', pointer: w.pointer, message: w.message })), found };
}

/** How many of the default language's keys one language of a definition has a text for. */
interface LanguageCount {
  language: string;
  default: boolean;
  /** Keys of the default language a person shown this language reads in it (or in a table of the same language and script). */
  texts: number;
  /** Keys of the default language. */
  keys: number;
}

/**
 * For each language of a definition whose `localization.strings` holds more
 * than one, how many keys of the default language it has a text for, as
 * core counts them (`languageCoverage`, the rule of the
 * `localization.untranslated` warning). Undefined for any other document,
 * and for a table that cannot be read.
 */
export function languageCounts(doc: unknown): LanguageCount[] | undefined {
  try {
    const coverage = languageCoverage(doc);
    if (coverage.length < 2) return undefined;
    return coverage.map((c) => ({ language: c.language, default: c.isDefault, texts: c.texts, keys: c.of }));
  } catch {
    return undefined;
  }
}

/**
 * A warning for each picture the definition carries that tells where it was
 * taken. It is a warning of this command, not of the checks of the
 * specification: the app is valid and runs, and its pictures are shown as
 * they are.
 */
function locationWarnings(doc: unknown): Diagnostic[] {
  return assetsWithLocation(doc).map((name) => ({ code: 'asset.location', severity: 'warning', pointer: `/assets/${escapePointerToken(name)}/data`, message: assetLocationWarning(name) }));
}

export async function validateCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, VALIDATE_OPTIONS);
  expectPositionals(parsed, ['file'], true);
  const strict = parsed.flags.has('strict');
  const costs: CostsModule | undefined = parsed.flags.has('costs') ? await import('@openappdefinition/host/costs') : undefined;
  const regs = registries(ctx, parsed);
  const results: FileResult[] = [];
  // Hints are for people; the JSON results carry the diagnostics they come from.
  const hints = new Map<FileResult, string>();
  const carriedLines = new Map<FileResult, string>();
  regs.name(parsed.positionals.map((f) => ctx.path(f)));

  for (const file of parsed.positionals) {
    if (file === '-') throw new UsageError('validate reads files, not standard input; give a file path');
    const path = ctx.path(file);
    let doc: unknown;
    try {
      // The check reports nesting that is too deep itself, so the parse allows more.
      doc = parseJson(await readCapped(path, file), file, Number.POSITIVE_INFINITY);
    } catch (error) {
      if (error instanceof UsageError) {
        results.push({ file, kind: null, ok: false, errors: 0, warnings: 0, diagnostics: [], unreadable: error.message });
        continue;
      }
      if (error instanceof InputError) {
        results.push({ file, kind: null, ok: false, errors: 1, warnings: 0, diagnostics: [inputDiagnostic(error)] });
        continue;
      }
      throw error;
    }
    // A history or a signature is told by its version marker and checked against its own schema.
    const sidecar = sidecarKind(doc);
    const located = sidecar !== undefined ? undefined : await regs.located(path, doc);
    const result = located === undefined ? { diagnostics: await checkSidecar(doc, sidecar!) } : checkDocument(doc, path, located.registry);
    if (sidecar === undefined && kindOf(doc, path) === 'definition') result.diagnostics = [...result.diagnostics, ...locationWarnings(doc)];
    // Only a definition that passes its checks is drawn.
    let drawn: FileResult['costs'];
    if (costs !== undefined && located !== undefined && kindOf(doc, path) === 'definition' && counts(result.diagnostics).errors === 0 && 'linked' in result && result.linked !== undefined) {
      const c = await costDiagnostics(costs, result.linked, located.registry);
      result.diagnostics = [...result.diagnostics, ...c.diagnostics];
      drawn = c.found;
    }
    const { errors, warnings } = counts(result.diagnostics);
    const languages = sidecar === undefined && kindOf(doc, path) === 'definition' ? languageCounts(doc) : undefined;
    const carried = sidecar === undefined && kindOf(doc, path) === 'definition' ? copiesOf(doc) : [];
    const entry: FileResult = { file, kind: sidecar ?? kindOf(doc, path), ok: errors === 0 && (!strict || warnings === 0), errors, warnings, diagnostics: result.diagnostics, ...(languages === undefined ? {} : { languages }), ...(carried.length === 0 ? {} : { carried }), ...(drawn === undefined ? {} : { costs: drawn }) };
    if (carried.length > 0) carriedLines.set(entry, carriedLine(shown(file), doc)!);
    results.push(entry);
    const hint = missingHint(doc, result.diagnostics, located?.hints);
    if (hint !== undefined) hints.set(entry, hint);
  }

  const unreadable = results.some((r) => r.unreadable !== undefined);
  const failed = results.some((r) => !r.ok);

  if (parsed.flags.has('json')) {
    for (const r of results) if (r.unreadable !== undefined) ctx.err(`oad: ${shown(r.unreadable)}\n`);
    ctx.out(json({ ok: !failed, strict, files: results }));
  } else {
    const p = ctx.paintOut;
    for (const r of results) {
      if (r.unreadable !== undefined) {
        ctx.err(`oad: ${shown(r.unreadable)}\n`);
        continue;
      }
      for (const d of r.diagnostics) ctx.out(`${formatDiagnostic(d, p)}\n`);
      const hint = hints.get(r);
      if (hint !== undefined) ctx.out(`${hint}\n`);
      const carried = carriedLines.get(r);
      if (carried !== undefined) ctx.out(`${carried}\n`);
      if (r.costs !== undefined && !r.costs.drawn) ctx.out(`${shown(r.file)}: what its expressions cost was not measured: the first screen was not drawn, as ${inline(r.costs.why ?? 'it could not be', 400)}\n`);
      for (const l of r.languages ?? []) ctx.out(`${shown(r.file)}: ${inline(l.language, 40)}${l.default ? ' (the default language)' : ''} has a text for ${l.texts} of the ${plural(l.keys, 'key')}\n`);
      const what = r.kind ?? 'document';
      const tally = `${plural(r.errors, 'error')}, ${plural(r.warnings, 'warning')}`;
      const verdict = r.ok ? p('green', 'passes') : p('red', 'fails');
      const why = r.ok || r.errors > 0 ? '' : ' (warnings count as failures with --strict)';
      ctx.out(`${shown(r.file)}: ${what} ${verdict} (${tally})${why}\n`);
    }
  }
  if (unreadable) return EXIT_USAGE;
  return failed ? EXIT_PROBLEM : EXIT_OK;
}
