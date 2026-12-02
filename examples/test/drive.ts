/**
 * Drives any app definition end to end through the reference host (`runApp`),
 * with nothing mocked beneath it. One instance is shared by the people a test
 * names, the owner first; each person has a page per device, at an address of
 * their own, which presses, types, chooses sections, answers the questions
 * the app puts at a control and carries out the person's own steps (choosing
 * a file, a capture, saving a file) over the same channel the browser script
 * uses. The owner answers the permission sheet as the app opens, and each
 * page answers the prompt that comes up when an act first needs an optional
 * permission the same way, unless the test answers it (`prompts`). An MCP
 * client acts as the agent, in a session of its own, for one person. A manual
 * clock moves time; the data folder can be opened again to check what is
 * kept. A test can also take the host offline and back (`online`,
 * `setOnline`), deliver a capability event (`deliver`), change an operation's
 * answer while the app runs (`answer`) and leave capabilities unbound
 * (`without`). A page can be opened for a person who reads given languages
 * (`languages`) and choose the language the app is shown in as a host's
 * language switch does (`chooseLanguage`).
 *
 *   const app = await start(t, { example: 'trip-savings', clock: '2026-11-13T12:00:00Z' });
 *   await app.page.press({ text: 'Add cash' });
 *   await app.page.waitForView('addCash');
 *
 * Every wait has a time limit and fails with a message that says what it was
 * waiting for. Everything started is closed in `t.after`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { openAppData, runApp } from '@openappdefinition/host';
import type { ReadyResult, RunOptions, RunningApp } from '@openappdefinition/host';
import { ManualClock } from '@openappdefinition/runtime';
import type { Question, ResolvedSurface, Section, SessionResult, ViewNode } from '@openappdefinition/view';
import { HeadlessPage, addressOf, examplePath, nodes } from '../../packages/host/test/helpers.ts';
import type { HostMessage } from '../../packages/host/test/helpers.ts';

export { ManualClock };
export type { ResolvedSurface, Section, ViewNode };

// `env.today` is the date in the host's time zone. Every test file runs in its
// own process, so fixing the zone here makes dates the same on every machine.
process.env.TZ = 'UTC';

/** Default limit for every wait, in ms. */
export const WAIT_MS = 5_000;

/** What `node:test` gives a test, as far as the harness needs it. */
export interface TestLike {
  after(fn: () => void | Promise<void>): void;
}

/** Resolves with `work`, or rejects after `ms` with a message that names `what`. */
export function within<T>(work: Promise<T>, what: string, ms = WAIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

// Answers to a permission request

/** A narrowing the page protocol accepts: fewer scopes, a tighter `where`, rate or duration. */
export interface Narrowing {
  scopes?: string[];
  where?: string;
  rate?: { count: number; per: string };
  duration?: string;
}

/** One request put to a person, as their page receives it. */
export interface ReviewRequest {
  /** Its key: the part path and name joined with dots. */
  key: string;
  name: string;
  part: string[];
  required: boolean;
  /** It replaces an answer given before (it changed, or the grant ran out). */
  changed: boolean;
  raw: Record<string, unknown>;
}

/**
 * How to answer a permission request: `all` allows every request as asked,
 * `none` declines every one, an object answers by key (`true` allows as
 * asked, `false` declines, an object narrows; keys not named are allowed),
 * and a function decides per request.
 */
export type Approval = 'all' | 'none' | Record<string, boolean | Narrowing> | ((request: ReviewRequest) => boolean | Narrowing);

function decide(approval: Approval, r: ReviewRequest): false | Narrowing {
  let d: boolean | Narrowing;
  if (approval === 'all') d = true;
  else if (approval === 'none') d = false;
  else if (typeof approval === 'function') d = approval(r);
  else d = Object.hasOwn(approval, r.key) ? approval[r.key]! : true;
  return d === true ? {} : d;
}

/**
 * Permissions put to one person: the owner's sheet as the app opens
 * (`moment` is `load`), or the small prompt when the person's own act first
 * needs an optional one (`call`).
 */
export interface Review {
  id: unknown;
  moment: string | undefined;
  requests: ReviewRequest[];
  /** Answers it from the page it was put to; resolves with the host's status code (204 when taken). */
  answer(approval?: Approval): Promise<number>;
  /** Closes it without an answer, as a person who dismisses the prompt: nothing is decided. */
  dismiss(): Promise<number>;
}

function reviewOf(headless: HeadlessPage, m: HostMessage): Review {
  const requests = (m['requests'] as Record<string, unknown>[]).map((r) => {
    const part = (r['part'] as string[] | undefined) ?? [];
    return { key: typeof r['key'] === 'string' ? r['key'] : [...part, String(r['name'])].join('.'), name: String(r['name']), part, required: r['required'] === true, changed: r['replaces'] === true, raw: r };
  });
  return {
    id: m['id'],
    moment: typeof m['moment'] === 'string' ? m['moment'] : undefined,
    requests,
    answer: (approval = 'all') => headless.answer(m['id'], Object.fromEntries(requests.map((r) => [r.key, decide(approval, r)]))),
    dismiss: () => headless.answer(m['id'], {}),
  };
}

/**
 * How a page answers the prompt that comes up when a person's own act (or an
 * agent's call made for them while this page is open) first needs an optional
 * permission (`moment: 'call'`): with an approval, or `test`, which leaves it
 * for the test to answer with `review()`.
 */
export type Prompts = Approval | 'test';

// Finding nodes

/** A node by author id (a string), or by any of control, visible text and a predicate. */
export type Selector = string | { id?: string; control?: string; text?: string | RegExp; where?: (n: ViewNode) => boolean; hidden?: boolean };

const CORE = 'org.openappdefinition.core';
const TEXT_PROPS = ['title', 'label', 'value', 'text', 'message', 'description', 'hint', 'caption', 'empty', 'submitLabel', 'cancelLabel', 'placeholder'];

/** The fully qualified control name: `button` and `core:button` mean the core catalog's button. */
export function controlName(name: string): string {
  if (!name.includes(':')) return `${CORE}:${name}`;
  return name.startsWith('core:') ? `${CORE}:${name.slice(5)}` : name;
}

/** The rows a table model shows, when it derived any. */
export function shownRows(n: ViewNode): ShownRow[] | undefined {
  const rows = (n.display as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as ShownRow[]) : undefined;
}

/** A row a table shows: its position among the items and its cells. */
export interface ShownRow {
  index: number;
  selected?: boolean;
  cells?: { field?: string; value: unknown }[];
}

/** Whether a list or table shows any item: rows of a table, the count of a list, or item slots. */
function hasItems(n: ViewNode): boolean {
  if ((shownRows(n)?.length ?? 0) > 0) return true;
  const count = (n.display as { count?: unknown } | null)?.count;
  if (typeof count === 'number' && count > 0) return true;
  return Object.values(n.slots).some((list) => list.length > 0);
}

function cellText(value: unknown): string {
  return value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * The text a person would read on one node: its string and number props in a
 * fixed order, then one line per row a table shows. An `empty` text counts
 * only when the list or table shows no item.
 */
export function nodeText(n: ViewNode): string[] {
  const out: string[] = [];
  const items = hasItems(n);
  for (const p of TEXT_PROPS) {
    if (p === 'empty' && items) continue;
    const v = n.props[p];
    if (typeof v === 'string' && v !== '') out.push(v);
    else if (typeof v === 'number') out.push(String(v));
  }
  for (const r of shownRows(n) ?? []) out.push((r.cells ?? []).map((c) => cellText(c.value)).join(' | '));
  return out;
}

/** Every node that is drawn, across the views shown: hidden nodes and everything inside them are left out. */
export function visibleNodes(tree: ResolvedSurface): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    if (n.hidden) return;
    out.push(n);
    for (const c of n.children) visit(c);
    for (const list of Object.values(n.slots)) for (const inst of list) for (const m of inst.nodes) visit(m);
  };
  for (const v of tree.views) if (v.root !== null) visit(v.root);
  return out;
}

