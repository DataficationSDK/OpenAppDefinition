/**
 * The position and the clipboard of the person's own device: the device on
 * which a page of theirs is open. The host never asks the operating system
 * of the computer it runs on; it asks one of the person's pages, which asks
 * its browser.
 *
 * - A page says which of these its browser lets it do (`PageAbilities`): in
 *   the address of its stream as it connects (`abilitiesSaid`), or
 *   afterwards. A page that says nothing is never asked. What a page says
 *   is only a claim: every answer is checked here, and anything that does
 *   not fit fails the call. A page says in the same way whether it shows
 *   the host's notifications (`notify`; see notifications.ts).
 * - A call is made for one person (an agent's call for the person it acts
 *   for), and only that person's pages are asked: the one that says it can
 *   and that the person most recently acted in (`pageFor`). With none, the
 *   call fails at once with `capability.unavailable`; it never waits for a
 *   page to open.
 * - The question goes to that one page only and is answered only from it
 *   (`HostRequests` with `page`). It ends with the call: an answer that
 *   arrives after the call ended, or after the page went away, is dropped.
 * - A position travels with the accuracy flag only (`highAccuracy` for a
 *   precise request) and comes back as latitude, longitude and accuracy;
 *   nothing else of the answer is kept. The provider makes an approximate
 *   position coarse and remembers positions for `maxAge`.
 * - Text to copy travels to the page only once the provider has checked its
 *   length; text read is refused when it is longer than the provider takes.
 *
 * The words of every failure are in `DEVICE_WORDS`.
 */
import { ProviderError } from '@openappdefinition/providers';
import type { Clipboard, ClipboardContext, GeoPoint, PositionRequest } from '@openappdefinition/providers';
import type { Principal } from '@openappdefinition/runtime';
import type { HostRequests } from './requests.ts';

/** What a page may say its browser lets it do with the device. */
export type DeviceAbility = 'position' | 'clipboardWrite' | 'clipboardRead';

/** What a page may say it does: the device's position and clipboard, and showing the host's notifications (`notify`). */
export type PageAbility = DeviceAbility | 'notify';

export type PageAbilities = Readonly<Record<PageAbility, boolean>>;

/** What a page that says nothing can do. */
export const NO_ABILITIES: PageAbilities = Object.freeze({ position: false, clipboardWrite: false, clipboardRead: false, notify: false });

/** What a page said it can do: only a plain `true` counts, anything else is false. */
export function readAbilities(raw: unknown): PageAbilities {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return NO_ABILITIES;
  const v = raw as Record<string, unknown>;
  return Object.freeze({ position: v['position'] === true, clipboardWrite: v['clipboardWrite'] === true, clipboardRead: v['clipboardRead'] === true, notify: v['notify'] === true });
}

/** The words a page says its abilities with in the address of its stream. */
const SAID: ReadonlyMap<string, PageAbility> = new Map([
  ['position', 'position'],
  ['copy', 'clipboardWrite'],
  ['paste', 'clipboardRead'],
  ['notify', 'notify'],
]);

/**
 * What a page said it can do in the address of its stream: one or more of
 * `position`, `copy`, `paste` and `notify`, each once, joined by `+`; or
 * `-` alone, for a page that can do none of them and still says its place
 * after it. Undefined for anything else. Said there, it is known from the first
 * moment of the connection, so that work the app does as it opens finds the
 * page, and a notification waiting for the person is shown on it at once.
 */
export function abilitiesSaid(segment: string): PageAbilities | undefined {
  if (segment === '-') return NO_ABILITIES;
  const can = { position: false, clipboardWrite: false, clipboardRead: false, notify: false };
  for (const word of segment.split('+')) {
    const what = SAID.get(word);
    if (what === undefined || can[what]) return undefined;
    can[what] = true;
  }
  return Object.freeze(can);
}

/**
 * The words of the failures of the device's position and clipboard, as the
 * app (and through it the person) is told them. Plain words: no browser
 * interface, address or internal name.
 */
export const DEVICE_WORDS = Object.freeze({
  noPage: Object.freeze({
    position: 'no page of this app is open for this person in a browser that can tell where their device is',
    clipboardWrite: 'no page of this app is open for this person in a browser that can copy text',
    clipboardRead: 'no page of this app is open for this person in a browser that can paste text',
  }),
  positionRefused: 'the browser was not allowed to tell where the device is',
  noPosition: 'the browser could not tell where the device is right now',
  copyCancelled: 'the person did not copy the text',
  copyRefused: 'the browser did not allow the text to be copied',
  pasteCancelled: 'the person did not paste what is on the clipboard',
  pasteRefused: 'the browser did not allow what is on the clipboard to be read',
  tooLong: 'the text on the clipboard is longer than this app takes',
  noAnswer: 'the page that was asked closed or did not answer in time',
  badAnswer: 'the page that was asked gave an answer that could not be used',
});

export interface PageDevicesOptions {
  requests: HostRequests;
  /** The page of `person` that says it can do `what` and that they most recently acted in, or undefined when none is open. */
  pageFor(person: string, what: DeviceAbility): string | undefined;
  /** The app's name, for the page's own words. */
  appName: string;
  /** Longest wait for a page, in ms, beside the call's own time limit (its signal). */
  timeoutMs: number;
  /** Longest text the clipboard provider takes, in UTF-16 code units (its `maxText`). */
  maxText: number;
  log(line: string): void;
}

