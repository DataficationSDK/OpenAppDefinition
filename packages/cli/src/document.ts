/** Loading documents, checking them, and printing diagnostics. */
import { check, checkCatalog, checkDesign, documentKind } from '@openappdefinition/core';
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

/** A definition that fails its checks, reported on standard error. */
export function reportFailure(label: string, diagnostics: readonly Diagnostic[], paint: Paint, write: (text: string) => void, what = 'fails its checks'): void {
  const { errors, warnings } = counts(diagnostics);
  const lines = diagnostics.map((d) => formatDiagnostic(d, paint));
  write(`${lines.join('\n')}${lines.length > 0 ? '\n' : ''}${inline(label)}: ${what} (${plural(errors, 'error')}, ${plural(warnings, 'warning')})\n`);
}
