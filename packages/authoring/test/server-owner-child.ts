/**
 * Run by the tests of who runs a draft, in a process of its own: the
 * authoring tools over this process's standard input and output, with the
 * drafts in the folder named first, as a chat product starts them. It exits
 * by itself once its input ends.
 */
import { serveAuthoringStdio } from '../src/serve.ts';

const drafts = process.argv[2]!;
await serveAuthoringStdio({ drafts, recordCalls: false, host: { timeouts: { closeMs: 2000, approvalMs: 60_000 }, writeBeforeResult: true }, log: (line) => process.stderr.write(`${line}\n`) });
