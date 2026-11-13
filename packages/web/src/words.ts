/**
 * Plain-language wording the host writes itself. Nothing here takes text an
 * app or provider wrote and turns it into host wording: identifiers are
 * returned separately so callers can show them as identifiers.
 */
import { describePeriod } from '@openappdefinition/grants';
import type { Principal } from '@openappdefinition/grants';
import { clean } from './dom.ts';

const DURATION = /^P(?!$)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;
const UNITS = ['year', 'month', 'week', 'day', 'hour', 'minute', 'second'] as const;

function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** `P9M` reads "9 months", `P1DT12H` reads "1 day and 12 hours". Undefined when it is not a duration. */
export function durationWords(duration: string): string | undefined {
  if (typeof duration !== 'string' || duration.length > 64) return undefined;
  const m = DURATION.exec(duration);
  if (m === null) return undefined;
  const parts: string[] = [];
  UNITS.forEach((unit, i) => {
    const raw = m[i + 1];
    if (raw === undefined) return;
    const n = Number(raw);
    if (n === 0) return;
    parts.push(`${raw} ${unit}${n === 1 ? '' : 's'}`);
  });
  return parts.length === 0 ? undefined : joinWords(parts);
}

/** "up to 8 times a day", "at most once an hour". */
export function rateWords(rate: { count: number; per: string }): string {
  const period = describePeriod(rate.per);
  const count = Number.isFinite(rate.count) ? Math.floor(rate.count) : 0;
  return count === 1 ? `at most once ${period}` : `up to ${count} times ${period}`;
}

export type Sensitivity = 'low' | 'medium' | 'high';

/** Unknown or missing sensitivity is treated as high, never lower. */
export function sensitivityOf(value: unknown): Sensitivity {
  return value === 'low' || value === 'medium' ? value : 'high';
}

export const SENSITIVITY_WORDS: Record<Sensitivity, string> = {
  low: 'Low sensitivity',
  medium: 'Medium sensitivity',
  high: 'High sensitivity',
};

export interface PricingWords {
  model: 'free' | 'paid' | 'metered' | 'unknown';
  text: string;
}

/** Words for a provider's pricing. An unknown model is shown as possibly paid, never as free. */
export function pricingWords(pricing: unknown): PricingWords | undefined {
  if (pricing === undefined || pricing === null) return undefined;
  const model = typeof pricing === 'object' ? (pricing as { model?: unknown }).model : undefined;
  switch (model) {
    case 'free':
      return { model: 'free', text: 'Free of charge.' };
    case 'paid':
      return { model: 'paid', text: 'Paid: this provider charges for this service.' };
    case 'metered':
      return { model: 'metered', text: 'Metered: this provider charges according to how much it is used.' };
    default:
      return { model: 'unknown', text: 'This provider gives pricing this host does not recognise. It may charge for use.' };
  }
}

/** "Alice", "Helper, an agent acting for Alice", "the app itself". Names are the host's record of the principal. */
export function principalWords(p: Principal | { id: string; kind: string; name?: string; onBehalfOf?: unknown } | null | undefined, depth = 0): string {
  if (p === null || p === undefined || typeof p !== 'object') return 'no one recorded';
  if (depth > 4) return 'someone further along the chain';
  const name = clean(typeof p.name === 'string' && p.name.trim() !== '' ? p.name : String(p.id), 120);
  const behalf = p.onBehalfOf as Principal | { id: string; kind: string; name?: string } | null | undefined;
  switch (p.kind) {
    case 'person':
      return behalf ? `${name}, acting for ${principalWords(behalf, depth + 1)}` : name;
    case 'agent':
      return behalf ? `${name}, an agent acting for ${principalWords(behalf, depth + 1)}` : `${name}, an agent`;
    case 'app':
      return 'the app itself';
    default:
      return name;
  }
}

/** `transactions.read` style contract names into words: `accounts` reads "Accounts". */
export function titleCase(name: string): string {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** `com.example.finance:accounts` split into catalog and contract name. */
export function splitContract(contract: string): { catalog: string; name: string } {
  const i = contract.lastIndexOf(':');
  return i < 0 ? { catalog: '', name: contract } : { catalog: contract.slice(0, i), name: contract.slice(i + 1) };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "13 Nov 2026, 10:34:22 UTC": deterministic, so two people see the same time. */
export function timeWords(datetime: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/.exec(datetime);
  if (m === null) return clean(datetime, 64);
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}, ${m[4]}:${m[5]}:${m[6]} UTC`;
}
