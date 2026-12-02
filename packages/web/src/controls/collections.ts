/**
 * Collections: list and table. Rows, their order, the page and the
 * selection come from the node's `display`; the painter never sorts or
 * pages. A pick is sent as a position, and the presenter supplies the item.
 */
import { clean, exactString, setAttr } from '../dom.ts';
import { knownDirection, ordered, showHostWords, showOrdered } from '../text-order.ts';
import { listMove } from '@openappdefinition/view';
import type { ViewNode } from '@openappdefinition/view';
import { movesOf } from '../paint/move.ts';
import type { MovableItem, Place } from '../paint/move.ts';
import type { ControlRenderer, RenderContext } from '../paint/types.ts';
import { field, fieldNum, fieldStr, isPlain, list, oneOf, records, slot } from '../paint/tree.ts';
import { CORE, columnDigits, formatCell, fromInteractive, keyed, labelOf, setText, text } from './common.ts';
import { labelHeadline, ownName } from './header.ts';

/** What a list's Move menus offer, as the page draws them. */
export interface ListMoveOffer {
  /** Whether a person puts the list's own items in order: a move onto it, or within it, names the place the item takes. */
  readonly reorderable: boolean;
  /**
   * The lists its items may go to, in the order of the view: the key to raise
   * `move` on, the label the menu names, and whether a person orders that
   * list (a move onto it then names the place the item takes there).
   */
  readonly to: readonly { readonly list: string; readonly label: string; readonly reorderable: boolean }[];
  /** The items that may move, in order: the id of each one's instance of the item slot, and its position in the list from 1, counting every item the list draws. */
  readonly items: readonly { readonly id: string; readonly position: number }[];
}

/**
 * What the page offers for moving the items of a list: null when the list
 * takes no part, or has nowhere to send them and is not one a person puts
 * in order. Every item not held in place (`fixed`) gets a Move control,
 * whose menu orders the list when it is reorderable and names each list of
 * `to`.
 */
export function listMoveOffer(node: ViewNode): ListMoveOffer | null {
  const move = listMove(node);
  if (move === null || (move.to.length === 0 && !move.reorderable)) return null;
  const fixed = new Set(move.fixed);
  return {
    reorderable: move.reorderable,
    to: move.to.map((t) => ({ list: t.list, label: t.label, reorderable: t.reorderable })),
    items: slot(node, 'item').flatMap((inst, i) => (fixed.has(inst.id) ? [] : [{ id: inst.id, position: i + 1 }])),
  };
}

/**
 * A list. When the presenter says its items may go to other lists of its
 * move group, or that a person puts it in order (`listMove`), the list is a
 * place of the surface's moves (`paint/move.ts`): each item not held in
 * place gets a Move control and can be dragged, and a move is raised as
 * `move` on the list the item lands in, naming the list it came from and
 * the item's slot instance id, and, when that list is reorderable, the
 * place the item takes there. The list draws every item it is given, so a
 * place counted among the elements it draws is the place the presenter
 * counts among the list's items.
 */
export const listControl: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const ul = h('ul', { class: 'oad-c-list-items', attrs: { role: 'list' } });
  const empty = h('p', { class: 'oad-c-empty oad-muted', attrs: { hidden: true } });
  const element = h('div', { class: 'oad-c-list' }, ul, empty);
  const headline = labelHeadline(ctx);
  const items = new Map<string, HTMLElement>();
  let selectable = false;
  let place: { key: string; place: Place } | null = null;

  const pick = (li: HTMLElement): void => {
    const index = Number(li.getAttribute('data-index'));
    if (selectable && Number.isInteger(index)) void ctx.event('select', { index });
  };
  // An item moved here, from another list or from elsewhere in this one: raised through this list's own node, and answered by the app. The place is given only to a list a person orders.
  const take = (from: string, id: string, index?: number): Promise<boolean> =>
    ctx.event('move', index === undefined ? { from, id } : { from, id, index }).then((r) => r?.ok === true);
  const moves = (node: ViewNode, instances: readonly { id: string }[]): void => {
    const offer = listMoveOffer(node);
    if (offer === null) {
      place?.place.dispose();
      place = null;
      return;
    }
    if (place !== null && place.key !== node.key) {
      place.place.dispose();
      place = null;
    }
    place ??= { key: node.key, place: movesOf(ctx.overlays).place(node.key) };
    const to = offer.to.map((t) => ({ place: t.list, label: t.label }));
    const movable: MovableItem[] = [];
    for (const it of offer.items) {
      const li = items.get(it.id);
      // An item is named by its first line of text, read by the moves; its position names it only when it shows no text.
      if (li !== undefined) movable.push({ key: it.id, element: li, name: '', position: it.position, to });
    }
    // Every item drawn, those held in place among them, in the order of the list: the places a move counts.
    const drawn = instances.map((i) => items.get(i.id)).filter((li): li is HTMLElement => li !== undefined);
    place.place.set({ element, container: ul, items: movable, drawn, reorder: offer.reorderable, take });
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
      // As the app's card, the head shows the view's title as the page's heading; the label stays the accessible name.
      const cardTitle = ctx.card?.() ?? null;
      setAttr(ul, 'aria-label', ownName(label, cardTitle));
      headline.update(node, cardTitle ?? label, element, cardTitle !== null);
      setAttr(element, 'data-app-card', cardTitle !== null);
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
      showEmpty(ctx, empty, node, 'Nothing to show yet.');
      setAttr(empty, 'hidden', !isEmpty);
      setAttr(ul, 'hidden', isEmpty);
      moves(node, instances);
    },
    dispose() {
      place?.place.dispose();
      place = null;
      headline.dispose();
    },
  };
};

