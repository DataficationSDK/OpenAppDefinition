/**
 * A small stand-in for the presenter's session, for the look page only. It
 * serves trees built by hand from the scenes, keeps a little local state
 * (values of inputs, the page, order and selection of tables, the selected
 * tab, whether a form tried to submit) and answers the events the painter
 * sends, so the states of the controls can be seen and tried. It runs no
 * definition and loads nothing.
 */
import type { Json, Question, ResolvedDesign, ResolvedNavigation, ResolvedSurface, Section, SessionResult, ShownView, ViewNode, ViewSession } from '@openappdefinition/view';

export const CORE = 'org.openappdefinition.core';

/** Local state of a scene: values by `key.prop`. */
export class SceneState {
  private readonly values = new Map<string, unknown>();
  get<T>(key: string, prop: string, fallback: T): T {
    const k = `${key}.${prop}`;
    return this.values.has(k) ? (this.values.get(k) as T) : fallback;
  }
  set(key: string, prop: string, value: unknown): void {
    this.values.set(`${key}.${prop}`, value);
  }
}

export interface TableModel {
  key: string;
  items: Record<string, Json>[];
  columns: Record<string, Json>[];
  itemKey: string;
  selection: 'single' | 'multiple';
  pageSize: number | undefined;
}

/** What a scene gives the session: its title, its tree, and what its tables and buttons do. */
export interface SceneBuild {
  title: string;
  root: ViewNode;
  tables: TableModel[];
  /** What pressing a button (or submitting a form) does, by node key. */
  actions?: Record<string, (state: SceneState) => void>;
  /** A view opened from this one, drawn beside it as a panel when there is room. Going back closes it (`closePanel`). */
  panel?: { title: string; root: ViewNode; close: (state: SceneState) => void };
  /** The app's main sections, as the presenter offers them. */
  sections?: Section[];
  /** How the sections are arranged in groups, and how many were left out. */
  navigation?: ResolvedNavigation;
  /** Confirmations waiting for an answer, and what an answer does. */
  questions?: { question: Question; answer: (state: SceneState, yes: boolean) => void }[];
}

export type Scene = (state: SceneState) => SceneBuild;

let counter = 0;

/** A node of a core control, in the shape the presenter gives the painter. */
export function n(name: string, props: Record<string, Json> = {}, extra: Partial<ViewNode> = {}): ViewNode {
  counter++;
  const label = typeof props['label'] === 'string' ? props['label'] : typeof props['title'] === 'string' ? props['title'] : null;
  return {
    key: extra.key ?? `/look/${counter}`,
    pointer: '',
    part: [],
    id: null,
    control: `${CORE}:${name}`,
    replaced: null,
    degraded: [],
    accessibility: { role: 'generic', alternateRoles: [], label, keyboard: [] },
    variant: null,
    props,
    hidden: false,
    disabled: false,
    events: [],
    handled: [],
    writable: {},
    problems: [],
    blocked: [],
    error: null,
    display: null,
    children: [],
    slots: {},
    ...extra,
  };
}

function compare(a: Json, b: Json): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
}

/**
 * A table node with the presenter's display: the shown rows of the current
 * page in the current order, the selection, and paging facts. Cells of
 * `custom` columns are drawn by `cell`, as the cell slot would be.
 */
