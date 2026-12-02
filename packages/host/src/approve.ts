/**
 * `approveInTerminal`: reviewing an app's permissions without a browser.
 * Everything the app asks for is printed as one short summary, in plain
 * language, with what the host knows kept apart from what the app says
 * about itself, and is answered by one act, as the browser's permission
 * sheet is. Only what deserves a closer look is singled out: that a request
 * is a sensitive permission, sends data to a named place, can cost money, runs
 * while the app is closed, runs code, or changed since it was last allowed
 * (and what changed). When anything is singled out, the word `allow` must
 * be typed; otherwise `yes`, `y` or `allow`. Anything else allows nothing
 * and remembers nothing, so the next review asks again. Text from the
 * definition, a catalog or a provider is cleaned of control characters,
 * escape sequences and characters that change direction before it is
 * printed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { phraseExpression } from '@openappdefinition/inspect';
import { CORE_CATALOG_DIRECTORY } from '@openappdefinition/core/node';
import type { ApprovalContext, ApprovalRequest, Approver, Decision } from '@openappdefinition/runtime';
import { changeWords, durationWords, pricingWords, rateWords, requestKey, requestTags, requestWords, segmentsText } from '@openappdefinition/web';
import { assembleHost, carriedParts, checkInstance, checkPeople, closeMsOf, loadInstance, servedSurfaces, settleWork } from './assemble.ts';
import { openAppData } from './data.ts';
import { HostError, messageOf } from './errors.ts';
import { loadSource } from './source.ts';
import type { AppSource } from './source.ts';
import { terminalText } from './text.ts';

export interface ApproveOptions extends AppSource {
  /** Approve every request as asked, without asking. For testing only. */
  approveAll?: boolean;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  /** `closeMs`: how long finishing waits for work that is running, on the host's clock. Default 5000 ms. */
  timeouts?: { closeMs?: number };
}

export interface ApproveResult {
  /** Whether the app can now be loaded: every request it needs is granted. */
  ok: boolean;
  /** Requests that hold a grant now, given in this review or earlier. */
  granted: string[];
  /** Requests that were declined. */
  declined: string[];
  /** Requests that were not asked because what they need is not available here. */
  missing: string[];
}

interface Lines {
  next(): Promise<string | undefined>;
  close(): void;
}

