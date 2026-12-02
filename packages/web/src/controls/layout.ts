/**
 * Layout controls: stack, grid, group, tabs, divider and dialog. Spacing,
 * alignment and emphasis are realized through token custom properties in
 * the base stylesheet; the renderers only set data attributes from fixed
 * word lists.
 */
import { setAttr, setStyle } from '../dom.ts';
import { knownDirection, showHostWords, showOrdered } from '../text-order.ts';
import type { ViewNode } from '@openappdefinition/view';
import type { ControlRenderer } from '../paint/types.ts';
import { bool, field, fieldNum, int, oneOf } from '../paint/tree.ts';
import { CORE, arrowMove, keyed, labelOf, setText, text } from './common.ts';
import { cardHeading, headerActions, ownName, place } from './header.ts';

const SPACING = ['small', 'medium', 'large'] as const;
const EMPHASIS = ['high', 'medium', 'low'] as const;

export const stack: ControlRenderer = (ctx) => {
  const element = ctx.e.h('div', { class: 'oad-c-stack' });
  return {
    element,
    update(node) {
      setAttr(element, 'data-direction', oneOf(node.props['direction'], ['vertical', 'horizontal'], 'vertical'));
      setAttr(element, 'data-gap', oneOf(node.props['gap'], SPACING, 'medium'));
      setAttr(element, 'data-align', oneOf(node.props['align'], ['start', 'center', 'end', 'stretch'], 'stretch'));
      // The first child of a row takes the room that is left, unless an each repeats it: repeated siblings come from one
      // node of the definition, so they share its pointer, and are drawn alike.
      const [first, second] = node.children;
      setAttr(element, 'data-first-repeated', first !== undefined && second !== undefined && first.pointer !== '' && first.pointer === second.pointer && first.part.join('/') === second.part.join('/'));
      ctx.children(element, node.children);
    },
  };
};

export const grid: ControlRenderer = (ctx) => {
  const element = ctx.e.h('div', { class: 'oad-c-grid' });
  return {
    element,
    update(node) {
      const columns = Math.min(6, Math.max(1, int(node.props, 'columns') ?? 2));
      setStyle(element, '--oad-grid-columns', columns);
      setAttr(element, 'data-columns', columns);
      setAttr(element, 'data-gap', oneOf(node.props['gap'], SPACING, 'medium'));
      ctx.children(element, node.children);
    },
  };
};

export type Emphasis = (typeof EMPHASIS)[number];

/**
 * How a group is drawn, decided in this one place. High emphasis is a card,
 * and a card never sits inside another box: a group that asks for high
 * emphasis inside a group that asks for it too (at any depth), or inside an
 * in-app dialog, is drawn as a titled section (medium) instead. The
 * outermost group that asks for a card always gets one, so every nested
 * request is answered by a box that is already there. `ancestors` are the
 * enclosing nodes, nearest first.
 */
export function groupEmphasis(requested: unknown, ancestors: readonly ViewNode[]): Emphasis {
  const asked = oneOf(requested, EMPHASIS, 'medium');
  if (asked !== 'high') return asked;
  const boxed = ancestors.some((a) => a.control === `${CORE}dialog` || (a.control === `${CORE}group` && a.props['emphasis'] === 'high'));
  return boxed ? 'medium' : 'high';
}

export const group: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const level = Math.min(4, 2 + ctx.depth(`${CORE}group`) + ctx.depth(`${CORE}dialog`));
  const headingId = ctx.id('group');
  const heading = h(`h${level}` as 'h2', { class: 'oad-c-group-title', attrs: { id: headingId } });
  const description = h('p', { class: 'oad-muted oad-c-group-description' });
  const head = h('div', { class: 'oad-c-group-head' }, heading, description);
  const body = h('div', { class: 'oad-c-group-body' });
  const element = h('section', { class: 'oad-c-group' }, head, body);
  // The section's actions share the title's line; the description stays under it.
  const actions = headerActions(ctx, () => (heading.hidden ? null : heading));
  return {
    element,
    update(node) {
      // As the app's card, the group is drawn as a card of high emphasis headed by the view's title, the page's
      // heading; its own title stays its accessible name.
      const cardTitle = ctx.card?.() ?? null;
      const card = cardTitle !== null;
      const own = text(node, 'title', 300);
      const title = cardTitle ?? own;
      const desc = text(node, 'description', 1000);
      showOrdered(ctx.e, heading, title, cardTitle === undefined || cardTitle === null ? knownDirection(node, '/title') : undefined);
      showOrdered(ctx.e, description, desc, knownDirection(node, '/description'));
      setAttr(heading, 'hidden', title === '');
      setAttr(description, 'hidden', desc === '');
      const acts = actions.update(node, title);
      place(actions, head, heading, acts);
      head.classList.toggle('oad-c-headline', acts);
      setAttr(head, 'hidden', title === '' && desc === '' && !acts);
      cardHeading(heading, card);
      const name = card ? ownName(own, cardTitle) : null;
      setAttr(element, 'aria-labelledby', card || title === '' ? null : headingId);
      setAttr(element, 'aria-label', name);
      setAttr(element, 'role', !card && title === '' ? 'group' : null);
      const emphasis = card ? 'high' : groupEmphasis(node.props['emphasis'], ctx.ancestors());
      setAttr(element, 'data-emphasis', emphasis);
      setAttr(element, 'data-app-card', card);
      setAttr(element, 'data-asked', card || oneOf(node.props['emphasis'], EMPHASIS, 'medium') === emphasis ? null : 'high');
      ctx.children(body, node.children);
    },
    dispose() {
      actions.dispose();
    },
  };
};

