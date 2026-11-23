/**
 * Which control is drawn for a node (core.md section 14): the requested one,
 * the node's fallback, the contract's declared degradation, or a host
 * placeholder. The decision follows the same order as the runtime's
 * resolution report, and reads the report of the app the node belongs to
 * (the root's for its own views, a part's for an embedded part view) when
 * the host gave the session no `controls` function of its own.
 */
import { catalogContract } from '@openappdefinition/core';
import type { ContractMatch, ControlContract } from '@openappdefinition/core';
import type { App, ReportItem } from '@openappdefinition/runtime';
import { isObject, own } from './json.ts';
import type { SessionOptions } from './types.ts';

export type Decision =
  | { use: 'control'; note?: string }
  | { use: 'fallback'; note: string }
  | { use: 'degrade'; to: ContractMatch<ControlContract>; note: string }
  | { use: 'placeholder'; note: string };

const FALLBACK_NOTE = 'the host cannot draw it; its fallback node is shown instead';
const PLACEHOLDER_NOTE = 'the host cannot draw it; a placeholder showing its accessible label is shown instead';

function answerOf(f: () => unknown): 'full' | 'degraded' | 'none' {
  try {
    const a = f();
    return a === 'full' || a === 'degraded' ? a : 'none';
  } catch {
    return 'none';
  }
}

/**
 * The control a contract's `degradeTo` names: `name` for a contract of the same catalog, or
 * `alias:name` for a contract of a catalog the control's catalog uses (resolved through that
 * catalog's `uses.catalogs`, not the app's).
 */
export function degradeTarget(app: App, match: ContractMatch<ControlContract>, ref: unknown): ContractMatch<ControlContract> | undefined {
  if (typeof ref !== 'string') return undefined;
  let found: ReturnType<typeof catalogContract>;
  try {
    found = catalogContract(app.linked.catalogLinks, match.catalog, ref);
  } catch {
    return undefined;
  }
  if (found === undefined || found === 'unresolved' || !isObject(found.contract) || found.contract.kind !== 'control') return undefined;
  return { contract: found.contract as ControlContract, catalog: found.catalog, alias: found.catalog === match.catalog ? match.alias : '', name: found.name };
}

export class SupportDecider {
  private readonly reports = new WeakMap<App, Map<string, ReportItem>>();
  private readonly controls: SessionOptions['controls'];

  constructor(controls: SessionOptions['controls']) {
    this.controls = controls;
  }

  /** The control items of an app's own report, by pointer into that app's definition. */
  private report(app: App): Map<string, ReportItem> {
    let m = this.reports.get(app);
    if (m === undefined) {
      m = new Map();
      let items: unknown;
      try {
        items = app.report?.items;
      } catch {
        items = undefined;
      }
      for (const item of Array.isArray(items) ? (items as ReportItem[]) : []) {
        if (isObject(item) && item.kind === 'control' && typeof item.pointer === 'string') m.set(item.pointer, item);
      }
      this.reports.set(app, m);
    }
    return m;
  }

  decide(app: App, pointer: string, match: ContractMatch<ControlContract>, def: Record<string, unknown>): Decision {
    const visual = match.contract.surfaces?.visual;
    const support = visual?.support;
    const degradeTo = degradeTarget(app, match, visual?.degradeTo);
    const hasFallback = isObject(def['fallback']);
    const reduced = visual?.note ?? 'the host draws it with reduced fidelity';
    const can = this.controls;
    if (can !== undefined) {
      const answer = answerOf(() => can(match.catalog.id, match.name));
      if (answer === 'full' && support !== 'degraded' && support !== 'none') return { use: 'control' };
      if (answer === 'full' || answer === 'degraded') return { use: 'control', note: reduced };
      if (hasFallback) return { use: 'fallback', note: FALLBACK_NOTE };
      if (degradeTo !== undefined && answerOf(() => can(degradeTo.catalog.id, degradeTo.name)) !== 'none') return { use: 'degrade', to: degradeTo, note: `the host cannot draw it; it degrades to ${String(visual?.degradeTo)}` };
      return { use: 'placeholder', note: PLACEHOLDER_NOTE };
    }
    const item = this.report(app).get(pointer);
    if (item !== undefined) {
      const use = own(item.detail, 'use');
      switch (use) {
        case 'control':
          return item.status === 'satisfied' ? { use: 'control' } : { use: 'control', note: item.note ?? reduced };
        case 'fallback':
          return hasFallback ? { use: 'fallback', note: item.note ?? FALLBACK_NOTE } : { use: 'placeholder', note: PLACEHOLDER_NOTE };
        case 'degradeTo': {
          // The report names the replacement as the contract's degradeTo says it, or fully qualified.
          const named = own(item.detail, 'degradeTo');
          const qualified = own(item.detail, 'contract');
          let to = degradeTarget(app, match, named);
          if (to === undefined && typeof qualified === 'string' && degradeTo !== undefined && qualified === `${degradeTo.catalog.id}:${degradeTo.name}`) to = degradeTo;
          if (to !== undefined) return { use: 'degrade', to, note: item.note ?? `the host cannot draw it; it degrades to ${String(visual?.degradeTo ?? named)}` };
          return { use: 'placeholder', note: PLACEHOLDER_NOTE };
        }
        case 'placeholder':
          return { use: 'placeholder', note: item.note ?? PLACEHOLDER_NOTE };
        default:
          // A report without a decision is read by its status alone.
          if (item.status === 'missing') return { use: 'placeholder', note: item.note ?? PLACEHOLDER_NOTE };
          return item.status === 'satisfied' ? { use: 'control' } : { use: 'control', note: item.note ?? reduced };
      }
    }
    return support === 'degraded' || support === 'none' ? { use: 'control', note: reduced } : { use: 'control' };
  }
}
