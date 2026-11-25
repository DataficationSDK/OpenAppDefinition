/**
 * Run by the tests of who runs a draft, in a process of its own: the
 * authoring tools over this process's standard input and output, with the
 * drafts in the folder named first, as a chat product starts them. It exits
 * by itself once its input ends. A number of milliseconds named second holds
 * every start in place that long at the moment the version before has
 * stopped serving and the next does not serve yet: a start made slow.
 */
import { inPlaceHooks } from '../../host/src/run.ts';
import { serveAuthoringStdio } from '../src/serve.ts';

const drafts = process.argv[2]!;
const gapMs = Number(process.argv[3] ?? 0);
if (gapMs > 0) inPlaceHooks.gap = () => new Promise<void>((resolve) => setTimeout(resolve, gapMs));
await serveAuthoringStdio({ drafts, recordCalls: false, host: { timeouts: { closeMs: 2000, approvalMs: 60_000 }, writeBeforeResult: true }, log: (line) => process.stderr.write(`${line}\n`) });
