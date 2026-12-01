/** `oad validate <file>...`: check documents and report their diagnostics. */
import { assetLocationWarning, assetsWithLocation, escapePointerToken } from '@openappdefinition/core';
import type { Diagnostic } from '@openappdefinition/core';
import { UsageError, expectPositionals, parseArgs } from '../args.ts';
import type { OptionSpecs } from '../args.ts';
import { EXIT_OK, EXIT_PROBLEM, EXIT_USAGE, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { checkDocument, checkSidecar, counts, formatDiagnostic, inputDiagnostic, kindOf, missingHint, plural, sidecarKind } from '../document.ts';
import { InputError, readCapped, parseJson } from '../files.ts';
import { json } from '../text.ts';

export const VALIDATE_OPTIONS: OptionSpecs = {
  help: {},
  json: {},
  strict: {},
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
  const regs = registries(ctx, parsed);
  const results: FileResult[] = [];
  // Hints are for people; the JSON results carry the diagnostics they come from.
  const hints = new Map<FileResult, string>();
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
    const result = sidecar !== undefined ? { diagnostics: await checkSidecar(doc, sidecar) } : checkDocument(doc, path, await regs.for(path));
    if (sidecar === undefined && kindOf(doc, path) === 'definition') result.diagnostics = [...result.diagnostics, ...locationWarnings(doc)];
    const { errors, warnings } = counts(result.diagnostics);
    const entry: FileResult = { file, kind: sidecar ?? kindOf(doc, path), ok: errors === 0 && (!strict || warnings === 0), errors, warnings, diagnostics: result.diagnostics };
    results.push(entry);
    const hint = missingHint(doc, result.diagnostics);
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
