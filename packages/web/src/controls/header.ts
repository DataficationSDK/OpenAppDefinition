/**
 * The `actions` slot of a control that draws a header of its own (group,
 * chart, table, list, canvas and diagram) and of an alert: what a person can do with
 * that one control, drawn after its title and before its content.
 *
 * The slot's node is drawn by the painter like any other, inside a group
 * named for the control ("Actions for Revenue"), so assistive technology
 * reads the actions as the control's own and Tab reaches each of them. The
 * group stays on the line of the title, at its trailing end and centred on
 * the title's first line, with a height of one line of the title so the
 * header is no taller than without it. When the actions take more than half
 * of the line, the line wraps and they go under the title, at its start; a
 * watcher of the line's size marks them `data-wrapped` while they share the
 * title's columns, so they take their own height there. The mark never
 * changes the room the actions take on the line, so it cannot move them back
 * beside the title. A control without a title draws them alone, at the
 * trailing end (`data-alone`).
 *
 * A control takes the slot by declaring it in its contract, drawing its
 * title and the `element` here as siblings in one line container that has
 * the class `oad-c-headline`, and calling `update` with its node and title.
 */
import { exactString, setAttr } from '../dom.ts';
import { showOrdered } from '../text-order.ts';
import type { ViewNode } from '@openappdefinition/view';
import type { RenderContext } from '../paint/types.ts';
import { slot } from '../paint/tree.ts';

/** The name of the slot, the same for every control that has one. */
export const ACTIONS_SLOT = 'actions';

/**
 * Options drawn in a row that need more than one line share the lines
 * evenly, in columns, so that none is left alone on the last line: four
 * that would wrap as three and one are drawn as two and two.
 */
export function balance(box: HTMLElement): void {
  box.style.removeProperty('display');
  box.style.removeProperty('grid-template-columns');
  const items = Array.from(box.children).filter((c) => c.getClientRects().length > 0);
  const lines = new Set(items.map((c) => Math.round(c.getBoundingClientRect().top))).size;
  if (lines < 2) return;
  box.style.setProperty('display', 'grid');
  box.style.setProperty('grid-template-columns', `repeat(${Math.ceil(items.length / lines)}, minmax(0, max-content))`);
}

/** The nodes of a node's actions slot, as the presenter filled it (once). */
export function actionNodes(node: ViewNode): ViewNode[] {
  return slot(node, ACTIONS_SLOT).flatMap((i) => (Array.isArray(i.nodes) ? i.nodes : []));
}

export interface Actions {
  /** The group the actions are drawn in. The control places it after its title. */
  readonly element: HTMLElement;
  /**
   * Draws the slot's nodes and names the group for the control's title.
   * Returns whether there are actions to show; the control leaves the
   * element out of its drawing when there are none.
   */
  update(node: ViewNode, title: string): boolean;
  /** Stops watching the line. */
  dispose(): void;
}

/**
 * The actions of one control. `title` gives the element the actions share a
 * line with, when the control shows a title; the actions are marked
 * `data-wrapped` while they sit below it.
 */
