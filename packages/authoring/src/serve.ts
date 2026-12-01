/**
 * Serving the authoring tools over standard input and output, as an MCP
 * client such as a desktop chat app starts them. Standard output carries
 * only the protocol; the server's own lines go to `log`. The server stops
 * when its input ends, when the client closes it, or on `close()`, and then
 * every draft that runs is closed so the process is free to exit.
 */
import type { Readable, Writable } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { createAuthoringServer } from './server.ts';
import type { AuthoringServerOptions } from './server.ts';
import { LineBound } from './server-lines.ts';
import { DEFAULT_SIZES, limitWords, sizeWords } from './sizes.ts';

/**
 * The largest message the server reads at the default limit of a definition,
 * in bytes: a patch of twice the largest definition and a sample, written as
 * JSON in a request, with room for text a client escapes (see
 * `SizeBounds.messageBytes`; a server with another limit reads its own). A
 * longer line is refused with an error, and the server goes on.
 */
export const MAX_MESSAGE_BYTES = DEFAULT_SIZES.messageBytes;

export interface AuthoringStdioOptions extends AuthoringServerOptions {
  /** Default: the process's standard input. */
  stdin?: NodeJS.ReadableStream;
  /** Default: the process's standard output. Only the protocol is written there. */
  stdout?: NodeJS.WritableStream;
  /** The server's own lines, such as where its drafts are. Never written to the protocol stream. */
  log?: (line: string) => void;
}

export interface ServedAuthoring {
  close(): Promise<void>;
  closed: Promise<void>;
}

export async function serveAuthoringStdio(options: AuthoringStdioOptions): Promise<ServedAuthoring> {
  const log = options.log ?? (() => {});
  // The record of calls is kept unless the caller turns it off.
  const served = await createAuthoringServer({ ...options, recordCalls: options.recordCalls ?? true });
  const input = (options.stdin ?? process.stdin) as Readable;
  const output = (options.stdout ?? process.stdout) as Writable;
  // A message longer than the bound is refused here, as it streams, and the server goes on; the transport sees only lines within it.
  let transport: StdioServerTransport | undefined;
  const sizes = served.drafts.sizes;
  const lines = new LineBound(sizes.messageBytes, (long) => {
    const error = {
      jsonrpc: '2.0' as const,
      id: long.id,
      error: { code: -32600, message: `The message is ${sizeWords(long.bytes)}, more than the ${limitWords(sizes.messageBytes)} this server reads, so it was not read and nothing was done. A definition is at most ${limitWords(sizes.definitionBytes)} and a sample at most ${limitWords(sizes.sampleBytes)} as JSON; make the change in smaller steps with change_app.` },
    };
    void transport?.send(error as unknown as JSONRPCMessage).catch(() => {});
  });
  input.pipe(lines);
  // The transport's own buffer holds one line at most, which the bound above keeps within it.
  transport = new StdioServerTransport(lines, output, { maxBufferSize: 2 * sizes.messageBytes });
  try {
    await served.server.connect(transport);
  } catch (e) {
    await served.close();
    throw e;
  }
  const end = (): void => void served.close();
  input.once('end', end);
  input.once('close', end);
  void served.closed.then(() => {
    input.off('end', end);
    input.off('close', end);
    log('stopped; every app it ran is closed');
  });
  log(`serving the authoring tools over standard input and output, with the drafts in ${served.drafts.folder}`);
  return { close: served.close, closed: served.closed };
}
