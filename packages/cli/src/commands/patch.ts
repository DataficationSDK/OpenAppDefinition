/**
 * `oad patch` and `oad undo`: changing an existing definition.
 *
 * Both commands work on the definition in memory and write only when the
 * result passes its checks. A change that widens what the app may do (a new
 * or wider permission, a looser condition, a new or changed action outside
 * the app) is written only with `--allow-wider`, so an editing tool cannot
 * give an app more reach without that flag appearing in a command a person
 * approved. The same rule covers printing the result, since printed output
 * can be redirected into the file. Where a history records the change, it
 * also records the person who agreed (`--approved-by`). An undo that widens
 * is recorded as a new entry that takes the change back, not erased, so
 * the history keeps who agreed to it.
 */
import {
  HistoryError,
  PatchError,
  appendHistory,
  createHistory,
  digest,
  replayHistory,
  undoLast,
  applyPatch,
  MAX_DOCUMENT_DEPTH,
} from '@openappdefinition/core';
import type { Diagnostic, History, HistoryApprover, HistoryAuthor, PatchOperation } from '@openappdefinition/core';
import { explainChange, renderChange, renderText } from '@openappdefinition/inspect';
import type { Change, ChangeExplanation } from '@openappdefinition/inspect';
import { UsageError, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { EXIT_CONSENT, EXIT_OK, EXIT_PROBLEM, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { checkDocument, formatDiagnostic, counts, missingHint, plural, unsupportedVersion } from '../document.ts';
import { InputError, exists, historyPath, parseJson, readCapped, readJsonFile, readStreamCapped, writeAtomic } from '../files.ts';
import type { Registries } from '../registry.ts';
import { block, inline, json } from '../text.ts';

const COMMON: OptionSpecs = {
  help: {},
  json: {},
  out: { value: true },
  'in-place': {},
  'dry-run': {},
  'allow-wider': {},
  registry: { value: true, repeat: true },
};

export const PATCH_OPTIONS: OptionSpecs = {
  ...COMMON,
  patch: { value: true },
  history: {},
  by: { value: true },
  intent: { value: true },
  'approved-by': { value: true },
  'keep-version': {},
};

export const UNDO_OPTIONS: OptionSpecs = {
  ...COMMON,
  by: { value: true },
  'approved-by': { value: true },
};

type Status = 'written' | 'printed' | 'dry-run' | 'invalid' | 'refused' | 'needs-consent';

/** Everything a patch or undo found out, rendered afterwards as JSON or as text. */
interface Outcome {
  command: 'patch' | 'undo';
  status: Status;
  file: string;
  /** Where the result is written, as given; absent when it is printed or not produced. */
  out?: string;
  /** Why nothing was written, for `refused` and `invalid`. */
  message?: string;
  /** Diagnostics of the resulting definition. */
  diagnostics: Diagnostic[];
  change?: ChangeExplanation;
  consent: {
    needed: boolean;
    given: boolean;
    /** The changes that widen what the app may do or act outside it. */
    changes: Change[];
    /** Set when consent is needed because the change could not be compared. */
    reason?: string;
  };
  history?: {
    path: string;
    created: boolean;
    entries: number;
    /** For an undo: `dropped` when the last entry was removed, `recorded` when the reversal was appended as an entry of its own. */
    undo?: 'dropped' | 'recorded';
    /** The person who agreed, when the entry records one. */
    approvedBy?: HistoryApprover;
  };
  /** The resulting definition, when it is printed rather than written. */
  definition?: unknown;
  /** A line for people when something the result uses was not found; left out of the JSON output. */
  hint?: string;
}

const EXIT_FOR: Record<Status, number> = {
  written: EXIT_OK,
  printed: EXIT_OK,
  'dry-run': EXIT_OK,
  invalid: EXIT_PROBLEM,
  refused: EXIT_PROBLEM,
  'needs-consent': EXIT_CONSENT,
};

interface Target {
  /** Absolute path the result is written to, or undefined to print it. */
  path?: string;
  /** The same path as given on the command line. */
  label?: string;
  dryRun: boolean;
}

function target(ctx: Context, parsed: Parsed, input: string): Target {
  const out = one(parsed, 'out');
  const inPlace = parsed.flags.has('in-place');
  if (out !== undefined && inPlace) throw new UsageError('give --out or --in-place, not both');
  if (out === '-') throw new UsageError('--out names a file; without --out or --in-place the result is printed on standard output');
  const dryRun = parsed.flags.has('dry-run');
  if (inPlace) return { path: ctx.path(input), label: input, dryRun };
  if (out !== undefined) return { path: ctx.path(out), label: out, dryRun };
  return { dryRun };
}

function definitionText(doc: unknown): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function parseAuthor(value: string): HistoryAuthor {
  const m = /^(person|agent):(.+)$/s.exec(value);
  if (m === null) throw new UsageError('--by must be person:<id> or agent:<id>');
  const id = m[2]!;
  if (inline(id) !== id || id.trim() !== id) throw new UsageError('--by: the id may not contain control characters or surrounding spaces');
  return { kind: m[1] as 'person' | 'agent', id };
}

/** The person who agreed to a change. Only a person agrees, so an agent is refused. */
export function parseApprover(value: string): HistoryApprover {
  const m = /^person:(.+)$/s.exec(value);
  if (m === null) throw new UsageError('--approved-by must be person:<id>: only a person can agree to a change');
  const id = m[1]!;
  if (inline(id) !== id || id.trim() !== id) throw new UsageError('--approved-by: the id may not contain control characters or surrounding spaces');
  return { kind: 'person', id };
}

async function readInput(ctx: Context, file: string): Promise<unknown> {
  if (file === '-') throw new UsageError('give the definition as a file path; standard input is only for --patch -');
  return readJsonFile(ctx.path(file), file);
}

/** Decides whether a change needs consent. A definition that does not pass its checks cannot be compared reliably, so it needs consent too. */
function consentFor(before: unknown, beforePath: string, after: ReturnType<typeof checkDocument>, registry: Parameters<typeof checkDocument>[2]): { change?: ChangeExplanation; changes: Change[]; reason?: string } {
  const checked = checkDocument(before, beforePath, registry);
  if (checked.kind !== 'definition' || !checked.ok || checked.linked === undefined) {
    return { changes: [], reason: 'the definition fails its checks before the change, so what the change widens cannot be worked out' };
  }
  if (after.linked === undefined) return { changes: [], reason: 'the changed definition could not be linked' };
  let change: ChangeExplanation;
  try {
    change = explainChange(checked.linked, after.linked);
  } catch (error) {
    return { changes: [], reason: `the change could not be summarized: ${error instanceof Error ? error.message : String(error)}` };
  }
  const changes = [...change.permissions, ...change.changes].filter((c) => c.widens || c.outside);
  return { change, changes };
}

/** The intent of the entry that starts a history for a definition that had none. */
export const START_INTENT = 'Recorded the existing definition as the start of its history';

/** The current time as a UTC datetime ending in `Z`, with milliseconds only when they are not zero. */
function nowUtc(): string {
  return new Date().toISOString().replace('.000Z', 'Z');
}

/**
 * A new history for a definition that has none. It has no `base`: its first
 * entry adds the whole definition to the empty object, so the history
 * rebuilds the definition from nothing and needs no other file.
 */
async function startHistory(definition: { id: string; version: string }, by: HistoryAuthor): Promise<History> {
  const history = createHistory(definition.id);
  history.entries.push({
    version: definition.version,
    at: nowUtc(),
    by: { kind: by.kind, id: by.id },
    intent: START_INTENT,
    patch: [{ op: 'add', path: '', value: definition }],
    digest: await digest(definition),
  });
  return history;
}

/** Loads the history beside a definition and checks that replaying it reproduces `current`. */
async function loadHistory(definitionPath: string, current: unknown, display: (path: string) => string): Promise<{ history: History } | { problem: string }> {
  const path = historyPath(definitionPath);
  const history = (await readJsonFile(path, display(path), MAX_DOCUMENT_DEPTH + 8)) as History;
  return verifyHistory(history, current, display(path));
}

/** Checks that a history replays on its own and reproduces `current`. `label` names the history in messages. */
export async function verifyHistory(history: History, current: unknown, label: string): Promise<{ history: History } | { problem: string }> {
  if (history !== null && typeof history === 'object' && Object.hasOwn(history, 'base') && (history as { base?: unknown }).base !== undefined) {
    // Such a history starts from a document it does not carry, so it cannot be replayed from the sidecar alone.
    return { problem: `${label} starts from a base document that it does not hold, so it cannot be replayed here` };
  }
  const replay = await replayHistory(history);
  if (!replay.ok) {
    const e = replay.errors[0];
    return { problem: `the history does not replay: ${inline(e?.message ?? 'unknown problem')} (${inline(e?.code ?? 'history.invalid')}${e !== undefined && e.index >= 0 ? `, entry ${e.index}` : ''})` };
  }
  const id = (current as { id?: unknown } | null)?.id;
  if (history.id !== id) return { problem: `the history belongs to ${inline(JSON.stringify(history.id))}, not to ${inline(JSON.stringify(id))}` };
  let same = false;
  try {
    same = (await digest(replay.document)) === (await digest(current));
  } catch {
    same = false;
  }
  if (!same) return { problem: `the history does not reproduce the current file: replaying it gives a different document` };
  return { history };
}

export async function patchCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, PATCH_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  const patchFile = one(parsed, 'patch');
  if (patchFile === undefined) throw new UsageError('--patch <file> is required (use --patch - to read it from standard input)');
  const where = target(ctx, parsed, file);
  const withHistory = parsed.flags.has('history');
  let author: HistoryAuthor | undefined;
  let intent: string | undefined;
  let approver: HistoryApprover | undefined;
  if (withHistory) {
    const by = one(parsed, 'by');
    intent = one(parsed, 'intent');
    if (by === undefined) throw new UsageError('--history needs --by person:<id> or --by agent:<id>');
    if (intent === undefined || intent.trim() === '') throw new UsageError('--history needs --intent <text>');
    author = parseAuthor(by);
    const approvedBy = one(parsed, 'approved-by');
    if (approvedBy !== undefined) {
      if (!parsed.flags.has('allow-wider')) throw new UsageError('--approved-by records who agreed to a change that needs consent; it is used only with --allow-wider');
      approver = parseApprover(approvedBy);
    }
    if (where.path === undefined && !where.dryRun) throw new UsageError('--history needs --out or --in-place, so the history has a file to sit beside');
  } else {
    for (const name of ['by', 'intent', 'approved-by']) if (parsed.values.has(name)) throw new UsageError(`--${name} is used only with --history`);
    if (parsed.flags.has('keep-version')) throw new UsageError('--keep-version is used only with --history');
  }

  const regs = registries(ctx, parsed);
  const inputPath = ctx.path(file);
  let before: unknown;
  let ops: unknown;
  try {
    before = await readInput(ctx, file);
    const bytes = patchFile === '-' ? await readStreamCapped(ctx.io.stdin, 'standard input') : await readCapped(ctx.path(patchFile), patchFile);
    ops = parseJson(bytes, patchFile === '-' ? 'the patch on standard input' : patchFile, MAX_DOCUMENT_DEPTH + 2);
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return EXIT_PROBLEM;
    }
    throw error;
  }

  const base: Outcome = { command: 'patch', status: 'refused', file, diagnostics: [], consent: { needed: false, given: parsed.flags.has('allow-wider'), changes: [] } };
  if (where.label !== undefined) base.out = where.label;
  const version = unsupportedVersion(before);
  if (version !== undefined) return finish(ctx, parsed, { ...base, message: version });

  let after: unknown;
  try {
    after = applyPatch(before, ops as PatchOperation[]);
  } catch (error) {
    const message = error instanceof PatchError ? `${error.message} (${error.code})` : error instanceof Error ? error.message : String(error);
    return finish(ctx, parsed, { ...base, status: 'refused', message: `the patch does not apply: ${message}` });
  }

  const outcome = await evaluate(ctx, regs, base, inputPath, before, after);
  if (outcome.status !== 'written') return finish(ctx, parsed, outcome);

  // The result passes its checks and consent is settled; now the history.
  let historyText: string | undefined;
  let historyFile: string | undefined;
  if (withHistory) {
    const beside = where.path ?? inputPath;
    historyFile = historyPath(beside);
    const bv = (before as { version?: unknown }).version;
    const av = (after as { version?: unknown }).version;
    if (outcome.consent.needed && approver === undefined) {
      return finish(ctx, parsed, { ...outcome, status: 'refused', message: 'the change needs consent, and the history records who agreed to it: give --approved-by person:<id>, the person who approved it' });
    }
    if (bv === av && !parsed.flags.has('keep-version')) {
      return finish(ctx, parsed, { ...outcome, status: 'refused', message: `the version is still ${inline(JSON.stringify(av))}: raise it in the patch, or pass --keep-version to record the change without a new version` });
    }
    let history: History;
    let created = false;
    try {
      if (await exists(historyFile)) {
        const loaded = await loadHistory(beside, before, ctx.display);
        if ('problem' in loaded) return finish(ctx, parsed, { ...outcome, status: 'refused', message: `${loaded.problem}; it was not extended` });
        history = loaded.history;
      } else {
        const id = (before as { id?: unknown }).id;
        if (typeof id !== 'string' || typeof bv !== 'string') {
          return finish(ctx, parsed, { ...outcome, status: 'refused', message: 'a history needs the definition to have a string id and version' });
        }
        history = await startHistory(before as { id: string; version: string }, author!);
        created = true;
      }
      // Who agreed is recorded only for a change that needed it.
      history = await appendHistory(history, before, after, { by: author!, intent: intent!, ...(outcome.consent.needed && approver !== undefined ? { approvedBy: approver } : {}) });
    } catch (error) {
      if (error instanceof InputError || error instanceof HistoryError) {
        return finish(ctx, parsed, { ...outcome, status: 'refused', message: `the history cannot be extended: ${error.message}` });
      }
      throw error;
    }
    historyText = serializeHistory(history);
    outcome.history = { path: historyFile, created, entries: history.entries.length };
  }

  if (where.dryRun) return finish(ctx, parsed, { ...outcome, status: 'dry-run' });
  if (where.path === undefined) return finish(ctx, parsed, { ...outcome, status: 'printed', definition: after });

  // The history is written last: if writing the definition fails, the history still matches the file as it is.
  await writeAtomic(where.path, definitionText(after), where.label);
  if (historyText !== undefined) await writeAtomic(historyFile!, historyText, historyFile!, where.path);
  return finish(ctx, parsed, outcome);
}

