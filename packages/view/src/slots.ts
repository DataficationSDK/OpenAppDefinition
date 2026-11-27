/**
 * Slots filled once. A slot whose contract declares no scope variables, such
 * as the `actions` of a chart, a table or an alert, is one node drawn once
 * for its control. It reads what a child at the same place would read, and
 * the presenter fills it for every control that declares one, so a control
 * gains such a slot by declaring it, without a model of its own.
 */
import { isObject } from './json.ts';

/** The id of the one instance of a slot that is filled once. */
export const SLOT_ONCE = '';

/** Whether a slot the contract declares has no names of its own, and so is filled once with the names around its node. */
export function filledOnce(slot: unknown): boolean {
  if (!isObject(slot)) return false;
  const scope = slot['scope'];
  return !isObject(scope) || Object.keys(scope).length === 0;
}
