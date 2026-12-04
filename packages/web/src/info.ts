/**
 * The App info panel: what the host knows about the app a person is using,
 * drawn in the host layer and saying so. Its parts are *What it does* (the
 * explanation in short, with the whole of it one step further, and what is
 * shown in a simpler form), *Permissions* (each one in the words of its
 * scopes, who allowed it and when, with a control to turn it off or on),
 * *People* (who has access, when the instance has more than one person),
 * *Activity* (the audit log this person may read, newest first, in plain
 * words), *Notifications* (what the app sent this person, when the host
 * shows notifications; see notices.ts) and, with the developer option, the
 * resolution report and the raw records.
 *
 * The panel reads everything through an `AppInfoSource`, so it works the
 * same with a runtime in the page (`appInfoFromApp`) and with one on a
 * server, whose host supplies its own source.
 */
import type { AuditEntry, AuditTombstone, AuditView } from '@openappdefinition/grants';
import type { Explanation, Line, Text } from '@openappdefinition/inspect';
import type { ApprovalRequest, ResolutionReport } from '@openappdefinition/runtime';
import { clean, elements, setAttr, uniqueId } from './dom.ts';
import { ordered } from './text-order.ts';
import type { Elements } from './dom.ts';
import { claimBlock, idText } from './approver.ts';
import { renderSegments } from './segments.ts';
import { explanationView } from './views/explanation.ts';
import { reportView } from './views/report.ts';
import { auditView } from './views/audit.ts';
import { CODE_TITLE, durationWords, rateWords, shortTitle, timeWords, titleCase } from './words.ts';
import type { SimplifiedPart } from './paint/types.ts';
import { notificationsPart } from './notices.ts';
import type { BrowserNotifications, NotificationSource } from './notices.ts';
import { languageChoices } from './language-names.ts';

type Maybe<T> = T | Promise<T>;

/** The host's own words for the choice of the language an app is shown in. */
export const LANGUAGE_WORDS = Object.freeze({ label: 'Language', device: 'Match my device' });

/** What a control for the choice of an app's language shows. */
export interface LanguageOffer {
  /** The app's own language tags, in the order of its table: more than one. */
  languages: readonly string[];
  /** The choice in force: one of `languages`, or `''` for `Match my device`. */
  chosen: string;
  /** The language the app is shown in now, or `null` when the session has not said it. */
  shown: string | null;
}

/**
 * Fills a `select` with the choice of an app's language: `Match my device`
 * first (the value `''`), then each of the app's languages by its name in
 * that language, each option marked with its own language and direction.
 * The options are built again only when the languages change, so a list a
 * person has open is not taken from under them; the value is set each time.
 */
export function fillLanguageOptions(e: Elements, select: HTMLSelectElement, offer: LanguageOffer): void {
  const key = offer.languages.join(' ');
  if (select.getAttribute('data-languages') !== key || select.options.length !== offer.languages.length + 1) {
    select.replaceChildren(
      e.h('option', { attrs: { value: '' } }, LANGUAGE_WORDS.device),
      ...languageChoices(offer.languages).map((c) => e.h('option', { attrs: { value: c.tag, lang: c.tag, dir: c.direction } }, c.name)),
    );
    select.setAttribute('data-languages', key);
  }
  const value = offer.chosen !== '' && offer.languages.includes(offer.chosen) ? offer.chosen : '';
  if (select.value !== value) select.value = value;
}

/** The row of App info where a person chooses the language the app is shown in. */
export interface LanguageRow {
  element: HTMLElement;
  update(offer: LanguageOffer | null): void;
}

/**
 * The `Language` row of App info: the same list as the Language button in the bar, as
 * a labelled field that shows the choice in force. Under it, while the choice
 * is `Match my device`, one quiet line says which language that gives now.
 * The host's words are English and read left to right; each language's name
 * is marked with its own. `null` hides the row.
 */
export function languageRow(e: Elements, offer: LanguageOffer, choose: (language: string | null) => void): LanguageRow {
  const { h } = e;
  const id = uniqueId('oad-info-language');
  const select = h('select', { class: 'oad-select', attrs: { id, 'data-action': 'language' } }) as HTMLSelectElement;
  const now = h('p', { class: 'oad-muted oad-small', attrs: { 'data-language-now': '' } });
  const element = h('div', { class: 'oad-field oad-info-language', attrs: { dir: 'ltr', lang: 'en' } }, h('label', { class: 'oad-label', attrs: { for: id } }, LANGUAGE_WORDS.label), select, now);
  select.addEventListener('change', () => choose(select.value === '' ? null : select.value));
  const update = (next: LanguageOffer | null): void => {
    setAttr(element, 'hidden', next === null);
    if (next === null) return;
    fillLanguageOptions(e, select, next);
    const shown = next.shown !== null ? languageChoices([next.shown])[0] : undefined;
    if (select.value !== '' || shown === undefined) {
      setAttr(now, 'hidden', true);
      now.replaceChildren();
      return;
    }
    setAttr(now, 'hidden', false);
    now.replaceChildren('Follows this device: ', h('span', { attrs: { lang: shown.tag, dir: shown.direction } }, shown.name), ' now.');
  };
  update(offer);
  return { element, update };
}

