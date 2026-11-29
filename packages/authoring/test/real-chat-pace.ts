/**
 * What the tests of the page's pace in a chat's frame share: a small game
 * whose clock fires every 50 ms and moves a block one row down every fifth
 * firing (every 250 ms), keeping the moment of each step, with the arrow keys
 * moving it sideways; and the measures taken of a frame that shows it: the
 * pictures drawn and the steps made in a window of time, the time from a step
 * to the picture that shows it, the frame's questions a second, and what the
 * tools process and the browser spent meanwhile.
 */
import { execFileSync } from 'node:child_process';
import type { Conversation, Frame } from './real-chat-host.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/**
 * The game. With `everyTick`, the firing count is shown too, so that its
 * picture changes at every firing, twenty times a second.
 */
export function faller(everyTick = false): Record<string, unknown> {
  const text = (value: string) => ({ control: 'core:text', props: { value } });
  return {
    oad: '0.2',
    id: everyTick ? 'com.example.ticking-faller' : 'com.example.faller',
    version: '1.0.0',
    meta: { name: everyTick ? 'Ticking faller' : 'Faller', description: 'A block that falls a row every quarter of a second and moves sideways with the arrow keys.', icon: 'play' },
    uses: { catalogs: { core: CORE } },
    state: {
      x: { type: 'integer', initial: 10 },
      count: { type: 'integer', initial: 0 },
      step: { type: 'integer', initial: 0 },
      ticks: { type: 'integer', initial: 0 },
      stepAt: { type: 'string', initial: '' },
    },
    actions: {
      onKey: {
        description: 'Moves the block one place sideways for each press of an arrow key, and counts the presses.',
        internal: true,
        input: { key: { type: 'string' }, phase: { type: 'string' } },
        steps: [
          { if: "input.phase == 'down' && input.key == 'ArrowRight'", then: [{ set: 'state.x', to: '=state.x + 1' }, { set: 'state.count', to: '=state.count + 1' }] },
          { if: "input.phase == 'down' && input.key == 'ArrowLeft'", then: [{ set: 'state.x', to: '=state.x - 1' }, { set: 'state.count', to: '=state.count + 1' }] },
        ],
      },
    },
    rules: {
      tick: {
        description: 'Fires every 50 ms; every fifth firing moves the block one row down and keeps the moment.',
        when: { every: 'PT0.05S', foreground: true },
        do: [
          { if: '(state.ticks + 1) % 5 == 0', then: [{ set: 'state.step', to: '=state.step + 1' }, { set: 'state.stepAt', to: '=env.now' }] },
          { set: 'state.ticks', to: '=state.ticks + 1' },
        ],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Faller',
            body: {
              control: 'core:stack',
              props: { gap: 'small' },
              children: [
                text("='Step: ' + string(state.step) + ' at ' + state.stepAt + '.'"),
                text("='Count: ' + string(state.count) + '.'"),
                ...(everyTick ? [text("='Ticks: ' + string(state.ticks) + '.'")] : []),
                {
                  control: 'core:canvas',
                  id: 'board',
                  props: { label: 'Board', aspect: 2, keys: ['ArrowLeft', 'ArrowRight'], scene: "=[{kind: 'rect', id: 'block', x: state.x * 0.04, y: (state.step % 10) * 0.1, width: 0.04, height: 0.1, fill: 'accent'}]" },
                  on: { key: { run: 'onKey', with: { key: '=event.key', phase: '=event.phase' } } },
                },
              ],
            },
          },
        },
      },
    },
  };
}

