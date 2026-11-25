/**
 * The main navigation (core.md section 12.2, "Main navigation"): which of
 * the sections the definition's `navigation` declares are offered now, for
 * the person whose session this is, with their labels, counts and the input
 * each opens its view with, arranged in their groups. A repeated section
 * offers one section for each element of its list. The whole navigation is
 * resolved within one budget and offers at most `MAX_OFFERED` sections;
 * what either leaves out is counted, so that a painter can say there are
 * more.
 */
import type { App, EvalScope } from '@openappdefinition/runtime';
import { define, isObject, jsonEqual, own, stableText } from './json.ts';
import type { Evaluator } from './resolver.ts';
import type { HostDiagnostic, Json, NavigationGroupItem, NavigationSectionItem, ResolvedNavigation, Section } from './types.ts';

/** Most entries read from `navigation`, and most sections read from a group. */
export const MAX_ENTRIES = 12;
/** Most sections the navigation offers, counted in order. */
export const MAX_OFFERED = 200;
/**
 * The cost of resolving the whole navigation once: every expression
 * evaluated (a `when`, a label, a count, a `with`, an `each.key`) and every
 * element of a repeated section's list looked at counts one. A group's
 * heading and `when`, and the list of a repeated section, are evaluated also
 * once it is spent, so that what is left out can be counted.
 */
export const NAVIGATION_BUDGET = 2000;
/** Longest text of an element's `each` key that identifies it; a longer one identifies it by position. */
const MAX_KEY_TEXT = 200;
const MAX_LABEL = 256;
const MAX_ICON = 64;

/** What choosing an offered section opens. */
export interface SectionTarget {
  view: string;
  input: Record<string, Json>;
}

export interface NavigationInput {
  app: App;
  evaluator: Evaluator;
  /** The visit at the bottom of the navigation stack, which the current section names. */
  bottom: SectionTarget | undefined;
  /** A view's input after its defaults, checked as a `navigate` step's is, or undefined when it does not fit. */
  open(view: string, input: unknown): Record<string, Json> | undefined;
}

export interface NavigationResult {
  sections: Section[];
  navigation: ResolvedNavigation;
  /** What each offered section's key opens. */
  targets: Map<string, SectionTarget>;
  diagnostics: HostDiagnostic[];
}

/** Resolves the app's main navigation, or returns null when the app declares none. Never throws. */
export function resolveNavigation(input: NavigationInput): NavigationResult | null {
  const visual = own(own(input.app.definition, 'surfaces'), 'visual');
  const declared = own(visual, 'navigation');
  if (!Array.isArray(declared)) return null;
  const budget = { work: 0 };
  const before = input.evaluator.meter;
  input.evaluator.meter = budget;
  try {
    return new Navigation(input, own(visual, 'views'), budget).run(declared);
  } finally {
    input.evaluator.meter = before;
  }
}

class Navigation {
  private readonly sections: Section[] = [];
  private readonly targets = new Map<string, SectionTarget>();
  private readonly diagnostics: HostDiagnostic[] = [];
  private leftOut = 0;
  private bounded = false;
  private marked = false;

  private readonly input: NavigationInput;
  private readonly views: unknown;
  private readonly budget: { work: number };

  constructor(input: NavigationInput, views: unknown, budget: { work: number }) {
    this.input = input;
    this.views = views;
    this.budget = budget;
  }

  run(declared: unknown[]): NavigationResult {
    const items: ResolvedNavigation['items'] = [];
    declared.slice(0, MAX_ENTRIES).forEach((entry, i) => {
      const p = `/surfaces/visual/navigation/${i}`;
      if (!isObject(entry)) return;
      if (!Object.hasOwn(entry, 'group')) {
        const item = this.section(entry, p, String(i));
        if (item !== undefined) items.push(item);
        return;
      }
      // A group's condition and heading see the base roots only.
      if (Object.hasOwn(entry, 'when')) {
        const w = this.input.evaluator.expression(this.input.app, entry, 'when', this.scope({}));
        if (!w.ok || w.value !== true) return;
      }
      const group: NavigationGroupItem = { kind: 'group', heading: this.text(this.input.evaluator.value(this.input.app, entry, 'group', this.scope({}))) ?? '', items: [] };
      const sections = Array.isArray(entry['sections']) ? entry['sections'] : [];
      sections.slice(0, MAX_ENTRIES).forEach((section, j) => {
        // A group holds no group.
        if (!isObject(section) || Object.hasOwn(section, 'group')) return;
        const item = this.section(section, `${p}/sections/${j}`, `${i}.${j}`);
        if (item !== undefined) group.items.push(item);
      });
      // A group whose condition holds is offered with its heading, also when none of its sections is.
      items.push(group);
    });
    if (this.leftOut > 0) {
      const why = this.bounded ? `the navigation offers at most ${MAX_OFFERED} sections` : 'resolving the navigation reached its budget';
      this.diagnostics.push({ code: 'view.limit', message: `${why}; ${this.leftOut} more were left out` });
    }
    return { sections: this.sections, navigation: { items, leftOut: this.leftOut }, targets: this.targets, diagnostics: this.diagnostics };
  }

  private scope(locals: Record<string, Json>): EvalScope {
    return { locals, surface: 'visual' };
  }

