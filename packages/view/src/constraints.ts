/**
 * The constraints of the core input controls, as each contract describes
 * them, turned into plain-language problems a painter can show and a form
 * uses to decide whether it is valid.
 */
import { isDate, isDateTime } from '@openappdefinition/core';
import { isObject } from './json.ts';
import type { Json, ViewProblem } from './types.ts';

type Props = Readonly<Record<string, Json>>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_TEXT = /^https?:\/\/[^\s/?#]+[^\s]*$/i;
const PHONE = /^\+?[0-9 ().-]{3,32}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

function problem(code: string, message: string): ViewProblem {
  return { code, message };
}

function length(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function authorError(props: Props, out: ViewProblem[]): void {
  const e = props['error'];
  if (typeof e === 'string' && e.trim() !== '') out.push(problem('error', e));
}

function isTrue(v: Json | undefined): boolean {
  return v === true;
}

function finite(v: Json | undefined): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function textProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = props['value'];
  const text = typeof v === 'string' ? v : '';
  if (text.trim() === '') {
    if (isTrue(props['required'])) out.push(problem('required', 'Enter a value.'));
  } else {
    const max = finite(props['maxLength']);
    if (max !== undefined && length(text) > max) out.push(problem('maxLength', `Use at most ${max} characters.`));
    const kind = props['kind'];
    if (kind === 'email' && !EMAIL.test(text.trim())) out.push(problem('kind', 'Enter an email address.'));
    if (kind === 'url' && !URL_TEXT.test(text.trim())) out.push(problem('kind', 'Enter a web address that starts with http:// or https://.'));
    if (kind === 'phone' && (!PHONE.test(text.trim()) || (text.match(/[0-9]/g) ?? []).length < 3)) out.push(problem('kind', 'Enter a phone number.'));
  }
  authorError(props, out);
  return out;
}

export function numberProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = finite(props['value']);
  if (v === undefined) {
    if (isTrue(props['required'])) out.push(problem('required', 'Enter a number.'));
  } else {
    const min = finite(props['min']);
    const max = finite(props['max']);
    if (min !== undefined && v < min) out.push(problem('min', `Enter ${min} or more.`));
    if (max !== undefined && v > max) out.push(problem('max', `Enter ${max} or less.`));
  }
  authorError(props, out);
  return out;
}

function dateOk(mode: Json | undefined, v: string): boolean {
  if (mode === 'datetime') return isDateTime(v);
  if (mode === 'time') return TIME.test(v);
  return isDate(v);
}

function compareDates(mode: Json | undefined, a: string, b: string): number {
  if (mode === 'datetime') return Date.parse(a) - Date.parse(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

export function dateProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = props['value'];
  const mode = props['mode'];
  if (typeof v !== 'string' || v === '') {
    if (isTrue(props['required'])) out.push(problem('required', mode === 'time' ? 'Choose a time.' : 'Choose a date.'));
  } else if (!dateOk(mode, v)) {
    out.push(problem('format', mode === 'time' ? 'Enter a time such as 09:30.' : mode === 'datetime' ? 'Enter a date and time.' : 'Enter a date such as 2026-03-01.'));
  } else {
    const min = props['min'];
    const max = props['max'];
    if (typeof min === 'string' && dateOk(mode, min) && compareDates(mode, v, min) < 0) out.push(problem('min', `Choose ${min} or later.`));
    if (typeof max === 'string' && dateOk(mode, max) && compareDates(mode, v, max) > 0) out.push(problem('max', `Choose ${max} or earlier.`));
  }
  authorError(props, out);
  return out;
}

export function optionValues(props: Props): string[] {
  const options = props['options'];
  if (!Array.isArray(options)) return [];
  return options.map((o) => (isObject(o) ? o['value'] : undefined)).filter((v): v is string => typeof v === 'string');
}

export function choiceProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = props['value'];
  if (v === null || v === undefined) {
    if (isTrue(props['required'])) out.push(problem('required', 'Pick an option.'));
  } else if (typeof v !== 'string' || !optionValues(props).includes(v)) {
    out.push(problem('options', 'Pick one of the options.'));
  }
  authorError(props, out);
  return out;
}

export function multiChoiceProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = Array.isArray(props['value']) ? props['value'] : [];
  if (v.length === 0 && isTrue(props['required'])) out.push(problem('required', 'Pick at least one option.'));
  const allowed = optionValues(props);
  if (v.some((x) => typeof x !== 'string' || !allowed.includes(x))) out.push(problem('options', 'Pick only from the options.'));
  authorError(props, out);
  return out;
}

export function sliderProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = finite(props['value']);
  const min = finite(props['min']);
  const max = finite(props['max']);
  if (v !== undefined && min !== undefined && v < min) out.push(problem('min', `Set ${min} or more.`));
  if (v !== undefined && max !== undefined && v > max) out.push(problem('max', `Set ${max} or less.`));
  return out;
}

const KIND_TYPES: Record<string, (mediaType: string) => boolean> = {
  image: (t) => t.startsWith('image/'),
  video: (t) => t.startsWith('video/'),
  audio: (t) => t.startsWith('audio/'),
  text: (t) => t.startsWith('text/'),
  document: (t) =>
    t === 'application/pdf' ||
    t === 'application/rtf' ||
    t === 'application/msword' ||
    t.startsWith('application/vnd.openxmlformats-officedocument.wordprocessingml') ||
    t.startsWith('application/vnd.openxmlformats-officedocument.presentationml') ||
    t === 'application/vnd.ms-powerpoint' ||
    t === 'application/vnd.oasis.opendocument.text' ||
    t === 'application/vnd.oasis.opendocument.presentation' ||
    t === 'text/plain' ||
    t === 'text/markdown',
  spreadsheet: (t) =>
    t === 'text/csv' ||
    t === 'application/vnd.ms-excel' ||
    t.startsWith('application/vnd.openxmlformats-officedocument.spreadsheetml') ||
    t === 'application/vnd.oasis.opendocument.spreadsheet',
  any: () => true,
};

/** Whether a media type is one of the file kinds a file input accepts. */
export function acceptsMediaType(accept: Json | undefined, mediaType: string): boolean {
  const kinds = Array.isArray(accept) && accept.length > 0 ? accept : ['any'];
  const t = mediaType.toLowerCase().split(';')[0]!.trim();
  return kinds.some((k) => typeof k === 'string' && KIND_TYPES[k] !== undefined && KIND_TYPES[k]!(t));
}

export function fileProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = Array.isArray(props['value']) ? props['value'] : [];
  if (v.length === 0 && isTrue(props['required'])) out.push(problem('required', 'Choose a file.'));
  if (v.length > 1 && !isTrue(props['multiple'])) out.push(problem('multiple', 'Choose only one file.'));
  if (v.some((f) => !isObject(f) || typeof f['mediaType'] !== 'string' || !acceptsMediaType(props['accept'], f['mediaType']))) {
    out.push(problem('accept', 'Choose a file of an accepted kind.'));
  }
  authorError(props, out);
  return out;
}