/**
 * Checks the result and decides on consent. Returns `written` when nothing
 * stands in the way of writing; the caller then decides where it goes.
 */
async function evaluate(ctx: Context, regs: Registries, base: Outcome, inputPath: string, before: unknown, after: unknown): Promise<Outcome> {
  const registry = await regs.for(inputPath);
  const checked = checkDocument(after, inputPath, registry);
  const outcome: Outcome = { ...base, diagnostics: checked.diagnostics };
  if (checked.kind !== 'definition') return { ...outcome, status: 'invalid', message: `the result is a ${checked.kind}, not a definition` };
  if (!checked.ok) {
    const invalid: Outcome = { ...outcome, status: 'invalid', message: 'the result fails its checks' };
    const hint = missingHint(after, checked.diagnostics);
    if (hint !== undefined) invalid.hint = hint;
    return invalid;
  }
  const consent = consentFor(before, inputPath, checked, registry);
  if (consent.change !== undefined) outcome.change = consent.change;
  outcome.consent = { needed: consent.reason !== undefined || consent.changes.length > 0, given: base.consent.given, changes: consent.changes };
  if (consent.reason !== undefined) outcome.consent.reason = consent.reason;
  if (outcome.consent.needed && !outcome.consent.given) return { ...outcome, status: 'needs-consent' };
  return { ...outcome, status: 'written' };
}