interface Column {
  field: string;
  label: string;
  format: string;
  currency: string | undefined;
  sortable: boolean;
  /** The decimals the column's numbers share (`columnDigits`). */
  digits?: number;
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

/** Text cells longer than this keep their full text in a tooltip, since the cell shows at most two lines. */
const LONG_CELL = 80;

/**
 * A table, drawn as a data grid: one box with a pinned header row, rows
 * with hairline separators, and one compact paging line under it. It stays
 * a real table for assistive technology. Sortable column headings are
 * buttons inside headers carrying `aria-sort`. When rows can be picked (the
 * author handles `select`, binds the selection or allows several) the table
 * takes the grid role and each row carries `aria-selected`: with single
 * selection the whole row is the target and takes focus (Enter or Space
 * picks it, the arrow keys, Home and End move between rows); with multiple
 * selection a slim column of checkboxes is added as well. Cells are drawn by
 * their column's format: numbers right-aligned in tabular figures, dates in
 * a compact form, booleans as a mark with words for assistive technology,
 * and `custom` cells by the cell slot. On a narrow screen the grid scrolls
 * sideways inside its box with the first column pinned.
 */
export const table: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const caption = h('caption', { class: 'oad-c-table-caption oad-visually-hidden' });
  const headRow = h('tr', null);
  const thead = h('thead', null, headRow);
  const tbody = h('tbody', null);
  const tableEl = h('table', { class: 'oad-c-table-grid' }, caption, thead, tbody);
  const wrap = h('div', { class: 'oad-c-table-wrap' }, tableEl);
  const empty = h('p', { class: 'oad-c-empty', attrs: { hidden: true } });
  const prev = h('button', { class: 'oad-btn oad-icon-btn', attrs: { type: 'button', 'data-action': 'previous-page', 'aria-label': 'Previous page' } }, ctx.icon('back'));
  const next = h('button', { class: 'oad-btn oad-icon-btn', attrs: { type: 'button', 'data-action': 'next-page', 'aria-label': 'Next page' } }, ctx.icon('forward'));
  const pageText = h('span', { class: 'oad-c-pager-text', attrs: { 'aria-live': 'polite' } });
  const pager = h('nav', { class: 'oad-c-pager', attrs: { hidden: true } }, pageText, prev, next);
  const box = h('div', { class: 'oad-c-table-box' }, wrap, empty, pager);
  const element = h('div', { class: 'oad-c-table' }, box);
  const headline = labelHeadline(ctx);
  const heads = new Map<string, HTMLElement>();
  const rows = new Map<string, HTMLElement>();
  const drawn = new WeakMap<HTMLElement, string>();
  let selectable = false;
  let multiple = false;
  let page = 1;

  const goTo = (p: number): void => {
    if (ctx.can('page')) void ctx.event('page', { page: p });
    else if (ctx.canWrite('page')) void ctx.input('page', p);
  };
  prev.addEventListener('click', () => goTo(page - 1));
  next.addEventListener('click', () => goTo(page + 1));