function matches(n: ViewNode, s: Exclude<Selector, string>): boolean {
  if (s.id !== undefined && n.id !== s.id) return false;
  if (s.control !== undefined && n.control !== controlName(s.control)) return false;
  if (s.text !== undefined) {
    const text = s.text;
    if (!nodeText(n).some((x) => (typeof text === 'string' ? x === text : text.test(x)))) return false;
  }
  return s.where === undefined || s.where(n);
}

/** Every node a selector matches, in tree order. Hidden nodes only when the selector asks for them. */
export function findAll(tree: ResolvedSurface, selector: Selector): ViewNode[] {
  const s = typeof selector === 'string' ? { id: selector } : selector;
  return (s.hidden === true ? nodes(tree) : visibleNodes(tree)).filter((n) => matches(n, s));
}

function describe(selector: Selector): string {
  if (typeof selector === 'string') return `the node with id ${selector}`;
  const parts: string[] = [];
  if (selector.id !== undefined) parts.push(`id ${selector.id}`);
  if (selector.control !== undefined) parts.push(`control ${selector.control}`);
  if (selector.text !== undefined) parts.push(`text ${String(selector.text)}`);
  if (selector.where !== undefined) parts.push('a condition');
  return `a node with ${parts.join(', ')}`;
}

/** The text of a whole surface: each shown view's title, then one line per visible node that has any, then one per table row. */
export function screenText(tree: ResolvedSurface): string {
  const lines: string[] = [];
  for (const v of tree.views) if (v.title !== null && v.title !== '') lines.push(`# ${v.title}`);
  for (const n of visibleNodes(tree)) {
    const text = nodeText(n);
    const rows = shownRows(n)?.length ?? 0;
    lines.push(text.slice(0, text.length - rows).join(' | '), ...text.slice(text.length - rows));
  }
  return lines.filter((l) => l !== '').join('\n');
}

// The page

/** A question the app put to the person at a control (their own act) or about their agent's call. */
export interface PageQuestion {
  id: string;
  kind: Question['kind'];
  /** The key of the control whose event asked, for a question about the person's own act. */
  key: string | null;
  action: string;
  description: string;
  /** The app's own words for it, when its action gives any. */
  message: string | null;
  input: unknown;
  /** The agent asking, for a question about an agent's call. */
  agent: { id: string; name: string | null } | null;
  /** Answers it at the page, through the view session. */
  answer(yes: boolean): Promise<SessionResult>;
}

/** A file a person hands over: its name, media type and content. */
export interface HandedFile {
  name: string;
  mediaType: string;
  content: string | Uint8Array;
}

/**
 * One of the person's own steps the app asked for: choosing files, a capture,
 * saving a file or sharing. A chosen file or a capture goes up through the
 * upload path first, and the answer names the reference the host issued.
 */
export interface Step {
  id: unknown;
  /** `pickFiles`, `capturePhoto`, `captureAudio`, `saveFile` or `share`. */
  kind: string;
  interaction: Record<string, unknown>;
  /** For `saveFile`: the bytes the page was handed. */
  bytes(): Buffer;
  choose(files: HandedFile[]): Promise<number>;
  capture(file: HandedFile): Promise<number>;
  /** Saves (or shares) it; `name` is the name the person chose. */
  done(name?: string): Promise<number>;
  cancel(): Promise<number>;
}

/** What App info gives one page of the log, newest first. */
export interface ActivityPage {
  records: AuditRecord[];
  next: string | null;
}

/** A person at one page, on one device. */
export class Page {
  readonly headless: HeadlessPage;
  /** Who this page belongs to, and on which device. */
  readonly person: string;
  readonly device: string;
  /** The requests of every prompt this page answered on its own (see `answerPrompts`), in order. */
  readonly prompted: ReviewRequest[] = [];
  private prompts: Approval | undefined;

  constructor(headless: HeadlessPage, person: string, device: string, prompts: Prompts = 'all') {
    this.headless = headless;
    this.person = person;
    this.device = device;
    this.prompts = prompts === 'test' ? undefined : prompts;
    // Called after every message the page receives.
    headless.onChange(() => this.answerOpenPrompts());
  }

