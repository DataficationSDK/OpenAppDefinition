/**
 * The demonstration providers of this package, by the contract each
 * implements: the two contracts the examples define.
 */
import { EXPENSES_DEMO } from './demo-expenses.ts';
import { FINANCE_DEMO } from './demo-finance.ts';
import type { DemoKind } from './demo.ts';

export const DEMO_KINDS: readonly DemoKind[] = Object.freeze([FINANCE_DEMO, EXPENSES_DEMO]);

/** The demonstration provider for a contract (`<catalogId>:<contractName>`) and catalog version, if this package has one. */
export function demoKindFor(contract: string, version: string): DemoKind | undefined {
  const major = Number(/^(\d+)\./.exec(version)?.[1]);
  return DEMO_KINDS.find((k) => k.contract === contract && k.major === major);
}
