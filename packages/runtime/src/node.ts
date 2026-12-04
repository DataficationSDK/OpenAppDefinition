/**
 * One definition in a running instance: the root definition or an included
 * part. Holds its compiled model, its committed values (in slots, one per
 * scope owner, see `place.ts`), its instance's initial values and its bound
 * capabilities. Parts have isolated state; they are wired to their parent
 * only through exports, driven inputs and mapped capabilities.
 */
import type { CapabilityContract, Catalog, Part } from '@openappdefinition/core';
import type { NodeModel } from './compile.ts';
import type { Slot } from './place.ts';
import type { StateNode } from './state.ts';
import type { CapabilityProvider, ExpressionCost, ProviderInstance } from './types.ts';

export interface Binding {
  alias: string;
  available: boolean;
  /** `catalogId:contractName`. */
  contractId: string;
  contract?: CapabilityContract;
  catalog?: Catalog;
  provider?: CapabilityProvider;
  instance?: ProviderInstance;
  /** True when this node connected the instance (and so disposes it). */
  owned: boolean;
  /** The configured origin, for contracts with the `egress` trait. */
  origin?: string;
  /**
   * The capability declaration whose connection this binding uses: its part
   * path, its alias and its config exactly as that definition writes it. A
   * part's capability mapped to its parent's carries the parent's.
   */
  declared?: { part: string[]; alias: string; config: unknown };
  /** Configuration fields the host supplied because the definition leaves them out (core section 5). */
  supplied?: Record<string, unknown>;
  traits: string[];
  note?: string;
}

export class AppNode implements StateNode {
  readonly path: string[];
  readonly name: string;
  readonly model: NodeModel;
  readonly parent: AppNode | undefined;
  readonly children = new Map<string, AppNode>();
  /** The parent's declaration of this part. */
  readonly part: Part | undefined;
  /** Committed values by slot key (see `slotKey` in `place.ts`). */
  readonly slots = new Map<string, Slot>();
  /** The instance's initial value of each stored entry, evaluated once (core section 7). */
  readonly initials = new Map<string, unknown>();
  readonly bindings = new Map<string, Binding>();
  /** Paths (after `state`) the parent drives through `with`. */
  readonly driven: string[][] = [];
  /** Code modules that cannot run here, with the reason. */
  readonly codeIssues = new Map<string, { code: string; message: string }>();
  /** Told the cost of each evaluation of this node's expressions, when the host asks (`HostConfig.costs`). */
  costs: ((cost: ExpressionCost) => void) | undefined = undefined;

  constructor(model: NodeModel, path: string[], parent: AppNode | undefined, part: Part | undefined) {
    this.model = model;
    this.path = path;
    this.name = path[path.length - 1] ?? '';
    this.parent = parent;
    this.part = part;
  }

  /** This node and every node below it, parents first. */
  all(): AppNode[] {
    const out: AppNode[] = [this];
    for (const c of this.children.values()) out.push(...c.all());
    return out;
  }

  /** Storage entry name: the part path and the entry joined with dots. */
  storageEntry(name: string): string {
    return [...this.path, name].join('.');
  }

  /** Whether a write to `segments` (after `state`) touches a path the parent drives. */
  isDriven(segments: readonly string[]): boolean {
    for (const d of this.driven) {
      const n = Math.min(d.length, segments.length);
      let same = true;
      for (let i = 0; i < n; i++) if (d[i] !== segments[i]) same = false;
      if (same) return true;
    }
    return false;
  }

  get label(): string {
    return this.path.length === 0 ? 'the app' : `part ${this.path.join('.')}`;
  }
}
