/**
 * Run by server-screen.test.ts in a process of its own: the authoring tools
 * served over this process's standard input and output, with the drafts in
 * the folder named first, and a screen page that cannot be built. No `log`
 * is given, so the server's own lines go where they go by default.
 */
import { serveAuthoringStdio } from '../src/serve.ts';

const drafts = process.argv[2]!;
await serveAuthoringStdio({
  drafts,
  host: { timeouts: { closeMs: 2000 } },
  screenBuilder: async () => {
    throw new Error('The screen\'s page could not be built: the bundler broke.');
  },
});