export async function undoCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, UNDO_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  const where = target(ctx, parsed, file);
  const byArg = one(parsed, 'by');
  const author = byArg === undefined ? undefined : parseAuthor(byArg);
  const approvedBy = one(parsed, 'approved-by');
  if (approvedBy !== undefined && !parsed.flags.has('allow-wider')) throw new UsageError('--approved-by records who agreed to a reversal that needs consent; it is used only with --allow-wider');
  const approver = approvedBy === undefined ? undefined : parseApprover(approvedBy);
  const inputPath = ctx.path(file);
  const regs = registries(ctx, parsed);
  const base: Outcome = { command: 'undo', status: 'refused', file, diagnostics: [], consent: { needed: false, given: parsed.flags.has('allow-wider'), changes: [] } };
  if (where.label !== undefined) base.out = where.label;

  let current: unknown;
  let loaded: Awaited<ReturnType<typeof loadHistory>>;
  try {
    current = await readInput(ctx, file);
    const version = unsupportedVersion(current);
    if (version !== undefined) return finish(ctx, parsed, { ...base, message: version });
    const sidecar = historyPath(inputPath);
    if (!(await exists(sidecar))) return finish(ctx, parsed, { ...base, message: `there is no history beside ${shown(file)} (expected ${ctx.display(sidecar)}), so there is nothing to undo` });
    loaded = await loadHistory(inputPath, current, ctx.display);
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return EXIT_PROBLEM;
    }
    throw error;
  }
  if ('problem' in loaded) return finish(ctx, parsed, { ...base, message: loaded.problem });

  let undone: Awaited<ReturnType<typeof undoLast>>;
  try {
    if (loaded.history.entries.length === 1) {
      return finish(ctx, parsed, { ...base, message: 'the history has only its first entry, which records where it starts; there is nothing before it to go back to' });
    }
    undone = await undoLast(loaded.history, current);
  } catch (error) {
    if (error instanceof HistoryError) return finish(ctx, parsed, { ...base, message: `cannot undo: ${error.message} (${error.code})` });
    throw error;
  }

  const outcome = await evaluate(ctx, regs, base, inputPath, current, undone.document);
  if (outcome.status !== 'written') return finish(ctx, parsed, outcome);

  // A reversal that widens is a change a person agreed to: it is appended to the history with the approver, not erased from it.
  let history = undone.history;
  let undo: 'dropped' | 'recorded' = 'dropped';
  if (outcome.consent.needed) {
    if (approver === undefined) {
      return finish(ctx, parsed, { ...outcome, status: 'refused', message: 'the reversal widens what the app may do, and the history records who agreed to it: give --approved-by person:<id>, the person who approved it' });
    }
    if (author === undefined && where.path !== undefined) {
      return finish(ctx, parsed, { ...outcome, status: 'refused', message: 'the reversal widens what the app may do, so it is recorded in the history as an entry of its own: give --by person:<id> or --by agent:<id>, who takes the change back' });
    }
    const last = loaded.history.entries[loaded.history.entries.length - 1]!;
    const intent = `Took back the change recorded for version ${last.version}: ${last.intent}`;
    try {
      history = await appendHistory(loaded.history, current, undone.document, { by: author ?? { kind: 'person', id: approver.id }, intent, approvedBy: approver });
    } catch (error) {
      if (error instanceof HistoryError) return finish(ctx, parsed, { ...outcome, status: 'refused', message: `the history cannot be extended: ${error.message}` });
      throw error;
    }
    undo = 'recorded';
  }
  outcome.history = { path: historyPath(where.path ?? inputPath), created: false, entries: history.entries.length, undo, ...(undo === 'recorded' ? { approvedBy: approver! } : {}) };
  if (where.dryRun) return finish(ctx, parsed, { ...outcome, status: 'dry-run' });
  if (where.path === undefined) {
    delete outcome.history;
    return finish(ctx, parsed, { ...outcome, status: 'printed', definition: undone.document });
  }

  const elsewhere = where.path !== inputPath;
  if (elsewhere && (await exists(historyPath(where.path)))) {
    return finish(ctx, parsed, { ...outcome, status: 'refused', message: `${ctx.display(historyPath(where.path))} already exists; it is not replaced` });
  }
  await writeAtomic(where.path, definitionText(undone.document), where.label);
  await writeAtomic(historyPath(where.path), serializeHistory(history), historyPath(where.path), where.path);
  return finish(ctx, parsed, outcome);
}

