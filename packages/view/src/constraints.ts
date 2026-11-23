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
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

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

/**
 * Whether `value` is `base` plus a whole number of steps. A step of 0, or
 * none, allows every value. The comparison allows for the rounding of
 * binary fractions, so 0.3 is three steps of 0.1 and so is 0.1 + 0.2, while
 * 0.25 is not.
 */
export function onStep(value: number, base: number, step: number | undefined): boolean {
  if (step === undefined || !Number.isFinite(step) || step <= 0) return true;
  const steps = Math.round((value - base) / step);
  const nearest = base + steps * step;
  const tolerance = step * 1e-9 + 8 * Number.EPSILON * Math.max(Math.abs(value), Math.abs(base), Math.abs(nearest));
  return Math.abs(value - nearest) <= tolerance;
}

/** A plain-language list of the first allowed values, for a refusal or a problem. */
export function stepWords(base: number, step: number): string {
  const digits = Math.min(10, Math.max(decimals(base), decimals(step)));
  const at = (n: number): string => String(Number((base + n * step).toFixed(digits)));
  return `${at(0)}, ${at(1)}, ${at(2)} and so on`;
}

function decimals(n: number): number {
  const m = /(?:\.(\d+))?(?:e-(\d+))?$/.exec(String(n));
  return (m?.[1]?.length ?? 0) + Number(m?.[2] ?? 0);
}

function stepProblem(props: Props, v: number, base: number, out: ViewProblem[]): void {
  const step = finite(props['step']);
  if (step !== undefined && !onStep(v, base, step)) out.push(problem('step', `Use a value in steps of ${step}: ${stepWords(base, step)}.`));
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
    stepProblem(props, v, min ?? 0, out);
  }
  authorError(props, out);
  return out;
}

/**
 * Whether a date input value has the form its mode sets: `YYYY-MM-DD` for
 * `date`, the canonical UTC datetime `YYYY-MM-DDTHH:MM:SSZ` for `datetime`,
 * and `HH:MM` on a 24-hour clock for `time`.
 */
export function dateForm(mode: Json | undefined, v: string): boolean {
  if (mode === 'datetime') return DATETIME.test(v) && isDateTime(v);
  if (mode === 'time') return TIME.test(v);
  return DATE.test(v) && isDate(v);
}

/** Values of one form compare as text: each form is fixed-width with its largest unit first. */
function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function dateProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = props['value'];
  const mode = props['mode'];
  if (typeof v !== 'string' || v === '') {
    if (isTrue(props['required'])) out.push(problem('required', mode === 'time' ? 'Choose a time.' : 'Choose a date.'));
  } else if (!dateForm(mode, v)) {
    out.push(problem('format', mode === 'time' ? 'Enter a time such as 09:30.' : mode === 'datetime' ? 'Enter a date and time.' : 'Enter a date such as 2026-03-01.'));
  } else {
    const min = props['min'];
    const max = props['max'];
    if (typeof min === 'string' && dateForm(mode, min) && compareDates(v, min) < 0) out.push(problem('min', `Choose ${min} or later.`));
    if (typeof max === 'string' && dateForm(mode, max) && compareDates(v, max) > 0) out.push(problem('max', `Choose ${max} or earlier.`));
  }
  authorError(props, out);
  return out;
}

/** A choice option's value: a string, a number or a boolean. */
export type OptionValue = string | number | boolean;

/** The values of the options, each with its own type. Two values are the same option only when `==` holds, so `1` and `"1"` differ. */
export function optionValues(props: Props): OptionValue[] {
  const options = props['options'];
  if (!Array.isArray(options)) return [];
  return options.map((o) => (isObject(o) ? o['value'] : undefined)).filter((v): v is OptionValue => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)));
}

function isOption(props: Props, v: Json | undefined): boolean {
  return (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && optionValues(props).includes(v);
}

export function choiceProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = props['value'];
  if (v === null || v === undefined) {
    if (isTrue(props['required'])) out.push(problem('required', 'Pick an option.'));
  } else if (!isOption(props, v)) {
    out.push(problem('options', 'Pick one of the options.'));
  }
  authorError(props, out);
  return out;
}

export function multiChoiceProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = Array.isArray(props['value']) ? props['value'] : [];
  if (v.length === 0 && isTrue(props['required'])) out.push(problem('required', 'Pick at least one option.'));
  if (v.some((x) => !isOption(props, x))) out.push(problem('options', 'Pick only from the options.'));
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
  if (v !== undefined) stepProblem(props, v, min ?? 0, out);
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

/** Media types of common file name extensions, for a file whose media type says nothing of its kind. */
const EXTENSION_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', svg: 'image/svg+xml', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', flac: 'audio/flac', opus: 'audio/opus',
  pdf: 'application/pdf', rtf: 'application/rtf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', odp: 'application/vnd.oasis.opendocument.presentation',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ods: 'application/vnd.oasis.opendocument.spreadsheet',
};

/** Media types that name no kind of file, so the file's name decides. */
const GENERIC_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/unknown']);

/**
 * The media type that decides the kind of a host-issued file reference: its
 * `mediaType`, or, when that says nothing of the kind, the one its name's
 * extension stands for. `undefined` when neither tells.
 */
export function fileMediaType(file: Json | undefined): string | undefined {
  if (!isObject(file)) return undefined;
  const given = typeof file['mediaType'] === 'string' ? file['mediaType'].toLowerCase().split(';')[0]!.trim() : '';
  if (!GENERIC_TYPES.has(given)) return given;
  const name = typeof file['name'] === 'string' ? file['name'] : '';
  const dot = name.lastIndexOf('.');
  return dot < 0 ? undefined : EXTENSION_TYPES[name.slice(dot + 1).toLowerCase()];
}

/** Whether a file reference is of a kind `accept` allows. A file whose kind cannot be told is accepted only where any kind is. */
export function acceptsFile(accept: Json | undefined, file: Json | undefined): boolean {
  const t = fileMediaType(file);
  if (t !== undefined) return acceptsMediaType(accept, t);
  const kinds = Array.isArray(accept) && accept.length > 0 ? accept : ['any'];
  return kinds.includes('any');
}

export function fileProblems(props: Props): ViewProblem[] {
  const out: ViewProblem[] = [];
  const v = Array.isArray(props['value']) ? props['value'] : [];
  if (v.length === 0 && isTrue(props['required'])) out.push(problem('required', 'Choose a file.'));
  if (v.length > 1 && !isTrue(props['multiple'])) out.push(problem('multiple', 'Choose only one file.'));
  if (v.some((f) => !isObject(f) || typeof f['mediaType'] !== 'string' || !acceptsFile(props['accept'], f))) {
    out.push(problem('accept', 'Choose a file of an accepted kind.'));
  }
  authorError(props, out);
  return out;
}
