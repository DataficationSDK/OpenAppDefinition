/**
 * Transactions over committed state.
 *
 * What an app node (the root definition or an included part) holds depends
 * on where it is read (core section 7): `shared` values belong to the
 * instance, `user` values and sourced values to a person, `device` values to
 * a person on one device and `session` values to one session, and a derived
 * value is computed for the principal reading it. A `View` is always for one
 * place and one reader: it reads committed state through a function that
 * gives the node's state as that reader sees it there (`Committed`).
 *
 * Writes never touch committed state directly. They go into a `Layer`;
 * layers stack (a cascade layer, an action's layer, a savepoint for each
 * nested run) and a `View` reads through the stack. Committing a layer
 * merges it into the one below; discarding it drops it. Derived entries are
 * recomputed per view from what the layers changed, so steps see their own
 * pending writes and nothing is ever stale.
 */
import { affectedDerived } from './compile.ts';
import type { Dep, NodeModel } from './compile.ts';
import type { Fields } from './labels.ts';
import { deepEqual, deepFreeze, define, own } from './util.ts';

export interface SourceStatus {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: { code: string; message: string } | null;
  updatedAt: string | null;
  /** Whether the latest successful read stopped with pages remaining. */
  partial: boolean;
}

/** When a flow instance entered its current state. Key `''` is the singleton instance. */
export interface FlowMeta {
  state: string;
  enteredAt: string;
  /** The audit record of the transition that put the instance in this state, when one did. */
  cause?: string;
}

/** A node's committed state as one reader sees it at one place. */
export interface Committed {
  /** Every entry by name: stored, derived and sourced. Frozen. */
  values: Readonly<Record<string, unknown>>;
  /** Singleton flow states by flow name. */
  flows: Readonly<Record<string, string>>;
  /** Flow name to instance key to bookkeeping. */
  flowMeta: Readonly<Record<string, Readonly<Record<string, FlowMeta>>>>;
  sources: Readonly<Record<string, SourceStatus>>;
}

/** What a node needs from its environment to compute derived values. */
export interface StateNode {
  readonly model: NodeModel;
  readonly children: ReadonlyMap<string, StateNode>;
  readonly parent: StateNode | undefined;
}

/** Gives a node's committed state at the place and for the reader of a view. */
export type BaseFn = (node: StateNode) => Committed;

export interface NodeDelta {
  values: Map<string, unknown>;
  flows: Map<string, string>;
  flowMeta: Map<string, Map<string, FlowMeta | null>>;
  sources: Map<string, SourceStatus>;
}

function emptyDelta(): NodeDelta {
  return { values: new Map(), flows: new Map(), flowMeta: new Map(), sources: new Map() };
}

export interface RaisedEvent {
  node: StateNode;
  name: string;
  payload: unknown;
  /** Audit record that raised it. */
  cause: string | undefined;
  /** What the payload's fields were computed from that is sensitive (see `labels.ts`). */
  labels?: Fields;
}

/** A set of pending changes over the layers below it. */
export class Layer {
  readonly deltas = new Map<StateNode, NodeDelta>();
  readonly events: RaisedEvent[] = [];
  /**
   * For each written key (`state.<entry>` or `flows.<flow>`), the audit
   * record of the work whose step wrote it last, so the record of the change
   * can name it as its cause.
   */
  readonly writers = new Map<StateNode, Map<string, string>>();
  /**
   * For each node and collection flow, the keys of elements the writes of
   * this layer added (`write.ts`): their bookkeeping starts again, so an
   * element removed and added again starts its state's timers anew.
   */
  readonly added = new Map<StateNode, Map<string, Set<string>>>();

  /** Notes the keys a write added. */
  addKeys(node: StateNode, keys: ReadonlyMap<string, ReadonlySet<string>>): void {
    if (keys.size === 0) return;
    let m = this.added.get(node);
    if (m === undefined) {
      m = new Map();
      this.added.set(node, m);
    }
    for (const [flow, set] of keys) {
      let mine = m.get(flow);
      if (mine === undefined) {
        mine = new Set();
        m.set(flow, mine);
      }
      for (const k of set) mine.add(k);
    }
  }

  /** Notes which record's work wrote a key; an empty id leaves the key unattributed. */
  attribute(node: StateNode, key: string, cause: string | undefined): void {
    if (cause === undefined || cause === '') return;
    let m = this.writers.get(node);
    if (m === undefined) {
      m = new Map();
      this.writers.set(node, m);
    }
    m.set(key, cause);
  }

  delta(node: StateNode): NodeDelta {
    let d = this.deltas.get(node);
    if (d === undefined) {
      d = emptyDelta();
      this.deltas.set(node, d);
    }
    return d;
  }