/** Prints an outcome and returns its exit status. */
function finish(ctx: Context, parsed: Parsed, outcome: Outcome): number {
  if (parsed.flags.has('json')) {
    ctx.out(json({ ...outcome, hint: undefined }));
    return EXIT_FOR[outcome.status];
  }
  const pe = ctx.paintErr;
  const verb = outcome.command === 'undo' ? 'reversal' : 'change';

  if (outcome.status === 'invalid') {
    const lines = outcome.diagnostics.map((d) => formatDiagnostic(d, pe));
    if (outcome.hint !== undefined) lines.push(outcome.hint);
    const { errors, warnings } = counts(outcome.diagnostics);
    ctx.err(`${lines.join('\n')}${lines.length > 0 ? '\n' : ''}oad: ${shown(outcome.file)}: ${inline(outcome.message ?? 'the result fails its checks')} after the ${verb} (${plural(errors, 'error')}, ${plural(warnings, 'warning')}); nothing was written\n`);
    return EXIT_FOR.invalid;
  }

  // The summary goes to standard output, unless the definition itself does.
  const summaryTo = outcome.status === 'printed' ? ctx.err : ctx.out;
  const ps = outcome.status === 'printed' ? ctx.paintErr : ctx.paintOut;
  if (outcome.change !== undefined) summaryTo(block(renderChange(outcome.change)));
  const warnings = outcome.diagnostics.filter((d) => d.severity === 'warning');
  if (warnings.length > 0) ctx.err(`${warnings.map((d) => formatDiagnostic(d, pe)).join('\n')}\n`);

  if (outcome.status === 'refused') {
    ctx.err(`oad: ${shown(outcome.file)}: ${inline(outcome.message ?? 'refused')}; nothing was written\n`);
    return EXIT_FOR.refused;
  }

  const consentLines = (): string[] => {
    const lines: string[] = [];
    if (outcome.consent.reason !== undefined) lines.push(`  - ${inline(outcome.consent.reason)}`);
    for (const c of outcome.consent.changes) lines.push(`  - ${inline(renderText(c.text), 2000)}`);
    return lines;
  };

  if (outcome.status === 'needs-consent') {
    summaryTo(`\n${ps('bold', `This ${verb} needs consent before it is written:`)}\n${consentLines().join('\n')}\n` +
      `Nothing was written. If a person approves, run the command again with --allow-wider.\n`);
    ctx.err(`oad: ${shown(outcome.file)}: the ${verb} widens what the app may do and needs --allow-wider; nothing was written\n`);
    return EXIT_FOR['needs-consent'];
  }

  if (outcome.consent.needed) ctx.err(`note: written with --allow-wider, although the ${verb} needs consent:\n${consentLines().join('\n')}\n`);
  if (outcome.status === 'dry-run') {
    summaryTo(`\nDry run: nothing was written.\n`);
  } else if (outcome.status === 'printed') {
    ctx.out(json(outcome.definition));
  } else {
    summaryTo(`\n${ps('green', 'Wrote')} ${shown(outcome.out ?? outcome.file)}.\n`);
    if (outcome.history !== undefined) {
      const how = outcome.history.undo === 'recorded'
        ? `: the reversal is recorded as a new entry, approved by person:${inline(outcome.history.approvedBy?.id ?? '')}`
        : outcome.history.undo === 'dropped' ? ': its last entry was removed' : '';
      summaryTo(`${outcome.history.created ? 'Started' : 'Updated'} the history ${ctx.display(outcome.history.path)} (${outcome.history.entries} ${outcome.history.entries === 1 ? 'entry' : 'entries'})${how}.\n`);
    }
  }
  return EXIT_FOR[outcome.status];
}

/** A history as written to its sidecar, with its keys in the order the specification lists them. */
export function serializeHistory(history: History): string {
  const ordered: Record<string, unknown> = { oadHistory: history.oadHistory, id: history.id };
  if (history.base !== undefined) ordered['base'] = history.base;
  ordered['entries'] = history.entries;
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