  /**
   * From now on answers each prompt put to this page at the moment of an act
   * with `approval`, or leaves them for the test (`test`).
   */
  answerPrompts(prompts: Prompts): void {
    this.prompts = prompts === 'test' ? undefined : prompts;
    this.answerOpenPrompts();
  }

  private answerOpenPrompts(): void {
    const approval = this.prompts;
    if (approval === undefined) return;
    for (const m of this.headless.open('approve')) {
      if (m['moment'] !== 'call') continue;
      const review = reviewOf(this.headless, m);
      this.prompted.push(...review.requests);
      review.answer(approval).catch(() => {});
    }
  }

  tree(): ResolvedSurface {
    return this.headless.tree();
  }

  /** The view at the top of the navigation stack. */
  get view(): string | null {
    return this.tree().views.at(-1)?.view ?? null;
  }

  /** The views shown, one beside another, the bottom first. */
  get views(): string[] {
    return this.tree().views.map((v) => v.view);
  }

  /** The titles of the views shown, as a person reads them. */
  titles(): string[] {
    return this.tree().views.map((v) => v.title ?? '');
  }

  /** The sections the app offers this person now, by label. */
  sections(): string[] {
    return (this.tree().sections ?? []).map((s) => s.label);
  }

  /** The label of the section shown now, or null. */
  get section(): string | null {
    return (this.tree().sections ?? []).find((s) => s.current)?.label ?? null;
  }

  /** Chooses a section by its label (or its view; the first with it), as a person does in the navigation. */
  async chooseSection(label: string, ms = WAIT_MS): Promise<SessionResult> {
    const s = (this.tree().sections ?? []).find((x) => x.label === label || x.view === label);
    if (s === undefined) throw new Error(`no section ${label} is offered to ${this.person}; the sections are: ${this.sections().join(', ')}`);
    return within(this.headless.session!.chooseSection(s.key), `the section ${label}`, ms);
  }

  /** How many views are shown at once: 1 on a narrow screen, 2 or 3 where a record opens beside its list. */
  setShown(count: number): Promise<SessionResult> {
    return within(this.headless.session!.setShown(count), `showing ${count} views`);
  }

  findAll(selector: Selector): ViewNode[] {
    return findAll(this.tree(), selector);
  }

  /** The node a selector matches, or undefined. */
  find(selector: Selector): ViewNode | undefined {
    return this.findAll(selector)[0];
  }

  /** The node a selector matches; throws with the screen's text when there is none. */
  get(selector: Selector): ViewNode {
    const n = this.find(selector);
    if (n === undefined) throw new Error(`no ${describe(selector)} on ${this.views.join(' beside ')}. The screen shows:\n${this.text()}`);
    return n;
  }

  /** What a person reads on the screen, one line per node. */
  text(): string {
    return screenText(this.tree());
  }

  /** Whether some visible node, or the title of a shown view, shows this text (exactly, or matching the expression). */
  shows(text: string | RegExp): boolean {
    const hit = (x: string): boolean => (typeof text === 'string' ? x === text : text.test(x));
    return this.findAll({ text }).length > 0 || this.titles().some(hit);
  }

  /** Raises an event on a node and waits for the session's answer. */
  event(selector: Selector, name: string, payload: unknown = {}, ms = WAIT_MS): Promise<SessionResult> {
    const n = this.get(selector);
    return within(this.headless.session!.event(n.key, name, payload), `the ${name} event on ${describe(selector)}`, ms);
  }

  /**
   * Presses a node. A press whose action asks first does not settle until the
   * question is answered at the control, so take the promise, answer
   * (`nextQuestion`), then await it.
   */
  press(selector: Selector, ms = WAIT_MS): Promise<SessionResult> {
    return this.event(selector, 'press', {}, ms);
  }

  submit(selector: Selector = { control: 'form' }, ms = WAIT_MS): Promise<SessionResult> {
    return this.event(selector, 'submit', {}, ms);
  }

  cancel(selector: Selector = { control: 'form' }, ms = WAIT_MS): Promise<SessionResult> {
    return this.event(selector, 'cancel', {}, ms);
  }

  /** Picks the row of a table whose cells read `text` (a cell's text, or a whole row as `a | b | c`). */
  select(row: string | RegExp, table: Selector = { control: 'table' }, ms = WAIT_MS): Promise<SessionResult> {
    const candidates = this.findAll(table);
    for (const n of candidates) {
      const r = (shownRows(n) ?? []).find((x) => {
        const cells = (x.cells ?? []).map((c) => cellText(c.value));
        const hit = (s: string): boolean => (typeof row === 'string' ? s === row : row.test(s));
        return hit(cells.join(' | ')) || cells.some(hit);
      });
      if (r !== undefined) return within(this.headless.session!.event(n.key, 'select', { index: r.index }), `picking the row ${String(row)}`, ms);
    }
    throw new Error(`no row ${String(row)} in ${describe(table)}. The screen shows:\n${this.text()}`);
  }

  /** Writes a prop of an input, `value` unless named. */
  input(selector: Selector, value: unknown, prop = 'value', ms = WAIT_MS): Promise<SessionResult> {
    const n = this.get(selector);
    return within(this.headless.session!.input(n.key, prop, value), `input on ${describe(selector)}`, ms);
  }

  back(ms = WAIT_MS): Promise<SessionResult> {
    return within(this.headless.session!.back(), 'going back', ms);
  }

  /** Waits until the tree satisfies `test`; the failure message includes the screen's text. */
  async waitFor(test: (page: Page) => boolean, what = 'the screen to change', ms = WAIT_MS): Promise<void> {
    const ok = (): boolean => {
      try {
        return test(this);
      } catch {
        return false;
      }
    };
    try {
      await this.headless.waitFor(() => this.headless.session !== undefined && ok(), ms, what);
    } catch (e) {
      throw new Error(`${(e as Error).message}. ${this.person} sees ${this.views.join(' beside ')}:\n${this.text()}`);
    }
  }

