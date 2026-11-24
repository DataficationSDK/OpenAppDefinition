/**
 * Run by server-stdio.test.ts in a process of its own: the authoring tools
 * served over this process's standard input and output, with the drafts in
 * the folder named first. The process must exit by itself once its input ends.
 */
import { serveAuthoringStdio } from '../src/serve.ts';

const drafts = process.argv[2]!;
await serveAuthoringStdio({ drafts, host: { timeouts: { closeMs: 2000 } }, log: (line) => process.stderr.write(`${line}\n`) });