  /** Whether nothing more is looked at: the bound is reached or the budget spent. */
  private full(): boolean {
    if (this.sections.length >= MAX_OFFERED) {
      this.bounded = true;
      return true;
    }
    return this.budget.work >= NAVIGATION_BUDGET;
  }

  private text(r: { ok: boolean; value?: Json }): string | undefined {
    const v = r.ok ? r.value : undefined;
    return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).slice(0, MAX_LABEL) : undefined;
  }

  /** What one declared section or repeated section offers, or undefined when it offers nothing and left nothing out. */
  private section(def: Record<string, unknown>, pointer: string, path: string): NavigationSectionItem | undefined {
    const view = def['view'];
    if (typeof view !== 'string' || !isObject(own(this.views, view))) return undefined;
    const item: NavigationSectionItem = { kind: 'section', sections: [], leftOut: 0 };
    const each = def['each'];
    if (!isObject(each)) {
      if (this.full()) {
        item.leftOut = 1;
        this.leftOut++;
        return item;
      }
      // A section that has neither each nor with is chosen by its view's name, as before sections could repeat.
      const key = Object.hasOwn(def, 'with') || this.targets.has(view) ? `@${path}` : view;
      const at = this.offer(def, view, key, {});
      if (at !== undefined) item.sections.push(at);
      return item.sections.length > 0 ? item : undefined;
    }
    // The list is evaluated also once the budget is spent, so that what is left out can be counted.
    const listed = this.input.evaluator.expression(this.input.app, each, 'in', this.scope({}));
    if (!listed.ok || !Array.isArray(listed.value)) {
      this.diagnostics.push({ code: 'view.each', message: listed.ok ? 'each.in of a main section is not a list; it offers nothing' : 'each.in of a main section could not be evaluated; it offers nothing', pointer: `${pointer}/each/in` });
      return undefined;
    }
    const list = listed.value;
    const as = typeof each['as'] === 'string' ? each['as'] : 'item';
    const indexAs = typeof each['indexAs'] === 'string' ? each['indexAs'] : 'index';
    const hasKey = typeof each['key'] === 'string';
    const seen = new Set<string>();
    let unidentified = 0;
    let index = 0;
    for (; index < list.length; index++) {
      if (this.full()) break;
      // Every element looked at costs work, also one its when then leaves out.
      this.budget.work++;
      const locals: Record<string, Json> = {};
      define(locals, as, list[index] as Json);
      define(locals, indexAs, index);
      let id = `#${index}`;
      if (hasKey) {
        const k = this.input.evaluator.expression(this.input.app, each, 'key', this.scope(locals));
        const text = k.ok && k.value !== null ? stableText(k.value) : undefined;
        if (text === undefined || text.length > MAX_KEY_TEXT || seen.has(text)) unidentified++;
        else {
          seen.add(text);
          id = `[${text}]`;
        }
      }
      const at = this.offer(def, view, `@${path}${id}`, locals);
      if (at !== undefined) item.sections.push(at);
    }
    item.leftOut = list.length - index;
    this.leftOut += item.leftOut;
    if (unidentified > 0) this.diagnostics.push({ code: 'view.key', message: `${unidentified} element(s) of a main section have no usable key or repeat an earlier one; they are identified by position`, pointer: `${pointer}/each/key` });
    return item.sections.length > 0 || item.leftOut > 0 ? item : undefined;
  }

  /** Offers one section when its `when` holds and its `with` opens its view; returns its place in `sections`. */
  private offer(def: Record<string, unknown>, view: string, key: string, locals: Record<string, Json>): number | undefined {
    const { app, evaluator } = this.input;
    const scope = this.scope(locals);
    // A when that cannot be evaluated counts as not true.
    if (Object.hasOwn(def, 'when')) {
      const w = evaluator.expression(app, def, 'when', scope);
      if (!w.ok || w.value !== true) return undefined;
    }
    // A section whose input cannot be evaluated, or does not fit its view, could not be opened, so it is not offered.
    let given: unknown = {};
    if (Object.hasOwn(def, 'with')) {
      const r = evaluator.value(app, def, 'with', scope);
      if (!r.ok) return undefined;
      given = r.value;
    }
    const opened = this.input.open(view, given);
    if (opened === undefined || this.targets.has(key)) return undefined;
    // A label that cannot be evaluated is the view's name; a count that cannot be, or is no whole number not below zero, is null.
    const label = Object.hasOwn(def, 'label') ? this.text(evaluator.value(app, def, 'label', scope)) : undefined;
    let count: number | null = null;
    if (Object.hasOwn(def, 'count')) {
      const c = evaluator.value(app, def, 'count', scope);
      if (c.ok && typeof c.value === 'number' && Number.isSafeInteger(c.value) && c.value >= 0) count = c.value;
    }
    const bottom = this.input.bottom;
    const current = !this.marked && bottom !== undefined && bottom.view === view && jsonEqual(bottom.input, opened);
    if (current) this.marked = true;
    const icon = def['icon'];
    this.sections.push({ key, view, label: label ?? view.slice(0, MAX_LABEL), icon: typeof icon === 'string' ? icon.slice(0, MAX_ICON) : null, count, current });
    this.targets.set(key, { view, input: opened });
    return this.sections.length - 1;
  }
}
