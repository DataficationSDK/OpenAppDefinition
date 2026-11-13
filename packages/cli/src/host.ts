/**
 * The one place this package reaches the host package. It is imported only
 * when `run`, `serve-mcp` or `approve` needs it, so every other command works
 * even when the host package is missing or fails to load. Tests replace it
 * through `Io.host`.
 */
import type { HostModule } from './types.ts';

// A specifier held in a variable keeps the type checker from following the
// import into the host package; its interface is declared in types.ts.
const HOST_PACKAGE: string = '@openappdefinition/host';

export async function loadHost(): Promise<HostModule> {
  const mod = (await import(HOST_PACKAGE)) as Partial<HostModule>;
  for (const name of ['runApp', 'serveAgentStdio', 'approveInTerminal'] as const) {
    if (typeof mod[name] !== 'function') throw new Error(`the host package does not export ${name}`);
  }
  return mod as HostModule;
}

/** True for an error the host raised on purpose, with a stable code. */
export function isHostError(host: HostModule | undefined, error: unknown): error is Error & { code: string } {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string') return false;
  if (host?.HostError !== undefined && error instanceof host.HostError) return true;
  return error.name === 'HostError';
}
