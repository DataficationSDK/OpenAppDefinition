/**
 * A stand-in for the tools the page calls, answered from a real running app
 * (`runApp`) over its loopback HTTP, as the browser page reaches it: the
 * owner's event stream (`connection`, `view`, `host`) and one POST per
 * session message, per answer, and a GET per file. Nothing here answers for
 * the person: a request the host puts to the person waits until the page
 * sends `app_answer`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { runApp } from '@openappdefinition/host';
import { TEST_KEY } from './screen-frame-fakes.ts';

type Plain = Record<string, unknown>;

interface Link {
  connection: string;
  base: string;
  latest: { revision: number; tree: Plain } | undefined;
  /** Requests of the host to this person still waiting, by id. */
  waiting: Map<string, Plain>;
  status: Plain | undefined;
  ended: boolean;
  onView: Set<(msg: Plain) => void>;
  post(path: string, body: string): Promise<number>;
  close(): void;
}

/** Connects to the owner's page of a running app, as a page of the browser does. */
export async function connect(address: string): Promise<Link> {
  const base = address.endsWith('/') ? address : `${address}/`;
  const ac = new AbortController();
  const res = await fetch(`${base}events`, { signal: ac.signal, headers: { accept: 'text/event-stream' } });
  if (!res.ok || res.body === null) throw new Error(`the app's events answered ${res.status}`);
  let connected!: (id: string) => void;
  const first = new Promise<string>((r) => (connected = r));
  const link: Link = {
    connection: '',
    base,
    latest: undefined,
    waiting: new Map(),
    status: undefined,
    ended: false,
    onView: new Set(),
    async post(path, body) {
      const r = await fetch(`${base}${path}`, { method: 'POST', body, headers: { 'content-type': 'application/json' } });
      await r.arrayBuffer();
      return r.status;
    },
    close: () => ac.abort(),
  };
  const handle = (event: string, data: string): void => {
    let msg: Plain;
    try {
      msg = JSON.parse(data) as Plain;
    } catch {
      return;
    }
    if (event === 'connection') connected(String(msg['id']));
    else if (event === 'view') {
      if (msg['type'] === 'tree') {
        const tree = msg['tree'] as Plain;
        const revision = Number(tree['revision']);
        if (link.latest === undefined || revision > link.latest.revision) link.latest = { revision, tree };
      }
      for (const fn of link.onView) fn(msg);
    } else if (event === 'host') {
      if (msg['type'] === 'request' && typeof msg['id'] === 'string') link.waiting.set(msg['id'], msg);
      else if (msg['type'] === 'withdrawn' && typeof msg['id'] === 'string') link.waiting.delete(msg['id']);
      else if (msg['type'] === 'status') link.status = msg;
    }
  };
  void (async () => {
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let event = 'message';
          const data: string[] = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7);
            else if (line.startsWith('data: ')) data.push(line.slice(6));
          }
          if (data.length > 0) handle(event, data.join('\n'));
        }
      }
    } catch {
      // Closed.
    }
    link.ended = true;
  })();
  link.connection = await first;
  return link;
}

/** Sends one session message over a link and waits for its result. */
export function sendOver(link: Link, msg: Plain, limitMs = 10_000): Promise<Plain> {
  return new Promise((resolve) => {
    const id = msg['id'];
    const timer = setTimeout(() => {
      link.onView.delete(on);
      resolve({ ok: false, error: { code: 'action.failed', message: 'No answer in time.' } });
    }, limitMs);
    const on = (m: Plain): void => {
      if (m['type'] === 'result' && m['id'] === id) {
        clearTimeout(timer);
        link.onView.delete(on);
        resolve(m['result'] as Plain);
      }
    };
    link.onView.add(on);
    void link.post(`view/${encodeURIComponent(link.connection)}`, JSON.stringify({ v: 2, ...msg })).catch(() => {});
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface LiveTools {
  /** The owner's address of the running app. */
  readonly address: string;
  /** The handle the page is given. */
  readonly handle: string;
  /** The page key the tools take. */
  readonly key: string;
  /** Answers one `tools/call` as the tools would; undefined while `silent`. */
  call(params: Plain): Promise<Plain | undefined>;
  /** From now on no call is answered, as when the tools stopped. */
  silent: boolean;
  /** Where answers are given, as each answer of `app_view` says: `here` unless a test sets another. */
  answers: string;
  /** Every call the tools were sent, by tool name, in order. */
  readonly calls: string[];
  /** A second page of the same person, for a change made somewhere else. */
  second(): Promise<Link>;
  /** Whether a file under the app's data folder holds this text. */
  onDisk(text: string): boolean;
  close(): Promise<void>;
}

function refusal(code: string, message: string): Plain {
  return { isError: true, content: [{ type: 'text', text: message }], structuredContent: { oadApp: 1, refused: code, message } };
}

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) filesUnder(p, out);
    else out.push(p);
  }
  return out;
}

