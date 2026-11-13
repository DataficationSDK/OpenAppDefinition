/**
 * Draws the inspect package's `Explanation` (core.md section 15) as
 * elements: headings, lists and emphasis built from its structure, never
 * by turning Markdown into markup. Author text stays quoted and set apart.
 */
import type { Entry, Explanation, Line, Section } from '@openappdefinition/inspect';
import { clean, defaultDocument, elements, uniqueId } from '../dom.ts';
import type { Elements } from '../dom.ts';
import { renderSegments } from '../segments.ts';

export interface ExplanationViewOptions {
  document?: Document;
  /** Level of the view's own heading. Sections use the next level, entries the one after. Default 2. */
  headingLevel?: 1 | 2 | 3 | 4;
  /** Show each line's JSON Pointer. Default false. */
  pointers?: boolean;
}

type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

function headingTag(level: number): HeadingTag {
  return `h${Math.min(6, Math.max(1, level))}` as HeadingTag;
}

function headingClass(level: number): string {
  return `oad-h${Math.min(4, Math.max(1, level))}`;
}

const TOPIC = /^[A-Za-z][A-Za-z0-9-]{0,40}$/;
const MAX_LINES = 2000;

function descriptionLabel(entry: Entry): string {
  switch (entry.kind) {
    case 'grant':
    case 'partGrant':
      return 'Reason given by the app:';
    case 'agent':
      return 'Instructions the app gives agents:';
    default:
      return 'The app describes it as:';
  }
}

function pointerNote(e: Elements, pointer: string | undefined, show: boolean): Node | null {
  if (!show || typeof pointer !== 'string') return null;
  return e.h('span', { class: 'oad-pointer' }, ' ', clean(pointer === '' ? '/' : pointer, 300));
}

function lineList(e: Elements, lines: readonly Line[] | undefined, show: boolean, budget: { n: number }, depth = 0): HTMLElement | null {
  if (!Array.isArray(lines) || lines.length === 0 || depth > 12) return null;
  const ul = e.h('ul', { class: 'oad-lines' });
  for (const line of lines) {
    if (budget.n-- <= 0) break;
    const topic = typeof line.topic === 'string' && TOPIC.test(line.topic) ? line.topic : undefined;
    ul.append(
      e.h(
        'li',
        { attrs: { 'data-topic': topic } },
        renderSegments(e, line.text, { sentence: true }),
        pointerNote(e, line.pointer, show),
        lineList(e, line.children, show, budget, depth + 1),
      ),
    );
  }
  return ul;
}

function entryView(e: Elements, entry: Entry, level: number, show: boolean, budget: { n: number }): HTMLElement {
  const id = uniqueId('entry');
  return e.h(
    'li',
    null,
    e.h(
      'article',
      { class: 'oad-entry', attrs: { 'aria-labelledby': id, 'data-kind': TOPIC.test(entry.kind) ? entry.kind : undefined } },
      e.h(headingTag(level), { class: headingClass(level), attrs: { id } }, renderSegments(e, entry.title, { sentence: true }), pointerNote(e, entry.pointer, show)),
      entry.description !== undefined
        ? e.h('p', { class: 'oad-claim', attrs: { 'data-source': 'app' } }, e.h('span', { class: 'oad-claim-label' }, descriptionLabel(entry)), renderSegments(e, entry.description))
        : null,
      lineList(e, entry.lines, show, budget),
    ),
  );
}

function sectionView(e: Elements, section: Section, level: number, show: boolean, budget: { n: number }): HTMLElement {
  const id = uniqueId('section');
  const count = Array.isArray(section.entries) ? section.entries.length : 0;
  const el = e.h(
    'section',
    { class: 'oad-section', attrs: { 'aria-labelledby': id, 'data-section': TOPIC.test(section.id) ? section.id : undefined } },
    e.h(
      'div',
      { class: 'oad-section-head' },
      e.h(headingTag(level), { class: headingClass(level), attrs: { id } }, clean(section.title, 200), count > 0 ? e.h('span', { class: 'oad-count' }, ` (${count})`) : null),
    ),
  );
  for (const intro of Array.isArray(section.intro) ? section.intro : []) {
    el.append(e.h('p', null, renderSegments(e, intro.text, { sentence: true }), pointerNote(e, intro.pointer, show)));
  }
  if (count > 0) {
    const list = e.h('ul', { class: 'oad-entries' });
    for (const entry of section.entries) list.append(entryView(e, entry, level + 1, show, budget));
    el.append(list);
  }
  return el;
}

/** The explanation as an article element. */
export function explanationView(explanation: Explanation, options: ExplanationViewOptions = {}): HTMLElement {
  const e = elements(defaultDocument(options.document));
  const level = options.headingLevel ?? 2;
  const show = options.pointers === true;
  const budget = { n: MAX_LINES };
  const titleId = uniqueId('explanation');
  const article = e.h(
    'article',
    { class: 'oad-view oad-explanation', attrs: { 'aria-labelledby': titleId } },
    e.h(
      'header',
      null,
      e.h(headingTag(level), { class: headingClass(level), attrs: { id: titleId } }, 'What this app is and does'),
      e.h('p', { class: 'oad-muted' }, 'Read from the app’s definition without running it. Words in quotation marks are the app author’s own.'),
      e.h('p', null, 'The app calls itself ', renderSegments(e, explanation.name), ' (', e.h('code', { class: 'oad-id', attrs: { dir: 'ltr' } }, clean(explanation.id, 200)), ', version ', clean(explanation.version, 40), ').'),
    ),
  );
  const summaryId = uniqueId('summary');
  article.append(
    e.h(
      'section',
      { class: 'oad-section', attrs: { 'aria-labelledby': summaryId, 'data-section': 'summary' } },
      e.h('div', { class: 'oad-section-head' }, e.h(headingTag(level + 1), { class: headingClass(level + 1), attrs: { id: summaryId } }, 'Summary')),
      lineList(e, explanation.summary, show, budget),
    ),
  );
  for (const section of Array.isArray(explanation.sections) ? explanation.sections : []) article.append(sectionView(e, section, level + 1, show, budget));
  return article;
}
