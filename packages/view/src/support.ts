/**
 * Which control is drawn for a node (core.md section 14): the requested one,
 * the node's fallback, the contract's declared degradation, or a host
 * placeholder. The decision follows the same order as the runtime's
 * resolution report, and reads that report when the host gave the session
 * no `controls` function of its own.
 */
import type { ContractMatch, ControlContract } from '@openappdefinition/core';
import type { App, ReportItem } from '@openappdefinition/runtime';
import { isObject, own } from './json.ts';
import type { SessionOptions } from './types.ts';

export type Decision =
  | { use: 'control'; note?: string }
  | { use: 'fallback'; note: string }
  | { use: 'degrade'; to: string; note: string }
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

export class SupportDecider {
  private readonly report = new Map<string, ReportItem>();
  private readonly controls: SessionOptions['controls'];

  constructor(root: App, controls: SessionOptions['controls']) {
    this.controls = controls;
    for (const item of root.report?.items ?? []) {
      if (item.kind === 'control' && typeof item.pointer === 'string') this.report.set(item.pointer, item);
    }
  }

  decide(app: App, pointer: string, match: ContractMatch<ControlContract>, def: Record<string, unknown>): Decision {
    const visual = match.contract.surfaces?.visual;
    const support = visual?.support;
    const degradeTo = typeof visual?.degradeTo === 'string' && isObject(own(match.catalog.contracts, visual.degradeTo)) ? visual.degradeTo : undefined;
    const hasFallback = isObject(def['fallback']);
    const reduced = visual?.note ?? 'the host draws it with reduced fidelity';
    const can = this.controls;
    if (can !== undefined) {
      const answer = answerOf(() => can(match.catalog.id, match.name));
      if (answer === 'full' && support !== 'degraded' && support !== 'none') return { use: 'control' };
      if (answer === 'full' || answer === 'degraded') return { use: 'control', note: reduced };
      if (hasFallback) return { use: 'fallback', note: FALLBACK_NOTE };
      if (degradeTo !== undefined && answerOf(() => can(match.catalog.id, degradeTo)) !== 'none') return { use: 'degrade', to: degradeTo, note: `the host cannot draw it; it degrades to ${degradeTo}` };
      return { use: 'placeholder', note: PLACEHOLDER_NOTE };
    }
    const item = app.path.length === 0 ? this.report.get(pointer) : undefined;
    if (item !== undefined) {
      if (item.status === 'satisfied') return { use: 'control' };
      if (item.status === 'missing') return { use: 'placeholder', note: item.note ?? PLACEHOLDER_NOTE };
      const to = own(item.detail, 'degradeTo');
      if (typeof to === 'string' && isObject(own(match.catalog.contracts, to))) return { use: 'degrade', to, note: item.note ?? `the host cannot draw it; it degrades to ${to}` };
      if (!hasFallback || item.note === reduced) return { use: 'control', note: item.note ?? reduced };
      return { use: 'fallback', note: item.note ?? FALLBACK_NOTE };
    }
    return support === 'degraded' || support === 'none' ? { use: 'control', note: reduced } : { use: 'control' };
  }
}