  /** Waits until the view is shown (at the top, or beside it). */
  waitForView(view: string, ms = WAIT_MS): Promise<void> {
    return this.waitFor((p) => p.views.includes(view), `the view ${view}`, ms);
  }

  waitForText(text: string | RegExp, ms = WAIT_MS): Promise<void> {
    return this.waitFor((p) => p.shows(text), `the text ${String(text)}`, ms);
  }

  // Questions at the control

  /** Questions waiting for this person's answer on this page, oldest first. */
  questions(): PageQuestion[] {
    return this.tree().questions.map((q) => ({
      id: q.id,
      kind: q.kind,
      key: q.key,
      action: q.action,
      description: q.description,
      message: q.message?.text ?? null,
      input: q.input,
      agent: q.agent,
      answer: (yes: boolean) => within(this.headless.session!.answer(q.id, yes), `the answer to the question about ${q.action}`),
    }));
  }

  /** Waits for a question to be put to this page. */
  async nextQuestion(ms = WAIT_MS): Promise<PageQuestion> {
    await this.waitFor((p) => p.tree().questions.length > 0, 'a question at the page', ms);
    return this.questions()[0]!;
  }

  // Requests from the host to this person

  /** The status of this person's session: `loading`, `waiting`, `ready`, `declined`, `failed`, `ended` or `closed`, with what goes with it. */
  get status(): HostMessage | undefined {
    return this.headless.status;
  }

  /** Waits for the status to reach one of `states`. */
  async waitForStatus(states: string[], ms = WAIT_MS): Promise<HostMessage> {
    return within(this.headless.state(states, ms + 1000), `${this.person}'s page to be ${states.join(' or ')}`, ms);
  }

  /** Permission requests put to this person that are waiting for an answer. */
  reviews(): Review[] {
    return this.headless.open('approve').map((m) => reviewOf(this.headless, m));
  }

  /** Waits for a permission request put to this person. */
  async review(ms = WAIT_MS): Promise<Review> {
    return reviewOf(this.headless, await this.headless.nextRequest('approve', ms));
  }

  /** Waits for one of the person's own steps. */
  async step(ms = WAIT_MS): Promise<Step> {
    const m = await this.headless.nextRequest('interaction', ms);
    const interaction = ((m['request'] as { interaction?: Record<string, unknown> } | undefined)?.interaction ?? {}) as Record<string, unknown>;
    const send = (answer: unknown): Promise<number> => this.headless.answer(m['id'], answer);
    return {
      id: m['id'],
      kind: String(interaction['kind']),
      interaction,
      bytes: () => Buffer.from(String(interaction['data'] ?? ''), 'base64'),
      choose: async (files) => send({ done: true, files: await Promise.all(files.map((f) => this.upload(f))) }),
      capture: async (file) => send({ done: true, file: await this.upload(file) }),
      done: (name) => send(name === undefined ? { done: true } : { done: true, name }),
      cancel: () => send({ done: false }),
    };
  }

  /** Hands a file to the host through this page's upload path; resolves with the reference it issued. */
  async upload(file: HandedFile): Promise<{ id: string; uri: string; name: string; mediaType: string }> {
    const data = Buffer.from(typeof file.content === 'string' ? Buffer.from(file.content, 'utf8') : file.content).toString('base64');
    const r = await within(this.headless.post('upload', JSON.stringify({ name: file.name, mediaType: file.mediaType, data })), `the upload of ${file.name}`);
    if (r.status !== 200) throw new Error(`the upload of ${file.name} answered ${r.status}: ${r.body}`);
    return JSON.parse(r.body) as { id: string; uri: string; name: string; mediaType: string };
  }

  /** Host messages of a kind, such as `withdrawn`, in the order received. */
  hostMessages(type: string): HostMessage[] {
    return this.headless.host.filter((m) => m.type === type);
  }

  // App info, read as this person through their own session

  /** One part of App info as this person reads it; throws when the host refuses the request. */
  async info<T = unknown>(part: string, extra: Record<string, unknown> = {}): Promise<T> {
    const r = await within(this.headless.info(part, extra), `App info ${part}`);
    if (r.status !== 200) throw new Error(`App info ${part} answered ${r.status}: ${JSON.stringify(r.value)}`);
    return r.value as T;
  }

  /** The permissions as this person's session gives them: where each stands, whether they may answer it, who allowed it. */
  permissions(): Promise<PermissionInfo[]> {
    return this.info<PermissionInfo[]>('permissions');
  }

  /** Turns a permission off or on, as from App info; on for an allowed one asks again (the sheet). */
  setPermission(key: string, on: boolean): Promise<{ ok: boolean; message?: string }> {
    return this.info('setPermission', { key, on });
  }

  /** The people of the instance, as this person may read them. */
  async people(): Promise<{ id: string; name: string; roles?: string[]; owner?: boolean }[]> {
    return (await this.info<{ people: { id: string; name: string; roles?: string[]; owner?: boolean }[] }>('people')).people;
  }

  /** The notifications the host keeps for this person, newest first, as their page lists them. */
  async notifications(): Promise<{ id: string; at: string; title: string; body?: string; from?: string; new: boolean }[]> {
    const r = await within(this.headless.post('notifications', JSON.stringify({ do: 'list' })), 'the list of notifications');
    if (r.status !== 200) throw new Error(`the list of notifications answered ${r.status}: ${r.body}`);
    return (JSON.parse(r.body) as { items: { id: string; at: string; title: string; body?: string; from?: string; new: boolean }[] }).items;
  }

  /** One page of what happened, newest first, as App info gives it. */
  activityPage(after?: string): Promise<ActivityPage> {
    return this.info<ActivityPage>('activity', after === undefined ? {} : { after });
  }

  /**
   * What happened, as this person reads it in App info, put oldest first: the
   * owner reads every record in full; a member reads their own records and
   * what was made for them in full and everything else in outline (no input,
   * output, message or who acted). Reads at most `pages` pages of the newest.
   */
  async activity(pages = 50): Promise<AuditRecord[]> {
    const out: AuditRecord[] = [];
    let after: string | undefined;
    for (let i = 0; i < pages; i++) {
      const page = await this.activityPage(after);
      out.push(...page.records);
      if (page.next === null || page.next === undefined || page.records.length === 0) break;
      after = page.next;
    }
    return out.reverse();
  }

