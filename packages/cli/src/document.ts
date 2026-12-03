/** Loading documents, checking them, and printing diagnostics. */
import { MAX_DOCUMENT_DEPTH, check, checkCatalog, checkDesign, documentKind, parsePointer, replayHistory, satisfies } from '@openappdefinition/core';
import type { Diagnostic, History, Linked, Registry, RegistryDocumentKind } from '@openappdefinition/core';
import { validateDocument } from '@openappdefinition/schema';
import { InputError } from './files.ts';
import type { FollowedHint } from './registry.ts';
import { inline } from './text.ts';
import type { Paint } from './text.ts';

/** The kind of a document from its marker key, then from its file name, then as a definition. */
export function kindOf(doc: unknown, file: string): RegistryDocumentKind {
  const kind = documentKind(doc);
  if (kind !== undefined) return kind;
  if (file.endsWith('.oadcatalog.json')) return 'catalog';
  if (file.endsWith('.oaddesign.json')) return 'design';
  return 'definition';
}

/** The versions of OAD this tool reads. Before 1.0 every minor version is its own format, so a document of any other version is refused. */
export const SUPPORTED_VERSIONS: readonly string[] = ['0.2'];

const VERSION_MARKERS = ['oad', 'oadCatalog', 'oadDesign'] as const;

/** The supported versions in words, such as "OAD 0.2". */
export function supportedVersions(): string {
  return `OAD ${SUPPORTED_VERSIONS.join(', ')}`;
}

/**
 * Why a document is refused for the version it declares, or undefined when
 * it declares a version this tool reads, or none (which its checks report).
 */
export function unsupportedVersion(doc: unknown): string | undefined {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return undefined;
  const marker = VERSION_MARKERS.find((m) => Object.hasOwn(doc, m));
  if (marker === undefined) return undefined;
  const value = (doc as Record<string, unknown>)[marker];
  if (typeof value === 'string' && SUPPORTED_VERSIONS.includes(value)) return undefined;
  const declared = typeof value === 'string' ? `it is written for OAD ${inline(value, 40)}` : `its ${marker} is not a version string`;
  return `${declared}, and this tool reads ${supportedVersions()} only`;
}

/** The sidecar documents kept beside another one: a history beside a definition, a detached signature beside any document. */
export type SidecarKind = 'history' | 'signature';

const SIDECAR_MARKERS: Readonly<Record<SidecarKind, string>> = { history: 'oadHistory', signature: 'oadSignature' };

/** The kind of a sidecar from its version marker, or undefined when the document is not one. */
export function sidecarKind(doc: unknown): SidecarKind | undefined {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc) || documentKind(doc) !== undefined) return undefined;
  if (Object.hasOwn(doc, 'oadHistory')) return 'history';
  if (Object.hasOwn(doc, 'oadSignature')) return 'signature';
  return undefined;
}

/** True when a JSON value nests deeper than `max` levels, measured without recursion. */
function deeperThan(value: unknown, max: number): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (v === null || typeof v !== 'object') continue;
    if (depth >= max) return true;
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, depth + 1]);
  }
  return false;
}

/**
 * Checks a history or a signature against its own schema; a history must
 * also replay, apart from one that starts from a base it does not hold,
 * which cannot be replayed from the file alone. Diagnostics come back sorted.
 */
export async function checkSidecar(doc: unknown, kind: SidecarKind): Promise<Diagnostic[]> {
  const marker = SIDECAR_MARKERS[kind];
  // A history holds whole definitions inside its patches, so it may nest a few levels deeper than one.
  if (deeperThan(doc, MAX_DOCUMENT_DEPTH + 8)) return [{ code: 'document.invalid', severity: 'error', pointer: '', message: `the ${kind} nests deeper than ${MAX_DOCUMENT_DEPTH + 8} levels` }];
  const version = (doc as Record<string, unknown>)[marker];
  if (version !== SUPPORTED_VERSIONS[0]) {
    const named = typeof version === 'string' ? `OAD ${inline(version, 40)}` : `a ${marker} that is not a version string`;
    const next = version === '0.1'
      ? kind === 'history' ? '; run `oad upgrade <file>` to rewrite it as 0.2' : '; a signature covers the exact content it signed, so upgrade the document it signs and sign that again'
      : '';
    return [{ code: 'document.version', severity: 'error', pointer: `/${marker}`, message: `the ${kind} is written for ${named}, and this tool reads ${supportedVersions()} only${next}` }];
  }
  const out: Diagnostic[] = validateDocument(kind, doc).issues.map((i) => ({ code: 'schema.invalid', severity: 'error', pointer: i.pointer, message: i.message }));
  if (kind === 'history' && out.length === 0) {
    const replay = await replayHistory(doc as History);
    for (const e of replay.errors) {
      if (e.code !== 'history.baseMissing') out.push({ code: e.code, severity: 'error', pointer: e.index >= 0 ? `/entries/${e.index}` : '', message: e.message });
    }
  }
  return out.sort((a, b) => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : 0));
}

export interface Checked {
  kind: RegistryDocumentKind;
  ok: boolean;
  diagnostics: Diagnostic[];
  linked?: Linked;
}

