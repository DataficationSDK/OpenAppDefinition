/**
 * Collections: list and table. Rows, their order, the page and the
 * selection come from the node's `display`; the painter never sorts or
 * pages. A pick is sent as a position, and the presenter supplies the item.
 */
import { clean, setAttr } from '../dom.ts';
import type { ViewNode } from '@openappdefinition/view';
import type { ControlRenderer } from '../paint/types.ts';
import { field, fieldNum, fieldStr, isPlain, list, oneOf, records, slot } from '../paint/tree.ts';
import { formatCell, fromInteractive, keyed, labelOf, setText, text } from './common.ts';

export const listControl: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const ul = h('ul', { class: 'oad-c-list-items', attrs: { role: 'list' } });
  const empty = h('p', { class: 'oad-c-empty oad-muted', attrs: { hidden: true, dir: 'auto' } });
  const element = h('div', { class: 'oad-c-list' }, ul, empty);
  const items = new Map<string, HTMLElement>();
  let selectable = false;

  const pick = (li: HTMLElement): void => {
    const index = Number(li.getAttribute('data-index'));
    if (selectable && Number.isInteger(index)) void ctx.event('select', { index });
  };
  ul.addEventListener('click', (event) => {
    if (!selectable) return;
    const li = (event.target as Element | null)?.closest('li.oad-c-list-item') as HTMLElement | null;
    if (li === null || li.parentElement !== ul || fromInteractive(event, li)) return;
    pick(li);
  });
  ul.addEventListener('keydown', (event) => {
    if (!selectable) return;
    const li = event.target as HTMLElement;
    if (li.parentElement !== ul) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      pick(li);
      return;
    }
    const next = event.key === 'ArrowDown' ? li.nextElementSibling : event.key === 'ArrowUp' ? li.previousElementSibling : null;
    if (next !== null) {
      event.preventDefault();
      (next as HTMLElement).focus();
    }
  });

  return {
    element,
    update(node) {
      selectable = ctx.can('select') && ctx.handles('select');
      const label = labelOf(node);
      setAttr(ul, 'aria-label', label === '' ? null : label);
      const instances = slot(node, 'item');
      keyed(
        ul,
        items,
        instances.map((inst) => ({ id: inst.id, item: inst })),
        () => h('li', { class: 'oad-c-list-item' }),
        (li, inst, position) => {
          setAttr(li, 'data-index', position);
          setAttr(li, 'tabindex', selectable ? 0 : null);
          setAttr(li, 'data-selectable', selectable);
          ctx.children(li, inst.nodes);
        },
        (li) => ctx.children(li, []),
      );
      const count = fieldNum(node.display, 'count') ?? instances.length;
      const isEmpty = count === 0 || instances.length === 0;
      setText(empty, text(node, 'empty', 500) || 'Nothing to show yet.');
      setAttr(empty, 'hidden', !isEmpty);
      setAttr(ul, 'hidden', isEmpty);
    },
  };
};

interface Column {
  field: string;
  label: string;
  format: string;
  currency: string | undefined;
  sortable: boolean;
}

interface Row {
  id: string;
  index: number;
  selected: boolean;
  cells: { field: string; value: unknown; slot: string | null }[];
}

const FORMATS = ['text', 'number', 'currency', 'percent', 'date', 'datetime', 'boolean', 'custom'] as const;
const NUMERIC = new Set(['number', 'currency', 'percent']);

function columnsOf(node: ViewNode): Column[] {
  return records(list(node.props, 'columns'))
    .filter((c) => typeof c['field'] === 'string')
    .map((c) => ({
      field: c['field'] as string,
      label: clean(typeof c['label'] === 'string' ? c['label'] : (c['field'] as string), 200),
      format: oneOf(c['format'], FORMATS, 'text'),
      currency: typeof c['currency'] === 'string' ? c['currency'] : undefined,
      sortable: c['sortable'] === true,
    }));
}

function rowsOf(node: ViewNode): Row[] {
  const raw = field(node.display, 'rows');
  if (!Array.isArray(raw)) return [];
  const out: Row[] = [];
  for (const r of raw) {
    const id = fieldStr(r, 'id');
    const index = fieldNum(r, 'index');
    const cells = field(r, 'cells');
    if (id === undefined || index === undefined || !Number.isInteger(index) || !Array.isArray(cells)) continue;
    out.push({
      id,
      index,
      selected: field(r, 'selected') === true,
      cells: cells.filter(isPlain).map((c) => ({ field: typeof c['field'] === 'string' ? c['field'] : '', value: c['value'], slot: typeof c['slot'] === 'string' ? c['slot'] : null })),
    });
  }
  return out;
}

/**
 * A table. Sortable column headings are buttons inside headers carrying
 * `aria-sort`. Rows can be picked when the author handles `select`, binds
 * the selection or allows several: each row then has a checkbox, Enter or
 * Space on it picks the row, and the arrow keys move between rows. On
 * narrow screens each row is shown as a card with the column names.
 */