  /** For a page whose app did not open because a required request stands declined: turns those on and opens it. */
  async reopen(allow: string[]): Promise<number> {
    return (await within(this.headless.post('reopen', JSON.stringify({ allow })), 'opening again')).status;
  }

  // The language the app is shown in

  /** The language the app is shown in on this page (one of its own tags, or null for an app without `localization`), and its direction. */
  get language(): { language: string | null; direction: 'ltr' | 'rtl' } {
    const tree = this.tree();
    return { language: tree.language ?? null, direction: tree.direction ?? 'ltr' };
  }

  /**
   * Chooses the language the app is shown in, as a person does with the
   * host's language switch: one of the app's own tags, or null to follow
   * the languages the page says again. The host moves the living session
   * at once and keeps what the person typed, the open view and the state;
   * resolves once this page's screen is in the language chosen.
   */
  async chooseLanguage(language: string | null, ms = WAIT_MS): Promise<void> {
    const r = await within(this.headless.post('language', JSON.stringify({ language })), `choosing the language ${String(language)}`, ms);
    if (r.status !== 200) throw new Error(`choosing the language ${String(language)} answered ${r.status}: ${r.body}`);
    const shown = (JSON.parse(r.body) as { shown?: { language?: string | null } }).shown?.language;
    if (shown !== undefined) await this.waitFor((p) => p.language.language === shown, `the screen in ${String(shown)}`, ms);
  }

  close(): void {
    this.headless.close();
  }
}

/**
 * What a page says in the address of its event stream when it is opened for
 * a person who reads `languages` (in order of preference, the first also its
 * locale): that it can do nothing with the device, those languages, and the
 * time zone UTC, which this harness fixes for every test.
 */
function pageSays(languages: readonly string[] | undefined): string {
  return languages === undefined || languages.length === 0 ? '' : `-/${languages.join(',')}/UTC`;
}

/** One permission as App info gives it. */
export interface PermissionInfo {
  key: string;
  name: string;
  part: string[];
  status: string;
  byUse: boolean;
  /** Nobody is asked: what is done under it stays inside the app. */
  contained: boolean;
  /** When `contained`: why, in the host's words. */
  notAsked?: string;
  required: boolean;
  personal: boolean;
  answerable: boolean;
  request?: Record<string, unknown>;
  allowedBy: { name: string; you: boolean } | null;
  allowedAt: string | null;
}

// The agent

/** What a tool call answered; `said` is the action's done message, when the app says what it did. */
export type CallResult = { ok: true; value: unknown; said?: string; raw: unknown } | { ok: false; error: { code: string; message: string }; raw: unknown };

/** An MCP client on the agent endpoint: the agent's own session, acting for one person. */
export class Agent {
  readonly client: Client;
  private readonly waiters = new Set<() => void>();
  private uris = new Map<string, string>();

