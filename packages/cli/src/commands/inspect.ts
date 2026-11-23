/**
 * The commands that describe a definition without changing it: `explain`,
 * `diff`, `manifest` and `digest`.
 */
import { MAX_CANONICAL_DEPTH, CanonicalizationError, diff, digest, verifyDigest } from '@openappdefinition/core';
import type { Diagnostic, Linked } from '@openappdefinition/core';
import { agentManifest, explain, explainChange, renderChange, renderExplanation } from '@openappdefinition/inspect';
import type { RenderFormat } from '@openappdefinition/inspect';
import { UsageError, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { EXIT_OK, EXIT_PROBLEM, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { checkDocument, inputDiagnostic, reportFailure, unsupportedVersion } from '../document.ts';
import { InputError, readJsonFile } from '../files.ts';
import type { Registries } from '../registry.ts';
import { block, inline, json } from '../text.ts';

const REGISTRY = { registry: { value: true, repeat: true } } as const;

function fileArgument(file: string): string {
  if (file === '-') throw new UsageError('this command reads a file, not standard input; give a file path');
  return file;
}

function formatOption(parsed: Parsed): RenderFormat {
  const format = one(parsed, 'format') ?? 'text';
  if (format !== 'text' && format !== 'markdown') throw new UsageError(`--format must be text or markdown, not ${JSON.stringify(format)}`);
  return format;
}

/** Why a file named on the command line could not be used, for `--json` output. */
interface Problem {
  file: string;
  message: string;
  diagnostics: Diagnostic[];
}

/**
 * Reads a definition and checks it. Returns the linked definition, or the
 * problem after printing it on standard error: the file could not be
 * parsed, it is written for a version of OAD this tool does not read, it is
 * not a definition, or it fails its checks.
 */
export async function loadChecked(ctx: Context, file: string, regs: Registries): Promise<{ doc: unknown; linked: Linked } | { problem: Problem }> {
  const path = ctx.path(fileArgument(file));
  let doc: unknown;
  try {
    doc = await readJsonFile(path, file);
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return { problem: { file, message: error.message, diagnostics: [inputDiagnostic(error)] } };
    }
    throw error;
  }
  const result = checkDocument(doc, path, await regs.for(path));
  const version = unsupportedVersion(doc);
  if (version !== undefined) {
    ctx.err(`oad: ${shown(file)}: ${version}\n`);
    return { problem: { file, message: version, diagnostics: result.diagnostics } };
  }
  if (result.kind !== 'definition') {
    ctx.err(`oad: ${shown(file)}: this is a ${result.kind}, not a definition\n`);
    return { problem: { file, message: `this is a ${result.kind}, not a definition`, diagnostics: [] } };
  }
  if (!result.ok || result.linked === undefined) {
    reportFailure(file, doc, result.diagnostics, ctx.paintErr, ctx.err);
    return { problem: { file, message: 'fails its checks', diagnostics: result.diagnostics } };
  }
  return { doc, linked: result.linked };
}

/** With `--json`, a definition that cannot be used is still reported as one JSON document on standard output. */
function failed(ctx: Context, parsed: Parsed, problems: Problem[]): number {
  if (parsed.flags.has('json')) ctx.out(json({ ok: false, problems }));
  return EXIT_PROBLEM;
}

export const EXPLAIN_OPTIONS: OptionSpecs = { help: {}, json: {}, format: { value: true }, steps: {}, pointers: {}, ...REGISTRY };

export async function explainCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, EXPLAIN_OPTIONS);
  expectPositionals(parsed, ['file']);
  const format = formatOption(parsed);
  const loaded = await loadChecked(ctx, parsed.positionals[0]!, registries(ctx, parsed));
  if ('problem' in loaded) return failed(ctx, parsed, [loaded.problem]);
  const explanation = explain(loaded.linked, { steps: parsed.flags.has('steps') });
  if (parsed.flags.has('json')) ctx.out(json(explanation));
  else ctx.out(block(renderExplanation(explanation, format, { pointers: parsed.flags.has('pointers') })));
  return EXIT_OK;
}