  // A grid that scrolls sideways shows a soft shadow at the side that has more.
  const edges = (): void => {
    const max = wrap.scrollWidth - wrap.clientWidth;
    const at = Math.abs(wrap.scrollLeft);
    setAttr(box, 'data-more-end', max > 2 && at < max - 2);
    setAttr(box, 'data-more-start', max > 2 && at > 2);
  };
  wrap.addEventListener('scroll', edges, { passive: true });
  const Observer = (ctx.document.defaultView as unknown as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver;
  const observer = Observer === undefined ? undefined : new Observer(() => edges());
  observer?.observe(wrap);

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
  /** Moves focus to a row (single selection) or its checkbox (multiple). */
  const focusRow = (tr: Element | null | undefined): void => {
    if (tr === null || tr === undefined) return;
    const target = multiple ? (tr.querySelector('.oad-c-row-pick') as HTMLElement | null) : (tr as HTMLElement);
    if (target === null) return;
    if (!multiple) for (const r of Array.from(tbody.children)) setAttr(r, 'tabindex', r === tr ? 0 : -1);
    target.focus();
  };
  tbody.addEventListener('keydown', (event) => {
    if (!selectable) return;
    const t = event.target as HTMLElement;
    const onRow = !multiple && t.localName === 'tr' && t.parentElement === tbody;
    const onBox = multiple && t.classList.contains('oad-c-row-pick');
    if (!onRow && !onBox) return;
    const tr = (onRow ? t : t.closest('tr')) as HTMLElement | null;
    if (tr === null) return;
    if (event.key === 'Enter' || (onRow && event.key === ' ')) {
      event.preventDefault();
      pick(tr);
      return;
    }
    const list = Array.from(tbody.children);
    const at = list.indexOf(tr);
    const to = event.key === 'ArrowDown' ? list[at + 1] : event.key === 'ArrowUp' ? list[at - 1] : event.key === 'Home' ? list[0] : event.key === 'End' ? list[list.length - 1] : undefined;
    if (to !== undefined) {
      event.preventDefault();
      focusRow(to);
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
      multiple = node.props['selection'] === 'multiple';
      selectable = ctx.can('select') && (ctx.handles('select') || node.writable['selected'] === 'bound' || multiple);
      const label = labelOf(node);
      // As the app's card, the head shows the view's title as the page's heading; the label stays the accessible name.
      const cardTitle = ctx.card?.() ?? null;
      showOrdered(ctx.e, caption, label, knownDirection(node, '/label'));
      setAttr(caption, 'hidden', ownName(label, cardTitle) === null);
      setAttr(pager, 'aria-label', label === '' ? 'Pages' : `Pages of ${exactString(label, 300)}`);
      headline.update(node, cardTitle ?? label, element, cardTitle !== null);
      setAttr(element, 'data-app-card', cardTitle !== null);
      setAttr(element, 'data-selectable', selectable);
      setAttr(element, 'data-multiple', selectable && multiple);
      setAttr(element, 'data-disabled', node.disabled);
      setAttr(tableEl, 'role', selectable ? 'grid' : null);
      setAttr(tableEl, 'aria-multiselectable', selectable && multiple ? 'true' : null);
      setAttr(tableEl, 'aria-readonly', selectable ? 'true' : null);
      // A table that is the main content of its view, not one inside a card, a dialog or an item, scrolls inside its own box.
      setAttr(element, 'data-main', !ctx.ancestors().some((a) => a.control === `${CORE}dialog` || a.control === `${CORE}list` || a.control === `${CORE}table` || (a.control === `${CORE}group` && a.props['emphasis'] === 'high')));

      const firstField = columns[0]?.field;
      const headItems: { id: string; item: Column | null }[] = selectable && multiple ? [{ id: '\u0000pick', item: null }] : [];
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
          setAttr(th, 'data-first', c.field === firstField);
          const sorted = c.field === sortField ? (sortDir === 'desc' ? 'descending' : 'ascending') : null;
          const canSort = c.sortable && ctx.can('sort');
          setAttr(th, 'aria-sort', canSort || sorted !== null ? (sorted ?? 'none') : null);
          setAttr(th, 'data-sortable', canSort);
          // The heading's button is kept across updates, so focus stays on it after sorting.
          let b = th.querySelector<HTMLButtonElement>('button.oad-c-sort');
          if (canSort && b === null) {
            b = h('button', { class: 'oad-c-sort', attrs: { type: 'button' } }, h('span', { class: 'oad-c-sort-label' }), h('span', { class: 'oad-c-sort-mark', attrs: { 'aria-hidden': 'true' } }));
            const button = b;
            button.addEventListener('click', () => {
              const f = th.getAttribute('data-field');
              const direction = button.getAttribute('data-next') === 'desc' ? 'desc' : 'asc';
              if (f !== null) void ctx.event('sort', { field: f, direction });
            });
            th.replaceChildren(b);
          } else if (!canSort && (b !== null || th.firstElementChild === null)) {
            b = null;
            th.replaceChildren(h('span'));
          }
          setAttr(th, 'data-field', c.field);
          if (b !== null) {
            showOrdered(ctx.e, b.querySelector('.oad-c-sort-label') as HTMLElement, c.label);
            const mark = b.querySelector('.oad-c-sort-mark') as HTMLElement;
            const shown = sorted === 'ascending' ? 'up' : sorted === 'descending' ? 'down' : 'none';
            if (mark.getAttribute('data-sort') !== shown) {
              mark.replaceChildren();
              const svg = ctx.icon(shown === 'none' ? 'sort' : shown);
              if (svg !== null) mark.append(svg);
              setAttr(mark, 'data-sort', shown);
            }
            setAttr(b, 'data-next', sorted === 'ascending' ? 'desc' : 'asc');
            b.disabled = node.disabled;
          } else showOrdered(ctx.e, th.firstElementChild as HTMLElement, c.label);
        },
        () => {},
      );

      const shown = rowsOf(node);
      const cells = new Map(slot(node, 'cell').map((i) => [i.id, i.nodes]));
      // Numbers in one column share their decimals, so they line up and money in it reads alike.
      for (const c of columns) {
        const digits = columnDigits(c.format, shown.map((r) => r.cells.find((x) => x.field === c.field)?.value));
        if (digits !== undefined) c.digits = digits;
      }
      const byField = new Map(columns.map((c) => [c.field, c]));
      // One row takes focus at a time: the selected one, otherwise the first.
      const focusId = selectable && !multiple ? (shown.find((r) => r.selected) ?? shown[0])?.id : undefined;
      const active = tbody.contains(tbody.ownerDocument.activeElement) || tbody.contains((tbody.getRootNode() as Document | ShadowRoot).activeElement ?? null);
      keyed(
        tbody,
        rows,
        shown.map((r) => ({ id: r.id, item: r })),
        () => h('tr', null),
        (tr, row) => {
          setAttr(tr, 'data-index', row.index);
          setAttr(tr, 'data-selected', row.selected);
          setAttr(tr, 'aria-selected', selectable ? (row.selected ? 'true' : 'false') : null);
          // While focus is on a row it stays where it is; otherwise the selected or first row is the one to Tab to.
          if (!selectable || multiple) setAttr(tr, 'tabindex', null);
          else if (!active) setAttr(tr, 'tabindex', row.id === focusId ? 0 : -1);
          else if (!tr.hasAttribute('tabindex')) setAttr(tr, 'tabindex', -1);
          const tdMap = new Map<string, HTMLElement>();
          for (const td of Array.from(tr.children) as HTMLElement[]) tdMap.set(td.getAttribute('data-cell') ?? '', td);
          const items: { id: string; item: { cell: Row['cells'][number] | null } }[] = selectable && multiple ? [{ id: '\u0000pick', item: { cell: null } }] : [];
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
                const pickBox = h('input', { class: 'oad-c-row-pick', attrs: { type: 'checkbox' } });
                pickBox.addEventListener('change', () => {
                  // The checkbox shows the tree's selection until the session answers.
                  pickBox.checked = tr.getAttribute('data-selected') !== null;
                  pick(tr);
                });
                td.append(pickBox);
              }
              return td;
            },
            (td, { cell }) => {
              if (cell === null) {
                const pickBox = td.querySelector('input') as HTMLInputElement;
                pickBox.checked = row.selected;
                pickBox.disabled = node.disabled;
                const name = firstText === undefined ? `row ${row.index + 1}` : formatCell(ctx, firstText.value, byField.get(firstText.field)?.format ?? 'text', byField.get(firstText.field)?.currency).slice(0, 80);
                setAttr(pickBox, 'aria-label', `Select ${exactString(name, 80)}`);
                return;
              }
              const col = byField.get(cell.field) as Column;
              setAttr(td, 'data-label', col.label);
              setAttr(td, 'data-numeric', NUMERIC.has(col.format));
              setAttr(td, 'data-format', col.format);
              setAttr(td, 'data-first', col.field === firstField);
              if (cell.slot !== null) {
                const nodes = cells.get(cell.slot);
                if (nodes !== undefined) {
                  if (drawn.has(td)) {
                    drawn.delete(td);
                    td.replaceChildren();
                  }
                  ctx.children(td, nodes);
                  return;
                }
              }
              ctx.children(td, []);
              drawCell(td, cell.value, col);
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
      showEmpty(ctx, empty, node, 'No rows to show.');
      setAttr(empty, 'hidden', !isEmpty);
      setAttr(tbody, 'hidden', isEmpty);

      page = fieldNum(d, 'page') ?? 1;
      const pageCount = field(d, 'pageCount');
      const pageSize = fieldNum(d, 'pageSize');
      const total = fieldNum(d, 'total');
      const known = typeof pageCount === 'number' && Number.isFinite(pageCount);
      const paged = (known && (pageCount as number) > 1) || (pageCount === null && pageSize !== undefined);
      const canPage = ctx.can('page') || ctx.canWrite('page');
      setAttr(pager, 'hidden', !paged);
      showHostWords(ctx.e, pageText, pagerWords(ctx, page, pageSize, shown.length, total ?? (known && pageSize === undefined ? count : undefined)));
      prev.disabled = !canPage || page <= 1;
      next.disabled = !canPage || (known ? page >= (pageCount as number) : pageSize === undefined || shown.length < pageSize);
      ctx.afterPaint(edges);
    },
    dispose() {
      observer?.disconnect();
      headline.dispose();
    },
  };

  /** A cell's value by its column's format. Everything is text: nothing from the value becomes markup. */
  function drawCell(td: HTMLElement, value: unknown, col: Column): void {
    // The locale is part of what was drawn: the same value is written anew when the language the app is shown in changes.
    const sig = JSON.stringify([value ?? null, col.format, col.currency ?? null, col.digits ?? null, ctx.format.locale]);
    if (drawn.get(td) === sig) return;
    drawn.set(td, sig);
    const t = formatCell(ctx, value, col.format, col.currency ?? ctx.currency, col.digits);
    if (t === '') {
      td.replaceChildren(h('span', { class: 'oad-visually-hidden', attrs: { lang: 'en' } }, 'none'));
      return;
    }
    if (col.format === 'boolean' && (value === true || value === false)) {
      // A mark for yes and nothing for no, with the word for assistive technology.
      td.replaceChildren(value ? h('span', { class: 'oad-c-cell-yes', attrs: { 'aria-hidden': 'true' } }, ctx.icon('check')) : '', h('span', { class: 'oad-visually-hidden', attrs: { lang: 'en' } }, t));
      return;
    }
    if ((col.format === 'date' || col.format === 'datetime') && typeof value === 'string') {
      const short = ctx.format.shortDate(value, col.format);
      td.replaceChildren(h('time', { attrs: { datetime: value.slice(0, 40), title: t } }, ordered(ctx.e, short)));
      return;
    }
    if (col.format === 'text' || col.format === 'custom') {
      // Short text stays on one line; long text wraps to at most two.
      setAttr(td, 'data-long', [...t].length > 32);
      td.replaceChildren(h('span', { class: 'oad-c-cell-text', attrs: { title: [...t].length > LONG_CELL ? t.slice(0, 1000) : null } }, ordered(ctx.e, t)));
      return;
    }
    // A number, an amount or a date the host formatted, in one piece.
    td.replaceChildren(ordered(ctx.e, t));
  }
};

/** The text a list or table shows when it is empty: the app's own words, or the host's when it gives none. */
function showEmpty(ctx: RenderContext, el: HTMLElement, node: ViewNode, fallback: string): void {
  const own = text(node, 'empty', 500);
  if (own === '') showHostWords(ctx.e, el, fallback);
  else showOrdered(ctx.e, el, own, knownDirection(node, '/empty'));
}

/** "1 to 50 of 2,847", or "51 to 100" when the total is not known. */
function pagerWords(ctx: RenderContext, page: number, pageSize: number | undefined, shown: number, total: number | undefined): string {
  if (pageSize === undefined) return total === undefined ? `Page ${ctx.format.number(page)}` : `${ctx.format.number(total)} rows`;
  if (shown === 0) return total === undefined ? `Page ${ctx.format.number(page)}` : `None of ${ctx.format.number(total)}`;
  const from = (page - 1) * pageSize + 1;
  const to = from + shown - 1;
  const range = `${ctx.format.number(from)} to ${ctx.format.number(to)}`;
  return total === undefined ? range : `${range} of ${ctx.format.number(total)}`;
}
