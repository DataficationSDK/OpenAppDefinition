/**
 * The permission sheet: where a person decides what an app may do
 * (core.md section 6, "When a request is asked"; contracts.md section 4).
 *
 * Everything asked at one moment is one short sheet answered by one act: a
 * line saying the host is asking and not the app, a heading on one line with
 * the app's name as a name inside the host's own sentence, the requests, and
 * the buttons, which stay in view while the requests scroll. A request leads
 * with a short title from its scope's description, what it is about as the
 * definition calls it, and marks where it deserves a closer look. The only
 * request on a sheet is a card with its reason, provider and duration up
 * front; several are compact rows that each open to the same content. The
 * rest (its condition, identifiers) is one step away in "Details and
 * limits". An optional request on the sheet is a switch that starts off. A request
 * asked when the person's own act first needs it (`moment: "call"`) is a
 * small prompt next to what they pressed.
 *
 * Rules the sheet holds to:
 *
 * - Nothing is allowed without a press of the approving button, which
 *   ignores activation for its first half second; a press of the person's
 *   own that it ignores is answered in the sheet with `PRESS_AGAIN`. "Not now", closing,
 *   Escape and disposing allow nothing and remember nothing; a malformed or
 *   duplicated request is declined.
 * - A decision only ever narrows: it may shorten the duration, and is
 *   checked against the request with the grants package's comparisons
 *   before it is returned. One that fails the check is a decline.
 * - Text written by the app (its name, its reasons) is always marked as the
 *   app's: a quoted name inside a host sentence, or a labelled quotation.
 */
