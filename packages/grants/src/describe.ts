/**
 * Plain-language descriptions of issued grants, for people who are not
 * technical. English only in this version.
 */

import type { IssuedGrant } from './model.ts';
import { isPlainObject, own } from './validate.ts';

export interface DescribeOptions {
  /** Scope name to the contract's plain-language description, such as `"Read your transactions."`. */
  scopeDescriptions?: Record<string, string>;
  /** The app's display name, used for access grants. */
  appName?: string;
  /** How to name the person a personal grant is for, such as `"you"` or their name. Default `"one person"`. */
  personName?: string;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function scopePhrase(scope: string, descriptions: Record<string, string> | undefined): string {
  const raw = descriptions !== undefined && isPlainObject(descriptions) ? own(descriptions, scope) : undefined;
  if (typeof raw !== 'string' || raw.trim() === '') return `use ${scope}`;
  let text = raw.trim().replace(/[.\s]+$/u, '');
  const first = text[0] ?? '';
  const second = text[1] ?? '';
  const acronym = second !== second.toLowerCase();
  if (!acronym) text = first.toLowerCase() + text.slice(1);
  return text;
}

const UNITS: readonly [string, string, string][] = [
  ['Y', 'year', 'a year'],
  ['M', 'month', 'a month'],
  ['W', 'week', 'a week'],
  ['D', 'day', 'a day'],
  ['H', 'hour', 'an hour'],
  ['TM', 'minute', 'a minute'],
  ['S', 'second', 'a second'],
];

const DURATION_PARTS = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;

/** `"a day"`, `"every 3 days"`, `"every 1 day and 12 hours"`. */
export function describePeriod(duration: string): string {
  const r = DURATION_PARTS.exec(duration);
  if (!r) return `per ${duration}`;
  const parts: { n: string; unit: (typeof UNITS)[number] }[] = [];
  for (let i = 0; i < UNITS.length; i++) {
    const n = r[i + 1];
    if (n !== undefined && Number(n) !== 0) parts.push({ n, unit: UNITS[i] as (typeof UNITS)[number] });
  }
  if (parts.length === 0) return `per ${duration}`;
  const only = parts[0];
  if (parts.length === 1 && only !== undefined && Number(only.n) === 1) return only.unit[2];
  return `every ${list(parts.map((p) => `${p.n} ${p.unit[1]}${Number(p.n) === 1 ? '' : 's'}`))}`;
}

function describeRate(count: number, per: string): string {
  const period = describePeriod(per);
  if (count === 1) return `at most once ${period}`;
  return `up to ${count} times ${period}`;
}

/** `"1 March 2027"`, with `" at 14:30 UTC"` when the time is not midnight. */
export function describeDate(datetime: string): string {
  const r = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/.exec(datetime);
  if (!r) return datetime;
  const day = Number(r[3]);
  const month = MONTHS[Number(r[2]) - 1] ?? r[2];
  const date = `${day} ${month} ${r[1]}`;
  if (r[4] === '00' && r[5] === '00' && r[6] === '00' && r[7] === undefined) return date;
  const seconds = r[6] === '00' && r[7] === undefined ? '' : `:${r[6]}${r[7] ?? ''}`;
  return `${date} at ${r[4]}:${r[5]}${seconds} UTC`;
}

/**
 * One sentence describing what a grant allows, such as
 * "May read your transactions through bank, up to 24 times a day, until 1 March 2027".
 */
export function describeGrant(grant: IssuedGrant, options: DescribeOptions = {}): string {
  const scopes = (grant.scopes ?? []).map((s) => scopePhrase(s, options.scopeDescriptions));
  const appName = options.appName ?? 'this app';
  let head: string;
  switch (grant.kind) {
    case 'capability': {
      head = `May ${list(scopes)} through ${grant.capability ?? 'a capability'}`;
      if (grant.operations !== undefined && grant.operations.length > 0) head += `, limited to ${list(grant.operations)}`;
      if (grant.origin !== undefined) head += ` at ${grant.origin}`;
      if (grant.person !== undefined) head += `, for ${options.personName ?? 'one person'}`;
      break;
    }
    case 'code':
      head = `May run its code module ${grant.code ?? ''}`.trimEnd();
      break;
    case 'access': {
      const actions = grant.actions;
      const resources = grant.resources;
      const doing: string[] = [];
      if (actions === '*') doing.push('use every action');
      else if (actions !== undefined && actions.length > 0) doing.push(`use ${list(actions)}`);
      if (resources === '*') doing.push('read everything');
      else if (resources !== undefined && resources.length > 0) doing.push(`read ${list(resources)}`);
      head = doing.length === 0 ? `May not use or read anything in ${appName}` : `May ${doing.join(' and ')} in ${appName}`;
      const roles = grant.roles;
      if (roles === '*') head += ', with every role';
      else if (roles !== undefined && roles.length > 0) head += `, with the role${roles.length === 1 ? '' : 's'} ${list(roles)}`;
      break;
    }
    case 'authority':
      head = `May approve requests to ${list(scopes)} using ${grant.contract ?? 'a capability'}`;
      break;
    default:
      head = 'Unknown kind of permission';
  }
  if (grant.part !== undefined && grant.part.length > 0) head += ` for its included part ${grant.part.join(' > ')}`;
  const tail: string[] = [];
  if (grant.where.length > 0) tail.push('only when its conditions are met');
  if (grant.rate !== undefined) tail.push(describeRate(grant.rate.count, grant.rate.per));
  tail.push(grant.expiresAt === undefined ? 'with no end date' : `until ${describeDate(grant.expiresAt)}`);
  return [head, ...tail].join(', ');
}