export const divider: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const labelEl = h('span', { class: 'oad-c-divider-label' });
  const element = h('div', { class: 'oad-c-divider', attrs: { role: 'separator' } }, labelEl);
  return {
    element,
    update(node) {
      const label = text(node, 'label', 200);
      showOrdered(ctx.e, labelEl, label, knownDirection(node, '/label'));
      setAttr(labelEl, 'hidden', label === '');
      setAttr(element, 'aria-label', label === '' ? null : label);
      setAttr(element, 'data-labelled', label !== '');
    },
  };
};

export const tabs: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const tablist = h('div', { class: 'oad-c-tablist', attrs: { role: 'tablist' } });
  const panelId = ctx.id('tabpanel');
  const panel = h('div', { class: 'oad-c-tabpanel', attrs: { role: 'tabpanel', id: panelId, tabindex: 0 } });
  const element = h('div', { class: 'oad-c-tabs' }, tablist, panel);
  const buttons = new Map<string, HTMLElement>();
  let selected = 0;
  let count = 0;

  const choose = (index: number): void => {
    if (index === selected || index < 0 || index >= count) return;
    if (ctx.can('change')) void ctx.event('change', { value: index });
    else void ctx.input('selected', index);
  };
  const focusTab = (index: number): void => {
    const b = tablist.children[index] as HTMLElement | undefined;
    b?.focus();
  };
  tablist.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    const index = Array.prototype.indexOf.call(tablist.children, target);
    if (index < 0) return;
    const next = arrowMove(event, index, count, 'horizontal', ctx.direction() === 'rtl');
    if (next === undefined) return;
    event.preventDefault();
    focusTab(next);
    // Selection follows focus, as the tabs pattern recommends when a panel shows without delay.
    choose(next);
  });

  return {
    element,
    update(node) {
      const d = node.display;
      const list = Array.isArray(field(d, 'tabs')) ? (field(d, 'tabs') as unknown[]) : [];
      count = list.length;
      selected = fieldNum(d, 'selected') ?? int(node.props, 'selected') ?? 0;
      const label = text(node, 'label', 200);
      setAttr(tablist, 'aria-label', label === '' ? null : label);
      const items = list.map((t, i) => ({ id: String(i), item: { index: i, label: typeof field(t, 'label') === 'string' ? (field(t, 'label') as string) : '' } }));
      keyed(
        tablist,
        buttons,
        items,
        () => {
          const b = h('button', { class: 'oad-c-tab', attrs: { type: 'button', role: 'tab', id: ctx.id('tab'), 'aria-controls': panelId } });
          b.addEventListener('click', () => choose(Number(b.getAttribute('data-index'))));
          return b;
        },
        (b, t) => {
          setAttr(b, 'data-index', t.index);
          const on = t.index === selected;
          setAttr(b, 'aria-selected', on ? 'true' : 'false');
          setAttr(b, 'tabindex', on ? 0 : -1);
          (b as HTMLButtonElement).disabled = node.disabled;
          if (t.label.trim() === '') showHostWords(ctx.e, b, `Tab ${t.index + 1}`);
          else showOrdered(ctx.e, b, t.label.slice(0, 120));
          if (on) setAttr(panel, 'aria-labelledby', b.id);
        },
        () => {},
      );
      setAttr(panel, 'hidden', count === 0);
      ctx.children(panel, node.children);
    },
  };
};

/**
 * A dialog drawn inside the app region, never in the browser's top layer, so
 * it can never cover a host dialog. While it is open the rest of the view is
 * inert and focus stays inside it. Its place in the tree holds an empty,
 * hidden anchor; the dialog itself is drawn in the overlay layer.
 */
export const dialog: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const titleId = ctx.id('dialog-title');
  const title = h('h2', { class: 'oad-h3 oad-grow', attrs: { id: titleId, tabindex: -1 } });
  const close = h('button', { class: 'oad-btn oad-btn--quiet oad-icon-btn', attrs: { type: 'button', 'aria-label': 'Close' } }, ctx.icon('close'));
  const body = h('div', { class: 'oad-c-dialog-body oad-stack' });
  const panel = h('div', { class: 'oad-c-dialog', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId } }, h('div', { class: 'oad-c-dialog-head' }, title, close), body);
  const overlay = h('div', { class: 'oad-c-dialog-overlay' }, panel);
  const element = h('span', { class: 'oad-c-dialog-anchor', attrs: { hidden: true, 'data-oad-self-hidden': true } });
  let end: (() => void) | undefined;

  const dismissible = (): boolean => ctx.node().props['dismissible'] !== false && ctx.can('dismiss');
  const dismiss = (): void => {
    if (dismissible()) void ctx.event('dismiss', {});
  };
  close.addEventListener('click', dismiss);
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
  });

  const hide = (): void => {
    if (end !== undefined) {
      const stop = end;
      end = undefined;
      overlay.remove();
      stop();
    }
  };

  return {
    element,
    update(node) {
      const open = (bool(node.props, 'open') || field(node.display, 'open') === true) && !node.hidden;
      showOrdered(ctx.e, title, labelOf(node, 'Dialog'), knownDirection(node, '/title'));
      setAttr(close, 'hidden', !dismissible());
      ctx.children(body, open ? node.children : []);
      if (open && end === undefined) {
        ctx.overlays.append(overlay);
        end = ctx.modal(overlay);
        ctx.afterPaint(() => {
          if (end === undefined) return;
          title.focus({ preventScroll: true });
          panel.scrollIntoView?.({ block: 'nearest' });
        });
      } else if (!open) hide();
    },
    dispose() {
      hide();
    },
  };
};
