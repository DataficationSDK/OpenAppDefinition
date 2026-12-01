/**
 * Run by `fetch-bytes.test.ts` in a process of its own whose environment
 * names a proxy (taken at start-up, with NODE_USE_ENV_PROXY) and holds
 * cookie- and credential-like variables. It fetches once with `fetchBytes`,
 * led to the test's server on 127.0.0.1, then once with the platform's
 * `fetch` straight at that server, which shows that the proxy of the
 * environment is in force in this process. It prints what came back as one
 * line of JSON.
 */
import { fetchBytes } from '../src/fetch-bytes.ts';
import { leadTo, optionsFor, publicNames } from './fetch-bytes-fixtures.ts';

const port = Number(process.argv[2]);
const lead = leadTo(port);
const result = await fetchBytes('https://pictures.example.com/through.png', optionsFor(lead, publicNames()));
let control: string;
try {
  const answer = await fetch(`https://127.0.0.1:${port}/control`, { signal: AbortSignal.timeout(5000) });
  control = `answered ${answer.status}`;
} catch {
  control = 'failed';
}
process.stdout.write(`${JSON.stringify({ ok: result.ok, code: result.ok ? undefined : result.code, from: result.ok ? result.from : undefined, connections: lead.asked.length, control })}\n`);
