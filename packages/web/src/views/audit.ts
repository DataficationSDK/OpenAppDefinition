/**
 * A readable audit trail (core.md section 15): each record's time, kind,
 * principal and outcome, what it was about, and on request the chain of
 * causes back to what started it. Redacted values are shown as redacted.
 */
import type { AuditEntry, AuditRecord, AuditView } from '@openappdefinition/grants';
import { REDACTED } from '@openappdefinition/grants';
import { clean, defaultDocument, elements, exactString, uniqueId } from '../dom.ts';
import { ordered } from '../text-order.ts';
import type { Elements } from '../dom.ts';
import { principalWords, timeWords, unquoted } from '../words.ts';

export interface AuditViewOptions {
  document?: Document;
  /** The cause chain of a record, root first, as `AuditLog.why` returns it. */
  why?: (id: string) => readonly (AuditEntry | AuditView)[];
  /** Level of the view's heading. Default 2. */
  headingLevel?: 1 | 2 | 3 | 4;
  /** Most records shown. Default 500. */
  limit?: number;
}

const KIND_WORDS: Record<string, string> = {
  action: 'Action',
  operation: 'Capability use',
  egress: 'Network load',
  code: 'Code run',
  rule: 'Rule',
  flow: 'Process step',
  state: 'State change',
  'grant.issue': 'Permission given',
  'grant.delegate': 'Permission passed on',
  'grant.deny': 'Permission refused',
  'grant.revoke': 'Permission withdrawn',
  access: 'Access',
  lifecycle: 'App lifecycle',
};

const MAX_DEPTH = 3;
const MAX_KEYS = 30;

type Shown = AuditEntry | AuditView;

function isTombstone(entry: Shown): entry is Extract<AuditEntry, { evicted: true }> {
  return (entry as { evicted?: unknown }).evicted === true;
}

/** A record given in outline: what happened, when and to what, without who acted, values or messages. */
function isOutline(entry: Shown): boolean {
  return (entry as { outline?: unknown }).outline === true;
}

/** For a record that stands for several: how many, and when the last was. */
function timesText(entry: Shown): string {
  const r = entry as { count?: unknown; until?: unknown };
  if (typeof r.count !== 'number' || !Number.isSafeInteger(r.count) || r.count < 2) return '';
  return `${r.count} times${typeof r.until === 'string' && r.until !== '' ? `, the last ${timeWords(r.until)}` : ''}`;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** What a record is about in a few words, from the fields the runtime and grant store write. */
function subject(entry: Shown): string | undefined {
  if (isTombstone(entry)) return undefined;
  const data = (entry as AuditRecord).data as Record<string, unknown> | null;
  if (data === null || typeof data !== 'object') return undefined;
  const part = Array.isArray(data['part']) && data['part'].length > 0 ? `${(data['part'] as unknown[]).map(String).join('.')}.` : '';
  const phase = str(data['phase']);
  const phaseWords = phase === 'invoke' ? ' (started)' : phase === 'result' ? ' (finished)' : phase === 'fire' ? ' (fired)' : '';
  if (str(data['action'])) return `${part}${data['action']}${phaseWords}`;
  if (str(data['capability']) && (str(data['operation']) || str(data['event']))) return `${part}${data['capability']}.${String(data['operation'] ?? data['event'])}`;
  if (str(data['module'])) return `${part}${data['module']}`;
  if (str(data['rule'])) return `${part}${data['rule']}${phaseWords}`;
  if (str(data['flow'])) return `${part}${data['flow']}`;
  if (str(data['handler'])) return `handler ${data['handler']}${phaseWords}`;
  if (str(data['bind'])) return `binding ${data['bind']}${phaseWords}`;
  if (str(data['url'])) return String(data['url']);
  if (str(data['event'])) return String(data['event']);
  const grant = data['grant'] as Record<string, unknown> | string | undefined;
  if (grant !== null && typeof grant === 'object') {
    const name = str(grant['request']) ?? str(grant['code']) ?? (grant['kind'] === 'access' ? 'access' : str(grant['kind']));
    return name === undefined ? undefined : `${Array.isArray(grant['part']) && grant['part'].length > 0 ? `${(grant['part'] as unknown[]).map(String).join('.')}.` : ''}${name}`;
  }
  if (str(data['request'])) return `${part}${data['request']}`;
  return undefined;
}

/** A recorded value: redacted values are marked, strings are quoted, structures become nested lists. */
function dataNode(e: Elements, value: unknown, depth: number): Node {
  const { h } = e;
  if (value === REDACTED) return h('span', { class: 'oad-redacted' }, 'Redacted');
  if (value === null) return e.text('none');
  // A value is read back as it is: cleaned as a string is, so no direction mark reorders its parts.
  if (typeof value === 'string') return h('span', null, '“', ordered(e, unquoted(exactString(value, 400))), '”');
  if (typeof value === 'number' || typeof value === 'boolean') return e.text(String(value));
  if (depth >= MAX_DEPTH) return h('span', { class: 'oad-muted' }, 'more nested values');
  if (Array.isArray(value)) {
    if (value.length === 0) return e.text('none');
    if (value.every((v) => typeof v === 'string' && v !== REDACTED)) return e.text(value.slice(0, MAX_KEYS).map((v) => exactString(v, 120)).join(', ') + (value.length > MAX_KEYS ? ', …' : ''));
    const ol = h('ol', { class: 'oad-lines' });
    for (const v of value.slice(0, MAX_KEYS)) ol.append(h('li', null, dataNode(e, v, depth + 1)));
    return ol;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) return e.text('none');
    const dl = h('dl', { class: 'oad-values' });
    for (const k of keys.slice(0, MAX_KEYS)) dl.append(h('dt', null, k === '' ? '(no name)' : ordered(e, exactString(k, 80))), h('dd', null, dataNode(e, (value as Record<string, unknown>)[k], depth + 1)));
    if (keys.length > MAX_KEYS) dl.append(h('dt', null, '…'), h('dd', { class: 'oad-muted' }, `${keys.length - MAX_KEYS} more`));
    return dl;
  }
  return e.text('a value that cannot be shown');
}