/** One grant request as the App info panel shows it. */
export interface PermissionEntry {
  /** The key decisions use: part path and name joined with dots. */
  key: string;
  name: string;
  part: string[];
  /** Where it stands for this person, or for the instance. */
  status: 'held' | 'declined' | 'unanswered' | 'declinedByParent' | 'unavailable';
  /** Every scope is given by use: the person's act each time is the consent. */
  byUse: boolean;
  /** What is done under it stays inside the app, so nobody is asked (`RequestView.contained`). Absent counts as false. */
  contained?: boolean;
  /** When `contained`: why, a phrase in the host's words that completes "Not asked: ...". */
  notAsked?: string;
  required: boolean;
  personal: boolean;
  /** Whether this person may turn it off or on. */
  answerable: boolean;
  /** What an approver would be shown: its scopes in the catalog's words, limits, provider. */
  request?: ApprovalRequest;
  /** Who allowed it, when it is held and the session says (`RequestView.allowedBy`): the person themselves (`you`) or the owner. */
  allowedBy?: { id?: string; name: string; you: boolean } | null;
  /** When it was allowed, when it is held (`RequestView.allowedAt`, an ISO 8601 date and time). */
  allowedAt?: string | null;
}

/** One person who has access to the instance, as `App.people` gives them. */
export interface PersonEntry {
  id: string;
  name: string;
  owner: boolean;
  key?: string;
  roles?: string[];
  since?: string;
}

/** A page of people, as `App.people` gives it: `next` is handed back as `after` to read the following page. */
export interface PeoplePage {
  people: readonly PersonEntry[];
  next: string | null;
}

/**
 * A page of the audit log as this person may read it, as
 * `App.audit({ order: 'newest', after })` gives it: records in full or in
 * outline, newest first. `next` is handed back as `after` to read the page
 * of older records, never built or read; `error` says that nothing was read.
 */
export interface ActivityPage {
  records: readonly (AuditView | AuditTombstone)[];
  next: string | null;
  error?: { code: string; message?: string };
}

/** What the App info panel reads. Every member is optional; a part with nothing to read is left out. */
export interface AppInfoSource {
  /** The id of the person whose App info this is, so that their own entries read "You". */
  you?: string;
  /** The explanation of the app's definition (`explain` from the inspect package). */
  explanation?(): Maybe<Explanation | null>;
  /** The instance's requests and this person's own, with where each stands. */
  permissions?(): Maybe<PermissionEntry[]>;
  /**
   * The person turns a permission off (`false`) or on again (`true`). Turning
   * on may ask the person through the permission sheet.
   */
  setPermission?(key: string, on: boolean): Promise<{ ok: boolean; message?: string }>;
  /** Who uses the instance, a page at a time, as this person's session reads it (`App.people({ after })`). */
  people?(after?: string): Maybe<PeoplePage>;
  /** The audit log, newest first, a page at a time, as this person's session reads it (`App.audit({ order: 'newest', after })`). */
  activity?(after?: string): Maybe<ActivityPage>;
  /** For the developer option: the resolution report as it stands now (`App.currentReport()`). */
  report?(): Maybe<ResolutionReport | null>;
  /** For the developer option only: every record of the instance as this computer keeps it, which is the host's own view and not what anyone using the app reads. */
  records?(): Maybe<readonly AuditEntry[]>;
  /**
   * The name the app's definition is saved under, for the person the host
   * offers it to (the owner); null for anyone else, who is offered nothing.
   */
  downloadName?(): Maybe<string | null>;
  /**
   * What the host offers to save, for the person it offers it to: the name
   * and what the file holds besides the app, as the host worked it out
   * before anyone presses; null for anyone else. Read in place of
   * `downloadName` when given.
   */
  downloadFile?(): Maybe<DownloadOffer | null>;
  /** Saves the app's definition, as an ordinary download from the host that serves the page. */
  download?(): void;
}

/** The file the host offers to save, as `AppInfoSource.downloadFile` gives it. */
export interface DownloadOffer {
  /** The name the file is saved under. */
  name: string;
  /** How many apps the file carries besides the app, so that it opens alone: 0 for an app that includes nothing. */
  included: number;
  /** How many design systems the file carries: absent or 0 for none. */
  designs?: number;
  /** The `id`s of the catalogs the app and the copies it carries use, other than the format's own, once each: a file never carries a catalog. */
  catalogs?: readonly string[];
  /** When given, why the file holds the app without the apps it includes, in plain words: it then does not open alone. */
  notCarried?: string;
}

/**
 * The line under `Download this app`, true before the press: what the file
 * holds, counted as the host counted it, and nothing about what anyone
 * entered in the app, then the catalogs it needs at hand (`catalogWords`).
 * For a file that cannot carry the apps it includes, it says so and why, and
 * that the file will not open alone, instead of naming catalogs.
 */
export function downloadWords(offer: DownloadOffer): string {
  const line = `Saved as ${offer.name}. The file holds ${fileHolds(offer.included, offer.designs)}, not what anyone entered in it.`;
  if (typeof offer.notCarried !== 'string' || offer.notCarried.trim() === '') {
    const catalogs = catalogWords(offer.catalogs);
    return catalogs === '' ? line : `${line} ${catalogs}`;
  }
  return `${line} ${notAloneWords('It', offer.notCarried)}`;
}

/** A count as a whole number above 0, or 0. */
function countOf(n: unknown): number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * What a saved file holds besides what anyone entered, by how many apps and
 * how many design systems it carries besides the app, in the phrases `oad
 * pack` uses: `the app`, `the app and the app it includes`, `the app and the
 * 2 apps it includes`, `the app and its design system`, `the app and 2
 * design systems`, `the app, the app it includes and 1 design system`. A
 * count that is not a whole number above 0 is read as 0.
 */
export function fileHolds(included: number, designs: number = 0): string {
  const apps = countOf(included);
  const looks = countOf(designs);
  const appWords = apps === 1 ? 'the app it includes' : `the ${apps} apps it includes`;
  const designWords = looks === 1 ? '1 design system' : `${looks} design systems`;
  if (apps === 0) return looks === 0 ? 'the app' : looks === 1 ? 'the app and its design system' : `the app and ${designWords}`;
  return looks === 0 ? `the app and ${appWords}` : `the app, ${appWords} and ${designWords}`;
}

