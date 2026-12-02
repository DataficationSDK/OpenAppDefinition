/**
 * `serveAgentStdio`: the app served to an agent alone, over standard input
 * and output. There is no person at a screen, so grant requests are
 * answered from what the data directory already holds (approved earlier
 * with `runApp` or `approveInTerminal`); with `approveAll` every request is
 * approved as asked, which is for testing. Nothing but protocol messages is
 * written to the output stream: diagnostics go to `log`, and the code
 * worker's own output is dropped.
 *
 * The owner's session is loaded first, as the host's own, to answer what the
 * app needs from what is stored; the agent acts for the owner, with its own
 * session and access delegated from the owner's.
 */
import process from 'node:process';
import type { Readable, Writable } from 'node:stream';
import { createAgentServer } from '@openappdefinition/mcp';
import { serveStdio } from '@openappdefinition/mcp/node';
import type { App, ApprovalRequest, Approver, Decision } from '@openappdefinition/runtime';
import { requestKey } from '@openappdefinition/web';
import { agentPrincipal, delegateToAgent, hasAgentSurface } from './agent.ts';
import type { AgentOptions } from './agent.ts';
import { AGENT_ENV, agentFiles, assembleHost, checkInstance, checkPeople, closeMsOf, loadFailure, loadInstance, missingRequired, servedSurfaces, settleWork } from './assemble.ts';
import type { Assembled } from './assemble.ts';
import { openAppData } from './data.ts';
import type { AppData } from './data.ts';
import { HostError, messageOf } from './errors.ts';
import { safeLog } from './run.ts';
import { loadSource } from './source.ts';
import type { AppSource } from './source.ts';

export interface AgentStdioOptions extends AppSource {
  agent?: AgentOptions;
  /** How a confirmation is obtained: `refuse` (the default) or `elicit`, asking the person at the MCP client. */
  confirm?: 'refuse' | 'elicit';
  /** Approve every grant request as asked, without a person. For testing only. */
  approveAll?: boolean;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  /** Diagnostics. Never written to the protocol stream. */
  log?: (line: string) => void;
  /** `closeMs`: how long closing waits for work that is running, on the host's clock. Default 5000 ms. */
  timeouts?: { closeMs?: number };
}

export interface ServedAgent {
  close(): Promise<void>;
  closed: Promise<void>;
}

/** An approver for a host with no person present: approves everything, or nothing. */
function unattended(approveAll: boolean, asked: string[], changed: string[]): Approver {
  return {
    async decide(requests: ApprovalRequest[]) {
      const out: Record<string, Decision> = {};
      for (const r of Array.isArray(requests) ? requests : []) {
        const key = requestKey(r);
        asked.push(key);
        if (r.replaces === true) changed.push(key);
        out[key] = approveAll ? {} : false;
      }
      return out;
    },
  };
}