import { directionOfLanguage } from '@openappdefinition/core';
import { durationNoLonger, rateNoLooser } from '@openappdefinition/grants';
import type { AppRef, Decision, Principal } from '@openappdefinition/grants';
import { phraseExpression } from '@openappdefinition/inspect';
import type { ApprovalContext, ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { clean, displayText, elements, exactString, safeUrl, setAttr, uniqueId } from './dom.ts';
import { ordered, quotedNameParts } from './text-order.ts';
import { iconElement } from './controls/icons.ts';
import type { Elements } from './dom.ts';
import { ACTIVATION_DELAY_MS } from './root.ts';
import type { AnchorRect, DialogContent, DialogControl, HostRoot } from './root.ts';
import { renderSegments } from './segments.ts';
import { CODE_LINE, CODE_TITLE, durationWords, nameText, pricingWords, quotedName, rateWords, sensitivityOf, shortTitle, splitContract, titleCase, unquoted } from './words.ts';
import type { Sensitivity } from './words.ts';

/** What the app says about itself. Shown only as the app's own words. */
export interface AppDescription {
  name?: string;
  description?: string;
  /** The language the app is shown in, set as `lang` on the app's own words the sheet shows; `null` or absent when none is known. */
  language?: string | null;
  /**
   * The language `name` is written in, when the runtime says it
   * (`ApprovalContext.meta.nameLanguage`, an app with `localization`): the
   * name is marked with it and ordered in its direction. A name that fell
   * back to another language than the app's is marked as what it is.
   */
  nameLanguage?: string;
  /** The language `description` is written in, as for `nameLanguage`. */
  descriptionLanguage?: string;
}

export interface ApproverOptions {
  /**
   * The app's own name and description for an app instance. Without it the
   * sheet uses the `meta` the runtime passes in the approver's context.
   */
  describeApp?: (app: AppRef) => AppDescription | undefined;
  /** Durations offered as shorter alternatives to what a request asks for. */
  durations?: readonly string[];
  /** How long after the sheet appears the approving button ignores activation. Default 500 ms. */
  activationDelayMs?: number;
  /**
   * Where the person last pressed, for a request asked while their own act
   * waits for it (`moment: "call"`): the prompt is drawn next to it.
   */
  anchor?: () => AnchorRect | null | undefined;
  /**
   * True: the sheet says that answers can be changed "in App info, in your
   * browser", for a page that shows the sheet but cannot show App info.
   * Default false.
   */
  appInfoInBrowser?: boolean;
}

/** What the web approver also reads from the context of one `decide`. */
export interface WebApprovalContext extends ApprovalContext {
  /**
   * When it fires, the sheet closes at once (or is never shown, if it is
   * still queued), nothing is answered, and `decide` settles as for a sheet
   * closed without an answer.
   */
  signal?: AbortSignal;
  /** Called once, when the sheet is put on the screen, before its activation delay starts. */
  shown?: () => void;
  /** As `ApproverOptions.appInfoInBrowser`, for this sheet. */
  appInfoInBrowser?: boolean;
}

export interface WebApprover extends Approver {
  decide(requests: ApprovalRequest[], ctx: WebApprovalContext): Promise<Record<string, Decision>>;
  /** Declines everything open or queued and refuses later calls. */
  dispose(): void;
}

/** Shorter durations a person can choose instead of the requested one. */
export const DEFAULT_DURATIONS: readonly string[] = ['P1D', 'P7D', 'P1M', 'P3M', 'P6M', 'P1Y'];

/**
 * The line a sheet, a prompt or a confirmation shows when the person's own
 * press on its approving button came too soon to count: right after it
 * appeared or moved, or right after the page came back into view or its
 * window gained the focus.
 */
export const PRESS_AGAIN = 'Press again to confirm.';

/**
 * Whether a press on an approving button that did not count is to be told:
 * only a press the browser marks as the person's own.
 */
export function tellPressAgain(event: Event | undefined): boolean {
  return event !== undefined && event !== null && event.isTrusted === true;
}

/** The key the runtime expects: part path and request name joined with dots. */
export function requestKey(request: { name: string; part: readonly string[] }): string {
  return [...request.part, request.name].join('.');
}

type Narrowing = { scopes?: string[]; where?: string; rate?: { count: number; per: string }; duration?: string };

/**
 * True when `decision` declines or narrows `request` and never widens it:
 * scopes are a non-empty subset of the requested ones, the duration is no
 * longer than the requested one, a rate is no looser, and there are no
 * other fields. A code request accepts no scopes or condition.
 */
export function isNarrowing(request: ApprovalRequest, decision: Decision): boolean {
  if (decision === false) return true;
  if (decision === null || typeof decision !== 'object' || Array.isArray(decision)) return false;
  const d = decision as Narrowing;
  for (const key of Object.keys(d)) if (!['scopes', 'where', 'rate', 'duration'].includes(key)) return false;
  const target = request.target;
  const isCode = 'code' in target;
  if (d.scopes !== undefined) {
    if (isCode || !Array.isArray(d.scopes) || d.scopes.length === 0) return false;
    const requested = new Set(target.scopes.map((s) => s.name));
    if (new Set(d.scopes).size !== d.scopes.length) return false;
    if (!d.scopes.every((s) => typeof s === 'string' && requested.has(s))) return false;
  }
  if (d.where !== undefined && (isCode || typeof d.where !== 'string')) return false;
  if (d.duration !== undefined) {
    if (typeof d.duration !== 'string') return false;
    if (request.duration !== undefined && !durationNoLonger(d.duration, request.duration)) return false;
    if (durationWords(d.duration) === undefined) return false;
  }
  if (d.rate !== undefined) {
    if (typeof d.rate !== 'object' || d.rate === null || typeof d.rate.count !== 'number' || typeof d.rate.per !== 'string') return false;
    if (request.rate !== undefined && !rateNoLooser(d.rate, request.rate)) return false;
  }
  return true;
}

/** The durations from `ladder` that are strictly shorter than `requested` (all of them when nothing was requested). */
export function shorterDurations(requested: string | undefined, ladder: readonly string[] = DEFAULT_DURATIONS): string[] {
  return ladder.filter((d) => durationWords(d) !== undefined && (requested === undefined || (d !== requested && durationNoLonger(d, requested))));
}

interface Entry {
  key: string;
  request: ApprovalRequest;
  kind: 'capability' | 'code';
  scopes: { name: string; description: string; sensitivity: Sensitivity }[];
  sensitivity: Sensitivity;
  /** Paid, metered or unrecognised pricing. */
  charges: boolean;
  required: boolean;
  /** It replaces an earlier answer: what the app asks for changed, or the grant that answered it ran out. */
  replaces: boolean;
  /** For an optional request on the sheet: its switch, which starts off. */
  allow: boolean;
  /** The chosen duration; undefined keeps what was requested. */
  duration: string | undefined;
  /** Why this request can only be declined. */
  locked?: string;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/** Checks the shape of a request; anything malformed is declined without being shown. */
function wellFormed(r: unknown): r is ApprovalRequest {
  if (r === null || typeof r !== 'object') return false;
  const q = r as Record<string, unknown>;
  if (typeof q['name'] !== 'string' || q['name'] === '' || !isStringArray(q['part'])) return false;
  if (typeof q['reason'] !== 'string' || typeof q['required'] !== 'boolean') return false;
  const t = q['target'] as Record<string, unknown> | null | undefined;
  if (t === null || typeof t !== 'object') return false;
  if ('code' in t) return typeof t['code'] === 'string';
  if (typeof t['capability'] !== 'string' || typeof t['contract'] !== 'string' || !Array.isArray(t['scopes']) || t['scopes'].length === 0) return false;
  if (!t['scopes'].every((s: unknown) => s !== null && typeof s === 'object' && typeof (s as { name?: unknown }).name === 'string')) return false;
  if (q['where'] !== undefined && typeof q['where'] !== 'string') return false;
  if (q['duration'] !== undefined && typeof q['duration'] !== 'string') return false;
  if (q['rate'] !== undefined) {
    const rate = q['rate'] as { count?: unknown; per?: unknown } | null;
    if (rate === null || typeof rate !== 'object' || typeof rate.count !== 'number' || typeof rate.per !== 'string') return false;
  }
  return true;
}

function maxSensitivity(list: readonly Sensitivity[]): Sensitivity {
  if (list.includes('high')) return 'high';
  if (list.includes('medium')) return 'medium';
  return 'low';
}

function keyOf(r: { key?: unknown; name: string; part: readonly string[] }): string {
  return requestKey(r);
}

function entriesOf(requests: readonly unknown[], principal: Principal | undefined): { entries: Entry[]; unshown: number; declinedKeys: string[] } {
  const entries: Entry[] = [];
  const declinedKeys: string[] = [];
  let unshown = 0;
  const counts = new Map<string, number>();
  for (const r of requests) if (wellFormed(r)) counts.set(keyOf(r), (counts.get(keyOf(r)) ?? 0) + 1);
  for (const r of requests) {
    if (!wellFormed(r)) {
      unshown++;
      const maybe = r as { name?: unknown; part?: unknown } | null;
      if (maybe !== null && typeof maybe === 'object' && typeof maybe.name === 'string' && isStringArray(maybe.part)) declinedKeys.push(requestKey({ name: maybe.name, part: maybe.part }));
      continue;
    }
    const key = keyOf(r);
    const target = r.target;
    const kind = 'code' in target ? 'code' : 'capability';
    const scopes = 'code' in target ? [] : target.scopes.map((s) => ({ name: s.name, description: typeof s.description === 'string' && s.description.trim() !== '' ? s.description : titleCase(s.name), sensitivity: sensitivityOf(s.sensitivity) }));
    const sensitivity = kind === 'code' ? 'high' : maxSensitivity(scopes.map((s) => s.sensitivity));
    const pricing = pricingWords(r.provider?.pricing);
    const charges = r.provider !== undefined && r.provider.pricing !== undefined && (pricing === undefined || pricing.model !== 'free');
    const entry: Entry = { key, request: r, kind, scopes, sensitivity, charges, required: r.required, replaces: (r as { replaces?: unknown }).replaces === true, allow: false, duration: undefined };
    if ((counts.get(key) ?? 0) > 1) entry.locked = 'Another request uses the same name, so neither can be allowed.';
    else if (kind === 'code' && principal !== undefined && principal.kind !== 'person') entry.locked = 'Running code can only be allowed by a person, so this will not be allowed.';
    entries.push(entry);
  }
  return { entries, unshown, declinedKeys };
}

/** The app's name in the heading, in quotation marks, in an element of its own marked with its language. */
function sheetName(e: Elements, ctx: SheetContext): (Node | string)[] {
  if (ctx.nameIn === undefined || ctx.shownName === null) return quotedNameParts(e, ctx.shownName, ctx.language);
  return ['“', ordered(e, ctx.shownName, ctx.nameIn.dir, ctx.nameIn.lang), '”'];
}

/** The app's own words from the context the runtime passes; only strings are taken. */
function metaOf(meta: unknown): AppDescription | undefined {
  if (meta === null || typeof meta !== 'object') return undefined;
  const m = meta as { name?: unknown; description?: unknown; nameLanguage?: unknown; descriptionLanguage?: unknown };
  const out: AppDescription = {};
  if (typeof m.name === 'string') out.name = m.name;
  if (typeof m.description === 'string') out.description = m.description;
  if (typeof m.nameLanguage === 'string' && m.nameLanguage !== '') out.nameLanguage = m.nameLanguage;
  if (typeof m.descriptionLanguage === 'string' && m.descriptionLanguage !== '') out.descriptionLanguage = m.descriptionLanguage;
  return out.name === undefined && out.description === undefined ? undefined : out;
}

/** The language a text of the app is written in, as the runtime says it, and its direction; undefined when it says none. */
function writtenIn(language: unknown): { lang: string; dir: 'ltr' | 'rtl' } | undefined {
  return typeof language === 'string' && language !== '' ? { lang: language, dir: directionOfLanguage(language) } : undefined;
}

function setKey(out: Record<string, Decision>, key: string, value: Decision): void {
  // Defined, not assigned, so a key such as `__proto__` is an ordinary entry.
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
}

function declineAll(requests: readonly unknown[]): Record<string, Decision> {
  const out: Record<string, Decision> = {};
  for (const r of requests) {
    const q = r as { name?: unknown; part?: unknown } | null;
    if (q !== null && typeof q === 'object' && typeof q.name === 'string' && isStringArray(q.part)) setKey(out, requestKey({ name: q.name, part: q.part }), false);
  }
  return out;
}

/** What one entry is answered with when the person allows: the request as asked or narrowed, never wider. */
function allowed(e: Entry): Decision {
  if (e.locked !== undefined) return false;
  const d: Narrowing = {};
  if (e.duration !== undefined && e.duration !== e.request.duration) d.duration = e.duration;
  return isNarrowing(e.request, d) ? d : false;
}

/** A semantic icon for a capability's contract, from the core catalog's names. */
function iconFor(e: Entry): string {
  if (e.kind === 'code') return 'settings';
  const contract = 'contract' in e.request.target ? splitContract(e.request.target.contract).name : '';
  const known: Record<string, string> = { notify: 'notification', scheduler: 'clock', http: 'link', files: 'file', media: 'camera', location: 'location', directory: 'users', records: 'file', share: 'share', clipboard: 'copy' };
  return known[contract] ?? 'lock';
}

/** The mark of a request that replaces an earlier answer, when the host cannot say what changed. */
export const CHANGED_MARK = 'Changed since you last allowed it';

/**
 * What changed in a request that replaces an earlier answer
 * (`ApprovalRequest.changes`), in plain words, most important first. The
 * same words stand for members a person would not tell apart.
 */
const CHANGE_WORDS: readonly (readonly [string, string])[] = [
  ['expired', 'Your earlier answer ran out'],
  ['scopes', 'It asks for something different'],
  ['operations', 'It asks for something different'],
  ['contract', 'It asks for something different'],
  ['module', 'Its code changed'],
  ['origin', 'It goes to a different place'],
  ['provider', 'It goes through a different provider'],
  ['pricing', 'What it may cost changed'],
  ['where', 'Its limits changed'],
  ['rate', 'Its limits changed'],
  ['duration', 'Its limits changed'],
  ['required', 'Whether the app needs it changed'],
  ['config', 'Its settings changed'],
  ['reason', 'The app’s reason changed'],
  ['catalog', 'Its description changed'],
];

/**
 * What changed, in plain words and without repeats, most important first:
 * empty when the request does not replace an answer, when it does not say
 * (`changes` absent), and for members this host does not know.
 */
export function changeWords(r: ApprovalRequest): string[] {
  if ((r as { replaces?: unknown }).replaces !== true) return [];
  const changes = (r as { changes?: unknown }).changes;
  if (!Array.isArray(changes)) return [];
  const named = new Set(changes.slice(0, 64).filter((c): c is string => typeof c === 'string'));
  const out: string[] = [];
  for (const [member, words] of CHANGE_WORDS) if (named.has(member) && !out.includes(words)) out.push(words);
  return out;
}

/** Where a request sends data, exactly as the request names it (`origin`), cleaned; undefined when it names none. */
function placeOf(r: ApprovalRequest): string | undefined {
  const origin = (r as { origin?: unknown }).origin;
  if (typeof origin !== 'string') return undefined;
  const shown = exactString(origin, 200).trim();
  return shown === '' ? undefined : shown;
}

/** The name the host gives the request's provider, cleaned; undefined when there is none. */
function providerName(r: ApprovalRequest): string | undefined {
  const name = (r.provider as { name?: unknown } | undefined)?.name;
  if (typeof name !== 'string') return undefined;
  const shown = clean(name, 80).replace(/\s+/g, ' ').trim();
  return shown === '' ? undefined : shown;
}

/** A mark: its words, and a place it names, which is shown apart as an identifier. */
interface Mark {
  text: string;
  place?: string;
}

/** The words before the place in the mark that says where data is sent. */
const SENDS_TO = 'Sends data to ';

function tagsOf(r: ApprovalRequest): Mark[] {
  const out: Mark[] = [];
  if ((r as { replaces?: unknown }).replaces === true) {
    const changed = changeWords(r);
    out.push({ text: changed.length === 0 ? CHANGED_MARK : changed.length === 1 ? (changed[0] as string) : `${changed[0] as string}, and more` });
  }
  if ('code' in r.target) out.push({ text: 'Runs its own code' });
  else if (r.sensitivity === 'high') out.push({ text: 'Sensitive permission' });
  if (r.traits?.egress === true) {
    const place = placeOf(r);
    out.push(place === undefined ? { text: 'Sends data out of this computer' } : { text: SENDS_TO, place });
  }
  const pricing = pricingWords(r.provider?.pricing);
  if (r.provider?.pricing !== undefined && (pricing === undefined || pricing.model !== 'free')) out.push({ text: 'Can cost money' });
  if (r.traits?.background === true) out.push({ text: 'Runs while the app is closed' });
  return out;
}

/** Why a request deserves a closer look, as short plain tags. */
export function requestTags(r: ApprovalRequest): string[] {
  return tagsOf(r).map((t) => (t.place === undefined ? t.text : `${t.text}${t.place}`));
}

/** A mark's content: its words, with a place it names set apart as an identifier. */
function markContent(e: Elements, t: Mark): (string | Node)[] {
  return t.place === undefined ? [t.text] : [t.text, idText(e, t.place, 200)];
}

/** The request's limits as short plain phrases. */
function limitsOf(e: Entry): string[] {
  const r = e.request;
  const out: string[] = [];
  const duration = e.duration ?? r.duration;
  const words = duration === undefined ? undefined : durationWords(duration);
  if (words !== undefined) out.push(`Ends after ${words}`);
  if (r.rate !== undefined) out.push(`At most ${rateWords(r.rate).replace(/^(up to|at most) /, '')}`);
  return out;
}

/** The mark of a request with a condition: it covers less than its title says. */
export const NARROWER_MARK = 'With limits';

/** The marks a row carries up front: what deserves a closer look, and that a condition narrows it. */
function marksOf(entry: Entry): Mark[] {
  const out = tagsOf(entry.request).filter((t) => !(entry.kind === 'code' && t.text === 'Runs its own code'));
  if (typeof entry.request.where === 'string' && entry.request.where !== '') out.push({ text: NARROWER_MARK });
  return out;
}

/** A name of the definition (a capability or a code module) as a word a person reads: `helpDesk` reads "Help desk". */
function definitionWord(name: unknown): string | undefined {
  const one = clean(typeof name === 'string' ? name : '', 80).trim();
  if (one === '') return undefined;
  const words = one.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ').split(/\s+/).filter((w) => w !== '');
  const plain = words.map((w, i) => (i > 0 && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w)).join(' ');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/** What a row says: a short title, the plain lines the title leaves out, and what it is about as the definition calls it. */
export function requestWords(request: ApprovalRequest): { title: string; lines: string[]; about: string | undefined } {
  const target = request.target as { code?: unknown; capability?: unknown; scopes?: { description?: unknown }[] };
  if (typeof target.code === 'string') return { title: CODE_TITLE, lines: [CODE_LINE], about: definitionWord(target.code) };
  const descriptions = (target.scopes ?? []).map((s) => (typeof s.description === 'string' ? clean(s.description, 600).replace(/\s+/g, ' ').trim() : '')).filter((d) => d !== '');
  const first = shortTitle(descriptions[0] ?? titleCase(request.name));
  const lines = first.rest === '' ? [] : [first.rest];
  for (const d of descriptions.slice(1)) lines.push(/[.!?]$/.test(d) ? d : `${d}.`);
  return { title: first.title === '' ? titleCase(request.name) : first.title, lines, about: definitionWord(target.capability) };
}

type RowMode = 'card' | 'row' | 'prompt';

interface RowContext {
  ladder: readonly string[];
  /** The app's language, for the app's own words in the row. */
  language?: string | null;
  /** Draw an optional request's switch. */
  optionalSwitch: boolean;
  changed: () => void;
  /**
   * `card`: the only request on the sheet, with its reason, provider and
   * duration up front. `row`: one of several, a compact row that opens to
   * the same content. `prompt`: the small prompt for a request asked later.
   */
  mode: RowMode;
  /** The app's whole name, when the heading may have cut it. */
  fullName?: string;
}

/**
 * One request. Up front: what it lets the app do as a short title, what it
 * is about as the definition calls it, and its marks. One step away: the
 * rest of its description, its condition, its limits, the app's reason as
 * the app's own words, the provider, a shorter duration and identifiers.
 */
function requestRow(e: Elements, entry: Entry, ctx: RowContext): HTMLElement {
  const { h } = e;
  const r = entry.request;
  const titleId = uniqueId('oad-req');
  const words = requestWords(r);
  const compact = ctx.mode === 'row';

  const redrawLimits: (() => void)[] = [];
  const limitsList = (): HTMLElement => {
    const list = h('ul', { class: 'oad-request-chips' });
    const draw = (): void => {
      const marks = compact ? [] : marksOf(entry);
      list.replaceChildren(
        ...marks.map((t) => h('li', { class: t.text === NARROWER_MARK ? 'oad-request-limit' : 'oad-request-tag' }, ...markContent(e, t))),
        ...limitsOf(entry).map((t) => h('li', { class: 'oad-request-limit' }, t)),
      );
      setAttr(list, 'hidden', list.childElementCount === 0);
    };
    redrawLimits.push(draw);
    draw();
    return list;
  };

  const linesBlock = (clamped: boolean): HTMLElement | null =>
    words.lines.length === 0 ? null : h('p', { class: clamped ? 'oad-request-lines oad-request-lines--clamped' : 'oad-request-lines' }, ordered(e, words.lines.join(' '), undefined, ctx.language));
  // The reason is marked with the language it is written in when the runtime says it (a text that fell back to another
  // language than the app's reads in that language's order); otherwise with the app's.
  const reasonIn = writtenIn((r as { language?: unknown }).language);
  const reason = (): HTMLElement => claimBlock(e, 'Why, in the app’s own words', r.reason, 1200, reasonIn?.lang ?? ctx.language, reasonIn?.dir);
  const through = (): HTMLElement | null => {
    if (r.provider === undefined) return null;
    const pricing = pricingWords(r.provider.pricing);
    // The provider's name for people where the host gives one (its identifier is in the details), its identifier otherwise.
    const named = providerName(r);
    const served = h('div', { class: 'oad-request-fact', attrs: { 'data-fact': 'provider' } }, h('span', { class: 'oad-request-fact-label' }, 'Through'), named === undefined ? h('span', null, idText(e, r.provider.id, 160)) : h('span', { class: 'oad-request-provider' }, ordered(e, named)));
    if (pricing !== undefined) {
      served.append(h('span', { class: pricing.model === 'free' ? 'oad-request-fact-note' : 'oad-request-fact-note oad-strong' }, pricing.text));
      const href = safeUrl((r.provider.pricing as { terms?: unknown } | undefined)?.terms, ['https', 'http']);
      if (href !== undefined) served.append(h('a', { href }, `Pricing terms at ${new URL(href).host}`));
    } else if (r.provider.pricing !== undefined) served.append(h('span', { class: 'oad-request-fact-note oad-strong' }, 'Its pricing is not one this computer recognises, so it may cost money.'));
    return served;
  };
  const keep = (): HTMLElement | null => {
    const shorter = entry.kind === 'capability' ? shorterDurations(r.duration, ctx.ladder) : [];
    if (shorter.length === 0) return null;
    const labelId = uniqueId('oad-keep');
    const group = h('div', { class: 'oad-segmented', attrs: { role: 'group', 'aria-labelledby': labelId } });
    const options: (string | undefined)[] = [...shorter, undefined];
    const draw = (): void => {
      for (const b of Array.from(group.children)) b.setAttribute('aria-pressed', b.getAttribute('data-duration') === (entry.duration ?? '') ? 'true' : 'false');
    };
    for (const d of options) {
      const label = d === undefined ? (r.duration === undefined ? 'Until you turn it off' : `${durationWords(r.duration) ?? r.duration}, as asked`) : (durationWords(d) ?? d);
      const b = h('button', { class: 'oad-segment', attrs: { type: 'button', 'data-duration': d ?? '' } }, label);
      b.addEventListener('click', () => {
        entry.duration = d;
        draw();
        for (const f of redrawLimits) f();
        ctx.changed();
      });
      group.append(b);
    }
    draw();
    return h('div', { class: 'oad-request-fact' }, h('span', { class: 'oad-request-fact-label', attrs: { id: labelId } }, 'Keep this for'), group);
  };
  const condition = (): HTMLElement | null =>
    typeof r.where === 'string' && r.where !== ''
      ? h('div', { class: 'oad-request-fact', attrs: { 'data-fact': 'condition' } }, h('span', { class: 'oad-request-fact-label' }, NARROWER_MARK), h('span', null, 'Only when ', renderSegments(e, phraseExpression(r.where, { input: 'grant', condition: true })), '.'))
      : null;
  const ids = (): HTMLElement => {
    const p = h('p', { class: 'oad-request-ids' }, 'Request ', idText(e, r.name, 80));
    if ('capability' in r.target) p.append(' for ', idText(e, r.target.capability, 80), ' (', idText(e, r.target.contract, 160), ')');
    else p.append(' to run ', idText(e, r.target.code, 80));
    if (r.part.length > 0) p.append(', asked by the included part ', idText(e, r.part.join(' › '), 200), cameWithFile(r) ? ", which comes with this app's file" : '');
    if (r.provider !== undefined && providerName(r) !== undefined) p.append(', through the provider ', idText(e, r.provider.id, 160));
    if (ctx.fullName !== undefined) p.append(`, for ${ctx.fullName}`);
    return p;
  };

  // What changed since the earlier answer, each in plain words, when the request says.
  const changed = (): HTMLElement | null => {
    const list = changeWords(r);
    if (list.length === 0) return null;
    return h('div', { class: 'oad-request-fact', attrs: { 'data-fact': 'changes' } }, h('span', { class: 'oad-request-fact-label' }, 'What changed'), h('ul', { class: 'oad-lines' }, ...list.map((w) => h('li', null, w))));
  };

  // The parts one step away, by mode.
  const detailsId = uniqueId('oad-req-details');
  const details = h('div', { class: 'oad-request-details', attrs: { hidden: true, id: detailsId } });
  const add = (...nodes: (HTMLElement | null)[]): void => {
    for (const n of nodes) if (n !== null) details.append(n);
  };
  if (ctx.mode === 'card') {
    const long = words.lines.join(' ').length > 160;
    add(long ? h('div', { class: 'oad-request-fact' }, h('span', { class: 'oad-request-fact-label' }, 'What it allows'), linesBlock(false)) : null, changed(), condition(), ids());
  } else if (ctx.mode === 'row') add(linesBlock(false), limitsList(), changed(), condition(), reason(), through(), keep(), ids());
  else add(linesBlock(false), changed(), condition(), reason(), through(), keep(), ids());

  let control: HTMLElement | null = null;
  if (ctx.optionalSwitch && !entry.required) {
    const input = h('input', { class: 'oad-switch-input', attrs: { type: 'checkbox', role: 'switch', 'aria-labelledby': titleId, 'data-key': clean(entry.key, 200) }, props: { disabled: entry.locked !== undefined } }) as HTMLInputElement;
    input.checked = false;
    input.addEventListener('change', () => {
      entry.allow = input.checked;
      ctx.changed();
    });
    control = h('label', { class: 'oad-request-switch' }, input, h('span', { class: 'oad-switch-track', attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'oad-visually-hidden' }, 'Allow'));
  }

  const about = words.about === undefined ? null : h('span', { class: 'oad-request-about' }, h('span', { class: 'oad-app-word', attrs: { 'data-by': 'app' } }, '“', ordered(e, unquoted(exactString(words.about, 80)), undefined, ctx.language), '”'), ', as the app calls it');
  const title = h('span', { class: 'oad-request-title', attrs: { id: titleId } }, ordered(e, words.title, undefined, ctx.language));
  const locked = entry.locked === undefined ? null : h('span', { class: 'oad-request-locked' }, entry.locked);
  const optionalNote = entry.required || !ctx.optionalSwitch ? null : h('span', { class: 'oad-request-note' }, 'Optional. The app works without it.');
  const icon = h('span', { class: 'oad-request-icon', attrs: { 'aria-hidden': 'true' } }, iconElement(e, iconFor(entry)) ?? '');
  const section = (...children: (Node | null)[]): HTMLElement =>
    h('section', { class: 'oad-request', attrs: { 'aria-labelledby': titleId, 'data-key': clean(entry.key, 200), 'data-required': entry.required ? 'true' : 'false', 'data-mode': ctx.mode } }, ...children);

  if (compact) {
    // A compact row: the whole head opens it.
    const marks = marksOf(entry);
    const opener = h(
      'button',
      { class: 'oad-request-open', attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': detailsId, 'data-action': 'details' } },
      icon,
      h('span', { class: 'oad-request-text' }, title, about, marks.length === 0 ? null : h('span', { class: 'oad-request-marks' }, ...marks.map((t) => h('span', { class: t.text === NARROWER_MARK ? 'oad-request-mark' : 'oad-request-mark oad-request-mark--look' }, ...markContent(e, t)))), locked, optionalNote),
      h('span', { class: 'oad-request-chevron', attrs: { 'aria-hidden': 'true' } }, iconElement(e, 'down', undefined, true) ?? ''),
    );
    opener.addEventListener('click', () => {
      const open = details.hidden;
      details.hidden = !open;
      opener.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    return section(h('div', { class: 'oad-request-head' }, opener, control), details);
  }

  const toggle = h('button', { class: 'oad-link-btn', attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': detailsId, 'data-action': 'details' } }, 'Details and limits');
  toggle.addEventListener('click', () => {
    const open = details.hidden;
    details.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.textContent = open ? 'Hide details' : 'Details and limits';
  });
  const head = h('div', { class: 'oad-request-head' }, icon, h('div', { class: 'oad-request-text' }, title, about, ctx.mode === 'card' ? linesBlock(true) : null, locked, optionalNote), control);
  if (ctx.mode === 'card') {
    const facts = [reason(), through(), keep()].filter((x): x is HTMLElement => x !== null);
    return section(head, limitsList(), h('div', { class: 'oad-request-body' }, ...facts), details, h('div', { class: 'oad-request-foot' }, toggle));
  }
  return section(head, limitsList(), details, h('div', { class: 'oad-request-foot' }, toggle));
}

type Answer = { decisions: Record<string, Decision> };

interface SheetContext {
  /** The app's name for the heading, quoted and shortened. */
  name: string;
  /** The same name without its quotation marks, `null` when it is empty, for the heading's element of its own. */
  shownName: string | null;
  /** The app's language, for the app's own words on the sheet. */
  language: string | null;
  /** The language the app's name is written in and its direction, when the runtime says it. */
  nameIn?: { lang: string; dir: 'ltr' | 'rtl' } | undefined;
  /** The app's whole name, quoted, when the heading may cut it. */
  fullName: string | undefined;
  moment: 'load' | 'update' | 'ask' | 'call' | undefined;
  unshown: number;
  ladder: readonly string[];
  activationDelayMs: number;
  /** Where answers can be changed, as the sheet ends its sentences about it: `in App info` or `in App info, in your browser`. */
  appInfo: string;
}

/**
 * The sheet: everything asked at one moment, answered by one act. The
 * heading and the buttons stay put while the requests scroll between them,
 * so the approving button is always in view, and its own box is what the
 * activation delay watches: opening a request does not move it. In a window
 * too short for that (the styles say how short), the heading, the requests
 * and the footnote scroll together above a bar that holds the two buttons
 * side by side, which stays at the foot of the sheet.
 */
function buildSheet(e: Elements, entries: Entry[], ctx: SheetContext, control: DialogControl<Answer | null>): DialogContent {
  const { h } = e;
  const titleId = uniqueId('oad-sheet-title');
  const leadId = uniqueId('oad-sheet-lead');
  const required = entries.filter((x) => x.required);
  const optional = entries.filter((x) => !x.required);
  const opening = ctx.moment === 'load' || ctx.moment === 'update' || ctx.moment === undefined;
  const headingText = opening ? `Open ${ctx.name}?` : `Allow more for ${ctx.name}?`;
  const heading = h('h2', { class: 'oad-sheet-title', attrs: { id: titleId, tabindex: -1, title: headingText } }, opening ? 'Open ' : 'Allow more for ', ...sheetName(e, ctx), '?');
  const count = required.length === 0 ? optional.length : required.length;
  const lead =
    ctx.moment === 'update'
      ? 'It changed since you last opened it, and needs your answer again.'
      : opening && required.length > 0
        ? `It needs ${count === 1 ? 'one thing' : `${count} things`} from you to work.`
        : `Turn on what you want it to have. You can change any answer ${ctx.appInfo}.`;
  const status = h('p', { class: 'oad-sheet-status', attrs: { role: 'status', 'aria-live': 'polite' } });
  const rows = h('div', { class: 'oad-sheet-rows' });
  const blocked = required.some((x) => x.locked !== undefined);
  // Set once a press of the person's own came too soon: the status then also says to press again, until the sheet closes.
  let again = false;
  const update = (): void => {
    const parts: string[] = [];
    if (blocked) parts.push('Something it needs cannot be allowed here, so it will stay closed and nothing will be allowed.');
    if (ctx.unshown > 0) parts.push(ctx.unshown === 1 ? 'One request could not be shown and is not allowed.' : `${ctx.unshown} requests could not be shown and are not allowed.`);
    if (again) parts.push(PRESS_AGAIN);
    status.textContent = parts.join(' ');
  };
  const mode: RowMode = entries.length === 1 ? 'card' : 'row';
  for (const entry of [...required, ...optional]) rows.append(requestRow(e, entry, { ladder: ctx.ladder, language: ctx.language, optionalSwitch: true, changed: update, mode, ...(ctx.fullName === undefined ? {} : { fullName: ctx.fullName }) }));
  update();

  const finish = (allow: boolean): void => {
    const decisions: Record<string, Decision> = {};
    if (!allow) {
      // Not now: nothing is allowed and nothing is remembered, so the app asks again when it is opened.
      control.done({ decisions });
      return;
    }
    if (blocked) {
      for (const x of entries) setKey(decisions, x.key, false);
      control.done({ decisions });
      return;
    }
    for (const x of entries) setKey(decisions, x.key, x.required ? allowed(x) : x.allow ? allowed(x) : false);
    control.done({ decisions });
  };
  const approve = h('button', { class: 'oad-btn oad-btn--primary oad-btn--wide', attrs: { type: 'button', 'data-action': 'confirm' } }, blocked ? 'Continue, the app will not open' : opening && required.length > 0 ? 'Allow and open' : 'Allow');
  approve.addEventListener('click', (event) => {
    // A press that arrives right after the sheet appeared was aimed at something else. The person is told to press again.
    if (control.shownFor() < ctx.activationDelayMs) {
      if (!again && tellPressAgain(event)) {
        again = true;
        update();
        // The line may move the button: the delay then counts from now.
        control.measure();
      }
      return;
    }
    finish(true);
  });
  const notNow = h('button', { class: 'oad-btn oad-btn--wide', attrs: { type: 'button', 'data-action': 'decline' }, on: { click: () => finish(false) } }, 'Not now');
  // The footnote promises that extras come later, so it is shown only when nothing optional is on the sheet.
  const note = opening && optional.length === 0 ? h('p', { class: 'oad-sheet-note' }, `Nothing else is asked now. Anything more is offered when you first need it, and you can change any answer ${ctx.appInfo}.`) : null;
  const content = e.fragment(
    h(
      'div',
      // `data-told`: the status line has words from the start, so a short window keeps more room for it at the end of the content.
      { class: 'oad-sheet', attrs: { 'data-told': blocked || ctx.unshown > 0 ? '' : null } },
      h('div', { class: 'oad-sheet-top' }, h('span', { class: 'oad-host-mark oad-host-mark--shield' }, iconElement(e, 'shield', undefined, true) ?? '', 'This computer is asking, not the app'), h('div', { class: 'oad-sheet-head' }, heading, h('p', { class: 'oad-sheet-lead', attrs: { id: leadId } }, lead))),
      h('div', { class: 'oad-sheet-scroll', attrs: { 'data-part': 'requests' } }, rows),
      // The answer (its status line and its two buttons) is a group of its own, so that in a short window it can stay
      // in view while everything else on the sheet scrolls above it.
      h('div', { class: 'oad-sheet-actions' }, h('div', { class: 'oad-sheet-answer' }, status, approve, notNow), note),
    ),
  );
  return { content, labelledBy: titleId, describedBy: leadId, initialFocus: heading, activationBox: () => approve };
}

/** The small prompt for a request the person's own act needs now, next to what they pressed. */
function buildPrompt(e: Elements, entries: Entry[], ctx: SheetContext, control: DialogControl<Answer | null>): DialogContent {
  const { h } = e;
  const titleId = uniqueId('oad-prompt-title');
  const heading = h('h2', { class: 'oad-prompt-title', attrs: { id: titleId, tabindex: -1 } }, 'Allow this for ', ...sheetName(e, ctx), '?');
  const rows = h('div', { class: 'oad-sheet-rows' }, ...entries.map((x) => requestRow(e, x, { ladder: ctx.ladder, language: ctx.language, optionalSwitch: false, changed: () => {}, mode: 'prompt', ...(ctx.fullName === undefined ? {} : { fullName: ctx.fullName }) })));
  const blocked = entries.some((x) => x.locked !== undefined);
  const allow = h('button', { class: 'oad-btn oad-btn--primary', attrs: { type: 'button', 'data-action': 'confirm' }, props: { disabled: blocked } }, 'Allow');
  // Empty and hidden until a press of the person's own comes too soon.
  const again = h('p', { class: 'oad-small oad-muted', attrs: { role: 'status', 'aria-live': 'polite', hidden: true, 'data-part': 'press-again' } });
  allow.addEventListener('click', (event) => {
    if (blocked) return;
    if (control.shownFor() < ctx.activationDelayMs) {
      if (again.hidden && tellPressAgain(event)) {
        again.hidden = false;
        again.textContent = PRESS_AGAIN;
        control.measure();
      }
      return;
    }
    const decisions: Record<string, Decision> = {};
    for (const x of entries) setKey(decisions, x.key, allowed(x));
    control.done({ decisions });
  });
  const noThanks = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'decline' } }, 'No thanks');
  noThanks.addEventListener('click', () => {
    const decisions: Record<string, Decision> = {};
    for (const x of entries) setKey(decisions, x.key, false);
    control.done({ decisions });
  });
  const content = h(
    'div',
    { class: 'oad-dialog-body oad-prompt' },
    h('span', { class: 'oad-host-mark oad-host-mark--shield' }, iconElement(e, 'shield', undefined, true) ?? '', 'This computer is asking, not the app'),
    heading,
    h('p', { class: 'oad-small oad-muted' }, `What you just did needs it. You can change this ${ctx.appInfo}.`),
    rows,
    h('div', { class: 'oad-ask-actions' }, allow, noThanks),
    again,
  );
  return { content, labelledBy: titleId, initialFocus: heading, activationBox: () => allow };
}

/** Creates the approver that shows the permission sheet, and the prompt for a request asked later, in a host root. */
export function createApprover(root: HostRoot, options: ApproverOptions = {}): WebApprover {
  const open = new Set<{ dismiss(): void }>();
  let disposed = false;
  const ladder = options.durations ?? DEFAULT_DURATIONS;

  return {
    async decide(requests, ctx) {
      const list: readonly unknown[] = Array.isArray(requests) ? requests : [];
      if (disposed || root.disposed || list.length === 0) return declineAll(list);
      const signal = ctx?.signal;
      const cut = (): boolean => signal !== undefined && signal.aborted;
      if (cut()) return {};
      const { entries, unshown, declinedKeys } = entriesOf(list, ctx?.principal);
      const declined = declineAll(list);
      if (entries.length === 0) return declined;
      let app: AppDescription | undefined;
      try {
        app = ctx?.app !== undefined && options.describeApp !== undefined ? options.describeApp(ctx.app) : metaOf(ctx?.meta);
      } catch {
        app = undefined;
      }
      const moment = ctx?.moment === 'load' || ctx?.moment === 'update' || ctx?.moment === 'ask' || ctx?.moment === 'call' ? ctx.moment : undefined;
      // The runtime says the language of the name it gives for an app with `localization`: that name, in that language.
      const meta = metaOf(ctx?.meta);
      const nameIn = writtenIn(meta?.nameLanguage);
      const rawName = nameIn !== undefined ? meta?.name : (app?.name ?? meta?.name);
      const fullName = quotedName(rawName, 200);
      // The heading stays on one line and may cut a long name, so the whole name is also in each request's details.
      const inBrowser = ctx?.appInfoInBrowser ?? options.appInfoInBrowser ?? false;
      const sheet: SheetContext = { name: quotedName(rawName), shownName: nameText(rawName), language: typeof app?.language === 'string' && app.language !== '' ? app.language : null, nameIn, fullName: Array.from(fullName).length > 26 ? fullName : undefined, moment, unshown, ladder, activationDelayMs: options.activationDelayMs ?? ACTIVATION_DELAY_MS, appInfo: inBrowser === true ? 'in App info, in your browser' : 'in App info' };
      const shown = ctx?.shown;
      const later = moment === 'call';
      const handle = root.openDialog<Answer | null>({
        dismissValue: null,
        ...(later ? { placement: 'anchor' as const, anchor: () => options.anchor?.() ?? null } : {}),
        build: (control) => {
          // Built when it is put on the screen, which may be after other dialogs closed; its delay starts after this.
          if (typeof shown === 'function') {
            try {
              shown();
            } catch {
              // The caller's own business.
            }
          }
          control.dialog.classList.add(later ? 'oad-prompt-dialog' : 'oad-sheet-dialog');
          return (later ? buildPrompt : buildSheet)(elements(root.document), entries, sheet, control);
        },
      });
      open.add(handle);
      const onAbort = (): void => handle.dismiss();
      signal?.addEventListener('abort', onAbort, { once: true });
      let result: Answer | null;
      try {
        result = await handle.result;
      } catch {
        result = null;
      } finally {
        open.delete(handle);
        signal?.removeEventListener('abort', onAbort);
      }
      // Closing, Escape, disposing and the signal allow nothing and remember nothing: what was asked stays unanswered.
      if (result === null || disposed || cut()) return {};
      const out: Record<string, Decision> = {};
      for (const key of declinedKeys) setKey(out, key, false);
      for (const x of entries) {
        if (Object.hasOwn(out, x.key)) {
          setKey(out, x.key, false);
          continue;
        }
        if (!Object.hasOwn(result.decisions, x.key)) continue;
        const d = result.decisions[x.key] as Decision;
        // A decision only ever narrows what was asked.
        setKey(out, x.key, isNarrowing(x.request, d) ? d : false);
      }
      return out;
    },
    dispose() {
      disposed = true;
      for (const h of [...open]) h.dismiss();
      open.clear();
    },
  };
}

/** An app's own words: labelled, quoted, isolated for direction, and marked as not checked by the host. */
export function claimBlock(e: Elements, label: string, value: unknown, max = 1200, lang?: string | null, known?: 'ltr' | 'rtl' | null): HTMLElement {
  const { text, shortened } = displayText(value, max);
  return e.h(
    'figure',
    { class: 'oad-claim', attrs: { 'data-source': 'app' } },
    e.h('figcaption', { class: 'oad-claim-label' }, label),
    e.h('blockquote', { class: 'oad-claim-text' }, '“', text.trim() === '' ? '(nothing written)' : ordered(e, text, known, lang), '”'),
    shortened ? e.h('span', { class: 'oad-claim-note' }, 'Shortened here because it is very long.') : null,
  );
}

/**
 * Whether the part that asks came with the app's file rather than from where
 * the host finds definitions: the runtime marks such a request `carried`,
 * and a host that sends requests to a page may mark it `partCarried`.
 * The part's name and id are then a claim of the file, and the sheet says so,
 * so that nobody reads a familiar name as something the host vouches for.
 */
export function cameWithFile(request: ApprovalRequest): boolean {
  return request.carried === true || (request as { partCarried?: unknown }).partCarried === true;
}

/** An identifier or an address, shown as code so it never reads as host wording. No direction mark stays in it: its parts are shown in the order they have. */
export function idText(e: Elements, value: unknown, max = 120): HTMLElement {
  return e.h('code', { class: 'oad-id', attrs: { dir: 'ltr' } }, exactString(value, max));
}