function lines(input: Readable): Lines {
  const rl = createInterface({ input, terminal: false, crlfDelay: Number.POSITIVE_INFINITY });
  const queue: string[] = [];
  const waiting: ((line: string | undefined) => void)[] = [];
  let ended = false;
  rl.on('line', (line) => {
    const w = waiting.shift();
    if (w !== undefined) w(line);
    else queue.push(line);
  });
  rl.on('close', () => {
    ended = true;
    for (const w of waiting.splice(0)) w(undefined);
  });
  return {
    next() {
      if (queue.length > 0) return Promise.resolve(queue.shift());
      if (ended) return Promise.resolve(undefined);
      return new Promise((resolve) => waiting.push(resolve));
    },
    close() {
      rl.close();
    },
  };
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A copy of a request with every text in it cleaned for a terminal. */
function cleaned(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return terminalText(value, 4000);
  if (value === null || typeof value !== 'object' || depth > 16) return value;
  if (Array.isArray(value)) return value.slice(0, 256).map((v) => cleaned(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = cleaned(v, depth + 1);
  return out;
}

/** The marks that ask for a closer look, cleaned, without the one that only says a condition narrows it. */
function closerLook(r: ApprovalRequest): string[] {
  return requestTags(r).map((t) => terminalText(t, 300));
}

/** The bundled core catalog's words for each of its scopes, by contract id and scope name; empty when it cannot be read. */
let coreWords: Map<string, string> | undefined;

function coreScopeWords(): Map<string, string> {
  if (coreWords !== undefined) return coreWords;
  const out = new Map<string, string>();
  try {
    for (const file of readdirSync(CORE_CATALOG_DIRECTORY)) {
      if (!file.endsWith('.oadcatalog.json')) continue;
      const doc = JSON.parse(readFileSync(join(CORE_CATALOG_DIRECTORY, file), 'utf8')) as { id?: unknown; contracts?: Record<string, { interface?: { scopes?: Record<string, { description?: unknown }> } }> };
      if (typeof doc.id !== 'string' || doc.contracts === null || typeof doc.contracts !== 'object') continue;
      for (const [name, contract] of Object.entries(doc.contracts)) {
        for (const [scope, d] of Object.entries(contract?.interface?.scopes ?? {})) if (typeof d?.description === 'string') out.set(`${doc.id}:${name}\n${scope}`, d.description);
      }
    }
  } catch {
    // Without the core catalog's words, every scope's words are quoted as another catalog's.
  }
  coreWords = out;
  return out;
}

/** Whether a scope's words are the bundled core catalog's own, word for word: any other catalog, or one put in its place, is quoted. */
function coreScope(contract: unknown, scope: { name?: unknown; description?: unknown }): boolean {
  return typeof contract === 'string' && typeof scope.name === 'string' && typeof scope.description === 'string' && coreScopeWords().get(`${contract}\n${scope.name}`) === scope.description;
}

/**
 * The plain-language account of one request, every piece of app, catalog or
 * provider text cleaned. Every text that comes from the definition (its
 * reason, what it calls the request, the operations it names, the included
 * app that asks, the text of a limit) or from a catalog other than the
 * bundled core catalog (a scope's words) is written as a JSON string, so
 * that none of it can end its quotation and go on in the host's words.
 * `closer` holds what deserves a closer look. `carried` says that the part
 * that asks came with the file (`Linked.carried`): its name and id are what
 * the file says, which this host does not vouch for, and the words say so.
 */
export function describeRequest(request: ApprovalRequest, index: number, count: number, carried = false): { text: string; closer: string[] } {
  const t = (v: unknown, max = 400): string => terminalText(v, max);
  const q = (v: unknown, max = 400): string => JSON.stringify(terminalText(v, max));
  // Every text of the request is cleaned for a terminal before anything is worded from it, so no escape sequence leaves a trace.
  const r = cleaned(request) as ApprovalRequest;
  const target = r.target as { code?: unknown; contract?: unknown; scopes?: { name?: unknown; description?: unknown }[] };
  const scopes = Array.isArray(target.scopes) ? target.scopes : [];
  const core = scopes.filter((s) => coreScope(target.contract, s));
  const others = scopes.filter((s) => !core.includes(s));
  // The host words the core catalog's scopes; with none of them, the request is titled by its name in the definition, quoted.
  const words = requestWords('code' in r.target ? r : ({ ...r, target: { ...r.target, scopes: core } } as ApprovalRequest));
  const title = typeof target.code === 'string' || core.length > 0 ? t(words.title, 120) : q(words.title, 120);
  const about = words.about === undefined ? '' : ` (${q(words.about, 80)}, as the app calls it)`;
  const out: string[] = [];
  out.push(`${count > 1 ? `${index}. ` : ''}${title}${about}`);
  // The terminal has no "one press further": every scope is printed, and the operations the request names, since the approver is shown the list.
  for (const line of words.lines) out.push(`   ${t(line, 300)}`);
  for (const s of others) {
    const d = typeof s.description === 'string' && s.description.trim() !== '' ? s.description : s.name;
    out.push(`   In the words of its catalog: ${q(d, 300)}`);
  }
  const listedOps = 'capability' in r.target && Array.isArray(r.target.operations) ? r.target.operations : (r as { operations?: unknown }).operations;
  const operations = Array.isArray(listedOps) ? listedOps.filter((o): o is string => typeof o === 'string') : [];
  if (operations.length > 0) out.push(`   Only these operations: ${operations.map((o) => q(o, 80)).join(', ')}.`);
  const closer = closerLook(r);
  if (closer.length > 0) out.push(`   Look closer: ${closer.join('; ')}.`);
  const changed = changeWords(r);
  if (changed.length > 1) out.push(`   What changed: ${changed.map((c) => t(c, 120)).join('; ')}.`);
  out.push(`   The app's reason, in its own words: ${q(r.reason, 600)}`);
  const limits: string[] = [];
  if (r.where !== undefined) limits.push(`only when ${q(segmentsText(phraseExpression(r.where, { input: 'grant', condition: true })), 400)}`);
  if (r.rate !== undefined) limits.push(rateWords(r.rate));
  const duration = r.duration === undefined ? undefined : durationWords(r.duration);
  if (duration !== undefined) limits.push(`for ${duration}`);
  if (limits.length > 0) out.push(`   Limits: ${capitalized(limits.join(', '))}.`);
  if (r.provider !== undefined) {
    const name = typeof r.provider.name === 'string' ? t(r.provider.name, 80).replace(/\s+/g, ' ').trim() : '';
    const pricing = r.provider.pricing === undefined ? undefined : pricingWords(r.provider.pricing);
    out.push(`   Through: ${name === '' ? `[${t(r.provider.id, 160)}]` : `${name} [${t(r.provider.id, 160)}]`}${pricing === undefined ? '' : `. ${t(pricing.text, 300)}`}`);
  }
  if (r.part.length > 0) out.push(`   Asked by the included app ${q(r.part.join(' > '), 200)}${carried ? ', which comes with this file' : ''}, on its own behalf.`);
  out.push(`   ${r.required ? 'The app cannot open without it.' : 'The app works without it; what needs it is unavailable.'}`);
  return { text: out.join('\n'), closer };
}

/** An approver that asks in the terminal: one summary of everything asked at one moment, answered by one act. */
function terminalApprover(read: Lines, write: (text: string) => void, approveAll: boolean, record: { asked: string[]; declined: string[] }, carried: ReadonlySet<string> = new Set()): Approver {
  let ended = false;
  return {
    async decide(requests: ApprovalRequest[], ctx: ApprovalContext) {
      const list = Array.isArray(requests) ? requests : [];
      const out: Record<string, Decision> = {};
      if (list.length === 0) return out;
      const name = ctx.meta === undefined ? '' : terminalText(ctx.meta.name, 120);
      write(`\nThis computer asks: allow ${JSON.stringify(name)} to do the following?\n`);
      if (ctx.meta !== undefined && ctx.meta.description !== '') write(`The app describes itself: ${JSON.stringify(terminalText(ctx.meta.description, 600))}\n(What the app says about itself is written by its author and is not checked by this host.)\n`);
      let closer = false;
      for (const [i, r] of list.entries()) {
        record.asked.push(requestKey(r));
        const d = describeRequest(r, i + 1, list.length, r.part.length > 0 && carried.has(r.part.join('.')));
        if (d.closer.length > 0) closer = true;
        write(`\n${d.text}\n`);
      }
      let yes = false;
      if (approveAll) {
        yes = true;
        write('\nEverything is being allowed as asked, without review. This is for testing only.\n');
      } else if (!ended) {
        write(closer ? '\nSome of this deserves a closer look. To allow all of it, type allow. Anything else allows nothing: ' : '\nAllow all of it? Type yes or no: ');
        const answer = await read.next();
        if (answer === undefined) {
          ended = true;
          write('\nNo more input, so nothing was allowed.\n');
        } else {
          const a = answer.trim().toLowerCase();
          yes = closer ? a === 'allow' : a === 'yes' || a === 'y' || a === 'allow';
          write(yes ? 'Allowed.\n' : 'Nothing was allowed. You will be asked again next time.\n');
        }
      }
      // Anything but a clear yes leaves every request unanswered: nothing is allowed and nothing is remembered.
      for (const r of list) {
        if (yes) out[requestKey(r)] = {};
        else record.declined.push(requestKey(r));
      }
      return out;
    },
  };
}

/** Reviews an app's permissions in a terminal and keeps the result in its data directory. */
export async function approveInTerminal(options: ApproveOptions): Promise<ApproveResult> {
  if (options === null || typeof options !== 'object') throw new HostError('host.options', 'approveInTerminal needs options.');
  const output = (options.output ?? process.stdout) as NodeJS.WritableStream;
  const write = (text: string): void => {
    output.write(text);
  };
  const closeMs = closeMsOf(options.timeouts);
  const source = await loadSource(options);
  checkPeople(source);
  const data = await openAppData(source.dataDir, source.linked.definition.id);
  try {
    checkInstance(source, data);
  } catch (e) {
    await data.close();
    throw e;
  }
  const read = options.approveAll === true ? { next: async () => undefined, close: () => {} } : lines((options.input ?? process.stdin) as Readable);
  const record = { asked: [] as string[], declined: [] as string[] };
  // Optional requests are reviewed here too, so that an agent served alone later finds them decided.
  let assembled: ReturnType<typeof assembleHost>;
  try {
    assembled = assembleHost(source, data, { approver: terminalApprover(read, write, options.approveAll === true, record, carriedParts(source.linked)), surfaces: servedSurfaces(source, { visual: true, agent: true }), askOptional: 'load' });
  } catch (e) {
    // A file of the data directory that cannot be read back: nothing was changed, and the instance is free again.
    read.close();
    await data.close();
    throw e;
  }
  try {
    const result = await loadInstance(assembled, source, data);
    const grants = result.report.items.filter((i) => i.kind === 'grant' && i.name !== 'access');
    // A load that fails withdraws the grants it issued, so only those that are still valid count.
    const granted = grants.filter((i) => i.status !== 'missing').map((i) => i.name);
    // Requests that cannot be asked here (their capability is not available, their code cannot run) are missing; every other one not granted was declined or left unanswered.
    const missing = grants.filter((i) => i.status === 'missing' && !record.asked.includes(i.name) && i.note !== 'declined' && i.note !== 'not asked yet').map((i) => i.name);
    const declined = grants.filter((i) => i.status === 'missing' && !missing.includes(i.name)).map((i) => i.name);
    if (record.asked.length === 0) write('Nothing new to review: every permission this app asks for was decided earlier, needs no answer, or is not available here.\n');
    if (result.ok) await result.app.dispose().catch(() => {});
    else write(`\nThe app cannot open with these decisions: ${terminalText(result.error.message, 600)}\n`);
    return { ok: result.ok, granted, declined, missing };
  } catch (e) {
    throw e instanceof HostError ? e : new HostError('host.load', `The permissions could not be reviewed: ${messageOf(e)}`, { cause: e });
  } finally {
    read.close();
    // Work still running finishes before the clock stops and the code worker ends.
    await settleWork(assembled, data, closeMs, (line) => write(`${line}\n`));
    assembled.dispose();
    await data.close();
  }
}
