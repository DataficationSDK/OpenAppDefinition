/**
 * `oad upgrade <file>`: rewriting an OAD 0.1 document as 0.2 where the
 * change is mechanical, and listing what needs a decision.
 *
 * The result is checked with the 0.2 checks. When moving to the 0.2 core
 * catalog lets a request cover more than it did, nothing is written or
 * printed unless a person approved, with `--approved-by person:<id>`, and the
 * command exits with the status of a change that needs consent. Otherwise
 * printing it, `--out` and `--dry-run` work whatever remains open, and
 * `--in-place` replaces the file only when the result passes its checks with
 * no decision open: the 0.1 file is the only record of what the open
 * decisions are about, so it is kept until they are made.
 *
 * A definition that carries pictures is upgraded without their data and
 * written with them; the upgraded document printed, and the history beside
 * the file, never hold picture data. A file of OAD 0.1 carries no copies
 * (`included` came with 0.2); a 0.2 file that carries a copy written for an
 * earlier version is left alone, and the command says what to do instead.
 */
import { basename, dirname, join } from 'node:path';
import { MAX_DOCUMENT_DEPTH, appendHistory, replayHistory, signatureSidecarName } from '@openappdefinition/core';
import type { Diagnostic, History, HistoryApprover, HistoryAuthor } from '@openappdefinition/core';
import { UsageError, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { EXIT_CONSENT, EXIT_OK, EXIT_PROBLEM, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { checkDocument, counts, formatDiagnostic, plural, showPointer } from '../document.ts';
import { InputError, exists, historyPath, readJsonFile, sameFile, writeAtomic } from '../files.ts';
import { inline, json } from '../text.ts';
import type { Paint } from '../text.ts';
import { decisionsFromDiagnostics, upgradeDocument, upgradeKind } from '../upgrade.ts';
import type { Decision, Note, Rewrite, UpgradeKind, Wider } from '../upgrade.ts';
import { definitionFileText, historyWithoutData, namesWithData, putTogether, takeApart } from '../pictures.ts';
import type { CleanedPart, TakenApart } from '../pictures.ts';
import { cleanedLine, leftOutNote, parseApprover, serializeHistory, verifyHistory } from './patch.ts';

export const UPGRADE_OPTIONS: OptionSpecs = {
  help: {},
  json: {},
  out: { value: true },
  'in-place': {},
  'dry-run': {},
  by: { value: true },
  'approved-by': { value: true },
  registry: { value: true, repeat: true },
};

/** The intent recorded in a history for an upgrade. */
export const UPGRADE_INTENT = 'Upgraded from OAD 0.1 to 0.2';

type Status = 'upgraded' | 'current' | 'refused';

interface Outcome {
  file: string;
  status: Status;
  kind?: UpgradeKind;
  /** True when the result passes its 0.2 checks and no decision is open. */
  ok: boolean;
  written: boolean;
  out?: string;
  message?: string;
  rewrites: Rewrite[];
  decisions: Decision[];
  notes: Note[];
  /** What the requests cover under the 0.2 core catalog beyond what they covered under 0.1. */
  wider: Wider[];
  /** Whether a person's yes is needed before the result is written or printed, and who gave it. */
  consent: { needed: boolean; approvedBy?: HistoryApprover };
  diagnostics: Diagnostic[];
  history?: { path: string; entries: number; cleaned?: number; cleanedOf?: CleanedPart[] };
  /** The upgraded document, when it is printed rather than written, without the data of its pictures. */
  document?: unknown;
  /** The assets whose picture data the printed document leaves out. */
  picturesLeftOut?: string[];
}

/** For a current file that carries a copy written for an earlier version: what upgrade does not do, and what does. Empty otherwise. */
function olderCopiesWords(doc: unknown): string {
  const included = (doc as { included?: unknown } | null)?.included;
  if (!Array.isArray(included)) return '';
  const older = included.filter((c) => {
    const kind = upgradeKind(c);
    return kind !== undefined && (c as Record<string, unknown>)[kind.marker] !== '0.2';
  });
  if (older.length === 0) return '';
  const names = older.slice(0, 3).map((c) => `${inline(String((c as { id?: unknown }).id), 200)} ${inline(String((c as { version?: unknown }).version), 80)}`).join(', ');
  return `; it carries ${older.length === 1 ? 'a copy' : `${older.length} copies`} written for an earlier version (${names}${older.length > 3 ? ', and more' : ''}), which no tool of this version reads and upgrade does not rewrite inside a file: upgrade the part's own file, then write the copies again with oad pack --fresh`;
}

function parseAuthor(value: string): HistoryAuthor {
  const m = /^(person|agent):(.+)$/s.exec(value);
  if (m === null) throw new UsageError('--by must be person:<id> or agent:<id>');
  const id = m[2]!;
  if (inline(id) !== id || id.trim() !== id) throw new UsageError('--by: the id may not contain control characters or surrounding spaces');
  return { kind: m[1] as 'person' | 'agent', id };
}

/** Diagnostics of a history: whether it replays. A history that starts from a base it does not hold cannot be replayed here, which is not a fault. */
async function historyDiagnostics(doc: unknown): Promise<Diagnostic[]> {
  const replay = await replayHistory(doc as History);
  return replay.errors
    .filter((e) => e.code !== 'history.baseMissing')
    .map((e) => ({ code: e.code, severity: 'error' as const, pointer: e.index >= 0 ? `/entries/${e.index}` : '', message: e.message }));
}

export async function upgradeCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, UPGRADE_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  if (file === '-') throw new UsageError('upgrade reads a file, not standard input; give a file path');
  const inPlace = parsed.flags.has('in-place');
  const outArg = one(parsed, 'out');
  if (outArg !== undefined && inPlace) throw new UsageError('give --out or --in-place, not both');
  if (outArg === '-') throw new UsageError('--out names a file; without --out or --in-place the result is printed on standard output');
  const byArg = one(parsed, 'by');
  const by = byArg === undefined ? undefined : parseAuthor(byArg);
  const approvedByArg = one(parsed, 'approved-by');
  const approver = approvedByArg === undefined ? undefined : parseApprover(approvedByArg);
  const dryRun = parsed.flags.has('dry-run');
  const path = ctx.path(file);
  // --out that names the input file under another spelling replaces it, so it is held to the rules of --in-place.
  const outPath = outArg === undefined ? undefined : ctx.path(outArg);
  const target = inPlace || (outPath !== undefined && (outPath === path || (await sameFile(outPath, path)))) ? path : outPath;
  if (byArg !== undefined && target !== path) throw new UsageError('--by records the upgrade in the history beside the file, so it is used only with --in-place');
  const targetLabel = inPlace ? file : outArg;

  let doc: unknown;
  try {
    doc = await readJsonFile(path, file, MAX_DOCUMENT_DEPTH + 8);
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return EXIT_PROBLEM;
    }
    throw error;
  }
  const base: Outcome = { file, status: 'refused', ok: false, written: false, rewrites: [], decisions: [], notes: [], wider: [], consent: { needed: false }, diagnostics: [] };
  const found = upgradeKind(doc);
  if (found === undefined) return finish(ctx, parsed, { ...base, message: 'it has no OAD version marker (oad, oadCatalog, oadDesign or oadHistory), so it is not an OAD document' });
  const version = (doc as Record<string, unknown>)[found.marker];
  const named = typeof version === 'string' ? `OAD ${inline(version, 40)}` : `a ${found.marker} that is not a version string`;
  if (version === '0.2') return finish(ctx, parsed, { ...base, kind: found.kind, status: 'current', ok: true, message: `it is already OAD 0.2, so it is left alone${olderCopiesWords(doc)}` });
  if (version !== '0.1') return finish(ctx, parsed, { ...base, kind: found.kind, message: `it is written for ${named}; upgrade rewrites OAD 0.1 documents as 0.2` });
  if (found.kind === 'signature') {
    return finish(ctx, parsed, { ...base, kind: found.kind, message: 'a signature covers the exact content it signed, so it cannot be upgraded; upgrade the document it signs, then sign that again (its signature is named after it with .sig.json)' });
  }

  let parts: TakenApart | undefined;
  if (found.kind === 'definition') {
    try {
      parts = takeApart(doc, shown(file));
    } catch (error) {
      if (error instanceof InputError) {
        ctx.err(`oad: ${inline(error.message)}\n`);
        return EXIT_PROBLEM;
      }
      throw error;
    }
  }
  const registry = found.kind === 'history' ? undefined : (await registries(ctx, parsed).located(path, doc)).registry;
  const result = upgradeDocument(parts?.definition ?? doc, registry);
  // A history is written without picture data in any entry; the digests it records do not cover that data.
  if (found.kind === 'history') result.document = historyWithoutData(result.document as History).history;
  // The document written: a definition with the pictures it carried put back.
  const written = parts === undefined ? result.document : (await putTogether(result.document, parts.bytes, parts.included)).definition;
  const diagnostics = registry === undefined ? await historyDiagnostics(result.document) : checkDocument(written, path, registry).diagnostics;
  const decisions = [...result.decisions, ...decisionsFromDiagnostics(diagnostics)];
  const notes = [...result.notes];
  const passes = counts(diagnostics).errors === 0;
  const consent: Outcome['consent'] = { needed: result.wider.length > 0 };
  if (consent.needed && approver !== undefined) consent.approvedBy = approver;
  const outcome: Outcome = { ...base, kind: result.kind, status: 'upgraded', ok: passes && decisions.length === 0, rewrites: result.rewrites, decisions, notes, wider: result.wider, consent, diagnostics };
  if (targetLabel !== undefined) outcome.out = targetLabel;

  // A result that lets the app do more than its 0.1 document did is neither written nor printed (printed output can be redirected into the file) without a person's yes.
  if (consent.needed && approver === undefined) {
    return finish(ctx, parsed, { ...outcome, message: 'moving to the 0.2 core catalog lets the app do more than its 0.1 document did, and that needs a person\'s yes: if a person approves, run the command again with --approved-by person:<id>' });
  }

  if (target === undefined) {
    if (!dryRun) {
      outcome.document = result.document;
      const leftOut = namesWithData(written);
      if (leftOut.length > 0) outcome.picturesLeftOut = leftOut;
    }
    return finish(ctx, parsed, outcome);
  }
  const replacing = target === path;
  if (replacing && !outcome.ok) {
    return finish(ctx, parsed, { ...outcome, message: `${decisions.length > 0 ? plural(decisions.length, 'decision') + ' remain' : 'the result fails its checks'}, and the 0.1 file is kept until ${decisions.length > 0 ? 'they are made' : 'it passes'}; write the result elsewhere with --out, or print it` });
  }

  // A history beside a file replaced in place records the upgrade, so it still reproduces the file.
  let historyText: string | undefined;
  const sidecar = historyPath(target);
  if (replacing && result.kind === 'definition' && (await exists(sidecar))) {
    if (by === undefined) throw new UsageError(`a history is beside the file (${ctx.display(sidecar)}); give --by person:<id> or --by agent:<id> to record the upgrade in it`);
    let history = (await readJsonFile(sidecar, ctx.display(sidecar), MAX_DOCUMENT_DEPTH + 8)) as History;
    if (history !== null && typeof history === 'object' && (history as { oadHistory?: unknown }).oadHistory === '0.1') history = upgradeDocument(history).document as History;
    const { history: clean, cleaned, cleanedOf } = historyWithoutData(history);
    const before = parts?.definition ?? doc;
    const verified = await verifyHistory(clean, before, ctx.display(sidecar));
    if ('problem' in verified) return finish(ctx, parsed, { ...outcome, message: `${verified.problem}; it cannot record the upgrade` });
    history = await appendHistory(verified.history, before, result.document, { by, intent: UPGRADE_INTENT, ...(consent.approvedBy !== undefined ? { approvedBy: consent.approvedBy } : {}) });
    historyText = serializeHistory(history);
    outcome.history = { path: ctx.display(sidecar), entries: history.entries.length, ...(cleaned > 0 ? { cleaned, cleanedOf } : {}) };
  } else if (by !== undefined) {
    throw new UsageError('--by is used only when a history is beside the definition upgraded in place');
  }
  if (replacing && (await exists(join(dirname(target), signatureSidecarName(basename(target)))))) {
    notes.push({ code: 'signature', pointer: '', message: 'a signature is beside the file, and it no longer matches the upgraded content: sign the file again' });
  }
  if (dryRun) return finish(ctx, parsed, outcome);
  await writeAtomic(target, parts === undefined ? `${JSON.stringify(result.document, null, 2)}\n` : definitionFileText(written), targetLabel);
  if (historyText !== undefined) await writeAtomic(sidecar, historyText, sidecar, target);
  return finish(ctx, parsed, { ...outcome, written: true });
}

