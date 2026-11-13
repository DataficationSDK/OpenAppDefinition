/** Loading documents, checking them, and printing diagnostics. */
import { check, checkCatalog, checkDesign, documentKind, parsePointer } from '@openappdefinition/core';
import type { Diagnostic, Linked, Registry, RegistryDocumentKind } from '@openappdefinition/core';
import { InputError } from './files.ts';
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

export interface Checked {
  kind: RegistryDocumentKind;
  ok: boolean;
  diagnostics: Diagnostic[];
  linked?: Linked;
}

/** Runs the check that fits the document's kind. Diagnostics come back sorted. */
export function checkDocument(doc: unknown, file: string, registry: Registry): Checked {
  const kind = kindOf(doc, file);
  if (kind === 'catalog') return { kind, ...checkCatalog(doc) };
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

/**
 * One line to print after the diagnostics when the check could not find a
 * catalog, design system or included definition, naming what was missing
 * and how to add a folder to search. Undefined when nothing was missing.
 */
export function missingHint(doc: unknown, diagnostics: readonly Diagnostic[]): string | undefined {
  const missing: string[] = [];
  for (const d of diagnostics) {
    const kind = MISSING[d.code];
    if (kind === undefined) continue;
    const ref = at(doc, d.pointer);
    const id = ref !== null && typeof ref === 'object' && Object.hasOwn(ref, 'id') ? (ref as { id: unknown }).id : undefined;
    const item = typeof id === 'string' ? `the ${kind} ${inline(id, 200)}` : `a ${kind}`;
    if (!missing.includes(item)) missing.push(item);
  }
  if (missing.length === 0) return undefined;
  const list = missing.length === 1 ? missing[0]! : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]!}`;
  return `hint: none of the folders searched holds ${list}; --registry <dir> adds a folder to search`;
}

/** A definition that fails its checks, reported on standard error, with a hint when something it uses was not found. */
export function reportFailure(label: string, doc: unknown, diagnostics: readonly Diagnostic[], paint: Paint, write: (text: string) => void, what = 'fails its checks'): void {
  const { errors, warnings } = counts(diagnostics);
  const lines = diagnostics.map((d) => formatDiagnostic(d, paint));
  const hint = missingHint(doc, diagnostics);
  if (hint !== undefined) lines.push(hint);
  write(`${lines.join('\n')}${lines.length > 0 ? '\n' : ''}${inline(label)}: ${what} (${plural(errors, 'error')}, ${plural(warnings, 'warning')})\n`);
}