  constructor(client: Client) {
    this.client = client;
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, () => {
      for (const w of [...this.waiters]) w();
    });
  }

  /** The tool names, sorted. */
  async tools(): Promise<string[]> {
    return (await within(this.client.listTools(), 'the tool list')).tools.map((t) => t.name).sort();
  }

  /** Calls a tool; the result says whether it worked and, if not, the error code and message. */
  async call(name: string, args: Record<string, unknown> = {}, ms = WAIT_MS): Promise<CallResult> {
    const r = await within(this.client.callTool({ name, arguments: args }), `the tool ${name}`, ms);
    // The first text is the output or the error; a second, after a success, says what the app said it did.
    const texts = ((r.content as { type: string; text?: string }[] | undefined) ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '');
    const text = texts[0] ?? '';
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    if (r.isError === true) {
      const e = parsed as { code?: unknown; message?: unknown };
      return { ok: false, error: { code: String(e?.code ?? ''), message: String(e?.message ?? text) }, raw: r };
    }
    let said: string | undefined;
    try {
      const done = texts[1] === undefined ? undefined : (JSON.parse(texts[1]) as { done?: { message?: unknown } }).done;
      if (typeof done?.message === 'string') said = done.message;
    } catch {
      // Not what the adapter sends: nothing was said.
    }
    return { ok: true, value: parsed, ...(said === undefined ? {} : { said }), raw: r };
  }

  /** Resource names (state entries by name, fixed resources by kind), sorted. */
  async resources(): Promise<string[]> {
    const list = (await within(this.client.listResources(), 'the resource list')).resources;
    this.uris = new Map(list.map((r) => [r.name, r.uri]));
    return list.map((r) => r.name).sort();
  }

  /** The URI of a resource by name; throws when the agent does not see it. */
  async uri(name: string): Promise<string> {
    if (!this.uris.has(name)) await this.resources();
    const uri = this.uris.get(name);
    if (uri === undefined) throw new Error(`the agent sees no resource ${name}`);
    return uri;
  }

  /** Reads a resource by name (or by URI) and parses its JSON. */
  async read(nameOrUri: string): Promise<unknown> {
    const uri = nameOrUri.includes('://') ? nameOrUri : await this.uri(nameOrUri);
    const r = await within(this.client.readResource({ uri }), `the resource ${nameOrUri}`);
    const first = r.contents[0] as { text?: string; mimeType?: string } | undefined;
    const text = first?.text ?? '';
    return first?.mimeType === 'application/json' ? (JSON.parse(text) as unknown) : text;
  }

  /** Names of the app events this agent has seen, oldest first. */
  async events(): Promise<string[]> {
    const r = (await this.read('events')) as { events: { name: string }[] };
    return r.events.map((e) => e.name);
  }

  /** Waits until `test` holds for a fresh read, checking again on every resource update notification. */
  async waitFor(test: () => Promise<boolean>, what: string, ms = WAIT_MS): Promise<void> {
    await this.client.subscribeResource({ uri: await this.uri('events') });
    let wake: () => void = () => {};
    const waiter = (): void => wake();
    this.waiters.add(waiter);
    try {
      await within(
        (async () => {
          for (;;) {
            const changed = new Promise<void>((r) => (wake = r));
            if (await test()) return;
            await changed;
          }
        })(),
        what,
        ms,
      );
    } finally {
      this.waiters.delete(waiter);
    }
  }

  /** Waits for an app event by name to reach the agent. */
  waitForEvent(name: string, ms = WAIT_MS): Promise<void> {
    return this.waitFor(async () => (await this.events()).includes(name), `the event ${name} to reach the agent`, ms);
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

// Starting an app

/** One person of the instance: the first is the owner. */
export interface PersonOption {
  id: string;
  name: string;
  roles?: string[];
  devices?: string[];
}

export interface StartOptions {
  /** An example by folder name. */
  example?: string;
  /** Any definition file, instead of an example. */
  definition?: string;
  /** A sample document: a path, a replacement object (written to a temporary file), or false for none. Default: the one beside the definition. */
  sample?: string | object | false;
  /** The data folder. Default: a new temporary folder, removed when the test ends. */
  data?: string;
  /** The people who share the instance, the owner first. Default: the host's one owner, `local-user` named You. */
  people?: PersonOption[];
  /** A manual clock, or the instant one starts at. Default: real time. */
  clock?: ManualClock | string;
  /** Serve the agent endpoint, as `runApp` takes it: `true` for the owner's agent, `{ for }` for another person's. */
  agent?: RunOptions['agent'];
  /**
   * How the owner answers the sheet as the app opens. Default `all`. `later`
   * leaves it open: `start` returns once the owner's page is connected, and
   * the test answers `app.page.review()` itself and waits with `app.opened()`.
   */
  approve?: Approval | 'later';
  /**
   * How the owner's page answers a prompt at the moment of an act. Default:
   * as `approve` answers the sheet (`all` when the sheet is left for the test).
   */
  prompts?: Prompts;
  timeouts?: RunOptions['timeouts'];
  /** Open the owner's page. Default true. Without one, the sheet waits `timeouts.approvalMs` and then counts as unanswered. */
  page?: boolean;
  /** Resolve even when the app does not open, so a test can look at why. Default false. */
  allowFailure?: boolean;
  /** Start with no network connection (`env.online` false; services fail as unreachable). Default: online. */
  online?: boolean;
  /**
   * Give without asking what the host's own providers keep inside the app
   * (sample data, demonstration services, notices shown in the app), as the
   * reference host does (`RunOptions.keptInside`). Default false here: these
   * tests try how each app behaves where its permissions are asked, as on a
   * host whose services are real. Code is never asked either way.
   */
  keptInside?: boolean;
  /** Capabilities to leave unbound, by alias (or `part.alias`), as on a device that lacks them. */
  without?: string[];
  /** Offer the developer parts of App info (the resolution report). Default false. */
  developer?: boolean;
  /** How many views each page shows at once. Default 2, so a record opens beside its list as on a wide screen. */
  shown?: number;
  /**
   * The languages of the person at the owner's page, in order of preference,
   * as a browser lists them (`['ar-EG', 'ar']`): the page says them to the
   * host, with the time zone UTC, and says it can do nothing with the device.
   * Default: the page says nothing, and the session has the host's own.
   */
  languages?: string[];
  /** Extra `runApp` options. */
  run?: Partial<RunOptions>;
}

/** A replacement answer for one operation: a value, or a failure with this message. */
export type Answer = { value: unknown } | { error: string };

/** How a page is opened for a person. */
export interface PageOptions {
  /** Wait until the app is open on it (default), or return as soon as it is connected (`connected`). */
  wait?: 'ready' | 'connected';
  /** How to answer a permission request put to this person while it opens. Default `all`. */
  approve?: Approval;
  /** How it answers a prompt at the moment of an act. Default: as `approve`. */
  prompts?: Prompts;
  /** How many views it shows at once. Default: as `start` was given. */
  shown?: number;
  /** The languages of the person at this page, as `start` takes them for the owner's. Default: none said. */
  languages?: string[];
}

/** A running app with its pages, clock, log and data folder. */
export interface Driven {
  running: RunningApp;
  /** How the app opened. Reading it throws when the sheet was left for the test (`approve: 'later'`); use `opened()`. */
  readonly ready: ReadyResult;
  /** Waits for the instance to be set up, or to fail. */
  opened(ms?: number): Promise<ReadyResult>;
  /** The owner's page on their first device. Reading it throws when the app was started with `page: false`. */
  readonly page: Page;
  /** Opens a page at a person's address on one of their devices (their first by default): a new tab each time. */
  pageOf(person: string, device?: string, options?: PageOptions): Promise<Page>;
  clock: ManualClock | undefined;
  /** The host's log lines so far. */
  log: string[];
  /** Waits for a log line of the host, such as a page that disconnected, checking every 20 ms; fails after `ms`. */
  waitForLog(line: RegExp, ms?: number): Promise<string>;
  data: string;
  definition: string;
  /** The requests of the owner's sheet as the app opened, as the page received them. */
  reviewed: ReviewRequest[];
  /** Connects an agent (the app must be started with `agent`). */
  agent(): Promise<Agent>;
  /**
   * What happened, oldest first, as App info gives it to a page: the owner's
   * page unless another is named (with `page: false`, the first page opened
   * with `pageOf`).
   */
  audit(reader?: Page): Promise<AuditRecord[]>;
  /** Reads the log through App info until `test` holds for it, checking every 20 ms; fails after `ms`. */
  waitForAudit(test: (records: AuditRecord[]) => boolean, what: string, ms?: number, reader?: Page): Promise<AuditRecord[]>;
  /** Closes this run and reads the whole log kept in the data folder, oldest first, every record in full. */
  auditAll(): Promise<AuditRecord[]>;
  /** Closes this run and starts the same app on the same data folder; options given replace the earlier ones. */
  restart(options?: Partial<StartOptions>): Promise<Driven>;
  /** Advances the manual clock by milliseconds or an ISO 8601 duration such as `PT6H`. */
  advance(by: number | string): void;
  /** Goes offline (`false`) or back online (`true`): services fail as unreachable or work again, and `env.online` follows at once. */
  setOnline(online: boolean): void;
  /**
   * Delivers an event of a capability (`alias`, or `part.alias`) as its
   * provider would; the runtime checks the payload and the grant as for any
   * event. Returns how many subscriptions heard it.
   */
  deliver(alias: string, event: string, payload: unknown): number;
  /**
   * Replaces the answer of one operation (`alias.operation`, or
   * `part.alias.operation`) from now on: `{ value }`, `{ error }`, or
   * `undefined` for the sample's own answer again.
   */
  answer(operation: string, answer: Answer | undefined): void;
  close(): Promise<void>;
}

/** A record of the log: in full, or in outline (`outline: true`, without input, output, message or who acted). */
export interface AuditRecord {
  id: string;
  at: string;
  kind: string;
  outline?: boolean;
  principal?: { id: string; kind: string; onBehalfOf?: { id: string } | null };
  surface?: string | null;
  cause?: string;
  data: Record<string, unknown> | null;
  outcome: 'ok' | 'error';
  error?: { code: string; message?: string };
  /** For a record that stands for repeated occurrences of the same thing: how many, and when the last was. */
  count?: number;
  until?: string;
}

/** The closing of each app a test started, so that its folders are removed only once nothing writes into them. */
const appsOf = new WeakMap<TestLike, (() => Promise<void>)[]>();

/**
 * A temporary folder removed when the test ends. A test's hooks run in the
 * order they were added, and a folder is often made before the app that
 * writes into it starts (and is closed by a later hook), so the removal
 * first closes every app the test started, then removes the folder.
 */
export function tempFolder(t: TestLike, prefix = 'oad-drive-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(async () => {
    for (const close of appsOf.get(t) ?? []) await close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return dir;
}

/** The path of an example's definition. */
export function exampleDefinition(name: string): string {
  return examplePath(name);
}

/** A fresh copy of an example's sample document, to change and pass as `sample`. */
export function exampleSample(name: string): Record<string, Record<string, unknown>> {
  return JSON.parse(readFileSync(join(resolve(examplePath(name), '..'), 'sample-data.json'), 'utf8')) as Record<string, Record<string, unknown>>;
}

/** A copy of a sample document in which the named operations (`alias.operation`) have no answer, so calls to them fail. */
export function withoutAnswers(sample: Record<string, Record<string, unknown>>, ...operations: string[]): Record<string, Record<string, unknown>> {
  const copy = structuredClone(sample);
  for (const op of operations) {
    const [alias = '', operation = ''] = op.split('.');
    if (copy[alias] !== undefined) delete copy[alias][operation];
  }
  return copy;
}

/** Milliseconds in an ISO 8601 duration made of weeks, days, hours, minutes and seconds. */
export function durationMs(iso: string): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (m === null || iso === 'P' || iso.endsWith('T')) throw new Error(`not a duration this harness reads: ${iso}`);
  const [, w = '0', d = '0', h = '0', min = '0', s = '0'] = m;
  return ((Number(w) * 7 + Number(d)) * 24 * 3600 + Number(h) * 3600 + Number(min) * 60 + Number(s)) * 1000;
}