function listLines(paint: Paint, outcome: Outcome): string[] {
  const lines: string[] = [];
  if (outcome.rewrites.length > 0) {
    lines.push('', paint('bold', 'Rewritten:'));
    for (const r of outcome.rewrites) lines.push(`  - ${showPointer(r.pointer)}: ${inline(r.message, 2000)}`);
  }
  if (outcome.decisions.length > 0) {
    lines.push('', paint('bold', 'Needs a decision:'));
    for (const d of outcome.decisions) {
      lines.push(`  - ${showPointer(d.pointer)}: ${inline(d.message, 2000)}`);
      for (const c of d.choices) lines.push(`      * ${inline(c, 2000)}`);
    }
  }
  if (outcome.wider.length > 0) {
    lines.push('', paint('bold', 'Wider than before:'));
    for (const w of outcome.wider) lines.push(`  - ${showPointer(w.pointer)}: ${inline(w.message, 2000)}`);
  }
  if (outcome.notes.length > 0) {
    lines.push('', paint('bold', 'Good to know:'));
    for (const n of outcome.notes) lines.push(`  - ${showPointer(n.pointer)}: ${inline(n.message, 2000)}`);
  }
  return lines;
}

function finish(ctx: Context, parsed: Parsed, outcome: Outcome): number {
  const notWritten = outcome.status === 'upgraded' && !outcome.written && outcome.message !== undefined;
  const refusedWider = outcome.consent.needed && outcome.consent.approvedBy === undefined;
  const status = refusedWider ? EXIT_CONSENT : outcome.status === 'refused' || !outcome.ok || notWritten ? EXIT_PROBLEM : EXIT_OK;
  if (parsed.flags.has('json')) {
    ctx.out(json(outcome));
    return status;
  }
  if (outcome.status !== 'upgraded') {
    const line = `${shown(outcome.file)}: ${inline(outcome.message ?? '')}\n`;
    if (outcome.status === 'current') ctx.err(line);
    else ctx.err(`oad: ${line}`);
    return status;
  }
  // The summary goes to standard output, unless the document itself does.
  const printed = outcome.document !== undefined;
  const write = printed ? ctx.err : ctx.out;
  const paint = printed ? ctx.paintErr : ctx.paintOut;
  const lines = [`Upgraded ${shown(outcome.file)} (${outcome.kind}) from OAD 0.1 to 0.2.`, ...listLines(paint, outcome)];
  if (outcome.diagnostics.length > 0) lines.push('', ...outcome.diagnostics.map((d) => formatDiagnostic(d, paint)));
  const { errors, warnings } = counts(outcome.diagnostics);
  const verdict = errors === 0 ? paint('green', 'passes') : paint('red', 'fails');
  const open = outcome.decisions.length > 0 ? `; ${plural(outcome.decisions.length, 'decision')} open` : '';
  lines.push('', `${shown(outcome.file)}: the upgraded ${outcome.kind} ${verdict} its 0.2 checks (${plural(errors, 'error')}, ${plural(warnings, 'warning')})${open}`);
  if (outcome.consent.approvedBy !== undefined) lines.push(`Approved by person:${inline(outcome.consent.approvedBy.id)}: the upgraded app may do more, as listed under "Wider than before".`);
  if (outcome.written) {
    lines.push(`${paint('green', 'Wrote')} ${shown(outcome.out ?? outcome.file)}.`);
    if (outcome.history !== undefined) lines.push(`Recorded the upgrade in the history ${inline(outcome.history.path)} (${outcome.history.entries} entries).`);
    if (outcome.history?.cleaned !== undefined) lines.push(cleanedLine(outcome.history.cleaned, outcome.history.cleanedOf));
  } else if (outcome.message !== undefined) {
    lines.push(`Nothing was written: ${inline(outcome.message)}.`);
  } else if (!printed) {
    lines.push('Dry run: nothing was written.');
  }
  if (outcome.picturesLeftOut !== undefined) lines.push(leftOutNote(outcome.picturesLeftOut));
  write(`${lines.join('\n')}\n`);
  if (printed) ctx.out(json(outcome.document));
  return status;
}
