/**
 * Serving an agent server over standard input and output, for Node. The
 * read buffer is bounded so that an agent cannot make the process hold an
 * unbounded line in memory; a message beyond the bound closes the
 * connection.
 */
import process from 'node:process';
import type { Readable, Writable } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { AgentServer } from './server.ts';

export interface StdioOptions {
  stdin?: Readable;
  stdout?: Writable;
  /** Largest amount of unread input held at once, in bytes. Default 1048576. */
  maxMessageBytes?: number;
}

/** Connects the agent server to standard input and output (or the given streams) and resolves once it is listening. */
export async function serveStdio(agent: AgentServer, options: StdioOptions = {}): Promise<StdioServerTransport> {
  const max = options.maxMessageBytes ?? 1_048_576;
  if (!Number.isSafeInteger(max) || max < 1) throw new TypeError('maxMessageBytes must be a positive integer');
  const transport = new StdioServerTransport(options.stdin ?? process.stdin, options.stdout ?? process.stdout, { maxBufferSize: max });
  await agent.server.connect(transport);
  return transport;
}