/** Runs the check that fits the document's kind. Diagnostics come back sorted. */
export function checkDocument(doc: unknown, file: string, registry: Registry): Checked {
  const kind = kindOf(doc, file);
  if (kind === 'catalog') return { kind, ...checkCatalog(doc, registry) };
  if (kind === 'design') return { kind, ...checkDesign(doc, registry) };
  const result = check(doc, registry);
  const out: Checked = { kind, ok: result.ok, diagnostics: result.diagnostics };
  if (result.linked !== undefined) out.linked = result.linked;
  return out;
}

/** The diagnostic an input error stands for, so a file that cannot be parsed is reported like any other problem. */
export function inputDiagnostic(error: InputError): Diagnostic {
  return { code: error.code, severity: 'error', pointer: '', message: error.message };
}

/** A pointer as shown to people: the whole document is `(root)`. */
export function showPointer(pointer: string): string {
  return pointer === '' ? '(root)' : inline(pointer, 500);
}

/** One diagnostic on one line, with every part taken from the document made safe to print. */
export function formatDiagnostic(d: Diagnostic, paint: Paint): string {
  const severity = d.severity === 'error' ? paint('red', 'error') : paint('yellow', 'warning');
  return `  ${severity} ${inline(d.code, 200)} at ${showPointer(d.pointer)}: ${inline(d.message, 2000)}`;
}

export function counts(list: readonly Diagnostic[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const d of list) {
    if (d.severity === 'error') errors++;
    else warnings++;
  }
  return { errors, warnings };
}

export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const MISSING: Readonly<Record<string, string>> = {
  'uses.catalogNotFound': 'catalog',
  'uses.definitionNotFound': 'definition',
  'uses.designNotFound': 'design system',
};

/** The value at a JSON Pointer in a parsed document, reading own members only. */
function at(doc: unknown, pointer: string): unknown {
  const tokens = parsePointer(pointer);
  if (tokens === undefined) return undefined;
  let cur: unknown = doc;
  for (const token of tokens) {
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, token)) return undefined;
    cur = (cur as Record<string, unknown>)[token];
  }
  return cur;
}

const KIND_WORDS: Readonly<Record<string, string>> = { catalog: 'the catalog ', design: 'the design system ', definition: '' };

/**
 * Why the file a relative `source` hint names did not answer the reference
 * that holds the hint, in a few words, or undefined when it holds a
 * definition the reference accepts.
 */
export function hintWords(hint: FollowedHint): string | undefined {
  const names = `its source hint ${inline(hint.source, 200)} names a file that`;
  const o = hint.outcome;
  if (!o.read) {
    if (o.why === 'absent') return `${names} is not there`;
    if (o.why === 'notJson') return `${names} is not JSON`;
    if (o.why === 'unreadable') return `${names} cannot be read`;
    return `${names} is not a definition with an id and a version`;
  }
  const fits = o.kind === 'definition' && o.id === hint.id && hint.range !== undefined && satisfies(o.version, hint.range);
  return fits ? undefined : `${names} holds ${KIND_WORDS[o.kind] ?? ''}${inline(o.id, 200)} ${inline(o.version, 80)}`;
}

/**
 * One line to print after the diagnostics when the check could not find a
 * catalog, design system or included definition, naming what was missing
 * and how to add a folder to search. When a missing definition has a
 * relative `source` hint whose file is not there or is not that definition
 * (`hints`, as the registry followed them), it says so, since that is then
 * the likeliest cause. Undefined when nothing was missing.
 */
export function missingHint(doc: unknown, diagnostics: readonly Diagnostic[], hints: readonly FollowedHint[] = []): string | undefined {
  const missing: string[] = [];
  for (const d of diagnostics) {
    const kind = MISSING[d.code];
    if (kind === undefined) continue;
    const ref = at(doc, d.pointer);
    const id = ref !== null && typeof ref === 'object' && Object.hasOwn(ref, 'id') ? (ref as { id: unknown }).id : undefined;
    let item = typeof id === 'string' ? `the ${kind} ${inline(id, 200)}` : `a ${kind}`;
    if (kind === 'definition' && typeof id === 'string') {
      const why = hints.filter((h) => h.id === id).map(hintWords).find((w) => w !== undefined);
      if (why !== undefined) item = `${item} (${why})`;
    }
    if (!missing.includes(item)) missing.push(item);
  }
  if (missing.length === 0) return undefined;
  const list = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]!}`;
  return `hint: none of the folders searched holds ${list}; --registry <dir> adds a folder to search`;
}

/** A definition that fails its checks, reported on standard error, with a hint when something it uses was not found. */
export function reportFailure(label: string, doc: unknown, diagnostics: readonly Diagnostic[], paint: Paint, write: (text: string) => void, what = 'fails its checks', hints: readonly FollowedHint[] = []): void {
  const { errors, warnings } = counts(diagnostics);
  const lines = diagnostics.map((d) => formatDiagnostic(d, paint));
  const hint = missingHint(doc, diagnostics, hints);
  if (hint !== undefined) lines.push(hint);
  write(`${lines.join('\n')}${lines.length > 0 ? '\n' : ''}${inline(label)}: ${what} (${plural(errors, 'error')}, ${plural(warnings, 'warning')})\n`);
}