  get empty(): boolean {
    return this.deltas.size === 0 && this.events.length === 0;
  }

  /** Moves everything in this layer into `below`. */
  mergeInto(below: Layer): void {
    for (const [node, d] of this.deltas) {
      const t = below.delta(node);
      for (const [k, v] of d.values) t.values.set(k, v);
      for (const [k, v] of d.flows) t.flows.set(k, v);
      for (const [flow, metas] of d.flowMeta) {
        let tm = t.flowMeta.get(flow);
        if (tm === undefined) {
          tm = new Map();
          t.flowMeta.set(flow, tm);
        }
        for (const [k, v] of metas) tm.set(k, v);
      }
      for (const [k, v] of d.sources) t.sources.set(k, v);
    }
    for (const [node, m] of this.writers) for (const [k, cause] of m) below.attribute(node, k, cause);
    for (const [node, m] of this.added) below.addKeys(node, m);
    below.events.push(...this.events);
  }
}

/** Computes one derived entry's value, given the state as computed so far in this view. */
export type DeriveFn = (node: StateNode, name: string, view: View, state: Record<string, unknown>) => unknown;

/** Reads committed state through a stack of layers. */
export class View {
  readonly layers: Layer[];
  private readonly derive: DeriveFn;
  /** The committed state this view reads through its layers. */
  readonly base: BaseFn;
  private gen = 0;
  private readonly cache = new Map<StateNode, { gen: number; state: Readonly<Record<string, unknown>> }>();

  constructor(layers: Layer[], base: BaseFn, derive: DeriveFn) {
    this.layers = layers;
    this.base = base;
    this.derive = derive;
  }

  /** Changes whenever this view's layers change: what it shows may differ from what it showed before. */
  get generation(): number {
    return this.gen;
  }

  /** Call after any write to a layer of this view, or after pushing or popping one. */
  touch(): void {
    this.gen++;
  }

  push(layer: Layer): void {
    this.layers.push(layer);
    this.touch();
  }

  pop(): Layer | undefined {
    const l = this.layers.pop();
    this.touch();
    return l;
  }

  get top(): Layer {
    return this.layers[this.layers.length - 1]!;
  }

  /**
   * Writes an entry value (stored or sourced) into the top layer. The value
   * is frozen. `cause` is the audit record of the work whose step wrote it.
   */
  write(node: StateNode, name: string, value: unknown, cause?: string, added?: ReadonlyMap<string, ReadonlySet<string>>): void {
    // A value already frozen at its root (what `write.ts` makes) is not walked again.
    this.top.delta(node).values.set(name, deepFreeze(value));
    this.top.attribute(node, `state.${name}`, cause);
    if (added !== undefined) this.top.addKeys(node, added);
    this.touch();
  }

  setFlow(node: StateNode, flow: string, state: string, cause?: string): void {
    this.top.delta(node).flows.set(flow, state);
    this.top.attribute(node, `flows.${flow}`, cause);
    this.touch();
  }

  setFlowMeta(node: StateNode, flow: string, key: string, meta: FlowMeta | null): void {
    const d = this.top.delta(node);
    let m = d.flowMeta.get(flow);
    if (m === undefined) {
      m = new Map();
      d.flowMeta.set(flow, m);
    }
    m.set(key, meta === null ? null : deepFreeze({ ...meta }));
    this.touch();
  }

  setSource(node: StateNode, name: string, status: SourceStatus): void {
    this.top.delta(node).sources.set(name, deepFreeze({ ...status }));
    this.touch();
  }

  raise(event: RaisedEvent): void {
    this.top.events.push(event);
  }

  /** Every node with pending changes in any layer. */
  touchedNodes(): Set<StateNode> {
    const out = new Set<StateNode>();
    for (const l of this.layers) for (const n of l.deltas.keys()) out.add(n);
    return out;
  }