function outcomeNode(e: Elements, entry: Shown): HTMLElement {
  const ok = entry.outcome === 'ok';
  const error = isTombstone(entry) ? undefined : (entry as { error?: { code?: unknown; message?: unknown } }).error;
  return e.h(
    'span',
    { class: ok ? 'oad-tone-success' : 'oad-tone-danger' },
    e.h('span', { class: 'oad-status-mark', attrs: { 'aria-hidden': 'true' } }, ok ? '✓' : '✕'),
    ' ',
    e.h('span', { class: 'oad-strong' }, ok ? 'Succeeded' : 'Failed'),
    error !== undefined && error !== null ? e.fragment(': ', e.h('code', { class: 'oad-id' }, clean(error.code, 80)), typeof error.message === 'string' ? e.fragment(' ', e.h('span', null, ordered(e, exactString(error.message, 400)))) : null) : null,
  );
}

function headline(e: Elements, entry: Shown): HTMLElement {
  const kind = Object.hasOwn(KIND_WORDS, entry.kind) ? (KIND_WORDS[entry.kind] as string) : 'Record';
  const about = subject(entry);
  const times = timesText(entry);
  return e.h(
    'div',
    { class: 'oad-audit-meta' },
    e.h('time', { class: 'oad-small oad-muted', attrs: { datetime: clean(entry.at, 64) } }, timeWords(entry.at)),
    e.h('span', { class: 'oad-strong' }, kind),
    about !== undefined ? e.h('code', { class: 'oad-id', attrs: { dir: 'ltr' } }, clean(about, 200)) : null,
    times === '' ? null : e.h('span', { class: 'oad-small oad-muted', attrs: { 'data-times': 'true' } }, times),
  );
}

function principalLine(e: Elements, entry: Shown): HTMLElement {
  const p = (entry as { principal?: AuditRecord['principal'] }).principal;
  const surface = isTombstone(entry) ? undefined : (entry as AuditRecord).surface;
  return e.h(
    'p',
    { class: 'oad-small' },
    isOutline(entry) ? 'Given in outline: who acted, the values and the messages are not shown' : p === undefined ? 'No principal recorded' : `By ${principalWords(p)}${p.kind === 'person' || p.kind === 'agent' ? ` (${p.kind})` : ''}`,
    typeof surface === 'string' ? `, on the ${surface} surface` : '',
    '. ',
    outcomeNode(e, entry),
  );
}