export function tableNode(
  state: SceneState,
  key: string,
  spec: { label: string; columns: Record<string, Json>[]; items: Record<string, Json>[]; itemKey?: string; selection?: 'single' | 'multiple'; pageSize?: number; empty?: string; disabled?: boolean; selectable?: boolean },
  cell?: (item: Record<string, Json>, column: Record<string, Json>, value: Json, slotKey: string) => ViewNode[],
): { node: ViewNode; model: TableModel } {
  const itemKey = spec.itemKey ?? 'id';
  const selection = spec.selection ?? 'single';
  const sort = state.get<{ field: string; direction: 'asc' | 'desc' } | null>(key, 'sort', null);
  const selected = state.get<Json[]>(key, 'selected', []);
  let order = spec.items.map((_, i) => i);
  if (sort !== null) {
    const dir = sort.direction === 'desc' ? -1 : 1;
    order = [...order].sort((a, b) => compare(spec.items[a]![sort.field] ?? null, spec.items[b]![sort.field] ?? null) * dir || a - b);
  }
  const size = spec.pageSize ?? (spec.items.length > 100 ? 50 : undefined);
  const total = spec.items.length;
  const pageCount = size === undefined ? 1 : Math.max(1, Math.ceil(total / size));
  const page = Math.min(pageCount, Math.max(1, state.get<number>(key, 'page', 1)));
  const shown = size === undefined ? order : order.slice((page - 1) * size, page * size);
  const slots: { id: string; nodes: ViewNode[] }[] = [];
  const rows = shown.map((i) => {
    const item = spec.items[i]!;
    const id = JSON.stringify(item[itemKey] ?? i);
    const cells = spec.columns.map((c) => {
      const f = c['field'] as string;
      const value = item[f] ?? null;
      let slot: string | null = null;
      if (c['format'] === 'custom' && cell !== undefined) {
        slot = `${id}/${f}`;
        slots.push({ id: slot, nodes: cell(item, c, value, `${key}/cell[${slot}]`) });
      }
      return { field: f, value, slot };
    });
    return { id, index: i, selected: selected.some((s) => JSON.stringify(s) === JSON.stringify(item[itemKey])), cells };
  });
  const props: Record<string, Json> = { label: spec.label, columns: spec.columns, itemKey, selection, page, selected, empty: spec.empty ?? null };
  if (sort !== null) props['sort'] = sort;
  const node = n('table', props, {
    key,
    disabled: spec.disabled === true,
    events: ['select', 'sort', 'page'],
    handled: spec.selectable === false ? [] : ['select'],
    writable: { sort: 'local', page: 'local', selected: 'local' },
    display: { rows, count: total, page, pageCount, pageSize: size ?? null, total, sort, complete: true } as unknown as Json,
    slots: slots.length > 0 ? { cell: slots } : {},
  });
  return { node, model: { key, items: spec.items, columns: spec.columns, itemKey, selection, pageSize: size } };
}

/** The session the page mounts: it rebuilds the scene after every request and tells the painter. */
export class LookSession implements ViewSession {
  private readonly listeners = new Set<(v: ResolvedSurface) => void>();
  private readonly state = new SceneState();
  private revision = 1;
  private built: SceneBuild;
  private tree: ResolvedSurface;
  private mode: string | null;
  private readonly scene: Scene;
  private readonly design: (mode: string | null) => ResolvedDesign;

  constructor(scene: Scene, design: (mode: string | null) => ResolvedDesign, mode: string | null) {
    this.scene = scene;
    this.design = design;
    this.mode = mode;
    this.built = scene(this.state);
    this.tree = this.resolve();
  }

  private shown = 1;

  private resolve(): ResolvedSurface {
    const stack: ShownView[] = [{ visit: 1, position: 0, view: 'look', title: this.built.title, root: this.built.root, modal: null }];
    if (this.built.panel !== undefined) stack.push({ visit: 2, position: 1, view: 'panel', title: this.built.panel.title, root: this.built.panel.root, modal: null });
    const views = stack.slice(-this.shown);
    return {
      form: 'page',
      revision: this.revision,
      ended: false,
      end: null,
      sections: this.built.sections ?? null,
      navigation: this.built.navigation ?? null,
      views,
      depth: stack.length,
      canGoBack: stack.length > 1,
      shown: this.shown,
      questions: (this.built.questions ?? []).map((q) => q.question),
      design: this.design(this.mode),
      diagnostics: [],
    };
  }