/**
 * The sentence for a saved file whose app, or a copy it carries, uses a
 * catalog other than the format's own: that it opens where that catalog is
 * at hand, named (the first two and how many more), and that no file
 * carries a catalog. Empty for none. Anything other than a string in the
 * list is passed over.
 */
export function catalogWords(catalogs: readonly unknown[] | undefined): string {
  const ids = Array.isArray(catalogs) ? catalogs.filter((c): c is string => typeof c === 'string' && c.trim() !== '') : [];
  if (ids.length === 0) return '';
  const first = ids.slice(0, 2).map((c) => clean(c, 120)).join(', ');
  const named = ids.length <= 2 ? first : `${first} and ${ids.length - 2} more`;
  const which = ids.length === 1 ? 'the catalog it uses is' : 'the catalogs it uses are';
  return `It opens where ${which} at hand (${named}): no file carries a catalog.`;
}

/**
 * The sentence for a saved file that could not carry the apps it includes:
 * `<subject> does not hold the apps it includes, so it will not open alone:
 * <why>.`, the reason cleaned and shortened as everything shown is.
 */
export function notAloneWords(subject: string, why: string): string {
  return `${subject} does not hold the apps it includes, so it will not open alone: ${clean(why, 300).replace(/[.\s]+$/, '')}.`;
}

/** The name a saved definition may have: letters, digits, dots, hyphens and underscores, then `.oad.json`. */
const DOWNLOAD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.oad\.json$/;

/**
 * The name a host's Download gives the definition with this `id`,
 * `<id>.oad.json`, when the `id` is that name's stem as it stands: at most
 * 64 letters, digits, dots, hyphens and underscores, beginning with a letter
 * or a digit and ending with neither a dot nor a hyphen. For any other value
 * undefined: an `id` a host would have to change to make a name of it.
 */
export function downloadNameOf(id: unknown): string | undefined {
  if (typeof id !== 'string' || /[.-]$/.test(id)) return undefined;
  const name = `${id}.oad.json`;
  return DOWNLOAD_NAME.test(name) ? name : undefined;
}

/** Most people listed, and most pages read for them. */
const MAX_PEOPLE = 200;
const MAX_PAGES = 20;

/** The parts of the panel, in order. */
export type InfoPart = 'what' | 'permissions' | 'people' | 'activity' | 'notifications' | 'developer';

/** A time as a person reads it in a list: the hour and minute today, the day otherwise. */
export function shortTime(datetime: string, now: Date = new Date()): string {
  const d = new Date(datetime);
  if (!Number.isFinite(d.getTime())) return clean(datetime, 40);
  try {
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  } catch {
    return timeWords(datetime);
  }
}

const PART_LABELS: Record<InfoPart, string> = {
  what: 'What it does',
  permissions: 'Permissions',
  people: 'People',
  activity: 'Activity',
  notifications: 'Notifications',
  developer: 'Developer',
};

/** The words of a request's scopes, or what a code request asks. */
export function permissionTitle(request: ApprovalRequest | undefined, fallback: string): string {
  if (request === undefined) return titleCase(fallback);
  const target = request.target as { scopes?: { description?: unknown }[]; code?: unknown };
  if (typeof target.code === 'string') return CODE_TITLE;
  const words = (target.scopes ?? []).map((s) => (typeof s.description === 'string' ? shortTitle(s.description).title : '')).filter((w) => w !== '');
  if (words.length === 0) return titleCase(fallback);
  const first = words[0] as string;
  return words.length === 1 ? first : `${first}, and ${words.length - 1} more`;
}

/** Short plain phrases for a request's limits: how long, how often, under what condition. */
export function limitPhrases(request: ApprovalRequest | undefined): string[] {
  if (request === undefined) return [];
  const out: string[] = [];
  if (typeof request.duration === 'string') {
    const d = durationWords(request.duration);
    if (d !== undefined) out.push(`Ends after ${d}`);
  }
  if (request.rate !== undefined && typeof request.rate.count === 'number') out.push(`At most ${rateWords(request.rate).replace(/^(up to|at most) /, '')}`);
  return out;
}

/** The host's phrase for why nobody is asked, cleaned, without a closing stop; a phrase that is not plain text gives the plain reason. */
function notAskedWords(phrase: unknown): string {
  const text = typeof phrase === 'string' ? clean(phrase, 120).replace(/[.\s]+$/u, '') : '';
  return text === '' ? 'it stays inside the app' : text;
}

function statusWords(p: PermissionEntry, ownerName: (p: PermissionEntry) => string): string {
  if (p.byUse) return 'You choose each time, so there is nothing to allow.';
  switch (p.status) {
    case 'held': {
      // Nobody was asked: the host says why, in its own words.
      if (p.contained === true) return `Not asked: ${notAskedWords(p.notAsked)}.`;
      const who = p.allowedBy === undefined || p.allowedBy === null ? '' : p.allowedBy.you ? ' by you' : ` by ${clean(p.allowedBy.name, 80)}`;
      const when = typeof p.allowedAt === 'string' && p.allowedAt !== '' ? (new Date(p.allowedAt).toDateString() === new Date().toDateString() ? ' today' : ` on ${shortTime(p.allowedAt)}`) : '';
      return `Allowed${who}${when}.`;
    }
    case 'declined':
      return p.answerable ? 'Off. You can turn it on again.' : `Off. Only ${ownerName(p)} can turn it on.`;
    case 'unanswered':
      return p.required ? 'Not answered yet. The app needs it to open.' : 'Not asked yet. The app asks when you first need it.';
    case 'declinedByParent':
      return 'Off. The app turned it off for a part it includes.';
    default:
      return 'Not available on this computer.';
  }
}

