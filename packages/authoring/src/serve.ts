/**
 * Serving the authoring tools over standard input and output, as an MCP
 * client such as a desktop chat app starts them. Standard output carries
 * only the protocol; the server's own lines go to `log`. The server stops
 * when its input ends, when the client closes it, or on `close()`, and then
 * every draft that runs is closed so the process is free to exit.
 */
import type { Readable, Writable } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createAuthoringServer } from './server.ts';
import type { AuthoringServerOptions } from './server.ts';

/** The largest message the server reads, in bytes: a definition and a sample of 1 MiB each, written as JSON in a request. */
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;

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
  const served = await createAuthoringServer(options);
  const input = (options.stdin ?? process.stdin) as Readable;
  const output = (options.stdout ?? process.stdout) as Writable;
  const transport = new StdioServerTransport(input, output, { maxBufferSize: MAX_MESSAGE_BYTES });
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