function chainView(e: Elements, chain: readonly Shown[]): HTMLElement {
  const ol = e.h('ol', { class: 'oad-chain' });
  chain.forEach((c, i) => {
    ol.append(
      e.h(
        'li',
        null,
        e.h('p', { class: 'oad-small oad-muted' }, i === 0 ? 'Started by' : 'Which led to'),
        headline(e, c),
        principalLine(e, c),
        isTombstone(c) ? e.h('p', { class: 'oad-small oad-muted' }, `Details of this record are no longer kept${c.omitted !== undefined && c.omitted > 0 ? `; ${c.omitted} earlier records in between were removed` : ''}.`) : null,
      ),
    );
  });
  return ol;
}

function recordView(e: Elements, entry: Shown, why: AuditViewOptions['why']): HTMLElement {
  const { h } = e;
  const item = h('article', { class: 'oad-entry', attrs: { 'data-kind': Object.hasOwn(KIND_WORDS, entry.kind) ? entry.kind.replace('.', '-') : undefined } }, headline(e, entry), principalLine(e, entry));
  if (isTombstone(entry)) {
    item.append(h('p', { class: 'oad-small oad-muted' }, 'Details of this record are no longer kept.'));
  } else {
    const data = (entry as AuditRecord).data;
    const outline = isOutline(entry);
    // An outline holds only what happened and to what; with nothing of that, nothing stands in for the rest.
    const empty = outline && (data === null || typeof data !== 'object' || Object.keys(data).length === 0);
    if (data !== null && data !== undefined && !empty) {
      const details = h('details', null, h('summary', { class: 'oad-small' }, outline ? 'What the outline holds' : 'Recorded details'), dataNode(e, data, 0));
      item.append(details);
    }
  }
  if (why !== undefined && typeof entry.cause === 'string') {
    const panelId = uniqueId('why');
    const panel = h('div', { attrs: { id: panelId, hidden: true } });
    const button = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': panelId } }, 'Show what led to this');
    let loaded = false;
    button.addEventListener('click', () => {
      const expanded = button.getAttribute('aria-expanded') === 'true';
      if (!expanded && !loaded) {
        loaded = true;
        let chain: readonly Shown[] = [];
        let failed = false;
        try {
          const r = why(entry.id);
          chain = Array.isArray(r) ? r : [];
        } catch {
          failed = true;
        }
        const others = chain.filter((c) => c.id !== entry.id);
        panel.append(failed || others.length === 0 ? h('p', { class: 'oad-small oad-muted' }, 'The chain of causes is not available.') : chainView(e, chain));
      }
      button.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      button.textContent = expanded ? 'Show what led to this' : 'Hide what led to this';
      panel.hidden = expanded;
    });
    item.append(h('div', { class: 'oad-stack oad-stack--small' }, h('div', null, button), panel));
  }
  return h('li', null, item);
}

/** The audit records as a section element, in the order given. */
export function auditView(records: readonly (AuditEntry | AuditView)[], options: AuditViewOptions = {}): HTMLElement {
  const e = elements(defaultDocument(options.document));
  const level = options.headingLevel ?? 2;
  const tag = `h${level}` as 'h2';
  const limit = options.limit ?? 500;
  const list = Array.isArray(records) ? records : [];
  const titleId = uniqueId('audit');
  const ul = e.h('ul', { class: 'oad-entries', attrs: { 'aria-labelledby': titleId } });
  for (const r of list.slice(0, limit)) ul.append(recordView(e, r, options.why));
  return e.h(
    'section',
    { class: 'oad-view oad-audit', attrs: { 'aria-labelledby': titleId } },
    e.h(
      'header',
      null,
      e.h(tag, { class: `oad-h${level}`, attrs: { id: titleId } }, 'What the app did'),
      e.h('p', { class: 'oad-muted' }, `${list.length === 1 ? '1 record' : `${list.length} records`}${list.length > limit ? `, the first ${limit} shown` : ''}. Values the app marks as sensitive are recorded as redacted.`),
    ),
    ul,
  );
}
