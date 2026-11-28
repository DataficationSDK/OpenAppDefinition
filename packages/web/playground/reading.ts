/**
 * What the playground reads of a document before it runs it: whether it is
 * an app definition at all, whether it is short enough to check, whether a
 * view can be opened on its own, and the findings of the check as plain
 * text a person can paste back to whoever wrote the document.
 */

/** The longest document the playground checks and runs, in characters; a longer one is said to be too long, and is still kept and editable. */
export const MAX_DOCUMENT = 2_000_000;
/** The largest file read from this computer, in bytes: a larger one is not read at all. */
export const MAX_FILE = 2_000_000;

/** What a JSON document is, by the member every kind of OAD document starts with. */
export type DocumentKind = 'definition' | 'catalog' | 'design' | 'not-an-object' | 'other';

export function kindOf(doc: unknown): DocumentKind {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return 'not-an-object';
  if (Object.hasOwn(doc, 'oad')) return 'definition';
  if (Object.hasOwn(doc, 'oadCatalog')) return 'catalog';
  if (Object.hasOwn(doc, 'oadDesign')) return 'design';
  return 'other';
}

const RUNS = 'The playground runs app definitions: one JSON object with "oad", "id", "version" and "meta", and the surfaces of the app.';

/** The sentence said for a JSON document that is not an app definition, or undefined for one that is. */
export function notADefinition(doc: unknown): string | undefined {
  switch (kindOf(doc)) {
    case 'definition':
      return undefined;
    case 'catalog':
      return `This is a catalog ("oadCatalog"), not an app definition. ${RUNS} A definition uses a catalog through "uses".`;
    case 'design':
      return `This is a design system ("oadDesign"), not an app definition. ${RUNS} A definition uses a design system through "uses".`;
    case 'not-an-object':
      return `This is JSON, but ${Array.isArray(doc) ? 'a list' : 'a single value'}, not an app definition. ${RUNS}`;
    case 'other':
      return `This is JSON, but not an app definition: it has no "oad" member. ${RUNS}`;
  }
}

/** Whether a definition's visual surface has a view of this name, and whether it opens with no input. */
export function viewOf(definition: unknown, view: string): 'opens' | 'missing' | 'needs-input' {
  const views = (definition as { surfaces?: { visual?: { views?: Record<string, { input?: unknown }> } } } | null)?.surfaces?.visual?.views;
  if (views === undefined || views === null || typeof views !== 'object' || !Object.hasOwn(views, view)) return 'missing';
  const input = views[view]?.input;
  return input === undefined || input === null || (typeof input === 'object' && Object.keys(input).length === 0) ? 'opens' : 'needs-input';
}

/** Whether a definition has a visual surface to draw. */
export function hasVisual(definition: unknown): boolean {
  const visual = (definition as { surfaces?: { visual?: unknown } } | null)?.surfaces?.visual;
  return visual !== undefined && visual !== null;
}

/** One finding as the playground lists it. */
export interface FindingLine {
  /** The line, from 1. */
  line: number;
  /** The column, from 1, where it is known. */
  column?: number;
  severity: 'error' | 'warning' | string;
  code: string;
  message: string;
}

function counted(items: readonly FindingLine[]): string {
  const errors = items.filter((x) => x.severity === 'error').length;
  const warnings = items.length - errors;
  const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;
  return [errors > 0 ? n(errors, 'error', 'errors') : '', warnings > 0 ? n(warnings, 'warning', 'warnings') : ''].filter((x) => x !== '').join(' and ');
}

/**
 * The findings as text, one to a line with its place, its kind and its
 * code, as a person pastes them to the assistant or the colleague who wrote
 * the document.
 */
export function findingsText(items: readonly FindingLine[]): string {
  if (items.length === 0) return 'The OAD playground’s check found nothing to report in this app definition.\n';
  const lines = items.map((x) => `- Line ${x.line}${x.column === undefined ? '' : `, column ${x.column}`}, ${x.severity === 'error' ? 'error' : 'warning'} ${x.code}: ${x.message}`);
  return `The OAD playground’s check found ${counted(items)} in this app definition:\n\n${lines.join('\n')}\n`;
}
