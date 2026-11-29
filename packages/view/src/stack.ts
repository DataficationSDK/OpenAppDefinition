/**
 * The navigation stack (core.md section 12.2): one entry per visit of a
 * view, each holding what belongs to that visit for as long as it is on the
 * stack. That is the view's input, its view state (which the runtime never
 * stores), the view state of the part views embedded in it, and what the
 * presenter keeps for its nodes: values of unbound bindable props, model
 * memory such as a form's attempted submit, output values last written, and
 * egress decisions. Returning to a visit still on the stack finds all of it
 * as it was left; a visit that leaves the stack takes all of it along.
 */
import type { App } from '@openappdefinition/runtime';
import { define, isObject, jsonEqual, own, toJson } from './json.ts';
import type { Json } from './types.ts';

/** The view state of one visit of a view (or of a part view embedded in one), with the inputs it was opened with. */
export class ViewStateHolder {
  readonly app: App;
  readonly view: string;
  readonly inputs: Record<string, Json>;
  /** Names of the view's declared state entries. */
  readonly names: ReadonlySet<string>;
  private values: Record<string, Json>;

  private constructor(app: App, view: string, inputs: Record<string, Json>, names: Set<string>, values: Record<string, Json>) {
    this.app = app;
    this.view = view;
    this.inputs = inputs;
    this.names = names;
    this.values = values;
  }

  /** Opens a visit: every declared entry's `initial`, evaluated by the runtime (`null` when it fails). */
  static open(app: App, view: string, inputs: Record<string, Json>): ViewStateHolder {
    const declared = own(own(own(own(app.definition, 'surfaces'), 'visual'), 'views'), view);
    const names = new Set(Object.keys(isObject(own(declared, 'state')) ? (own(declared, 'state') as object) : {}));
    let values: Record<string, Json> = {};
    if (names.size > 0) {
      try {
        const r = app.initialViewState(view, inputs);
        if (r.ok) values = toJson(r.state) as Record<string, Json>;
      } catch {
        values = {};
      }
    }
    const holder = new ViewStateHolder(app, view, inputs, names, {});
    holder.state = values;
    return holder;
  }

  get state(): Record<string, Json> {
    return this.values;
  }

  /** Replaces the view state with what the runtime returned: only declared entries, each `null` when missing. */
  set state(next: unknown) {
    const given = isObject(next) ? next : {};
    const out: Record<string, Json> = {};
    for (const name of this.names) define(out, name, Object.hasOwn(given, name) ? toJson(given[name]) : null);
    this.values = out;
  }

  /** `view` as expressions read it: the inputs and the view state side by side. */
  merged(): Record<string, Json> {
    const out: Record<string, Json> = {};
    for (const [k, v] of Object.entries(this.inputs)) define(out, k, v);
    for (const [k, v] of Object.entries(this.values)) define(out, k, v);
    return out;
  }
}

/** What the presenter keeps per node key for one visit, dropped when the node disappears. */
export class ViewStores {
  readonly local = new Map<string, Map<string, { seed: string; value: Json }>>();
  readonly memory = new Map<string, Record<string, Json>>();
  readonly egress = new Map<string, Map<string, { allowed: boolean; code: string }>>();
  readonly outputs = new Map<string, Map<string, string>>();
  /** The props each node's expressions gave at the last resolve, whose parts that are the same are given again (`toJsonShared`). */
  readonly props = new Map<string, Json>();

  prune(live: ReadonlySet<string>, usedAddresses: ReadonlyMap<string, ReadonlySet<string>>): void {
    for (const store of [this.local, this.memory, this.outputs, this.props] as Map<string, unknown>[]) {
      for (const key of [...store.keys()]) if (!live.has(key)) store.delete(key);
    }
    for (const [key, decisions] of [...this.egress]) {
      const used = usedAddresses.get(key);
      if (!live.has(key) || used === undefined) {
        this.egress.delete(key);
        continue;
      }
      for (const address of [...decisions.keys()]) if (!used.has(address)) decisions.delete(address);
    }
  }
}