const SETTLED = ['ready', 'declined', 'failed', 'ended', 'closed'];

/**
 * Answers every permission request put to a page until its app is open (or
 * did not open), and records what was asked. A member's page that waits for
 * the owner keeps waiting.
 */
async function answerUntilSettled(headless: HeadlessPage, approval: Approval, reviewed: ReviewRequest[], ms: number): Promise<void> {
  for (;;) {
    await headless.waitFor(() => SETTLED.includes(String(headless.status?.['state'])) || headless.open('approve').length > 0, ms, 'a permission request or the app to open');
    const m = headless.open('approve')[0];
    if (m === undefined) return;
    const review = reviewOf(headless, m);
    reviewed.push(...review.requests);
    const status = await review.answer(approval);
    if (status !== 204) throw new Error(`the page's answer to the permission request got ${status}`);
  }
}

/** Connects the view session of a page whose app is open and shows `shown` views at once. */
async function connectView(headless: HeadlessPage, shown: number): Promise<void> {
  await headless.ready(10_000);
  if (shown !== 1) {
    const r = await within(headless.session!.setShown(shown), 'the page to show its views');
    if (!r.ok) throw new Error(`the page could not show ${shown} views: ${r.error.message}`);
  }
}

/** Starts an app through `runApp`, answers the owner's sheet from their page, and waits until it is open. */
export async function start(t: TestLike, options: StartOptions): Promise<Driven> {
  const definition = options.definition ?? (options.example !== undefined ? examplePath(options.example) : undefined);
  if (definition === undefined) throw new Error('start needs an example or a definition');
  const data = options.data ?? join(tempFolder(t), 'data');
  let sample: string | false | undefined;
  if (options.sample === undefined || options.sample === false || typeof options.sample === 'string') sample = options.sample;
  else {
    sample = join(tempFolder(t, 'oad-sample-'), 'sample-data.json');
    writeFileSync(sample, JSON.stringify(options.sample));
  }
  const clock = options.clock === undefined ? undefined : typeof options.clock === 'string' ? new ManualClock(options.clock) : options.clock;
  const shown = options.shown ?? 2;
  const log: string[] = [];
  const running = await runApp({
    definition,
    data,
    ...(sample === undefined ? {} : { sample }),
    ...(options.people === undefined ? {} : { people: options.people }),
    ...(clock === undefined ? {} : { clock }),
    ...(options.agent === undefined ? {} : { agent: options.agent }),
    ...(options.online === undefined ? {} : { online: options.online }),
    keptInside: options.keptInside === true,
    ...(options.without === undefined ? {} : { without: options.without }),
    ...(options.developer === undefined ? {} : { developer: options.developer }),
    // A session ends as soon as its person's last page goes, so a test that closes a page sees it closed.
    timeouts: { approvalMs: options.page === false ? 200 : 10_000, interactionMs: 10_000, pageGraceMs: 0, ...options.timeouts },
    log: (line) => log.push(line),
    ...options.run,
  });
  const agents: Agent[] = [];
  const pages: Page[] = [];
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const a of agents) await a.close().catch(() => {});
    for (const p of pages) p.close();
    await running.close();
  };
  t.after(close);
  appsOf.set(t, [
    ...(appsOf.get(t) ?? []),
    async () => {
      await close();
      await running.closed;
    },
  ]);

  const owner = running.people[0]!;
  const reviewed: ReviewRequest[] = [];
  let ready: ReadyResult | undefined;
  let page: Page | undefined;
  try {
    if (options.page !== false) {
      const headless = await within(HeadlessPage.open(running.url, pageSays(options.languages)), 'the owner\'s page to connect');
      page = new Page(headless, owner.id, Object.keys(owner.urls)[0]!, options.prompts ?? (options.approve === 'later' ? 'all' : (options.approve ?? 'all')));
      pages.push(page);
    }
    if (options.approve !== 'later') {
      if (page !== undefined) await answerUntilSettled(page.headless, options.approve ?? 'all', reviewed, 10_000);
      ready = await within(running.ready, 'the app to open', 15_000);
      if (!ready.ok && options.allowFailure !== true) throw new Error(`the app did not open: ${ready.error.message}`);
      if (ready.ok && page !== undefined) await connectView(page.headless, shown);
    }
  } catch (e) {
    await close();
    throw e;
  }

  const driven: Driven = {
    running,
    get ready(): ReadyResult {
      if (ready === undefined) throw new Error('the sheet was left for the test to answer; wait with opened()');
      return ready;
    },
    async opened(ms = 15_000) {
      ready = await within(running.ready, 'the app to open', ms);
      if (ready.ok && page !== undefined && page.headless.session === undefined) await connectView(page.headless, shown);
      return ready;
    },
    get page(): Page {
      if (page === undefined) throw new Error('the app was started without a page');
      return page;
    },
    async pageOf(person, device, more = {}) {
      const p = running.people.find((x) => x.id === person);
      if (p === undefined) throw new Error(`${person} is not one of the people of this app`);
      const at = device ?? Object.keys(p.urls)[0]!;
      const headless = await within(HeadlessPage.open(addressOf(running, person, at), pageSays(more.languages)), `${person}'s page on ${at} to connect`);
      const opened = new Page(headless, person, at, more.prompts ?? more.approve ?? 'all');
      pages.push(opened);
      if ((more.wait ?? 'ready') === 'ready') {
        await answerUntilSettled(headless, more.approve ?? 'all', [], 10_000);
        await connectView(headless, more.shown ?? shown);
      }
      return opened;
    },
    clock,
    log,
    async waitForLog(line, ms = WAIT_MS) {
      const deadline = Date.now() + ms;
      for (;;) {
        const found = log.find((l) => line.test(l));
        if (found !== undefined) return found;
        if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for the log line ${String(line)}; the log ends:\n${log.slice(-5).join('\n')}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    data,
    definition,
    reviewed,
    async agent() {
      if (running.agent === undefined) throw new Error('the app was started without an agent, or it has no agent surface');
      const client = new Client({ name: 'drive-agent', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(running.agent.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent.token}` } } });
      await within(client.connect(transport), 'the agent to connect');
      const a = new Agent(client);
      agents.push(a);
      return a;
    },
    async audit(reader) {
      const by = reader ?? page ?? pages[0];
      if (by === undefined) throw new Error('no page is open to read App info through');
      return by.activity();
    },
    async waitForAudit(test, what, ms = WAIT_MS, reader) {
      const deadline = Date.now() + ms;
      for (;;) {
        const records = await driven.audit(reader);
        if (test(records)) return records;
        if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what} in the log`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    async auditAll() {
      await close();
      await running.closed;
      const id = (JSON.parse(readFileSync(definition, 'utf8')) as { id: string }).id;
      const store = await openAppData(data, id);
      try {
        return store.audit.query({}) as unknown as AuditRecord[];
      } finally {
        await store.close();
      }
    },
    async restart(more = {}) {
      await close();
      await running.closed;
      return start(t, { ...options, ...more, data, ...(more.clock === undefined && clock !== undefined ? { clock } : {}) });
    },
    advance(by) {
      if (clock === undefined) throw new Error('the app was started without a manual clock');
      clock.advance(typeof by === 'number' ? by : durationMs(by));
    },
    setOnline(online) {
      running.setOnline(online);
    },
    deliver(alias, event, payload) {
      return running.deliver(alias, event, payload);
    },
    answer(operation, answer) {
      const dot = operation.lastIndexOf('.');
      if (dot <= 0) throw new Error(`name the operation as alias.operation, not ${operation}`);
      running.answer(operation.slice(0, dot), operation.slice(dot + 1), answer);
    },
    close,
  };
  return driven;
}

// Reading the log

/**
 * Records of capability operations (outside effects), optionally for one
 * `alias.operation`, one entry per call: the log keeps repeated identical
 * calls as one record with a `count`, which is given here that many times.
 */
export function operations(records: AuditRecord[], ref?: string): AuditRecord[] {
  return records
    .filter((r) => r.kind === 'operation' && (ref === undefined || `${String(r.data?.['capability'])}.${String(r.data?.['operation'])}` === ref))
    .flatMap((r) => Array<AuditRecord>(Math.max(1, r.count ?? 1)).fill(r));
}

/** The chain of causes from a record back to what started it, each as `kind:name`. */
export function causes(records: AuditRecord[], from: AuditRecord): string[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const chain: string[] = [];
  const seen = new Set<string>();
  for (let r: AuditRecord | undefined = from; r !== undefined && !seen.has(r.id); r = r.cause === undefined ? undefined : byId.get(r.cause)) {
    seen.add(r.id);
    chain.push(`${r.kind}:${String(r.data?.['rule'] ?? r.data?.['action'] ?? r.data?.['operation'] ?? r.data?.['event'] ?? '')}`);
  }
  return chain;
}
