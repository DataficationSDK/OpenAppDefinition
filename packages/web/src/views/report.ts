/**
 * The resolution report (core.md section 14), grouped by status with what
 * is missing first, then what is degraded, then what is satisfied. Status is
 * always written out, never shown by colour alone.
 */
import type { ReportItem, ResolutionReport } from '@openappdefinition/runtime';
import { clean, defaultDocument, elements, uniqueId } from '../dom.ts';
import type { Elements } from '../dom.ts';

export interface ReportViewOptions {
  document?: Document;
  /** Level of the view's heading. Default 2. */
  headingLevel?: 1 | 2 | 3 | 4;
  /** Show satisfied items expanded. Default false: they are listed behind a disclosure. */
  expandSatisfied?: boolean;
}

const KIND_WORDS: Record<string, string> = {
  catalog: 'Catalog',
  control: 'Control',
  capability: 'Capability',
  part: 'Included app',
  surface: 'Surface',
  grant: 'Permission',
  code: 'Code module',
  design: 'Design system',
};

const GROUPS = [
  { status: 'missing', title: 'Missing', mark: '✕', tone: 'danger', intro: 'Not available. If the app needs it, the app cannot run.' },
  { status: 'degraded', title: 'Degraded', mark: '!', tone: 'warning', intro: 'Available, but different from what the app asked for.' },
  { status: 'satisfied', title: 'Satisfied', mark: '✓', tone: 'success', intro: 'Available as the app asked.' },
] as const;

const MAX_ITEMS = 5000;

function itemView(e: Elements, item: ReportItem): HTMLElement {
  const kind = typeof item.kind === 'string' && Object.hasOwn(KIND_WORDS, item.kind) ? (KIND_WORDS[item.kind] as string) : 'Item';
  const flag = item.detail !== null && typeof item.detail === 'object' ? (item.detail as { required?: unknown }).required : undefined;
  const required = typeof flag === 'boolean' ? flag : undefined;
  return e.h(
    'li',
    { class: 'oad-entry' },
    e.h(
      'div',
      { class: 'oad-row' },
      e.h('span', { class: 'oad-strong' }, kind),
      e.h('code', { class: 'oad-id', attrs: { dir: 'ltr' } }, clean(item.name, 200)),
      required === undefined ? null : e.h('span', { class: 'oad-badge' }, required ? 'Needed to open' : 'Optional'),
    ),
    typeof item.note === 'string' && item.note !== '' ? e.h('p', null, clean(item.note, 600)) : null,
    typeof item.pointer === 'string' ? e.h('p', { class: 'oad-pointer' }, 'In the definition at ', clean(item.pointer === '' ? '/' : item.pointer, 300)) : null,
  );
}

/** The report as a section element. */
export function reportView(report: ResolutionReport, options: ReportViewOptions = {}): HTMLElement {
  const e = elements(defaultDocument(options.document));
  const level = options.headingLevel ?? 2;
  const tag = `h${level}` as 'h2';
  const sub = `h${Math.min(6, level + 1)}` as 'h3';
  const items = (Array.isArray(report?.items) ? report.items : []).slice(0, MAX_ITEMS);
  const titleId = uniqueId('report');
  const counts = GROUPS.map((g) => items.filter((i) => i.status === g.status).length);
  const ok = report?.ok === true;
  const view = e.h(
    'section',
    { class: 'oad-view oad-report', attrs: { 'aria-labelledby': titleId } },
    e.h(
      'header',
      null,
      e.h(tag, { class: `oad-h${level}`, attrs: { id: titleId } }, 'What this host could provide'),
      e.h(
        'p',
        { class: ['oad-notice', ok ? 'oad-notice--success' : 'oad-notice--danger'] },
        e.h('span', { class: 'oad-notice-mark', attrs: { 'aria-hidden': 'true' } }, ok ? '✓' : '✕'),
        e.h('span', null, ok ? 'The app can run on this host.' : 'The app cannot run on this host: something it needs is missing.'),
      ),
      e.h('p', { class: 'oad-muted' }, `${counts[0]} missing, ${counts[1]} degraded, ${counts[2]} satisfied.`),
    ),
  );
  GROUPS.forEach((g, i) => {
    const list = items.filter((it) => it.status === g.status);
    if (list.length === 0) return;
    const id = uniqueId(`report-${g.status}`);
    const heading = e.h(
      sub,
      { class: `oad-h${Math.min(4, level + 1)} oad-row`, attrs: { id } },
      e.h('span', { class: ['oad-status-mark', `oad-tone-${g.tone}`], attrs: { 'aria-hidden': 'true' } }, g.mark),
      `${g.title} (${counts[i]})`,
    );
    const ul = e.h('ul', { class: 'oad-entries', attrs: { 'aria-labelledby': id } });
    for (const it of list) ul.append(itemView(e, it));
    const body = e.h('div', { class: 'oad-stack oad-stack--small' }, e.h('p', { class: 'oad-muted' }, g.intro), ul);
    if (g.status === 'satisfied' && options.expandSatisfied !== true) {
      view.append(e.h('section', { class: 'oad-section', attrs: { 'aria-labelledby': id, 'data-status': g.status } }, e.h('details', null, e.h('summary', null, heading), body)));
    } else {
      view.append(e.h('section', { class: 'oad-section', attrs: { 'aria-labelledby': id, 'data-status': g.status } }, heading, body));
    }
  });
  return view;
}