export interface PageDevices {
  /** The location provider's `source`. */
  source(request: PositionRequest): Promise<GeoPoint>;
  /** The clipboard provider's `clipboard`. */
  clipboard: Clipboard;
}

/** What a validated answer comes to: a value, or the words of a failure and whether it means the step cannot be done here. */
type Outcome<T> = { value: T } | { fail: string; unavailable?: boolean };

const NO_ANSWER: Outcome<never> = Object.freeze({ fail: DEVICE_WORDS.noAnswer });
const BAD_ANSWER: Outcome<never> = Object.freeze({ fail: DEVICE_WORDS.badAnswer });

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The agent that started the work, when one did, for the page's own words. */
function agentOf(principal: Principal | undefined): { id: string; name?: string } | null {
  if (principal === null || typeof principal !== 'object' || principal.kind !== 'agent' || typeof principal.id !== 'string') return null;
  const name = (principal as { name?: unknown }).name;
  return { id: principal.id.slice(0, 200), ...(typeof name === 'string' ? { name: name.slice(0, 200) } : {}) };
}

/** A position as a page answers it: latitude and longitude in range, accuracy a number not below zero. Nothing else is kept. */
export function positionOutcome(raw: unknown): Outcome<GeoPoint> {
  if (!isObject(raw)) return BAD_ANSWER;
  if (raw['failed'] === 'refused') return { fail: DEVICE_WORDS.positionRefused, unavailable: true };
  if (raw['failed'] === 'none') return { fail: DEVICE_WORDS.noPosition };
  const { latitude, longitude, accuracy } = raw;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) return BAD_ANSWER;
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return BAD_ANSWER;
  if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0) return BAD_ANSWER;
  return { value: { latitude, longitude, accuracy } };
}

/** A copy as a page answers it. */
export function copyOutcome(raw: unknown): Outcome<boolean> {
  if (!isObject(raw)) return BAD_ANSWER;
  if (raw['done'] === true) return { value: true };
  if (raw['failed'] === 'cancelled') return { fail: DEVICE_WORDS.copyCancelled };
  if (raw['failed'] === 'refused') return { fail: DEVICE_WORDS.copyRefused, unavailable: true };
  return BAD_ANSWER;
}

/** A paste as a page answers it: text no longer than `maxText`, or null for a clipboard that holds no text. */
export function pasteOutcome(raw: unknown, maxText: number): Outcome<string | null> {
  if (!isObject(raw)) return BAD_ANSWER;
  if (raw['done'] === true) {
    const text = raw['text'];
    if (text === null) return { value: null };
    if (typeof text !== 'string') return BAD_ANSWER;
    if (text.length > maxText) return { fail: DEVICE_WORDS.tooLong };
    return { value: text === '' ? null : text };
  }
  if (raw['failed'] === 'cancelled') return { fail: DEVICE_WORDS.pasteCancelled };
  if (raw['failed'] === 'refused') return { fail: DEVICE_WORDS.pasteRefused, unavailable: true };
  if (raw['failed'] === 'long') return { fail: DEVICE_WORDS.tooLong };
  return BAD_ANSWER;
}

/** The location `source` and the `clipboard` of the host: each asks one page of the person the call is made for. */
export function pageDevices(options: PageDevicesOptions): PageDevices {
  const ask = async <T>(person: unknown, what: DeviceAbility, device: Record<string, unknown>, principal: Principal | undefined, signal: AbortSignal | undefined, check: (raw: unknown) => Outcome<T>): Promise<T> => {
    const id = isObject(person) && typeof person['id'] === 'string' ? person['id'] : undefined;
    if (id === undefined) throw new ProviderError(DEVICE_WORDS.noPage[what], 'capability.unavailable');
    const page = options.pageFor(id, what);
    // No page of the person that can do it: the call fails now, and no page is waited for.
    if (page === undefined) throw new ProviderError(DEVICE_WORDS.noPage[what], 'capability.unavailable');
    const outcome = await options.requests.ask<Outcome<T>>(id, 'device', { device, app: { name: options.appName }, agent: agentOf(principal) }, {
      timeoutMs: options.timeoutMs,
      refusal: NO_ANSWER,
      page,
      ...(signal === undefined ? {} : { signal }),
      validate: check,
      noPage: () => {
        throw new ProviderError(DEVICE_WORDS.noPage[what], 'capability.unavailable');
      },
    });
    if ('value' in outcome) return outcome.value;
    throw new ProviderError(outcome.fail, outcome.unavailable === true ? 'capability.unavailable' : undefined);
  };
  return {
    source: (request) => ask(request?.person, 'position', { what: 'position', highAccuracy: request?.precision === 'precise' }, request?.principal, request?.signal, positionOutcome),
    clipboard: {
      write: (text: string, ctx: ClipboardContext) => {
        // The provider refused longer text before this; a host that calls this directly is held to the same bound.
        if (typeof text !== 'string' || text.length > options.maxText) return Promise.reject(new ProviderError('the text is longer than this app may copy'));
        return ask(ctx?.person, 'clipboardWrite', { what: 'copy', text }, ctx?.principal, ctx?.signal, copyOutcome);
      },
      read: (ctx: ClipboardContext) => ask(ctx?.person, 'clipboardRead', { what: 'paste', max: options.maxText }, ctx?.principal, ctx?.signal, (raw) => pasteOutcome(raw, options.maxText)),
    },
  };
}
