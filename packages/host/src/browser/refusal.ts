/**
 * The words a page shows when the host refuses a file the person chose. A
 * refusal of the upload path (400, 411, 413 or 503) carries the host's own
 * sentence, which says why; it is kept as plain text, never as markup, with
 * control and invisible characters removed and its length bounded. Any
 * other answer says only that the file is not available.
 */
export const MAX_REFUSAL_TEXT = 600;

const WORDED = new Set([400, 411, 413, 503]);

/** The host's words in a refusal of the upload path, as `refusalText` keeps them, or undefined when it carries none. */
export function refusalWords(status: number, body: unknown): string | undefined {
  const text = refusalText(status, body);
  return text === NO_WORDS ? undefined : text;
}

const NO_WORDS = 'not available';

export function refusalText(status: number, body: unknown): string {
  if (!WORDED.has(status) || typeof body !== 'string') return 'not available';
  const text = body
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/[­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '') return 'not available';
  return text.length > MAX_REFUSAL_TEXT ? `${text.slice(0, MAX_REFUSAL_TEXT - 3)}...` : text;
}