/** How many times a record that stands for several happened, and until when: ", 12 times until 14:32". */
function timesWords(entry: { count?: unknown; until?: unknown }): string {
  const n = entry.count;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 2) return '';
  const until = typeof entry.until === 'string' && entry.until !== '' ? ` until ${shortTime(entry.until)}` : '';
  return `, ${n} times${until}`;
}

/** The most names of changed parts one activity line gives; the rest are counted. */
const PARTS_NAMED = 3;

/**
 * The parts an update record says changed: how many in all (`partsChanged`,
 * else the length of `parts`) and the names of the first few, each the path
 * of a part joined with ` › ` (one name for a part of the app, the whole
 * path for a part of a part). In full and in outline alike: an outline keeps
 * each entry's `part` and the count. Null for a record written before
 * updates named their parts, or one in which no part changed.
 */
function changedParts(data: Record<string, unknown>): { count: number; names: string[] } | null {
  const list = Array.isArray(data['parts']) ? (data['parts'] as unknown[]) : undefined;
  const total = data['partsChanged'];
  if (list === undefined && total === undefined) return null;
  const names: string[] = [];
  for (const entry of list ?? []) {
    const path = entry !== null && typeof entry === 'object' ? (entry as { part?: unknown }).part : undefined;
    if (!Array.isArray(path) || path.length === 0 || !path.every((s) => typeof s === 'string' && s !== '')) continue;
    if (names.length < PARTS_NAMED) names.push(path.join(' › '));
  }
  const listed = list?.length ?? 0;
  const count = Math.max(typeof total === 'number' && Number.isSafeInteger(total) ? total : 0, listed, names.length);
  return count === 0 ? null : { count, names };
}

/** Why something the app would have done next did not run. */
const CASCADE_WORDS = 'because one change set off too many others';

/**
 * One audit entry in plain words. Identifiers chosen by the app are shown as
 * identifiers. A record in outline is worded from what an outline holds: who
 * acted, values and messages are not in it, and nothing stands in for them.
 * A record that stands for several says how many times and until when.
 */
export function activityLine(e: Elements, entry: AuditEntry | AuditView, you: string | undefined): HTMLElement | null {
  const line = activityPhrase(e, entry, you);
  if (line === null || 'evicted' in entry || entry.kind === 'event') return line;
  const times = timesWords(entry);
  if (times !== '') line.append(times);
  return line;
}

function activityPhrase(e: Elements, entry: AuditEntry | AuditView, you: string | undefined): HTMLElement | null {
  const { h } = e;
  if (entry === null || typeof entry !== 'object' || 'evicted' in entry) return null;
  const outline = (entry as { outline?: unknown }).outline === true;
  const data = (entry.data !== null && typeof entry.data === 'object' ? entry.data : {}) as Record<string, unknown>;
  const str = (k: string): string | undefined => (typeof data[k] === 'string' ? (data[k] as string) : undefined);
  const principal = 'principal' in entry ? entry.principal : undefined;
  const who = principal === undefined ? 'Someone' : principal.id === you && principal.kind === 'person' ? 'You' : principal.kind === 'app' ? 'The app' : clean(typeof principal.name === 'string' && principal.name !== '' ? principal.name : principal.id, 60);
  const failed = entry.outcome !== 'ok';
  const phrase = (...parts: (string | Node)[]): HTMLElement => h('span', null, ...parts);
  switch (entry.kind) {
    case 'rule': {
      // A rule not run, or a value not read, because a chain of causes went too deep: in full and in outline alike, `phase` says so and `rule` or `source` names what.
      if (str('phase') !== 'skipped') return null;
      const rule = str('rule');
      const source = str('source');
      if (rule !== undefined) return phrase('The rule ', idText(e, rule, 60), ` did not run, ${CASCADE_WORDS}`);
      if (source !== undefined) return phrase(idText(e, source, 60), ` was not read, ${CASCADE_WORDS}`);
      return phrase(`Something the app would have done next did not run, ${CASCADE_WORDS}`);
    }
    case 'event': {
      // Events dropped because too many waited, which the record says in full and in outline alike.
      if (data['dropped'] !== true) return null;
      const cap = str('capability');
      const ev = str('event');
      const n = typeof entry.count === 'number' && Number.isSafeInteger(entry.count) && entry.count > 1 ? entry.count : 1;
      const until = n > 1 && typeof entry.until === 'string' && entry.until !== '' ? `, until ${shortTime(entry.until)}` : '';
      const what = cap === undefined || ev === undefined ? null : idText(e, `${cap}.${ev}`, 80);
      // The count is said in the line itself (`activityLine` does not repeat it for events).
      return what === null
        ? phrase(n === 1 ? 'An event was dropped' : `${n} events were dropped`, ', because too many were waiting', until)
        : phrase(n === 1 ? 'An event ' : `${n} `, what, n === 1 ? ' was dropped' : ' events were dropped', ', because too many were waiting', until);
    }
    case 'state': {
      // A write that could not be saved, which the record says in full and in outline alike, and whether it was made offline.
      if (data['discarded'] !== true) return null;
      return phrase(data['offline'] === true ? 'A change made while offline could not be saved, so it was discarded' : 'A change could not be saved, so it was discarded');
    }
    case 'action': {
      const phase = str('phase');
      if (phase === 'invoke') return null;
      const action = str('action');
      if (action === undefined) return null;
      // An outline does not say who acted, so the line does not either.
      if (outline) return failed ? phrase(idText(e, action, 60), ' was run, and did not go through') : phrase(idText(e, action, 60), ' was run');
      return failed ? phrase(`${who} tried to run `, idText(e, action, 60), ', which did not go through') : phrase(`${who} ran `, idText(e, action, 60));
    }
    case 'operation': {
      if (str('phase') === 'invoke') return null;
      const cap = str('capability');
      const op = str('operation');
      if (cap === undefined) return null;
      return phrase(failed ? 'A call to ' : 'The app used ', idText(e, op === undefined ? cap : `${cap}.${op}`, 80), failed ? ' did not go through' : data['repeated'] === true ? ' again, without repeating its effect' : '');
    }
    case 'egress':
      return str('origin') === undefined ? null : phrase(failed ? 'Content from ' : 'The app showed content from ', idText(e, str('origin'), 120), failed ? ' was blocked' : '');
    case 'code':
      return phrase(failed ? 'The app’s own code failed to run' : 'The app ran its own code');
    case 'grant.issue': {
      const request = str('request');
      if (request === undefined) return null;
      if (data['byUse'] === true) return phrase('Given by use: ', idText(e, request, 60));
      if (data['contained'] === true) return phrase('Given without asking: ', idText(e, request, 60));
      return outline ? phrase(idText(e, request, 60), ' was allowed') : phrase(`${who} allowed `, idText(e, request, 60));
    }
    case 'grant.revoke': {
      const request = str('request');
      if (request === undefined || data['declined'] !== true) return null;
      return outline ? phrase(idText(e, request, 60), ' was turned off') : phrase(`${who} turned off `, idText(e, request, 60));
    }
    case 'grant.deny': {
      const request = str('request');
      if (request === undefined || data['answered'] !== true) return null;
      return outline ? phrase(idText(e, request, 60), ' was declined') : phrase(`${who} declined `, idText(e, request, 60));
    }
    case 'update': {
      const version = str('toVersion');
      if (version === undefined) return null;
      const updated = `The app was updated to version ${clean(version, 40)}`;
      const parts = changedParts(data);
      if (parts === null) return phrase(updated);
      // The app's digest says whether the app itself changed: its version may be the same either way.
      const from = str('fromDigest');
      const alone = from !== undefined && from === str('toDigest');
      const subject = parts.count === 1 ? `${alone ? 'An' : 'an'} app it includes changed` : `${parts.count} apps it includes changed`;
      const names: (string | Node)[] = [];
      parts.names.forEach((name, i) => names.push(i === 0 ? ': ' : ', ', idText(e, name, 120)));
      if (parts.count > parts.names.length && parts.names.length > 0) names.push(` and ${parts.count - parts.names.length} more`);
      return alone ? phrase(subject, ...names) : phrase(updated, ', and ', subject, ...names);
    }
    case 'lifecycle': {
      const ev = str('event');
      if (ev === 'install') return phrase('The app was installed');
      if (ev === 'load' && failed) return phrase('The app did not open');
      return null;
    }
    case 'flow': {
      const flow = str('flow');
      const to = str('to');
      return flow === undefined || to === undefined ? null : phrase(idText(e, flow, 60), ' moved to ', idText(e, to, 60));
    }
    default:
      return null;
  }
}