/** Starts the app of `definition` with its data in `data`, and the tools that answer the page from it. */
export async function startLiveTools(definition: string, data: string, handle = 'chat-handle-1', key = TEST_KEY): Promise<LiveTools> {
  const running = await runApp({ definition, data, sample: false, log: () => {} });
  const links: Link[] = [];
  let link: Link | undefined;
  const calls: string[] = [];
  const linkNow = async (): Promise<Link> => {
    if (link !== undefined && !link.ended) return link;
    for (let i = 0; i < 50; i++) {
      try {
        link = await connect(running.url);
        links.push(link);
        return link;
      } catch {
        await sleep(100);
      }
    }
    throw new Error('the app could not be reached');
  };
  const view = async (args: Plain): Promise<Plain> => {
    const l = await linkNow();
    const since = typeof args['since'] === 'number' ? args['since'] : -1;
    const out: Plain = { oadApp: 1, state: 'running', epoch: l.connection, version: running.version, current: true, newest: true, answers: tools.answers };
    const message = args['message'];
    if (typeof message === 'string') {
      let msg: Plain;
      try {
        msg = JSON.parse(message) as Plain;
      } catch {
        return refusal('bad-message', 'That message could not be read.');
      }
      if (msg['type'] === 'hello') {
        // The first tree comes right after the connection, once the app is open.
        for (let i = 0; i < 50 && l.latest === undefined && l.waiting.size === 0; i++) await sleep(20);
      } else {
        out['id'] = msg['id'];
        const { v: _v, ...rest } = msg;
        out['result'] = await sendOver(l, rest);
      }
    }
    if (l.latest !== undefined && l.latest.revision > since) {
      out['tree'] = l.latest.tree;
      out['revision'] = l.latest.revision;
    }
    const host: Plain[] = [];
    if (l.status !== undefined) host.push(l.status);
    for (const r of l.waiting.values()) host.push(r);
    if (host.length > 0) out['host'] = host;
    return { content: [{ type: 'text', text: 'The app runs.' }], structuredContent: out };
  };
  const tools: LiveTools = {
    address: running.url,
    handle,
    key,
    silent: false,
    answers: 'here',
    calls,
    async call(params) {
      const name = String(params['name'] ?? '');
      calls.push(name);
      if (tools.silent) return undefined;
      const args = (params['arguments'] ?? {}) as Plain;
      // A wrong key is refused exactly as a wrong handle is, and before anything else.
      if (args['handle'] !== handle || typeof args['key'] !== 'string' || args['key'] !== key) return refusal('bad-handle', 'This page is not for an app these tools know.');
      switch (name) {
        case 'app_view':
          return view(args);
        case 'app_answer': {
          if (tools.answers !== 'here') return refusal('not-here', 'Answer this in the app in your browser: press "Open in browser".');
          const l = await linkNow();
          const id = String(args['id']);
          if (!l.waiting.has(id)) return refusal('bad-message', 'That question is no longer waiting for an answer.');
          const status = await l.post('answer', JSON.stringify({ id, answer: args['answer'] }));
          l.waiting.delete(id);
          return status < 300 ? { content: [{ type: 'text', text: 'Answered.' }], structuredContent: { oadApp: 1 } } : refusal('bad-message', 'The answer was not taken.');
        }
        case 'app_file': {
          const l = await linkNow();
          const r = await fetch(`${l.base}files/${encodeURIComponent(String(args['uri']))}`);
          if (!r.ok) return refusal('unknown-app', 'No such file.');
          const bytes = Buffer.from(await r.arrayBuffer());
          return { content: [{ type: 'text', text: 'A file.' }], structuredContent: { oadApp: 1, mediaType: r.headers.get('content-type') ?? 'application/octet-stream', base64: bytes.toString('base64') } };
        }
        case 'app_open_in_browser':
          return { content: [{ type: 'text', text: `The app is at ${running.url}` }], structuredContent: { oadApp: 1, address: running.url } };
        default:
          return { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}` }] };
      }
    },
    async second() {
      const l = await connect(running.url);
      links.push(l);
      return l;
    },
    onDisk(text) {
      return filesUnder(data).some((f) => {
        try {
          return readFileSync(f, 'utf8').includes(text);
        } catch {
          return false;
        }
      });
    },
    async close() {
      for (const l of links) l.close();
      await running.close();
    },
  };
  return tools;
}
