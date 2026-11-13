/**
 * The permission sheet: where a person decides what an app may do
 * (core.md section 6, contracts.md section 4).
 *
 * The sheet keeps what the host knows apart from what the app claims. Host
 * wording, the capability's contract, its scopes as the catalog describes
 * them, the provider bound to it and that provider's pricing are shown as
 * facts. The app's name, description and each request's reason are written
 * by the app's author; they are only ever shown inside a labelled quotation
 * block, never as a heading, a button or an instruction.
 *
 * Rules the sheet holds to:
 *
 * - Nothing is approved without a person pressing the approving button.
 *   Closing the sheet, Escape, disposing the approver or the root, a
 *   malformed request, and any error decline.
 * - A request of high sensitivity, one served by a provider that may
 *   charge, or one that replaces an earlier answer because what the app
 *   asks for changed, starts with no choice made and needs its own
 *   explicit choice before the approving button accepts the sheet.
 * - A decision only ever narrows: it may leave scopes out and shorten the
 *   duration, and is checked against the request with the grants package's
 *   comparisons before it is returned. One that fails the check is a decline.
 * - Declining a request the app needs is announced before the person
 *   commits, and the approving button says the app will not open.
 */
import { durationNoLonger, rateNoLooser } from '@openappdefinition/grants';
import type { AppRef, Decision, Principal } from '@openappdefinition/grants';
import { phraseExpression } from '@openappdefinition/inspect';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { clean, displayText, elements, safeUrl, uniqueId } from './dom.ts';
import type { Elements } from './dom.ts';
import { ACTIVATION_DELAY_MS } from './root.ts';
import type { DialogContent, DialogControl, HostRoot } from './root.ts';
import { renderSegments } from './segments.ts';
import { SENSITIVITY_WORDS, durationWords, pricingWords, principalWords, rateWords, sensitivityOf, splitContract, titleCase } from './words.ts';
import type { Sensitivity } from './words.ts';

/** What the app says about itself. Shown only as the app's own words. */
export interface AppDescription {
  name?: string;
  description?: string;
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
}

export interface WebApprover extends Approver {
  /** Declines everything open or queued and refuses later calls. */
  dispose(): void;
}

/** Shorter durations a person can choose instead of the requested one. */
export const DEFAULT_DURATIONS: readonly string[] = ['P1D', 'P7D', 'P1M', 'P3M', 'P6M', 'P1Y'];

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

interface Scope {
  name: string;
  description: string;
  sensitivity: Sensitivity;
}

