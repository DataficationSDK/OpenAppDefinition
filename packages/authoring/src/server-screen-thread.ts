/**
 * The thread the screen's page is built in, so that the server's own thread
 * keeps answering while the validators are compiled and the script is
 * bundled. It builds the page once and posts it, or posts why it could not.
 */
import { parentPort } from 'node:worker_threads';
import { screenPage } from './screen-page.ts';

try {
  const page = await screenPage();
  parentPort?.postMessage({ ok: true, html: page.html, hash: page.hash });
} catch (e) {
  parentPort?.postMessage({ ok: false, message: e instanceof Error ? e.message : 'the page could not be built, and no reason was given' });
}