export const DIFF_OPTIONS: OptionSpecs = { help: {}, json: {}, format: { value: true }, pointers: {}, patch: {}, ...REGISTRY };

export async function diffCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, DIFF_OPTIONS);
  expectPositionals(parsed, ['before', 'after']);
  const format = formatOption(parsed);
  const [beforeFile, afterFile] = parsed.positionals as [string, string];
  if (parsed.flags.has('patch')) {
    if (parsed.flags.has('json') || parsed.values.has('format') || parsed.flags.has('pointers')) {
      throw new UsageError('--patch prints the JSON Patch itself and cannot be combined with --json, --format or --pointers');
    }
    let before: unknown;
    let after: unknown;
    try {
      before = await readJsonFile(ctx.path(fileArgument(beforeFile)), beforeFile);
      after = await readJsonFile(ctx.path(fileArgument(afterFile)), afterFile);
    } catch (error) {
      if (error instanceof InputError) {
        ctx.err(`oad: ${inline(error.message)}\n`);
        return EXIT_PROBLEM;
      }
      throw error;
    }
    ctx.out(json(diff(before, after)));
    return EXIT_OK;
  }
  const regs = registries(ctx, parsed);
  regs.name([ctx.path(beforeFile), ctx.path(afterFile)]);
  const before = await loadChecked(ctx, beforeFile, regs);
  const after = await loadChecked(ctx, afterFile, regs);
  if ('problem' in before || 'problem' in after) {
    return failed(ctx, parsed, [before, after].flatMap((l) => ('problem' in l ? [l.problem] : [])));
  }
  const change = explainChange(before.linked, after.linked);
  if (parsed.flags.has('json')) ctx.out(json(change));
  else ctx.out(block(renderChange(change, format, { pointers: parsed.flags.has('pointers') })));
  return EXIT_OK;
}

export const MANIFEST_OPTIONS: OptionSpecs = { help: {}, json: {}, ...REGISTRY };

export async function manifestCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, MANIFEST_OPTIONS);
  expectPositionals(parsed, ['file']);
  const loaded = await loadChecked(ctx, parsed.positionals[0]!, registries(ctx, parsed));
  if ('problem' in loaded) return failed(ctx, parsed, [loaded.problem]);
  ctx.out(json(agentManifest(loaded.linked)));
  return EXIT_OK;
}

export const DIGEST_OPTIONS: OptionSpecs = { help: {}, json: {}, verify: { value: true } };

export async function digestCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, DIGEST_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = fileArgument(parsed.positionals[0]!);
  const expected = one(parsed, 'verify');
  let value: string;
  try {
    // Any JSON document has a digest, so the depth allowed is the canonical form's, not a definition's.
    const doc = await readJsonFile(ctx.path(file), file, MAX_CANONICAL_DEPTH);
    value = await digest(doc);
    if (expected !== undefined) {
      const matches = await verifyDigest(doc, expected);
      if (parsed.flags.has('json')) ctx.out(json({ file, digest: value, expected, matches }));
      else ctx.out(`${value}\n`);
      if (!matches) {
        ctx.err(`oad: ${shown(file)}: the digest does not match ${inline(expected, 200)}\n`);
        return EXIT_PROBLEM;
      }
      if (!parsed.flags.has('json')) ctx.err(`${shown(file)}: ${ctx.paintErr('green', 'the digest matches')}\n`);
      return EXIT_OK;
    }
  } catch (error) {
    if (error instanceof InputError || error instanceof CanonicalizationError) {
      ctx.err(`oad: ${error instanceof InputError ? inline(error.message) : `${shown(file)}: has no digest: ${inline(error.message)}`}\n`);
      return EXIT_PROBLEM;
    }
    throw error;
  }
  ctx.out(parsed.flags.has('json') ? json({ file, digest: value }) : `${value}\n`);
  return EXIT_OK;
}