export function headerActions(ctx: RenderContext, title: () => Element | null): Actions {
  const element = ctx.e.h('div', { class: 'oad-c-actions', attrs: { role: 'group' } });
  const View = (ctx.document.defaultView as unknown as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver;
  let observer: ResizeObserver | undefined;
  let watched: Element | null = null;

  const measure = (): void => {
    if (!element.isConnected || element.hidden) return;
    for (const box of Array.from(element.querySelectorAll<HTMLElement>('.oad-c-options'))) balance(box);
    const t = title();
    if (t === null) return;
    // On one line the actions sit beside the title; wrapped, they sit under it and share its columns. The line
    // decides where they go from the room they take on it, and their style while wrapped changes their height,
    // their space above and their offset (a relative one, which takes no room), never that room, so the answer
    // does not depend on the mark it sets: the same line always ends in the same place.
    const a = element.getBoundingClientRect();
    const b = t.getBoundingClientRect();
    const wrapped = a.width > 0 && b.width > 0 && a.left < b.right - 1 && a.right > b.left + 1;
    setAttr(element, 'data-wrapped', wrapped);
  };
  const watch = (): void => {
    const line = element.parentElement;
    if (View === undefined || line === watched) return;
    observer?.disconnect();
    watched = line;
    if (line === null) return;
    observer = new View(() => measure());
    observer.observe(line);
  };

  return {
    element,
    update(node, titleText) {
      const nodes = actionNodes(node);
      ctx.children(element, nodes);
      const shown = nodes.length > 0;
      const name = exactString(titleText, 200);
      setAttr(element, 'aria-label', name === '' ? 'Actions' : `Actions for ${name}`);
      setAttr(element, 'data-alone', title() === null);
      if (shown) {
        ctx.afterPaint(() => {
          watch();
          measure();
        });
      }
      return shown;
    },
    dispose() {
      observer?.disconnect();
      observer = undefined;
      watched = null;
    },
  };
}

/**
 * Puts the actions element in its place, or takes it out: after `after`
 * inside `line` when `shown`, nowhere otherwise, so a control without
 * actions is drawn exactly as it was.
 */
export function place(actions: Actions, line: HTMLElement, after: Element | null, shown: boolean): void {
  const el = actions.element;
  if (!shown) {
    if (el.parentNode !== null) el.remove();
    return;
  }
  if (el.parentNode !== line || el.previousSibling !== after) line.insertBefore(el, after === null ? line.firstChild : after.nextSibling);
}

/**
 * Marks the element that shows a control's title as the page's heading of
 * level 1 while the control is the app's card (`RenderContext.card`), and
 * takes the mark away otherwise. A heading element keeps its tag and takes
 * the level. The heading can take the focus, as a view's title can, for the
 * moment a view opens.
 */
export function cardHeading(el: HTMLElement, card: boolean): void {
  const native = /^H[1-6]$/.test(el.tagName);
  setAttr(el, 'role', card && !native ? 'heading' : null);
  setAttr(el, 'aria-level', card ? 1 : null);
  setAttr(el, 'tabindex', card ? -1 : null);
  setAttr(el, 'data-card-heading', card);
}

/**
 * The accessible name a control that is the app's card keeps: its own label,
 * or none where the label says what the heading just above it says, so that
 * the same words are not heard twice in a row.
 */
export function ownName(label: string, cardTitle: string | null): string | null {
  if (label === '') return null;
  return cardTitle !== null && label.trim() === cardTitle.trim() ? null : label;
}

export interface Headline {
  /**
   * Draws the line at the top of `container` when the node has actions, or
   * always when `card` is set (the control is the app's card, and the title
   * is the page's heading), and takes it away otherwise.
   */
  update(node: ViewNode, title: string, container: HTMLElement, card?: boolean): void;
  dispose(): void;
}

/**
 * A header line for a control that shows its label only as its accessible
 * name (table, list and canvas): with actions, the label is shown as the
 * title of a line of its own above the content, with the actions at its end;
 * without them nothing is added.
 */
export function labelHeadline(ctx: RenderContext): Headline {
  const { h } = ctx.e;
  const titleEl = h('div', { class: 'oad-c-head-title' });
  const line = h('div', { class: 'oad-c-head oad-c-headline' }, titleEl);
  const actions = headerActions(ctx, () => (titleEl.hidden ? null : titleEl));
  return {
    update(node, title, container, card = false) {
      const has = actionNodes(node).length > 0 || card;
      showOrdered(ctx.e, titleEl, title);
      setAttr(titleEl, 'hidden', title === '');
      cardHeading(titleEl, card);
      if (has && line.parentNode !== container) container.insertBefore(line, container.firstChild);
      const shown = actions.update(node, title);
      place(actions, line, titleEl, shown);
      if (!shown && !card && line.parentNode !== null) line.remove();
    },
    dispose() {
      actions.dispose();
    },
  };
}
