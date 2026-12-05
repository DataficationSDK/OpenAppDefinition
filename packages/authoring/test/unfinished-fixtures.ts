/** Shared setup for the tests of definitions kept unfinished: a definition that fails two checks, and a second server on a drafts folder. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAuthoringServer } from '../src/server.ts';
import type { AuthoringServer } from '../src/server.ts';
import { UNFINISHED_FOLDER } from '../src/drafts-unfinished.ts';
import { counter } from './drafts-fixtures.ts';

/** A counter whose action has an expression with an unbalanced bracket and a `confirm` the schema does not take. */
export function twoWrong(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return counter({ actions: { add: { description: 'Count one more.', confirm: 'yes please', steps: [{ set: 'state.count', to: '=state.count + (1' }] } }, ...extra });
}

/** The patch that mends the `confirm` of `twoWrong`. */
export const MEND_CONFIRM = [{ op: 'remove', path: '/actions/add/confirm' }];
/** The patch that mends the expression of `twoWrong`. */
export const MEND_BRACKET = [{ op: 'replace', path: '/actions/add/steps/0/to', value: '=state.count + 1' }];

/** The file a definition kept unfinished under `name` is in. */
export function keptFile(folder: string, name: string): string {
  return join(folder, UNFINISHED_FOLDER, `${name}.json`);
}

/** What is kept unfinished under `name`, read from disk. */
export function keptRecord(folder: string, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(keptFile(folder, name), 'utf8')) as Record<string, unknown>;
}

/** A second copy of the tools on the same drafts folder, with a client of its own, closed when the test ends. */
export async function secondCopy(t: { after(fn: () => void | Promise<void>): void }, folder: string, clientName = 'second-client'): Promise<{ served: AuthoringServer; call(tool: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }> }> {
  const served = await createAuthoringServer({ drafts: folder, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } } });
  const client = new Client({ name: clientName, version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientSide), served.server.connect(serverSide)]);
  t.after(async () => {
    await client.close().catch(() => {});
    await served.close();
  });
  return {
    served,
    call: async (tool, args = {}) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true };
    },
  };
}
