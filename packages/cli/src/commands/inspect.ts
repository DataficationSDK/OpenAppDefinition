/**
 * The commands that describe a definition without changing it: `explain`,
 * `diff`, `manifest` and `digest`. None of them prints the data of a
 * picture a definition carries: the explanations describe a picture by its
 * type, size and credit, `diff --patch` compares the definitions without
 * picture data, and the digest of a definition never covers that data.
 */
import { MAX_CANONICAL_DEPTH, CanonicalizationError, diff, digest, verifyDigest, withoutAssetData } from '@openappdefinition/core';
import type { Diagnostic, Linked } from '@openappdefinition/core';
import { agentManifest, explain, explainChange, renderChange, renderExplanation } from '@openappdefinition/inspect';
import type { RenderFormat } from '@openappdefinition/inspect';
import { UsageError, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { EXIT_OK, EXIT_PROBLEM, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { checkDocument, inputDiagnostic, kindOf, reportFailure, unsupportedVersion } from '../document.ts';
import { InputError, readJsonFile } from '../files.ts';
import { namesWithData } from '../pictures.ts';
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
    // A definition is compared without the data of its pictures; whether a picture is carried is said apart.
    const bare = (doc: unknown, file: string): unknown => (kindOf(doc, ctx.path(file)) === 'definition' ? withoutAssetData(doc) : doc);
    ctx.out(json(diff(bare(before, beforeFile), bare(after, afterFile))));
    const lines = pictureDataLines(before, after, beforeFile, afterFile);
    if (lines.length > 0) ctx.err(`${lines.map((l) => `note: ${l}`).join('\n')}\n`);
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
  const carried = pictureData(before.doc, after.doc);
  if (parsed.flags.has('json')) {
    ctx.out(json(carried === undefined ? change : { ...change, pictureData: carried }));
    return EXIT_OK;
  }
  const lines = pictureDataLines(before.doc, after.doc, beforeFile, afterFile);
  const extra = lines.length === 0 ? '' : format === 'markdown' ? `\n${lines.join('\n\n')}\n` : `\n${lines.join('\n')}\n`;
  ctx.out(block(renderChange(change, format, { pointers: parsed.flags.has('pointers') })) + block(extra));
  return EXIT_OK;
}

/** Pictures that one file carries and the other leaves out under the same name and digest: the same pictures, kept in one file only. */
interface PictureData {
  /** Carried in the first file only. */
  onlyBefore: string[];
  /** Carried in the second file only. */
  onlyAfter: string[];
}

function digestOf(doc: unknown, name: string): unknown {
  const assets = (doc as { assets?: unknown } | null)?.assets;
  const entry = assets !== null && typeof assets === 'object' && Object.hasOwn(assets, name) ? (assets as Record<string, unknown>)[name] : undefined;
  return entry !== null && typeof entry === 'object' && Object.hasOwn(entry, 'digest') ? (entry as { digest: unknown }).digest : undefined;
}

/** The pictures the two files hold under one name and one digest, carried in one of them only; undefined when there are none. */
function pictureData(before: unknown, after: unknown): PictureData | undefined {
  const a = namesWithData(before);
  const b = namesWithData(after);
  const same = (name: string): boolean => digestOf(before, name) !== undefined && digestOf(before, name) === digestOf(after, name);
  const onlyBefore = a.filter((n) => !b.includes(n) && same(n));
  const onlyAfter = b.filter((n) => !a.includes(n) && same(n));
  return onlyBefore.length + onlyAfter.length === 0 ? undefined : { onlyBefore, onlyAfter };
}

/** Lines for people about pictures carried in one file only. */
function pictureDataLines(before: unknown, after: unknown, beforeFile: string, afterFile: string): string[] {
  const found = pictureData(before, after);
  if (found === undefined) return [];
  const list = (names: string[]): string => names.map((n) => inline(n, 80)).join(', ');
  const lines: string[] = [];
  const say = (names: string[], from: string, to: string): string => names.length === 1
    ? `The picture ${list(names)} is carried in ${shown(from)} and left out of ${shown(to)}; it is the same picture in both (the same digest), so only where its bytes are kept differs.`
    : `The pictures ${list(names)} are carried in ${shown(from)} and left out of ${shown(to)}; they are the same pictures in both (the same digests), so only where their bytes are kept differs.`;
  if (found.onlyBefore.length > 0) lines.push(say(found.onlyBefore, beforeFile, afterFile));
  if (found.onlyAfter.length > 0) lines.push(say(found.onlyAfter, afterFile, beforeFile));
  return lines;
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