interface Entry {
  key: string;
  request: ApprovalRequest;
  kind: 'capability' | 'code';
  scopes: Scope[];
  sensitivity: Sensitivity;
  /** Paid, metered or unrecognised pricing. */
  charges: boolean;
  required: boolean;
  /** An earlier grant for this request was withdrawn because what the app asks for changed. */
  changed: boolean;
  /** Needs its own explicit choice: high sensitivity, a provider that may charge, or a changed request. */
  explicit: boolean;
  allow: boolean | null;
  chosenScopes: Set<string>;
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

function entriesOf(requests: readonly unknown[], principal: Principal | undefined): { entries: Entry[]; unshown: number; declinedKeys: string[] } {
  const entries: Entry[] = [];
  const declinedKeys: string[] = [];
  let unshown = 0;
  const counts = new Map<string, number>();
  for (const r of requests) if (wellFormed(r)) counts.set(requestKey(r), (counts.get(requestKey(r)) ?? 0) + 1);
  for (const r of requests) {
    if (!wellFormed(r)) {
      unshown++;
      const maybe = r as { name?: unknown; part?: unknown } | null;
      if (maybe !== null && typeof maybe === 'object' && typeof maybe.name === 'string' && isStringArray(maybe.part)) declinedKeys.push(requestKey({ name: maybe.name, part: maybe.part }));
      continue;
    }
    const key = requestKey(r);
    const target = r.target;
    const kind = 'code' in target ? 'code' : 'capability';
    const scopes: Scope[] =
      'code' in target
        ? []
        : target.scopes.map((s) => ({ name: s.name, description: typeof s.description === 'string' ? s.description : s.name, sensitivity: sensitivityOf(s.sensitivity) }));
    const sensitivity = kind === 'code' ? 'medium' : maxSensitivity(scopes.map((s) => s.sensitivity));
    const pricing = pricingWords(r.provider?.pricing);
    const charges = pricing !== undefined && pricing.model !== 'free';
    // Only the literal true counts: anything else in the field is ignored.
    const changed = (r as { changed?: unknown }).changed === true;
    const explicit = sensitivity === 'high' || charges || changed;
    const entry: Entry = {
      key,
      request: r,
      kind,
      scopes,
      sensitivity,
      charges,
      required: r.required,
      changed,
      explicit,
      allow: explicit ? null : true,
      chosenScopes: new Set(scopes.map((s) => s.name)),
      duration: undefined,
    };
    if ((counts.get(key) ?? 0) > 1) entry.locked = 'Another request uses the same name, so neither can be allowed.';
    else if (kind === 'code' && principal !== undefined && principal.kind !== 'person') entry.locked = 'Running code can only be approved by a person, so this will not be allowed.';
    if (entry.locked !== undefined) entry.allow = false;
    entries.push(entry);
  }
  return { entries, unshown, declinedKeys };
}

/** The app's own words from the context the runtime passes; only strings are taken. */
function metaOf(meta: unknown): AppDescription | undefined {
  if (meta === null || typeof meta !== 'object') return undefined;
  const m = meta as { name?: unknown; description?: unknown };
  const out: AppDescription = {};
  if (typeof m.name === 'string') out.name = m.name;
  if (typeof m.description === 'string') out.description = m.description;
  return out.name === undefined && out.description === undefined ? undefined : out;
}

/**
 * The sentence saying how many requests need the person's own choice and
 * why. Each reason is named only when some request has it, and several
 * reasons are joined with "or", so the sentence is true for every request
 * it counts.
 */
function explicitReason(list: readonly Entry[]): string {
  const n = list.length;
  const risky = list.some((x) => x.sensitivity === 'high' || x.charges);
  const changed = list.some((x) => x.changed);
  const one = n === 1;
  const head = one ? '1 needs your own choice because it' : `${n} need your own choice because they`;
  if (risky && changed) {
    if (one) return `${head} is highly sensitive or may cost money, and has changed since you allowed it.`;
    return `${head} are highly sensitive, may cost money or have changed since you allowed them.`;
  }
  if (changed) return one ? `${head} has changed since you allowed it.` : `${head} have changed since you allowed them.`;
  return `${head} ${one ? 'is' : 'are'} highly sensitive or may cost money.`;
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

function effectiveAllow(e: Entry): boolean {
  return e.locked === undefined && e.allow === true && (e.kind === 'code' || e.chosenScopes.size > 0);
}

function decisionFor(e: Entry): Decision {
  if (!effectiveAllow(e)) return false;
  const d: Narrowing = {};
  if (e.kind === 'capability' && e.chosenScopes.size < e.scopes.length) d.scopes = e.scopes.filter((s) => e.chosenScopes.has(s.name)).map((s) => s.name);
  if (e.duration !== undefined && e.duration !== e.request.duration) d.duration = e.duration;
  return isNarrowing(e.request, d) ? d : false;
}

/** Creates the approver that shows the permission sheet in a host root. */
export function createApprover(root: HostRoot, options: ApproverOptions = {}): WebApprover {
  const open = new Set<{ dismiss(): void }>();
  let disposed = false;
  const ladder = options.durations ?? DEFAULT_DURATIONS;

  return {
    async decide(requests, ctx) {
      const list: readonly unknown[] = Array.isArray(requests) ? requests : [];
      if (disposed || root.disposed || list.length === 0) return declineAll(list);
      const { entries, unshown, declinedKeys } = entriesOf(list, ctx?.principal);
      const declined = declineAll(list);
      if (entries.length === 0) return declined;
      let app: AppDescription | undefined;
      try {
        app = ctx?.app !== undefined && options.describeApp !== undefined ? options.describeApp(ctx.app) : metaOf(ctx?.meta);
      } catch {
        app = undefined;
      }
      const handle = root.openDialog<Record<string, Decision> | null>({
        dismissValue: null,
        build: (control) => buildSheet(elements(root.document), entries, { app: ctx?.app, principal: ctx?.principal, description: app, unshown, ladder, activationDelayMs: options.activationDelayMs ?? ACTIVATION_DELAY_MS }, control),
      });
      open.add(handle);
      let result: Record<string, Decision> | null;
      try {
        result = await handle.result;
      } catch {
        result = null;
      } finally {
        open.delete(handle);
      }
      if (result === null || disposed) return declined;
      const out: Record<string, Decision> = {};
      for (const key of declinedKeys) setKey(out, key, false);
      for (const e of entries) setKey(out, e.key, Object.hasOwn(out, e.key) ? false : (Object.hasOwn(result, e.key) ? (result[e.key] as Decision) : false));
      return out;
    },
    dispose() {
      disposed = true;
      for (const h of [...open]) h.dismiss();
      open.clear();
    },
  };
}

interface SheetContext {
  app: AppRef | undefined;
  principal: Principal | undefined;
  description: AppDescription | undefined;
  unshown: number;
  ladder: readonly string[];
  activationDelayMs: number;
}

/** An app's own words: labelled, quoted, isolated for direction, and marked as not checked by the host. */
export function claimBlock(e: Elements, label: string, value: unknown, max = 1200): HTMLElement {
  const { text, shortened } = displayText(value, max);
  return e.h(
    'figure',
    { class: 'oad-claim', attrs: { 'data-source': 'app' } },
    e.h('figcaption', { class: 'oad-claim-label' }, label),
    e.h('blockquote', { class: 'oad-claim-text', attrs: { dir: 'auto' } }, `“${text.trim() === '' ? '(nothing written)' : text}”`),
    shortened ? e.h('span', { class: 'oad-claim-note' }, 'Shortened here because it is very long.') : null,
  );
}

/** An identifier from a definition or registry, shown as code so it never reads as host wording. */
export function idText(e: Elements, value: unknown, max = 120): HTMLElement {
  return e.h('code', { class: 'oad-id', attrs: { dir: 'ltr' } }, clean(value, max));
}

function badge(e: Elements, text: string, tone: 'danger' | 'warning' | 'info' | 'success' | 'accent' | 'neutral', mark?: string): HTMLElement {
  return e.h('span', { class: ['oad-badge', tone === 'neutral' ? null : `oad-badge--${tone}`] }, mark === undefined ? null : e.h('span', { attrs: { 'aria-hidden': 'true' } }, mark), text);
}

function buildSheet(e: Elements, entries: Entry[], ctx: SheetContext, control: DialogControl<Record<string, Decision> | null>): DialogContent {
  const { h } = e;
  const titleId = uniqueId('sheet-title');
  const descId = uniqueId('sheet-desc');
  const statusId = uniqueId('sheet-status');
  const title = h('h2', { class: 'oad-h2', attrs: { id: titleId, tabindex: -1 } }, 'Review what this app may do');
  const status = h('p', { class: 'oad-dialog-status oad-small', attrs: { id: statusId, role: 'status', 'aria-live': 'polite' } });
  const cards = new Map<Entry, { card: HTMLElement; firstChoice: HTMLInputElement | undefined; requiredNote: HTMLElement; scopeNote: HTMLElement | undefined }>();

  const decline = (): void => control.done(null);
  const closeButton = h(
    'button',
    { class: 'oad-btn oad-btn--quiet oad-icon-btn', attrs: { type: 'button', 'aria-label': 'Close, allowing nothing', 'data-action': 'close' }, on: { click: decline } },
    h('span', { attrs: { 'aria-hidden': 'true' } }, '✕'),
  );
  const nothingButton = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'allow-nothing' }, on: { click: decline } }, 'Allow nothing');
  const primary = h('button', { class: 'oad-btn oad-btn--primary', attrs: { type: 'button', 'aria-describedby': statusId, 'data-action': 'confirm' } }, 'Allow selected');

  const counts = (): { blocking: Entry[]; unanswered: Entry[]; allowed: number } => {
    const blocking = entries.filter((x) => x.required && !effectiveAllow(x) && x.allow !== null);
    const unanswered = entries.filter((x) => x.locked === undefined && x.allow === null);
    const allowed = entries.filter(effectiveAllow).length;
    return { blocking, unanswered, allowed };
  };

  const refresh = (): void => {
    const { blocking, unanswered, allowed } = counts();
    const lockedRequired = entries.filter((x) => x.required && x.locked !== undefined);
    const wontOpen = blocking.length > 0 || lockedRequired.length > 0;
    for (const [entry, parts] of cards) {
      const declinedRequired = entry.required && (entry.locked !== undefined || (entry.allow !== null && !effectiveAllow(entry)));
      parts.requiredNote.hidden = !declinedRequired;
      if (parts.scopeNote !== undefined) parts.scopeNote.hidden = !(entry.allow === true && entry.chosenScopes.size === 0);
      if (entry.allow !== null) parts.card.removeAttribute('data-attention');
    }
    const messages: string[] = [];
    if (wontOpen) {
      const n = new Set([...blocking, ...lockedRequired]).size;
      messages.push(`You are not allowing ${n === 1 ? 'a permission' : `${n} permissions`} the app needs, so the app will not open.`);
    }
    if (unanswered.length > 0) messages.push(`${unanswered.length === 1 ? '1 permission needs' : `${unanswered.length} permissions need`} your own choice before you can continue.`);
    status.textContent = messages.join(' ');
    primary.textContent = wontOpen ? 'Continue, the app will not open' : allowed === 0 ? 'Continue, allowing nothing' : 'Allow selected';
    primary.classList.toggle('oad-btn--primary', !wontOpen);
  };

  primary.addEventListener('click', () => {
    // A click that arrives right after the sheet appeared was aimed at something else.
    if (control.shownFor() < ctx.activationDelayMs) {
      status.textContent = 'The sheet has just opened. Read it, then choose.';
      return;
    }
    const { unanswered } = counts();
    if (unanswered.length > 0) {
      for (const x of unanswered) cards.get(x)?.card.setAttribute('data-attention', '');
      refresh();
      cards.get(unanswered[0] as Entry)?.firstChoice?.focus();
      return;
    }
    const out: Record<string, Decision> = {};
    for (const x of entries) setKey(out, x.key, decisionFor(x));
    control.done(out);
  });

  // Facts the host knows about the app instance and who is approving.
  const facts = h('dl', { class: 'oad-facts' });
  if (ctx.app !== undefined) facts.append(h('dt', null, 'App'), h('dd', null, idText(e, ctx.app.id, 200)));
  if (ctx.principal !== undefined) facts.append(h('dt', null, 'Deciding as'), h('dd', null, principalWords(ctx.principal)));
  const claims = h('div', { class: 'oad-stack oad-stack--small' });
  if (ctx.description?.name !== undefined) claims.append(claimBlock(e, 'The app calls itself', ctx.description.name, 120));
  if (ctx.description?.description !== undefined) claims.append(claimBlock(e, 'The app describes itself as', ctx.description.description, 600));

  const required = entries.filter((x) => x.required).length;
  const explicitEntries = entries.filter((x) => x.explicit && x.locked === undefined);
  const explicit = explicitEntries.length;
  const summary: string[] = [`${entries.length === 1 ? '1 request' : `${entries.length} requests`}.`];
  if (required > 0) summary.push(`${required === entries.length ? (required === 1 ? 'It is' : 'All are') : `${required} ${required === 1 ? 'is' : 'are'}`} needed for the app to open.`);
  if (explicit > 0) summary.push(explicitReason(explicitEntries));
  if (ctx.unshown > 0) summary.push(`${ctx.unshown === 1 ? '1 more request is' : `${ctx.unshown} more requests are`} malformed and will not be allowed.`);

  const list = h('ul', { class: 'oad-requests', attrs: { 'aria-label': 'Requested permissions' } });
  for (const entry of entries) {
    const built = requestCard(e, entry, ctx.ladder, refresh);
    cards.set(entry, built);
    list.append(built.item);
  }

  const content = e.fragment(
    h(
      'div',
      { class: 'oad-dialog-head' },
      h('div', { class: 'oad-grow oad-stack oad-stack--small' }, h('span', { class: 'oad-host-mark' }, 'Permission check by this host'), title),
      closeButton,
    ),
    h(
      'div',
      { class: 'oad-dialog-body oad-stack' },
      h(
        'p',
        { attrs: { id: descId } },
        'This app is asking to reach outside itself. Nothing is allowed until you choose and confirm. Closing this window allows nothing.',
      ),
      facts.childElementCount > 0 ? facts : null,
      claims.childElementCount > 0 ? claims : null,
      h('p', { class: 'oad-strong' }, summary.join(' ')),
      list,
    ),
    h('div', { class: 'oad-dialog-foot' }, status, nothingButton, primary),
  );
  refresh();
  return { content, labelledBy: titleId, describedBy: descId, initialFocus: title };
}

