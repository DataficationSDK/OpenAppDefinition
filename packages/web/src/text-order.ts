/**
 * How the painter places and orders text in an app that may be laid out
 * right to left. Alignment follows the app: a text sits at the start edge of
 * the element around it, and that element takes the app's direction. The
 * order inside one text follows `textDirection`: an inline `<bdi>` holds the
 * text with that direction, so it reads in its own order and cannot reorder
 * what stands around it. A `dir` on the block itself would also move the
 * text to the other side of its place, which is why the element is inline.
 */

import type { Elements } from './dom.ts';
import { textDirection } from './direction.ts';

export type Direction = 'ltr' | 'rtl';

/**
 * Text in an inline element of its own, ordered by `textDirection(text,
 * known)`: the direction of its language when the view knows it, else that
 * of its first strong character, else left to right. Used for every text of
 * the app the painter shows and for every number, amount or date it formats,
 * so a sign or a symbol never parts from its digits. `lang` is given only
 * where the text is shown outside the app's own region.
 */
export function ordered(e: Elements, text: string, known?: Direction | null, lang?: string | null): HTMLElement {
  return e.h('bdi', { attrs: { dir: textDirection(text, known), lang: typeof lang === 'string' && lang !== '' ? lang : null } }, text);
}

/** Shows `text` in `el` as `ordered` does, leaving the element alone when it already shows the same text the same way. */
export function showOrdered(e: Elements, el: Element, text: string, known?: Direction | null): void {
  if (text === '') {
    if (el.firstChild !== null) el.replaceChildren();
    return;
  }
  const only = el.childNodes.length === 1 ? el.firstChild : null;
  if (only !== null && only.nodeName === 'BDI' && !(only as Element).hasAttribute('lang')) {
    // The same element is kept and only what changed is changed, so a value that moves (a slider's) adds no elements.
    const dir = textDirection(text, known);
    if ((only as Element).getAttribute('dir') !== dir) (only as Element).setAttribute('dir', dir);
    setTextOf(only, text);
    return;
  }
  el.replaceChildren(ordered(e, text, known));
}

function setTextOf(node: Node, text: string): void {
  const first = node.firstChild;
  if (first !== null && first === node.lastChild && first.nodeType === 3) {
    if (first.nodeValue !== text) first.nodeValue = text;
  } else if (node.textContent !== text) node.textContent = text;
}

/**
 * The host's own words inside the app's region (the pager, a progress
 * amount, a problem message): English, so read left to right in an app of
 * either direction. App text placed among them goes in an `ordered` element.
 */
export function hostWords(e: Elements, ...children: (Node | string)[]): HTMLElement {
  return e.h('span', { attrs: { dir: 'ltr', lang: 'en' } }, ...children);
}

/** Puts the host's words in `el`, as `hostWords` makes them. */
export function showHostWords(e: Elements, el: Element, words: string): void {
  if (words === '') {
    if (el.firstChild !== null) el.replaceChildren();
    return;
  }
  const only = el.childNodes.length === 1 ? el.firstChild : null;
  if (only !== null && only.nodeName === 'SPAN' && (only as Element).getAttribute('lang') === 'en' && (only as Element).childElementCount === 0) {
    setTextOf(only, words);
    return;
  }
  el.replaceChildren(hostWords(e, words));
}

/** The direction an element is laid out in, as the browser computed it. The one way script reads a direction. */
export function directionOf(el: Element): Direction {
  return el.ownerDocument.defaultView?.getComputedStyle(el).direction === 'rtl' ? 'rtl' : 'ltr';
}

/** The direction of a text prop of a node when the view knows its language (`ViewNode.texts`), or `undefined`. */
export function knownDirection(node: { texts?: Record<string, Direction> } | null | undefined, pointer: string): Direction | undefined {
  const d = node?.texts?.[pointer];
  return d === 'ltr' || d === 'rtl' ? d : undefined;
}

/** The language and direction an app is shown in; `language` is `null` when none is told. */
export interface AppLanguage {
  language: string | null;
  direction: Direction | null;
}

/**
 * The language and direction that hold: those of the surface where it
 * carries them (`null` included), else those the host told the painter.
 */
export function appLanguage(surface: { language?: string | null; direction?: Direction } | undefined, told: { language?: string | null; direction?: Direction } = {}): AppLanguage {
  const language = surface !== undefined && 'language' in surface && surface.language !== undefined ? surface.language : told.language;
  const direction = surface !== undefined && 'direction' in surface && surface.direction !== undefined ? surface.direction : told.direction;
  return {
    language: typeof language === 'string' && language.trim() !== '' ? language.trim() : null,
    direction: direction === 'ltr' || direction === 'rtl' ? direction : null,
  };
}

/**
 * Sets the attributes `lang` and `dir` on the app's region, and nowhere
 * above it: the host's own sheets, dialogs and notices keep their direction.
 * With no language, neither attribute is set and the region follows the page.
 */
export function setAppLanguage(region: HTMLElement, app: AppLanguage): void {
  if (app.language === null) {
    region.removeAttribute('lang');
    region.removeAttribute('dir');
    return;
  }
  if (region.getAttribute('lang') !== app.language) region.setAttribute('lang', app.language);
  if (app.direction === null) region.removeAttribute('dir');
  else if (region.getAttribute('dir') !== app.direction) region.setAttribute('dir', app.direction);
}

/**
 * An app's name inside a sentence of the host, in quotation marks: the name
 * in an element of its own that carries the app's language, so it reads in
 * its own order and the host's words around it keep theirs. "this app" when
 * the name is empty.
 */
export function quotedNameParts(e: Elements, name: string | null, lang?: string | null): (Node | string)[] {
  return name === null ? ['this app'] : ['“', ordered(e, name, undefined, lang), '”'];
}

/** Puts `next` in `el` in place of what it holds, unless it holds the same already. */
export function showElement(el: Element, next: Element): void {
  const only = el.childNodes.length === 1 ? el.firstChild : null;
  if (only !== null && only.isEqualNode(next)) return;
  el.replaceChildren(next);
}