/** One visit of a view on the navigation stack. */
export interface StackEntry {
  /** Unique within the session; the prefix of the keys of the visit's nodes. */
  readonly visit: number;
  readonly view: string;
  /** The input after the view's defaults. */
  readonly input: Record<string, Json>;
  readonly holder: ViewStateHolder;
  readonly stores: ViewStores;
  /** View state of the part views embedded in this visit, by the key of the part node. */
  readonly parts: Map<string, ViewStateHolder>;
}

/**
 * The stack itself. Entries are opened through `open`, which evaluates the
 * view state a visit starts with. At most `max` entries are kept; past that
 * the oldest visit above the bottom one is dropped, so navigating in a loop
 * cannot grow it and the section at the bottom stays.
 */
export class NavigationStack {
  private items: StackEntry[] = [];
  private visits = 0;
  private readonly app: App;
  private readonly max: number;

  constructor(app: App, max: number) {
    this.app = app;
    this.max = max;
  }

  get entries(): readonly StackEntry[] {
    return this.items;
  }

  get depth(): number {
    return this.items.length;
  }

  top(): StackEntry | undefined {
    return this.items[this.items.length - 1];
  }

  bottom(): StackEntry | undefined {
    return this.items[0];
  }

  has(entry: StackEntry): boolean {
    return this.items.includes(entry);
  }

  private open(view: string, input: Record<string, Json>): StackEntry {
    this.visits++;
    return { visit: this.visits, view, input, holder: ViewStateHolder.open(this.app, view, input), stores: new ViewStores(), parts: new Map() };
  }

  /**
   * A `navigate` to a named view: returns to the visit already on the stack
   * with that view and equal input, closing the views above it, or pushes a
   * new visit with fresh view state.
   */
  go(view: string, input: Record<string, Json>): 'returned' | 'pushed' {
    const at = this.items.findIndex((e) => e.view === view && jsonEqual(e.input, input));
    if (at >= 0) {
      this.items.length = at + 1;
      return 'returned';
    }
    this.items.push(this.open(view, input));
    // A full stack keeps its bottom visit (the section the person chose) and drops the oldest one above it.
    if (this.items.length > this.max) {
      const excess = this.items.length - this.max;
      this.items.splice(this.max >= 2 ? 1 : 0, excess);
    }
    return 'pushed';
  }

  /** Closes the top view. Refused (false) when it is the only one. */
  back(): boolean {
    if (this.items.length <= 1) return false;
    this.items.pop();
    return true;
  }

  /** Closes every view above `entry`. False when nothing was above it. */
  closeAbove(entry: StackEntry): boolean {
    const at = this.items.indexOf(entry);
    if (at < 0 || at === this.items.length - 1) return false;
    this.items.length = at + 1;
    return true;
  }

  /**
   * Choosing a section: when the bottom visit already is `view` with equal
   * input, returns to it and closes the views above, keeping its view state;
   * otherwise replaces the whole stack with a new visit of `view`.
   */
  choose(view: string, input: Record<string, Json>): 'returned' | 'replaced' {
    const bottom = this.items[0];
    if (bottom !== undefined && bottom.view === view && jsonEqual(bottom.input, input)) {
      this.items.length = 1;
      return 'returned';
    }
    this.replaceAll(view, input);
    return 'replaced';
  }

  /** Replaces the whole stack with a new visit of `view`. */
  replaceAll(view: string, input: Record<string, Json>): void {
    this.items = [this.open(view, input)];
  }

  /** Replaces the only view on the stack, unless it already is `view` with equal input. */
  replaceBottom(view: string, input: Record<string, Json>): void {
    const only = this.items.length === 1 ? this.items[0] : undefined;
    if (only !== undefined && only.view === view && jsonEqual(only.input, input)) return;
    this.replaceAll(view, input);
  }

  clear(): void {
    this.items = [];
  }
}
