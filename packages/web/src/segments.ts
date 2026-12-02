/**
 * Draws the inspect package's segmented text as elements. Each kind of
 * segment keeps its meaning: wording the inspect package generated is plain
 * text, an author's words are quoted and set apart, literals are quoted and
 * formulas are code. Every string becomes a text node.
 */
import type { Segment, Text } from '@openappdefinition/inspect';
import { clean, exactString } from './dom.ts';
import { textDirection } from './direction.ts';
import type { Elements } from './dom.ts';
import { quotedText } from './words.ts';

const MAX_SEGMENT = 4000;

function segment(e: Elements, seg: Segment, capitalize: boolean): Node {
  const raw = typeof seg === 'object' && seg !== null && typeof seg.text === 'string' ? seg.text : '';
  const text = clean(raw, MAX_SEGMENT);
  switch (seg.type) {
    case 'text': {
      const t = capitalize && /^[a-z]/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
      return e.text(t);
    }
    case 'name': {
      const t = capitalize && /^[a-z]/.test(text) ? text.charAt(0).toUpperCase() + text.slice(1) : text;
      return e.h('span', { class: 'oad-name' }, t);
    }
    case 'author':
      // Inline, so the words keep their own order without moving the line they stand in.
      return e.h('q', { class: 'oad-claim-inline', attrs: { dir: textDirection(text), 'data-source': 'author' } }, text);
    case 'literal':
      return seg.quoted === false
        ? e.h('span', { class: 'oad-literal', attrs: { dir: textDirection(text) } }, text)
        : e.h('q', { class: 'oad-literal', attrs: { dir: textDirection(text) } }, text);
    case 'formula':
      return e.h('code', { class: 'oad-formula', attrs: { dir: 'ltr' } }, text);
    default:
      return e.text(text);
  }
}

/**
 * The segments of a text as a fragment. With `sentence`, a lowercase first
 * letter of generated wording is capitalised, as at the start of a sentence.
 */
export function renderSegments(e: Elements, text: Text | undefined, options: { sentence?: boolean } = {}): DocumentFragment {
  const frag = e.fragment();
  if (!Array.isArray(text)) return frag;
  text.forEach((seg, i) => frag.appendChild(segment(e, seg, options.sentence === true && i === 0)));
  return frag;
}

/** The plain text of segments, for accessible names. */
export function segmentsText(text: Text | undefined): string {
  if (!Array.isArray(text)) return '';
  return text.map((s) => (s.type === 'author' || (s.type === 'literal' && s.quoted !== false) ? quotedText(s.text, MAX_SEGMENT) : exactString(s.text, MAX_SEGMENT))).join('');
}
