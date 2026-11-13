/**
 * `approveInTerminal`: reviewing an app's permissions without a browser.
 * Each grant request is printed in plain language, with what the host knows
 * kept apart from what the app says about itself, and the person decides on
 * each one. A request of high sensitivity, one served by a provider that
 * may charge, or one that replaces a permission given before because what
 * the app asks for has changed, needs the word `allow` typed for it; any
 * other request needs
 * `yes`, `y` or `allow`. Anything else is a no, and the end of input declines every
 * request not yet decided. Text from the definition or a catalog is cleaned
 * of control characters and escape sequences before it is printed.
 */
import process from 'node:process';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { phraseExpression } from '@openappdefinition/inspect';
import type { ApprovalContext, ApprovalRequest, Approver, Decision } from '@openappdefinition/runtime';
import { durationWords, pricingWords, rateWords, requestKey, segmentsText, sensitivityOf } from '@openappdefinition/web';
import { assembleHost, loadInstance, servedSurfaces, shutDown } from './assemble.ts';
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

function contractWords(contract: string): { catalog: string; name: string } {
  const i = contract.lastIndexOf(':');
  return i < 0 ? { catalog: '', name: contract } : { catalog: contract.slice(0, i), name: contract.slice(i + 1) };
}

/** The plain-language account of one request, every piece of app or catalog text cleaned. */
export function describeRequest(r: ApprovalRequest, index: number, count: number): { text: string; deliberate: boolean } {
  const t = (v: unknown, max = 400): string => terminalText(v, max);
  const out: string[] = [];
  let deliberate = false;
  const pricing = r.provider?.pricing === undefined ? undefined : pricingWords(r.provider.pricing);
  if (pricing !== undefined && pricing.model !== 'free') deliberate = true;
  if ('code' in r.target) {
    out.push(`Permission ${index} of ${count}: run its own code`);
    out.push(`  What it does: the app wants to run its own code module [${t(r.target.code, 120)}] in a sandbox. The code has no network or file access, sees only what the app passes to it, and is stopped when it runs past its time limit.`);
  } else {
    const target = r.target;
    const c = contractWords(t(target.contract, 200));
    out.push(`Permission ${index} of ${count}: [${c.name}]`);
    out.push('  Gives access to:');
    for (const s of target.scopes) {
      const level = sensitivityOf(s.sensitivity);
      if (level === 'high') deliberate = true;
      out.push(`    - ${t(s.description)} [${t(s.name, 80)}] (${level} sensitivity)`);
    }
    out.push(`  Capability: [${c.name}] from the catalog [${c.catalog}]. The app refers to it as [${t(target.capability, 80)}].`);
  }
  out.push(`  The app's reason, in its own words: "${t(r.reason, 1200)}"`);
  const limits: string[] = [];
  if (r.where !== undefined) limits.push(`Only when ${t(segmentsText(phraseExpression(r.where, { input: 'grant', condition: true })), 600)}.`);
  if (r.rate !== undefined) limits.push(`${capitalized(rateWords(r.rate))}.`);
  const duration = r.duration === undefined ? undefined : durationWords(r.duration);
  limits.push(duration === undefined ? 'Asked for with no end date.' : `Asked for ${duration}, then it ends.`);
  out.push(`  Limits: ${limits.join(' ')}`);
  out.push(`  Without it: ${r.required ? 'the app cannot open.' : 'the app still works; the parts that need it are unavailable.'}`);
  if (r.provider !== undefined) out.push(`  Served by: [${t(r.provider.id, 160)}]${pricing === undefined ? '' : `. ${pricing.text}`}`);
  if (r.part.length > 0) out.push(`  Asked by: the included app [${t(r.part.join(' > '), 200)}], on its own behalf.`);
  if (r.changed === true) {
    // The person approved an earlier form of this request; what is asked now has to be their own fresh choice.
    deliberate = true;
    out.push('  This replaces a permission you gave before: what the app asks for has changed.');
  } else if (deliberate) {
    out.push(`  This permission ${pricing !== undefined && pricing.model !== 'free' ? 'may cost money' : 'is of high sensitivity'}, so it needs its own typed answer.`);
  }
  return { text: out.join('\n'), deliberate };
}

