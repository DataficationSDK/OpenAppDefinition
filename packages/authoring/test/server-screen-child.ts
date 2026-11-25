/**
 * Run by server-screen.test.ts in a process of its own: the authoring tools
 * served over this process's standard input and output, with the drafts in
 * the folder named first, and a screen page that cannot be built. No `log`
 * is given, so the server's own lines go where they go by default. With
 * `never` named second, the page's build never ends, and a request waits
 * for it for ten minutes.
 */
import { serveAuthoringStdio } from '../src/serve.ts';

const drafts = process.argv[2]!;
const never = process.argv[3] === 'never';
await serveAuthoringStdio({
  drafts,
  host: { timeouts: { closeMs: 2000 } },
  screenBuilder: never
    ? () => new Promise(() => {})
    : async () => {
        throw new Error('The screen\'s page could not be built: the bundler broke.');
      },
  ...(never ? { screenWaitMs: 600_000 } : {}),
});