export const table: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const caption = h('caption', { class: 'oad-c-table-caption', attrs: { dir: 'auto' } });
  const headRow = h('tr', null);
  const thead = h('thead', null, headRow);
  const tbody = h('tbody', null);
  const tableEl = h('table', { class: 'oad-c-table-grid' }, caption, thead, tbody);
  const wrap = h('div', { class: 'oad-c-table-wrap' }, tableEl);
  const empty = h('p', { class: 'oad-c-empty oad-muted', attrs: { hidden: true, dir: 'auto' } });
  const prev = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'previous-page' } }, ctx.icon('back'), h('span', null, 'Previous'));
  const next = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'next-page' } }, h('span', null, 'Next'), ctx.icon('forward'));
  const pageText = h('span', { class: 'oad-c-pager-text', attrs: { 'aria-live': 'polite' } });
  const pager = h('nav', { class: 'oad-c-pager', attrs: { hidden: true } }, prev, pageText, next);
  const element = h('div', { class: 'oad-c-table' }, wrap, empty, pager);
  const heads = new Map<string, HTMLElement>();
  const rows = new Map<string, HTMLElement>();
  let selectable = false;
  let page = 1;

  const goTo = (p: number): void => {
    if (ctx.can('page')) void ctx.event('page', { page: p });
    else if (ctx.canWrite('page')) void ctx.input('page', p);
  };
  prev.addEventListener('click', () => goTo(page - 1));
  next.addEventListener('click', () => goTo(page + 1));

  const pick = (tr: HTMLElement): void => {
    const index = Number(tr.getAttribute('data-index'));
    if (selectable && Number.isInteger(index)) void ctx.event('select', { index });
  };
  tbody.addEventListener('click', (event) => {
    if (!selectable) return;
    const tr = (event.target as Element | null)?.closest('tr') as HTMLElement | null;
    if (tr === null || tr.parentElement !== tbody || fromInteractive(event, tr)) return;
    pick(tr);
  });
  tbody.addEventListener('keydown', (event) => {
    const t = event.target as HTMLElement;
    if (!selectable || !t.classList.contains('oad-c-row-pick')) return;
    const tr = t.closest('tr') as HTMLElement | null;
    if (tr === null) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      pick(tr);
      return;
    }
    const sibling = event.key === 'ArrowDown' ? tr.nextElementSibling : event.key === 'ArrowUp' ? tr.previousElementSibling : null;
    if (sibling !== null) {
      event.preventDefault();
      (sibling.querySelector('.oad-c-row-pick') as HTMLElement | null)?.focus();
    }
  });

  return {
    element,
    update(node) {
      const columns = columnsOf(node);
      const d = node.display;
      const sort = field(d, 'sort');
      const sortField = fieldStr(sort, 'field');
      const sortDir = fieldStr(sort, 'direction');
      const multiple = node.props['selection'] === 'multiple';
      selectable = ctx.can('select') && (ctx.handles('select') || node.writable['selected'] === 'bound' || multiple);
      const label = labelOf(node);
      setText(caption, label);
      setAttr(caption, 'hidden', label === '');
      setAttr(pager, 'aria-label', label === '' ? 'Pages' : `Pages of ${label}`);
      setAttr(element, 'data-selectable', selectable);

      const headItems: { id: string; item: Column | null }[] = selectable ? [{ id: '\u0000pick', item: null }] : [];
      for (const c of columns) headItems.push({ id: `f:${c.field}`, item: c });
      keyed(
        headRow,
        heads,
        headItems,
        (c) => {
          const th = h('th', { attrs: { scope: 'col' } });
          if (c === null) th.append(h('span', { class: 'oad-visually-hidden' }, 'Selected'));
          return th;
        },
        (th, c) => {
          if (c === null) {
            th.classList.add('oad-c-pick-col');
            return;
          }
          setAttr(th, 'data-numeric', NUMERIC.has(c.format));
          const sorted = c.field === sortField ? (sortDir === 'desc' ? 'descending' : 'ascending') : null;
          const canSort = c.sortable && ctx.can('sort');
          setAttr(th, 'aria-sort', canSort || sorted !== null ? (sorted ?? 'none') : null);
          setAttr(th, 'data-sortable', canSort);
          // The heading's button is kept across updates, so focus stays on it after sorting.
          let b = th.querySelector<HTMLButtonElement>('button.oad-c-sort');
          if (canSort && b === null) {
            b = h('button', { class: 'oad-c-sort', attrs: { type: 'button' } }, h('span', { class: 'oad-c-sort-label', attrs: { dir: 'auto' } }), h('span', { class: 'oad-c-sort-mark', attrs: { 'aria-hidden': 'true' } }));
            const button = b;
            button.addEventListener('click', () => {
              const f = th.getAttribute('data-field');
              const direction = button.getAttribute('data-next') === 'desc' ? 'desc' : 'asc';
              if (f !== null) void ctx.event('sort', { field: f, direction });
            });
            th.replaceChildren(b);
          } else if (!canSort && (b !== null || th.firstElementChild === null)) {
            b = null;
            th.replaceChildren(h('span', { attrs: { dir: 'auto' } }));
          }
          setAttr(th, 'data-field', c.field);
          if (b !== null) {
            setText(b.querySelector('.oad-c-sort-label') as HTMLElement, c.label);
            setText(b.querySelector('.oad-c-sort-mark') as HTMLElement, sorted === 'ascending' ? '\u25B2' : sorted === 'descending' ? '\u25BC' : '\u21C5');
            setAttr(b, 'data-next', sorted === 'ascending' ? 'desc' : 'asc');
            b.disabled = node.disabled;
          } else setText(th.firstElementChild as HTMLElement, c.label);
        },
        () => {},
      );

      const shown = rowsOf(node);
      const cells = new Map(slot(node, 'cell').map((i) => [i.id, i.nodes]));
      const byField = new Map(columns.map((c) => [c.field, c]));
      keyed(
        tbody,
        rows,
        shown.map((r) => ({ id: r.id, item: r })),
        () => h('tr', null),
        (tr, row) => {
          setAttr(tr, 'data-index', row.index);
          setAttr(tr, 'data-selected', row.selected);
          const tdMap = new Map<string, HTMLElement>();
          for (const td of Array.from(tr.children) as HTMLElement[]) tdMap.set(td.getAttribute('data-cell') ?? '', td);
          const items: { id: string; item: { cell: Row['cells'][number] | null } }[] = selectable ? [{ id: '\u0000pick', item: { cell: null } }] : [];
          for (const c of row.cells) if (byField.has(c.field)) items.push({ id: `f:${c.field}`, item: { cell: c } });
          const firstText = row.cells.find((c) => typeof c.value === 'string' || typeof c.value === 'number');
          keyed(
            tr,
            tdMap,
            items,
            ({ cell }, id) => {
              const td = h('td', { attrs: { 'data-cell': id } });
              if (cell === null) {
                td.classList.add('oad-c-pick-col');
                const box = h('input', { class: 'oad-c-row-pick', attrs: { type: 'checkbox' } });
                box.addEventListener('change', () => {
                  // The checkbox shows the tree's selection until the session answers.
                  box.checked = tr.getAttribute('data-selected') !== null;
                  pick(tr);
                });
                td.append(box);
              }
              return td;
            },
            (td, { cell }) => {
              if (cell === null) {
                const box = td.querySelector('input') as HTMLInputElement;
                box.checked = row.selected;
                box.disabled = node.disabled;
                const name = firstText === undefined ? `row ${row.index + 1}` : formatCell(ctx, firstText.value, byField.get(firstText.field)?.format ?? 'text', byField.get(firstText.field)?.currency).slice(0, 80);
                setAttr(box, 'aria-label', `Select ${name}`);
                return;
              }
              const col = byField.get(cell.field) as Column;
              setAttr(td, 'data-label', col.label);
              setAttr(td, 'data-numeric', NUMERIC.has(col.format));
              if (cell.slot !== null) {
                const nodes = cells.get(cell.slot);
                if (nodes !== undefined) {
                  ctx.children(td, nodes);
                  return;
                }
              }
              ctx.children(td, []);
              const t = formatCell(ctx, cell.value, col.format, col.currency ?? ctx.currency);
              if (t === '') {
                td.replaceChildren(h('span', { class: 'oad-visually-hidden' }, 'none'));
              } else if (td.childNodes.length !== 1 || td.firstChild?.nodeType !== 3 || td.textContent !== t) td.replaceChildren(t);
            },
            (td) => ctx.children(td, []),
          );
        },
        (tr) => {
          for (const td of Array.from(tr.children)) ctx.children(td, []);
        },
      );

      const count = fieldNum(d, 'count') ?? shown.length;
      const isEmpty = shown.length === 0;
      setText(empty, text(node, 'empty', 500) || 'No rows to show.');
      setAttr(empty, 'hidden', !isEmpty || count > 0);
      setAttr(wrap, 'hidden', isEmpty && count === 0);

      page = fieldNum(d, 'page') ?? 1;
      const pageCount = field(d, 'pageCount');
      const pageSize = fieldNum(d, 'pageSize');
      const known = typeof pageCount === 'number' && Number.isFinite(pageCount);
      const paged = (known && (pageCount as number) > 1) || (pageCount === null && pageSize !== undefined);
      const canPage = ctx.can('page') || ctx.canWrite('page');
      setAttr(pager, 'hidden', !paged);
      setText(pageText, known ? `Page ${page} of ${pageCount as number}` : `Page ${page}`);
      prev.disabled = !canPage || page <= 1;
      next.disabled = !canPage || (known ? page >= (pageCount as number) : pageSize === undefined || shown.length < pageSize);
    },
  };
};