function requestCard(
  e: Elements,
  entry: Entry,
  ladder: readonly string[],
  onChange: () => void,
): { card: HTMLElement; item: HTMLElement; firstChoice: HTMLInputElement | undefined; requiredNote: HTMLElement; scopeNote: HTMLElement | undefined } {
  const { h } = e;
  const r = entry.request;
  const titleId = uniqueId('req');
  const badges = h('div', { class: 'oad-row' });
  badges.append(entry.required ? badge(e, 'Needed to open', 'accent') : badge(e, 'Optional', 'neutral'));
  if (entry.kind === 'capability') badges.append(badge(e, SENSITIVITY_WORDS[entry.sensitivity], entry.sensitivity === 'high' ? 'danger' : entry.sensitivity === 'medium' ? 'warning' : 'neutral', entry.sensitivity === 'high' ? '!' : undefined));
  else badges.append(badge(e, 'Runs code', 'info'));
  const pricing = pricingWords(r.provider?.pricing);
  if (pricing !== undefined && pricing.model !== 'free') badges.append(badge(e, pricing.model === 'paid' ? 'Paid' : pricing.model === 'metered' ? 'Metered' : 'May cost money', 'warning', '$'));
  if (entry.changed) badges.append(badge(e, 'Changed since you allowed it', 'warning', '!'));
  const changedNote = entry.changed
    ? h(
        'p',
        { class: 'oad-notice oad-notice--warning oad-small', attrs: { 'data-changed': true } },
        h('span', { class: 'oad-notice-mark', attrs: { 'aria-hidden': 'true' } }, '!'),
        h('span', null, 'You allowed an earlier form of this request. The app now asks for something different, so your earlier answer no longer applies.'),
      )
    : null;

  const what = h('dl', { class: 'oad-facts' });
  let scopeNote: HTMLElement | undefined;
  let heading: string;
  if (entry.kind === 'code') {
    const code = (r.target as { code: string }).code;
    heading = 'Run its own code';
    what.append(
      h('dt', null, 'What it does'),
      h(
        'dd',
        null,
        'The app wants to run its own code module ',
        idText(e, code),
        ' in a sandbox. The code has no network or file access, sees only what the app passes to it, and is stopped when it runs past its time limit.',
      ),
    );
  } else {
    const target = r.target as { capability: string; contract: string };
    const contract = splitContract(clean(target.contract, 200));
    // Only a plain identifier becomes heading words; anything else is shown as an identifier below.
    const plainName = /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(contract.name);
    heading = plainName ? titleCase(contract.name) : 'A capability with an unusual name';
    const scopes = h('ul', { class: 'oad-scopes' });
    const multi = entry.scopes.length > 1;
    for (const s of entry.scopes) {
      const label = e.fragment(
        h('span', { class: 'oad-grow' }, clean(s.description, 400), ' ', idText(e, s.name, 80), ' ', h('span', { class: 'oad-small oad-muted' }, `(${SENSITIVITY_WORDS[s.sensitivity].toLowerCase()})`)),
      );
      if (multi) {
        const id = uniqueId('scope');
        const box = h('input', {
          attrs: { type: 'checkbox', id },
          props: { checked: true, disabled: entry.locked !== undefined },
          on: {
            change: () => {
              if (box.checked) entry.chosenScopes.add(s.name);
              else entry.chosenScopes.delete(s.name);
              onChange();
            },
          },
        });
        scopes.append(h('li', null, h('label', { class: 'oad-check', attrs: { for: id } }, box, label)));
      } else scopes.append(h('li', { class: 'oad-scope' }, label));
    }
    what.append(h('dt', null, 'Gives access to'), h('dd', null, multi ? h('p', { class: 'oad-small oad-muted' }, 'Clear any you do not want to give.') : null, scopes));
    if (multi) {
      scopeNote = h('p', { class: 'oad-notice oad-notice--warning oad-small', attrs: { hidden: true } }, 'With nothing ticked, this permission will not be given.');
      what.lastElementChild?.append(scopeNote);
    }
    what.append(
      h('dt', null, 'Capability'),
      h('dd', null, idText(e, contract.name, 120), ' from the catalog ', idText(e, contract.catalog, 160), '. The app refers to it as ', idText(e, target.capability, 80), '.'),
    );
  }

  const limits = h('dl', { class: 'oad-facts' });
  const limitItems = h('ul', { class: 'oad-lines' });
  if (r.where !== undefined) {
    limitItems.append(h('li', null, 'Only when ', renderSegments(e, phraseExpression(r.where, { input: 'grant', condition: true })), '.'));
  }
  if (r.rate !== undefined) {
    const words = rateWords(r.rate);
    limitItems.append(h('li', null, words.charAt(0).toUpperCase() + words.slice(1), '.'));
  }
  const requestedDuration = r.duration !== undefined ? durationWords(r.duration) : undefined;
  limitItems.append(h('li', null, requestedDuration === undefined ? 'No end date was asked for: it lasts until you remove it.' : `Asked for ${requestedDuration}, then it ends.`));
  limits.append(h('dt', null, 'Limits'), h('dd', null, limitItems));

  const options = shorterDurations(r.duration, ladder);
  if (options.length > 0) {
    const id = uniqueId('duration');
    const select = h('select', {
      class: 'oad-select',
      attrs: { id },
      props: { disabled: entry.locked !== undefined },
      on: {
        change: () => {
          entry.duration = select.value === '' ? undefined : select.value;
          onChange();
        },
      },
    });
    select.append(h('option', { attrs: { value: '' } }, requestedDuration === undefined ? 'Until you remove it (as asked)' : `${requestedDuration} (as asked)`));
    for (const d of options) select.append(h('option', { attrs: { value: d } }, durationWords(d) ?? d));
    limits.append(h('dt', null, h('label', { attrs: { for: id } }, 'Allow for')), h('dd', null, select));
  }
  limits.append(
    h('dt', null, 'Without it'),
    h('dd', null, entry.required ? 'The app cannot open.' : 'The app still works; the parts that need it are unavailable.'),
  );
  if (r.provider !== undefined) {
    const served = h('dd', null, idText(e, r.provider.id, 160));
    if (pricing !== undefined) {
      served.append(h('br'), h('span', { class: pricing.model === 'free' ? [] : ['oad-strong'] }, pricing.text));
      const terms = (r.provider.pricing as { terms?: unknown } | undefined)?.terms;
      const href = safeUrl(terms, ['https', 'http']);
      if (href !== undefined) {
        served.append(' ', h('a', { href }, `Pricing terms at ${new URL(href).host}`));
      } else if (pricing.model !== 'free') {
        served.append(' ', h('span', { class: 'oad-muted' }, 'No usable terms address was given.'));
      }
    }
    limits.append(h('dt', null, 'Served by'), served);
  }
  if (r.part.length > 0) {
    limits.append(h('dt', null, 'Asked by'), h('dd', null, 'The included app ', idText(e, r.part.join(' › '), 200), ', on its own behalf.'));
  }

  const reason = claimBlock(e, 'The app’s reason, in its own words', r.reason);

  const legendId = uniqueId('choice');
  const name = uniqueId('choice-name');
  const make = (value: 'allow' | 'deny'): HTMLInputElement =>
    h('input', {
      attrs: { type: 'radio', name, value },
      props: { checked: entry.allow === (value === 'allow'), disabled: entry.locked !== undefined },
      on: {
        change: () => {
          entry.allow = value === 'allow';
          onChange();
        },
      },
    });
  const allowInput = make('allow');
  const denyInput = make('deny');
  const choice = h(
    'fieldset',
    { class: 'oad-choice', attrs: { 'aria-labelledby': legendId } },
    h('legend', { attrs: { id: legendId } }, entry.explicit && entry.locked === undefined ? 'Your choice (required)' : 'Your choice'),
    h('label', { class: 'oad-choice-option' }, allowInput, 'Allow'),
    h('label', { class: 'oad-choice-option' }, denyInput, 'Do not allow'),
  );
  const requiredNote = h(
    'p',
    { class: 'oad-notice oad-notice--danger oad-small', attrs: { hidden: true } },
    h('span', { class: 'oad-notice-mark', attrs: { 'aria-hidden': 'true' } }, '!'),
    h('span', null, 'The app needs this permission. Without it, the app will not open.'),
  );
  const lockedNote = entry.locked === undefined ? null : h('p', { class: 'oad-notice oad-notice--warning oad-small' }, entry.locked);

  const article = h(
    'article',
    { class: 'oad-request', attrs: { 'aria-labelledby': titleId, 'data-request': entry.key } },
    h('div', { class: 'oad-request-head' }, h('h3', { class: 'oad-h3', attrs: { id: titleId } }, heading), badges),
    changedNote,
    what,
    reason,
    limits,
    lockedNote,
    choice,
    requiredNote,
  );
  const card = h('li', null, article);
  return { card: article, item: card, firstChoice: allowInput, requiredNote, scopeNote };
}