/** A press on the game's board, which gives the frame the focus as a person's first press does. */
export const BOARD = `(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const b = all.find((x) => x.matches('.oad-c-canvas-board')); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

/**
 * Starts watching, at each frame the browser draws, for a change of the
 * lines that say the step and the count; each change is kept with the time
 * it was drawn.
 */
export const WATCH = `(() => { const W = window; const find = (word) => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(W.document); return all.find((x) => x.children.length === 0 && (x.textContent ?? '').startsWith(word + ': ')) ?? null; }; W.__drawn = []; W.__watching = true; let s = null; let c = null; let last = null; const look = () => { if (!W.__watching) return; if (s === null || !s.isConnected) s = find('Step'); if (c === null || !c.isConnected) c = find('Count'); const t = s === null ? null : s.textContent; const n = c === null ? null : c.textContent; if (t !== null && t + n !== last) { last = t + n; W.__drawn.push({ t, n, at: Date.now() }); } W.requestAnimationFrame(look); }; W.requestAnimationFrame(look); return true; })()`;

/** The steps and counts drawn since `WATCH`, in the order they were drawn, the watch ended. */
export async function drawnLines(f: Frame): Promise<{ step: number; count: number }[]> {
  const raw = await f.inFrame<{ t: string; n: string | null }[]>(`(() => { window.__watching = false; return window.__drawn; })()`);
  return raw.map((d) => ({ step: Number(/^Step: (\d+)/.exec(d.t)?.[1] ?? -1), count: Number(/^Count: (\d+)/.exec(d.n ?? '')?.[1] ?? -1) }));
}

export interface Drawn {
  step: number;
  stepAt: number;
  at: number;
}

/** Ends the watch and gives what was drawn. */
async function drawn(f: Frame): Promise<Drawn[]> {
  const raw = await f.inFrame<{ t: string; at: number }[]>(`(() => { window.__watching = false; return window.__drawn; })()`);
  const out: Drawn[] = [];
  let last = '';
  for (const d of raw) {
    // A change of the count alone is no new step.
    if (d.t === last) continue;
    last = d.t;
    const m = /^Step: (\d+) at (\S+)\.$/.exec(d.t);
    if (m === null || m[2] === '') continue;
    out.push({ step: Number(m[1]), stepAt: Date.parse(m[2]!), at: d.at });
  }
  return out;
}

/** CPU seconds a process has used, as `ps` gives them. */
export function cpuSeconds(pid: number): number {
  try {
    return parseCpu(execFileSync('ps', ['-o', 'cputime=', '-p', String(pid)], { encoding: 'utf8' }).trim());
  } catch {
    return Number.NaN;
  }
}

function parseCpu(text: string): number {
  // [[dd-]hh:]mm:ss.cc
  const parts = text.replace(/^\d+-/, '').split(':').map(Number);
  let s = 0;
  for (const p of parts) s = s * 60 + p;
  return s;
}

/** CPU seconds of the browser whose profile folder is under `folder`, and of every process it started. */
export function browserCpuSeconds(folder: string): number {
  let lines: string[];
  try {
    lines = execFileSync('ps', ['-axo', 'pid=,ppid=,cputime=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n');
  } catch {
    return Number.NaN;
  }
  const rows = lines.map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => m !== null).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), cpu: parseCpu(m[3]!), command: m[4]! }));
  const roots = rows.filter((r) => r.command.includes(`--user-data-dir=${folder}`) && !r.command.includes('--type=')).map((r) => r.pid);
  const mine = new Set(roots);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rows) if (!mine.has(r.pid) && mine.has(r.ppid)) {
      mine.add(r.pid);
      grew = true;
    }
  }
  return rows.filter((r) => mine.has(r.pid)).reduce((sum, r) => sum + r.cpu, 0);
}

export interface Window {
  /** Pictures of a new step the frame drew. */
  pictures: number;
  /** Steps the app made. */
  steps: number;
  /** Of each picture, the time from the step it shows to its drawing, sorted. */
  late: number[];
  /** The frame's questions (calls of `app_view` that send nothing), and the calls that sent a message, a second. */
  questionsPerSecond: number;
  messagesPerSecond: number;
  /** Characters of the answers to its questions, a second. */
  answerCharsPerSecond: number;
  /** CPU seconds a second of the tools process and of the browser. */
  toolsCpu: number;
  browserCpu: number;
}

/** Watches the frame `f` for `ms` and measures it. */
export async function measure(page: Conversation, f: Frame, ms: number, tools: { pid: number }, profileRoot: string): Promise<Window> {
  await f.inFrame<boolean>(WATCH);
  const from = Date.now();
  const toolsFrom = cpuSeconds(tools.pid);
  const browserFrom = browserCpuSeconds(profileRoot);
  await new Promise((r) => setTimeout(r, ms));
  const to = Date.now();
  const toolsTo = cpuSeconds(tools.pid);
  const browserTo = browserCpuSeconds(profileRoot);
  const d = await drawn(f);
  const inWindow = d.filter((x) => x.at >= from && x.at <= to);
  const steps = inWindow.length > 0 ? inWindow[inWindow.length - 1]!.step - (d.filter((x) => x.at < from).at(-1)?.step ?? inWindow[0]!.step - 1) : 0;
  const calls = page.relayed.filter((c) => c.frame === f.index && c.name === 'app_view' && c.sentAt >= from && c.sentAt <= to);
  const questions = calls.filter((c) => c.args['message'] === undefined);
  const seconds = (to - from) / 1000;
  const chars = questions.reduce((sum, c) => sum + (c.result === undefined ? 0 : JSON.stringify(c.result).length), 0);
  return {
    pictures: inWindow.length,
    steps,
    late: inWindow.map((x) => x.at - x.stepAt).sort((a, b) => a - b),
    questionsPerSecond: questions.length / seconds,
    messagesPerSecond: (calls.length - questions.length) / seconds,
    answerCharsPerSecond: chars / seconds,
    toolsCpu: (toolsTo - toolsFrom) / seconds,
    browserCpu: (browserTo - browserFrom) / seconds,
  };
}

/** The value at a fraction of sorted numbers. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

/** One line of a window's measures. */
export function describe(w: Window): string {
  return `${w.pictures} pictures for ${w.steps} steps; step to picture median ${percentile(w.late, 0.5).toFixed(0)} ms, 90th ${percentile(w.late, 0.9).toFixed(0)} ms; ${w.questionsPerSecond.toFixed(2)} questions/s, ${w.messagesPerSecond.toFixed(2)} messages/s, ${(w.answerCharsPerSecond / 1000).toFixed(1)} k chars/s answered to questions; CPU tools ${(w.toolsCpu * 100).toFixed(1)}%, browser ${(w.browserCpu * 100).toFixed(1)}%`;
}
