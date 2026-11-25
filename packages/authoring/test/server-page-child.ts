/**
 * Run by server-page-two.test.ts in a process of its own: the authoring
 * tools over this process's standard input and output, with the drafts in
 * the folder named first and the record of calls kept, as a chat product
 * starts them. A small stand-in, with the one place for the page key the
 * built page has, serves as the screen's page. It exits by itself once its
 * input ends.
 */
import { serveAuthoringStdio } from '../src/serve.ts';
import { standInPage } from './server-page-fixtures.ts';

const page = standInPage();
const drafts = process.argv[2]!;
await serveAuthoringStdio({ drafts, screenBuilder: async () => page, host: { timeouts: { closeMs: 2000, approvalMs: 60_000 } }, log: (line) => process.stderr.write(`${line}\n`) });