/** An approver that asks in the terminal, one request at a time. */
function terminalApprover(read: Lines, write: (text: string) => void, approveAll: boolean, record: { asked: string[]; declined: string[] }): Approver {
  return {
    async decide(requests: ApprovalRequest[], ctx: ApprovalContext) {
      const list = Array.isArray(requests) ? requests : [];
      const out: Record<string, Decision> = {};
      if (list.length === 0) return out;
      write('\nReview what this app may do\n');
      if (ctx.meta !== undefined) {
        write(`The app calls itself: "${terminalText(ctx.meta.name, 120)}"\n`);
        if (ctx.meta.description !== '') write(`The app describes itself: "${terminalText(ctx.meta.description, 600)}"\n`);
        write('(What the app says about itself is written by its author and is not checked by this host.)\n');
      }
      if (approveAll) write('Every permission is being approved as asked, without review. This is for testing only.\n');
      let ended = false;
      for (const [i, r] of list.entries()) {
        const key = requestKey(r);
        record.asked.push(key);
        const { text, deliberate } = describeRequest(r, i + 1, list.length);
        write(`\n${text}\n`);
        let yes = false;
        if (approveAll) {
          yes = true;
          write('Approved as asked.\n');
        } else if (!ended) {
          write(deliberate ? 'To allow it, type allow. Anything else declines it: ' : 'Allow it? Type yes or no: ');
          const answer = await read.next();
          if (answer === undefined) {
            ended = true;
            write('\nNo more input, so this and every remaining permission are declined.\n');
          } else {
            const a = answer.trim().toLowerCase();
            // The word asked for deliberate requests is a clear yes everywhere.
            yes = deliberate ? a === 'allow' : a === 'yes' || a === 'y' || a === 'allow';
            write(yes ? 'Allowed.\n' : 'Declined.\n');
          }
        }
        if (!yes) record.declined.push(key);
        out[key] = yes ? {} : false;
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
  const source = await loadSource(options);
  const data = await openAppData(source.dataDir, source.linked.definition.id);
  const read = options.approveAll === true ? { next: async () => undefined, close: () => {} } : lines((options.input ?? process.stdin) as Readable);
  const record = { asked: [] as string[], declined: [] as string[] };
  const assembled = assembleHost(source, data, { approver: terminalApprover(read, write, options.approveAll === true, record), surfaces: servedSurfaces(source, { visual: true, agent: true }) });
  try {
    const result = await loadInstance(assembled, source, data);
    const grants = result.report.items.filter((i) => i.kind === 'grant' && i.name !== 'access');
    // A load that fails withdraws the grants it issued, so only those that are still valid count.
    const granted = grants.filter((i) => i.status !== 'missing' && (result.ok || i.note === 'already granted to this app instance')).map((i) => i.name);
    const missing = grants.filter((i) => i.status === 'missing' && typeof i.note === 'string' && i.note.startsWith('not asked')).map((i) => i.name);
    const declined = grants.filter((i) => i.status === 'missing' && !missing.includes(i.name)).map((i) => i.name);
    if (record.asked.length === 0) write('Nothing new to review: every permission this app asks for was decided earlier or is not available here.\n');
    if (result.ok) await shutDown(result.app, []);
    else write(`\nThe app cannot open with these decisions: ${terminalText(result.error.message, 600)}\n`);
    return { ok: result.ok, granted, declined, missing };
  } catch (e) {
    throw e instanceof HostError ? e : new HostError('host.load', `The permissions could not be reviewed: ${messageOf(e)}`, { cause: e });
  } finally {
    read.close();
    assembled.dispose();
    await data.close();
  }
}