/** Loads the app and serves it to one agent over standard input and output. */
export async function serveAgentStdio(options: AgentStdioOptions): Promise<ServedAgent> {
  if (options === null || typeof options !== 'object') throw new HostError('host.options', 'serveAgentStdio needs options.');
  if (options.confirm !== undefined && options.confirm !== 'refuse' && options.confirm !== 'elicit') throw new HostError('host.options', 'confirm must be refuse or elicit.');
  const log = safeLog(options.log);
  const closeMs = closeMsOf(options.timeouts);
  const source = await loadSource(options);
  for (const w of source.warnings) log(`warning: ${w}`);
  if (!hasAgentSurface(source.linked)) throw new HostError('host.agent', 'The app has no agent surface, so there is nothing to serve to an agent.');
  if (options.agent?.for !== undefined && options.agent.for !== source.person.id) throw new HostError('host.options', 'An agent served over standard input and output acts for the owner.');
  const agent = agentPrincipal(options.agent, source.person);
  const approveAll = options.approveAll === true;
  if (approveAll) log('warning: every permission the app asks for is approved without review; use this for testing only');
  checkPeople(source);
  const data: AppData = await openAppData(source.dataDir, source.linked.definition.id, { log });
  try {
    checkInstance(source, data);
  } catch (e) {
    await data.close();
    throw e;
  }
  const asked: string[] = [];
  const changed: string[] = [];
  let assembled: Assembled | undefined;
  let app: App | undefined;
  let agentApp: App | undefined;
  try {
    // An agent alone: the agent surface is served, the visual one is not.
    assembled = assembleHost(source, data, { approver: unattended(approveAll, asked, changed), surfaces: servedSurfaces(source, { visual: false, agent: true }) });
    const result = await loadInstance(assembled, source, data);
    if (!result.ok) {
      const missing = missingRequired(result).filter((k) => asked.includes(k));
      if (missing.length > 0) {
        const replaced = missing.filter((k) => changed.includes(k));
        const why = replaced.length === 0 ? '' : ` What the app asks for in ${replaced.join(', ')} has changed since it was approved, so the earlier approval no longer counts.`;
        throw new HostError(
          'host.approval',
          `The app needs permissions that have not been approved yet: ${missing.join(', ')}. Approve them first, in a browser with runApp or in a terminal with approveInTerminal, using the same data directory (${source.dataDir}).${why}`,
        );
      }
      throw loadFailure(result);
    }
    app = result.app;
    if (source.without.length > 0) log(`left unbound: ${source.without.join(', ')}`);
    // Optional requests are not asked of anyone here: those not approved earlier leave what needs them unavailable.
    const unapproved = result.report.items.filter((i) => i.kind === 'grant' && i.name !== 'access' && i.status === 'missing').length;
    if (unapproved > 0) log(`${unapproved} optional permission${unapproved === 1 ? ' was' : 's were'} not approved earlier, so what needs ${unapproved === 1 ? 'it' : 'them'} is unavailable`);
    const delegation = delegateToAgent(data.grants, app.ref, source.linked, source.person, agent, options.agent);
    if (delegation.ignored.length > 0) log(`the agent surface does not offer ${delegation.ignored.length} of the names asked for; they were left out`);
    log(`the agent may use ${delegation.actions.length} tools and read ${delegation.resources.length} resources`);
    const loaded = await assembled.host.load(source.definition, { principal: agent, instance: data.instance, env: AGENT_ENV });
    if (!loaded.ok) throw new HostError('host.agent', `The agent's session could not be opened: ${loaded.error.message}`);
    agentApp = loaded.app;
  } catch (e) {
    await agentApp?.dispose().catch(() => {});
    await app?.dispose().catch(() => {});
    if (assembled !== undefined) {
      await settleWork(assembled, data, closeMs, log);
      assembled.dispose();
    }
    await data.close();
    throw e instanceof HostError ? e : new HostError('host.load', `The app could not be opened: ${messageOf(e)}`, { cause: e });
  }

  const owner = app;
  const opened = agentApp;
  const host = assembled;
  let finish: () => Promise<void> = async () => {};
  const served = createAgentServer({
    host: host.host,
    app: opened,
    confirmation: options.confirm === 'elicit' ? 'elicit' : 'refuse',
    files: agentFiles(host, log),
    onEnd: (reason) => {
      if (reason === 'ended') log("the agent's session ended, so the connection is closed");
      void finish();
    },
  });
  // Under `elicit`, the runtime asks the owner through the MCP client, which is trusted to ask a person.
  if (options.confirm === 'elicit') owner.onConfirm((prompt, signal) => served.confirm(prompt, signal));
  let finished: Promise<void> | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  finish = (): Promise<void> => {
    finished ??= (async () => {
      await served.close().catch(() => {});
      await opened.dispose().catch(() => {});
      await owner.dispose().catch(() => {});
      // Work still running finishes before the clock stops and the code worker ends.
      await settleWork(host, data, closeMs, log);
      host.dispose();
      await data.close();
      log('stopped');
      resolveClosed();
    })();
    return finished;
  };
  const previous = served.server.onclose;
  served.server.onclose = () => {
    previous?.();
    void finish();
  };
  try {
    await serveStdio(served, {
      ...(options.stdin === undefined ? {} : { stdin: options.stdin as Readable }),
      ...(options.stdout === undefined ? {} : { stdout: options.stdout as Writable }),
    });
  } catch (e) {
    await finish();
    throw new HostError('host.agent', `The agent could not be served: ${messageOf(e)}`, { cause: e });
  }
  const input = (options.stdin ?? process.stdin) as Readable;
  // When the agent's side closes its output, the session is over.
  input.once('end', () => void finish());
  log('serving an agent over standard input and output');
  return { close: finish, closed };
}
