/**
 * The host a look runs on: the host of `memory-host.ts`, which holds
 * everything in memory and listens on nothing, with what a Node process
 * adds. Its code runner is the host's worker thread, ended when the look
 * ends, and a request is worded as the host words it for a terminal. The
 * clock shows one moment and moves only by a wait act.
 */
import { createNodeCodeRunner, describeRequest } from '@openappdefinition/host';
import type { LoadedSource } from '@openappdefinition/host';
import type { FetchLike } from '@openappdefinition/providers';
import type { ApprovalRequest, ExpressionCost } from '@openappdefinition/runtime';
import { memoryHost, plainWording, requestLines } from './memory-host.ts';
import type { MemoryHost } from './memory-host.ts';

export { Gate, LookClock, MAX_ASKED, MAX_DECISIONS, MAX_SENT, declaredRoles, isTick, unreachableInLook } from './memory-host.ts';
export type { AskedRequest, Decided, SentNotification } from './memory-host.ts';

/** The host of one look. */
export type LookHost = MemoryHost;

export interface LookHostOptions {
  now: string;
  decline: ReadonlySet<string>;
  /** What the HTTP provider is given in place of the network. It is never connected for a capability the sample does not cover. */
  fetch?: FetchLike;
  /** When optional requests are put to the approver: as the app opens (`load`), or when the person's work first needs one (`later`, as the reference host asks one person). */
  askOptional: 'load' | 'later';
  /** Told the cost of each evaluation of an expression of the app. */
  costs?: (cost: ExpressionCost) => void;
}

/** A request in the words of the permission sheet, as the host words it for a terminal, every line cleaned. */
export function wording(r: ApprovalRequest): string {
  let text: string;
  try {
    text = describeRequest(r, 1, 1).text;
  } catch {
    return plainWording(r);
  }
  return requestLines(text);
}

/** Builds the host of one look for a source that passed its checks. */
export function lookHost(source: LoadedSource, options: LookHostOptions): LookHost {
  return memoryHost(source, { ...options, codeRunner: createNodeCodeRunner(), wording });
}