  private rebuild(): void {
    this.revision++;
    this.built = this.scene(this.state);
    this.tree = this.resolve();
    for (const l of [...this.listeners]) l(this.tree);
  }

  current(): ResolvedSurface {
    return this.tree;
  }

  subscribe(listener: (v: ResolvedSurface) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** For the screenshot run: the same requests a person's clicks would send. */
  get local(): SceneState {
    return this.state;
  }

  async event(key: string, name: string, payload?: unknown): Promise<SessionResult> {
    const p = (payload ?? {}) as Record<string, unknown>;
    const table = this.built.tables.find((t) => t.key === key);
    if (table !== undefined) {
      if (name === 'sort') {
        this.state.set(key, 'sort', { field: String(p['field']), direction: p['direction'] === 'desc' ? 'desc' : 'asc' });
        this.state.set(key, 'page', 1);
      } else if (name === 'page') {
        this.state.set(key, 'page', Number(p['page']));
      } else if (name === 'select') {
        const item = table.items[Number(p['index'])];
        if (item === undefined) return { ok: false, error: { code: 'view.invalid', message: 'There is no row at that position.' } };
        const k = item[table.itemKey] ?? null;
        const current = this.state.get<Json[]>(key, 'selected', []);
        const has = current.some((c) => JSON.stringify(c) === JSON.stringify(k));
        const next = table.selection === 'multiple' ? (has ? current.filter((c) => JSON.stringify(c) !== JSON.stringify(k)) : [...current, k]) : has ? [] : [k];
        this.state.set(key, 'selected', next);
      }
      this.rebuild();
      return { ok: true };
    }
    // A diagram's select names a box by id, or null for empty space: pressing the selected box again clears it.
    if (name === 'select' && Object.hasOwn(p, 'id')) {
      const id = typeof p['id'] === 'string' ? p['id'] : null;
      this.state.set(key, 'selected', id === null || id === this.state.get<string | null>(key, 'selected', null) ? null : id);
      this.rebuild();
      return { ok: true };
    }
    if (name === 'change') this.state.set(key, 'value', p['value']);
    else if (name === 'submit') {
      this.state.set(key, 'attempted', true);
      this.built.actions?.[key]?.(this.state);
    } else if (name === 'press' || name === 'activate' || name === 'dismiss' || name === 'cancel') {
      const act = this.built.actions?.[`${key}:${name}`] ?? this.built.actions?.[key];
      act?.(this.state);
    }
    this.rebuild();
    return { ok: true };
  }

  async input(key: string, prop: string, value: unknown): Promise<SessionResult> {
    this.state.set(key, prop, value);
    this.rebuild();
    return { ok: true };
  }

  async back(): Promise<SessionResult> {
    if (this.built.panel === undefined) return { ok: false, error: { code: 'action.forbidden', message: 'There is no view to go back to.' } };
    this.built.panel.close(this.state);
    this.rebuild();
    return { ok: true };
  }

  async chooseSection(view: string): Promise<SessionResult> {
    this.state.set('/look/section', 'value', view);
    this.rebuild();
    return { ok: true };
  }

  async answer(question: string, yes: boolean): Promise<SessionResult> {
    const q = (this.built.questions ?? []).find((x) => x.question.id === question);
    if (q === undefined) return { ok: false, error: { code: 'action.forbidden', message: 'That question is not waiting for an answer.' } };
    q.answer(this.state, yes);
    this.rebuild();
    return { ok: true };
  }

  async setShown(count: number): Promise<SessionResult> {
    const next = Math.max(1, Math.min(3, Math.trunc(count)));
    if (next === this.shown) return { ok: true };
    this.shown = next;
    this.rebuild();
    return { ok: true };
  }

  async setMode(mode: string | null): Promise<SessionResult> {
    if (mode === this.mode) return { ok: true };
    this.mode = mode;
    this.rebuild();
    return { ok: true };
  }

  async dispose(): Promise<void> {
    this.listeners.clear();
  }
}
