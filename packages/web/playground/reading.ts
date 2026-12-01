/**
 * What the playground reads of a document before it runs it: whether it is
 * an app definition at all, whether it is short enough to check, whether a
 * view can be opened on its own, and the findings of the check as plain
 * text a person can paste back to whoever wrote the document.
 */

import { FLOOR_ASSETS_DATA_CHARS, FLOOR_ASSET_COUNT, FLOOR_DEFINITION_BYTES } from '@openappdefinition/core';

/**
 * The largest definition the playground checks and runs, measured as every
 * host measures it (core section 18.1): its JSON without insignificant white
 * space and without the `data` of its pictures, in UTF-8 bytes. It is the
 * size every host accepts; a larger one is said to be too large, and is
 * still kept and editable.
 */
export const MAX_DEFINITION = FLOOR_DEFINITION_BYTES;
/**
 * How much longer a definition grows when it is written with indentation:
 * the samples grow from one and a half to a little over two and a half
 * times, and the playground allows three.
 */
export const INDENTED = 3;
/** The longest text of a definition without the data of its pictures, written with indentation: three times `MAX_DEFINITION`. */
export const MAX_TEXT = MAX_DEFINITION * INDENTED;
/** The characters each picture's `data` member adds to a file beside the data itself: its name, its quotes, a comma, a line break and indentation, generously. */
const DATA_MEMBER = 32;
/**
 * The largest file read from this computer, in bytes, and the longest text
 * the editor reads before it checks it, in characters: a definition of
 * `MAX_TEXT` with the data of as many pictures as every host accepts. A
 * larger file is not read at all.
 */
export const MAX_FILE = MAX_TEXT + FLOOR_ASSETS_DATA_CHARS + FLOOR_ASSET_COUNT * DATA_MEMBER;

/** A count as the playground's sentences write it, with separators: 2,621,440. */
export function counted(n: number): string {
  return n.toLocaleString('en-US');
}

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

function findingsCounted(items: readonly FindingLine[]): string {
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
  return `The OAD playground’s check found ${findingsCounted(items)} in this app definition:\n\n${lines.join('\n')}\n`;
}