/**
 * The lines of the explanation's summary a person reads in ten seconds, by
 * their topic: what the app is in its author's words, what it does on its
 * own and when, and what it reaches (outside services, what it can change
 * or send, cost, web origins). Everything else (its id and version, counts,
 * what agents can call, roles, code) is in the full explanation.
 */
const BRIEF_TOPICS: readonly string[] = ['onItsOwn', 'reach', 'effects', 'cost', 'network', 'incomplete'];

/** A generated line that starts with a label ("On its own: …") as a label and the rest. */
function labelled(e: Elements, text: Text): HTMLElement {
  const first = text[0];
  const m = first !== undefined && first.type === 'text' ? /^([A-Z][A-Za-z ]{2,30}): (.*)$/s.exec(first.text) : null;
  if (m === null) return e.h('p', { class: 'oad-info-line' }, renderSegments(e, text));
  const rest: Text = [{ type: 'text', text: m[2] as string }, ...text.slice(1)];
  return e.h('div', { class: 'oad-info-line oad-info-pair' }, e.h('span', { class: 'oad-info-line-label' }, m[1] as string), e.h('p', null, renderSegments(e, rest, { sentence: true })));
}

/** What "What it does" shows before "The full explanation". */
export function briefSummary(e: Elements, lines: readonly Line[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  const known = lines.some((l) => typeof l.topic === 'string' && (l.topic === 'description' || BRIEF_TOPICS.includes(l.topic)));
  if (!known) {
    // A source whose lines carry no topics: the summary as it comes, shortened.
    for (const line of lines.slice(0, 12)) out.push(e.h('p', null, renderSegments(e, line.text)));
    return out;
  }
  const description = lines.find((l) => l.topic === 'description');
  const words = description?.text.filter((s) => s.type === 'author').map((s) => s.text).join(' ') ?? '';
  if (words.trim() !== '') out.push(claimBlock(e, 'In its author’s words', words, 600));
  for (const line of lines) {
    if (typeof line.topic !== 'string' || !BRIEF_TOPICS.includes(line.topic)) continue;
    // Where it names no web origin there is nothing to read about one.
    if (line.topic === 'network' && !line.text.some((s) => s.type !== 'text')) continue;
    out.push(labelled(e, line.text));
  }
  return out;
}

/** Builds the panel's content for `source`. `refresh` asks the shell to draw it again. */
export function infoPanel(
  e: Elements,
  ctx: {
    source: AppInfoSource;
    /** The app's name as the panel's sentences show it. A function is read each time the name is written, so the panel follows a change of the app's language (`renamed`). */
    appName: string | (() => string);
    you: string | undefined;
    developer: boolean;
    simplified: readonly SimplifiedPart[];
    missing: string[];
    first: InfoPart | undefined;
    close: () => void;
    onPart: (part: InfoPart) => void;
    /**
     * Turning on a request not answered yet shows the permission sheet. When
     * given, the press is handed to it, so the shell can close the panel
     * while the sheet is shown and open it again afterwards.
     */
    askFor?: (key: string) => void;
    /** The person's notifications, where the host shows them: the Notifications part reads them. */
    notifications?: { source: NotificationSource; browser: BrowserNotifications | null; identity: () => { name: string; icon: string | null } };
    /** The row where the person chooses the app's language, drawn in the first part after its summary; `null` for none. */
    language?: () => HTMLElement | null;
  },
): { content: HTMLElement; heading: HTMLElement; titleId: string; ready: Promise<void>; renamed: () => void } {
  const { h } = e;
  const appName = (): string => (typeof ctx.appName === 'function' ? ctx.appName() : ctx.appName);
  const titleId = uniqueId('oad-info-title');
  const heading = h('h2', { class: 'oad-info-title', attrs: { id: titleId, tabindex: -1 } }, 'App info');
  const subWords = (): string => `${appName()} runs on this computer. Shown by this computer, not by the app.`;
  const sub = h('p', { class: 'oad-info-sub' }, subWords());
  /** The app's name changed while the panel is open: the sentence under the heading says the new one. */
  const renamed = (): void => {
    const words = subWords();
    if (sub.textContent !== words) sub.textContent = words;
  };
  const close = h('button', { class: 'oad-btn oad-btn--quiet oad-icon-btn', attrs: { type: 'button', 'aria-label': 'Close app info', 'data-action': 'close' }, on: { click: () => ctx.close() } }, '✕');
  const tablist = h('div', { class: 'oad-info-tabs', attrs: { role: 'tablist', 'aria-label': 'App info' } });
  const panels = h('div', { class: 'oad-info-panels' });
  const content = h('div', { class: 'oad-info' }, h('div', { class: 'oad-info-head' }, h('div', { class: 'oad-grow' }, heading, sub), close), tablist, panels);

  const parts: InfoPart[] = ['what', 'permissions', 'activity'];
  if (ctx.notifications !== undefined) parts.push('notifications');
  if (ctx.developer) parts.push('developer');
  const notes = ctx.notifications === undefined ? undefined : notificationsPart(e, { source: ctx.notifications.source, browser: ctx.notifications.browser, appName: ctx.notifications.identity, close: () => ctx.close() });
  const tabs = new Map<InfoPart, { tab: HTMLButtonElement; panel: HTMLElement }>();
  let current: InfoPart = ctx.first !== undefined && parts.includes(ctx.first) ? ctx.first : 'what';

  const select = (part: InfoPart, focus: boolean): void => {
    current = part;
    for (const [p, { tab, panel }] of tabs) {
      const on = p === part;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.tabIndex = on ? 0 : -1;
      panel.hidden = !on;
      if (on && focus) tab.focus();
      // On a narrow window the tabs scroll sideways: the chosen one is brought into view.
      if (on && typeof tab.scrollIntoView === 'function') {
        try {
          tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } catch {
          // Scrolling is best effort.
        }
      }
    }
    // The notifications listed count as seen once their part is in view.
    if (part === 'notifications') notes?.inView();
    ctx.onPart(part);
  };
  const addTab = (part: InfoPart, index: number): void => {
    const tabId = uniqueId('oad-info-tab');
    const panelId = uniqueId('oad-info-panel');
    const tab = h('button', { class: 'oad-info-tab', attrs: { type: 'button', role: 'tab', id: tabId, 'aria-controls': panelId, 'data-part': part }, on: { click: () => select(part, false) } }, PART_LABELS[part]) as HTMLButtonElement;
    const panel = h('div', { class: 'oad-info-panel', attrs: { role: 'tabpanel', id: panelId, 'aria-labelledby': tabId, tabindex: 0, 'data-part': part, hidden: true } }, h('p', { class: 'oad-muted' }, 'Loading…'));
    tabs.set(part, { tab, panel });
    const before = tablist.children[index] ?? null;
    tablist.insertBefore(tab, before);
    panels.insertBefore(panel, panels.children[index] ?? null);
  };
  parts.forEach((p, i) => addTab(p, i));
  tablist.addEventListener('keydown', (event: KeyboardEvent) => {
    const order = Array.from(tabs.keys());
    const i = order.indexOf(current);
    let next: number | undefined;
    if (event.key === 'ArrowRight') next = (i + 1) % order.length;
    else if (event.key === 'ArrowLeft') next = (i - 1 + order.length) % order.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = order.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    select(order[next] as InfoPart, true);
  });

  const fill = (part: InfoPart, ...children: (Node | null)[]): void => {
    tabs.get(part)?.panel.replaceChildren(...children.filter((c): c is Node => c !== null));
  };
  const safe = async <T,>(f: (() => Maybe<T>) | undefined): Promise<T | undefined> => {
    if (f === undefined) return undefined;
    try {
      return await f();
    } catch {
      return undefined;
    }
  };

  const drawWhat = async (): Promise<void> => {
    const explanation = await safe(ctx.source.explanation?.bind(ctx.source));
    const summary = h('div', { class: 'oad-info-summary' });
    if (explanation !== undefined && explanation !== null && Array.isArray(explanation.summary)) summary.append(...briefSummary(e, explanation.summary));
    else summary.append(h('p', { class: 'oad-muted' }, 'This computer cannot describe this app.'));
    let full: HTMLElement | null = null;
    if (explanation !== undefined && explanation !== null) {
      const more = h('details', { class: 'oad-info-more' }, h('summary', null, 'The full explanation'));
      more.addEventListener('toggle', () => {
        if ((more as HTMLDetailsElement).open && more.childElementCount === 1) more.append(explanationView(explanation, { document: e.document, headingLevel: 3 }));
      });
      full = more;
    }
    const simpler = ctx.simplified.length + ctx.missing.length === 0 ? null : h(
      'div',
      { class: 'oad-info-notes' },
      h('h3', { class: 'oad-h4' }, 'On this computer'),
      h('ul', { class: 'oad-lines' }, ...ctx.missing.map((m) => h('li', null, m)), ...ctx.simplified.slice(0, 20).map((s) => h('li', null, ordered(e, s.label), ` ${s.note}`))),
    );
    fill('what', summary, ctx.language?.() ?? null, simpler, full, await downloadBlock());
  };

  /** `Download this app`, for the person the host offers the definition to; the host saves it, and the panel holds no address. */
  const downloadBlock = async (): Promise<HTMLElement | null> => {
    const save = ctx.source.download;
    const offer: DownloadOffer | null | undefined = ctx.source.downloadFile !== undefined
      ? await safe(ctx.source.downloadFile.bind(ctx.source))
      : await safe(ctx.source.downloadName?.bind(ctx.source)).then((n) => (typeof n === 'string' ? { name: n, included: 0 } : null));
    const name = offer?.name;
    if (save === undefined || offer === null || offer === undefined || typeof name !== 'string' || !DOWNLOAD_NAME.test(name)) return null;
    const button = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'download' } }, 'Download this app') as HTMLButtonElement;
    button.addEventListener('click', () => {
      try {
        save.call(ctx.source);
      } catch {
        // Nothing more to do here: the browser says how a download went.
      }
    });
    // A file that will not open alone is a warning, drawn as the page draws one; otherwise the line is a quiet note.
    const warns = typeof offer.notCarried === 'string' && offer.notCarried.trim() !== '';
    const line = warns
      ? h('p', { class: 'oad-notice oad-notice--warning oad-small' }, h('span', { class: 'oad-notice-mark', attrs: { 'aria-hidden': 'true' } }, '!'), h('span', null, downloadWords(offer)))
      : h('p', { class: 'oad-muted oad-small' }, downloadWords(offer));
    return h('div', { class: 'oad-info-notes', attrs: { 'data-part': 'download' } }, button, line);
  };

  const drawPermissions = async (): Promise<void> => {
    if (ctx.source.permissions === undefined) {
      // Nothing to read from: the app is not open, which says nothing about what it asks for.
      fill('permissions', h('p', { class: 'oad-muted' }, 'Permissions cannot be shown while the app is not open.'));
      return;
    }
    const list = (await safe(ctx.source.permissions.bind(ctx.source))) ?? [];
    const shown = list.filter((p) => p.status !== 'unavailable' || p.required);
    if (shown.length === 0) {
      fill('permissions', h('p', { class: 'oad-muted' }, 'This app asks for no permissions.'));
      return;
    }
    const rows = h('ul', { class: 'oad-info-rows' });
    for (const p of shown) {
      const status = h('span', { class: 'oad-info-row-note' }, statusWords(p, () => 'the owner'));
      const limits = p.status === 'held' && !p.byUse ? limitPhrases(p.request) : [];
      let control: HTMLElement | null = null;
      if (ctx.source.setPermission !== undefined && p.answerable && !p.byUse && (p.status === 'held' || p.status === 'declined' || (p.status === 'unanswered' && !p.required))) {
        const on = p.status !== 'held';
        const button = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-permission': clean(p.key, 120), 'data-turn': on ? 'on' : 'off' } }, on ? 'Turn on' : 'Turn off') as HTMLButtonElement;
        const holder = h('div', { class: 'oad-info-row-control' }, button);
        const turn = (): void => {
          button.disabled = true;
          void ctx.source.setPermission!(p.key, on).then(
            (r) => {
              if (!r.ok) status.textContent = clean(r.message ?? 'That did not work.', 300);
              void drawPermissions();
            },
            () => void drawPermissions(),
          );
        };
        button.addEventListener('click', () => {
          if (on && p.status === 'unanswered' && ctx.askFor !== undefined) {
            ctx.askFor(p.key);
            return;
          }
          if (on || !p.required) {
            turn();
            return;
          }
          // A permission the app needs: asked once, here, that the app will not open without it.
          const keep = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'keep-on' } }, 'Keep it on') as HTMLButtonElement;
          const off = h('button', { class: 'oad-btn oad-btn--small oad-btn--danger', attrs: { type: 'button', 'data-action': 'turn-off' } }, 'Turn off') as HTMLButtonElement;
          const ask = h('div', { class: 'oad-info-row-ask', attrs: { role: 'group', 'data-permission': clean(p.key, 120) } }, h('p', { class: 'oad-small' }, `${appName()} will not open without this permission. Turn it off anyway?`), h('div', { class: 'oad-info-row-ask-actions' }, keep, off));
          keep.addEventListener('click', () => {
            holder.replaceChildren(button);
            button.focus();
          });
          off.addEventListener('click', () => {
            off.disabled = true;
            keep.disabled = true;
            turn();
          });
          holder.replaceChildren(ask);
          keep.focus();
        });
        control = holder;
      }
      rows.append(
        h(
          'li',
          { class: 'oad-info-row', attrs: { 'data-key': clean(p.key, 120), 'data-status': p.byUse ? 'byUse' : p.status } },
          h('div', { class: 'oad-info-row-text' }, h('span', { class: 'oad-info-row-title' }, ordered(e, permissionTitle(p.request, p.name))), status, limits.length > 0 ? h('span', { class: 'oad-info-row-note' }, `${limits.join('. ')}.`) : null),
          control,
        ),
      );
    }
    fill('permissions', rows);
  };

  const drawPeople = async (): Promise<boolean> => {
    // Read as the session reads them, a page at a time, up to MAX_PEOPLE.
    const people: PersonEntry[] = [];
    let after: string | undefined;
    let complete = false;
    for (let i = 0; i < MAX_PAGES && people.length < MAX_PEOPLE; i++) {
      const page = await safe(ctx.source.people === undefined ? undefined : () => ctx.source.people!(after));
      if (page === undefined || page === null || typeof page !== 'object' || !Array.isArray(page.people)) break;
      for (const p of page.people) if (p !== null && typeof p === 'object' && typeof p.id === 'string' && people.length < MAX_PEOPLE) people.push(p);
      if (typeof page.next !== 'string') {
        complete = page.next === null;
        break;
      }
      after = page.next;
    }
    if (people.length < 2) return false;
    if (!tabs.has('people')) addTab('people', 2);
    const isYou = (p: PersonEntry): boolean => ctx.you !== undefined && p.id === ctx.you;
    const sorted = [...people].sort((a, b) => Number(b.owner === true) - Number(a.owner === true) || Number(isYou(b)) - Number(isYou(a)));
    // Only the owner reads everyone who has access; anyone else reads the owner and themselves, so no total is claimed for them.
    const owner = people.some((p) => p.owner === true && isYou(p));
    const lead = owner ? (complete ? `${people.length} have access to this app.` : `More than ${people.length} have access to this app.`) : 'Only the owner sees everyone who has access.';
    const name = (p: PersonEntry): string => clean(typeof p.name === 'string' && p.name.trim() !== '' ? p.name : p.id, 80);
    fill(
      'people',
      h('p', { class: 'oad-muted oad-small' }, lead),
      h('ul', { class: 'oad-info-rows' }, ...sorted.map((p) => h('li', { class: 'oad-info-row' }, h('div', { class: 'oad-info-row-text' }, h('span', { class: 'oad-info-row-title' }, ordered(e, name(p)), isYou(p) ? ' (you)' : ''), h('span', { class: 'oad-info-row-note' }, p.owner === true ? 'Owner' : 'Member'))))),
    );
    if (tabs.get('people') !== undefined) tabs.get('people')!.panel.hidden = current !== 'people';
    return true;
  };

  const drawActivity = async (): Promise<void> => {
    const read = ctx.source.activity === undefined ? undefined : (after: string | undefined) => safe(() => ctx.source.activity!(after));
    const usable = (p: ActivityPage | undefined): p is ActivityPage => p !== undefined && p !== null && typeof p === 'object' && Array.isArray(p.records) && p.error === undefined;
    const list = h('ul', { class: 'oad-info-events' });
    const seen = new Set<string>();
    let shown = 0;
    // Pages come newest first: one page is read to draw, and each "Show earlier" reads the one its `next` leads to.
    const addPage = (page: ActivityPage): void => {
      for (const r of page.records) {
        if (r === null || typeof r !== 'object' || typeof r.id !== 'string' || seen.has(r.id)) continue;
        seen.add(r.id);
        const line = activityLine(e, r, ctx.you);
        if (line === null) continue;
        shown++;
        list.append(h('li', { class: 'oad-info-event' }, h('time', { class: 'oad-info-time', attrs: { datetime: clean(r.at, 40), title: timeWords(r.at) } }, shortTime(r.at)), line));
      }
    };
    const more = h('div', null);
    const note = h('p', { class: 'oad-muted oad-small', attrs: { hidden: true } }, 'Earlier activity could not be read.');
    // Offers the page `next` leads to, handing the cursor back exactly as it came.
    const offer = (next: unknown): void => {
      if (read === undefined || typeof next !== 'string') {
        more.replaceChildren();
        setAttr(more, 'hidden', true);
        return;
      }
      const button = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'earlier' } }, 'Show earlier') as HTMLButtonElement;
      button.addEventListener('click', () => {
        button.disabled = true;
        void read(next).then((page) => {
          if (!usable(page)) {
            offer(null);
            setAttr(note, 'hidden', false);
            return;
          }
          addPage(page);
          offer(page.next);
        });
      });
      more.replaceChildren(button);
      setAttr(more, 'hidden', false);
    };
    const newest = read === undefined ? undefined : await read(undefined);
    if (usable(newest)) {
      addPage(newest);
      offer(newest.next);
    } else offer(null);
    const nothing = usable(newest) && shown === 0 && more.hidden;
    fill('activity', nothing ? h('p', { class: 'oad-muted' }, 'Nothing has happened yet.') : list, nothing ? null : more, nothing ? null : note);
  };

  const drawDeveloper = async (): Promise<void> => {
    const report = await safe(ctx.source.report?.bind(ctx.source));
    const records = (await safe(ctx.source.records?.bind(ctx.source))) ?? [];
    fill(
      'developer',
      report === undefined || report === null ? null : reportView(report, { document: e.document, headingLevel: 3 }),
      h('h3', { class: 'oad-h4' }, 'Audit records'),
      h('p', { class: 'oad-muted oad-small', attrs: { 'data-note': 'host-view' } }, 'This computer’s own view of the log: every record, in full. Nobody using the app reads it like this; Activity shows what you may read.'),
      auditView([...records].reverse(), { document: e.document, limit: 200 }),
    );
  };

  if (notes !== undefined) fill('notifications', notes.content);
  select(current, false);
  const ready = Promise.all([drawWhat(), drawPermissions(), drawActivity(), notes?.ready ?? Promise.resolve(), ctx.developer ? drawDeveloper() : Promise.resolve(), drawPeople()]).then(() => {
    select(current, false);
  });
  return { content, heading, titleId, ready, renamed };
}

export { PART_LABELS as INFO_PART_LABELS };