  private find<T>(node: StateNode, pick: (d: NodeDelta) => T | undefined): T | undefined {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const d = this.layers[i]!.deltas.get(node);
      if (d === undefined) continue;
      const v = pick(d);
      if (v !== undefined) return v;
    }
    return undefined;
  }

  /** The raw value of an entry without recomputing derived entries. */
  raw(node: StateNode, name: string): unknown {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const d = this.layers[i]!.deltas.get(node);
      if (d !== undefined && d.values.has(name)) return d.values.get(name);
    }
    const values = this.base(node).values;
    return Object.prototype.hasOwnProperty.call(values, name) ? values[name] : null;
  }

  flowState(node: StateNode, flow: string): string | undefined {
    return this.find(node, (d) => d.flows.get(flow)) ?? (own(this.base(node).flows, flow) as string | undefined);
  }

  flowMeta(node: StateNode, flow: string, key: string): FlowMeta | undefined {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const m = this.layers[i]!.deltas.get(node)?.flowMeta.get(flow);
      if (m !== undefined && m.has(key)) return m.get(key) ?? undefined;
    }
    return own(own(this.base(node).flowMeta, flow), key) as FlowMeta | undefined;
  }

  /** Every instance's bookkeeping for a flow. */
  flowMetaAll(node: StateNode, flow: string): Record<string, FlowMeta> {
    const out: Record<string, FlowMeta> = {};
    const c = (own(this.base(node).flowMeta, flow) ?? {}) as Record<string, FlowMeta>;
    for (const k of Object.keys(c)) define(out, k, c[k]);
    for (const l of this.layers) {
      const m = l.deltas.get(node)?.flowMeta.get(flow);
      if (m === undefined) continue;
      for (const [k, v] of m) {
        if (v === null) delete out[k];
        else define(out, k, v);
      }
    }
    return out;
  }

  sources(node: StateNode): Readonly<Record<string, SourceStatus>> {
    let changed = false;
    for (const l of this.layers) if ((l.deltas.get(node)?.sources.size ?? 0) > 0) changed = true;
    const base = this.base(node).sources;
    if (!changed) return base;
    const out: Record<string, SourceStatus> = { ...base };
    for (const l of this.layers) for (const [k, v] of l.deltas.get(node)?.sources ?? []) define(out, k, v);
    return Object.freeze(out);
  }

  flows(node: StateNode): Readonly<Record<string, string>> {
    let changed = false;
    for (const l of this.layers) if ((l.deltas.get(node)?.flows.size ?? 0) > 0) changed = true;
    const base = this.base(node).flows;
    if (!changed) return base;
    const out: Record<string, string> = { ...base };
    for (const l of this.layers) for (const [k, v] of l.deltas.get(node)?.flows ?? []) define(out, k, v);
    return Object.freeze(out);
  }

  /** What a node's pending changes touch, as dependency keys. */
  changedDeps(node: StateNode): Set<Dep> {
    const out = new Set<Dep>();
    for (const l of this.layers) {
      const d = l.deltas.get(node);
      if (d === undefined) continue;
      for (const k of d.values.keys()) out.add(`state.${k}`);
      if (d.flows.size > 0) out.add('flows');
      if (d.sources.size > 0) out.add('sources');
    }
    for (const child of node.children.values()) {
      if (this.hasChanges(child)) {
        out.add('parts');
        break;
      }
    }
    return out;
  }

  private hasChanges(node: StateNode): boolean {
    for (const l of this.layers) {
      const d = l.deltas.get(node);
      if (d !== undefined && (d.values.size > 0 || d.flows.size > 0 || d.sources.size > 0)) return true;
    }
    for (const c of node.children.values()) if (this.hasChanges(c)) return true;
    return false;
  }

  /**
   * The full state of a node as this view sees it: committed values with
   * pending writes applied and every affected derived entry recomputed in
   * dependency order. Frozen; entries that did not change keep their
   * identity.
   */
  state(node: StateNode): Readonly<Record<string, unknown>> {
    const hit = this.cache.get(node);
    if (hit !== undefined && hit.gen === this.gen) return hit.state;
    const changed = this.changedDeps(node);
    let result: Readonly<Record<string, unknown>>;
    if (changed.size === 0) {
      result = this.base(node).values;
    } else {
      const out: Record<string, unknown> = {};
      const base = this.base(node).values;
      for (const k of Object.keys(base)) define(out, k, base[k]);
      for (const l of this.layers) for (const [k, v] of l.deltas.get(node)?.values ?? []) define(out, k, v);
      for (const name of affectedDerived(node.model, changed)) define(out, name, deepFreeze(this.derive(node, name, this, out)));
      result = Object.freeze(out);
    }
    this.cache.set(node, { gen: this.gen, state: result });
    return result;
  }

  /** The exported state of each child part, as the `parts` root shows it. */
  parts(node: StateNode): Record<string, { state: Record<string, unknown> }> {
    const out: Record<string, { state: Record<string, unknown> }> = {};
    for (const [name, child] of node.children) {
      const st = this.state(child);
      const exported: Record<string, unknown> = {};
      for (const e of child.model.exportedState) define(exported, e, Object.prototype.hasOwnProperty.call(st, e) ? st[e] : null);
      define(out, name, { state: exported });
    }
    return out;
  }
}

/** Entry names whose values differ between two full states. */
export function changedEntries(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): string[] {
  if (before === after) return [];
  const out: string[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    const a = own(before, k);
    const b = own(after, k);
    if (a !== b && !deepEqual(a, b)) out.push(k);
  }
  return out;
}
