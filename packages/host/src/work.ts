/**
 * Work the runtime has in flight, as the host can see it.
 *
 * The runtime tells a session's holder when the instance's queue has no
 * work running or waiting (`App.settled()`), but it offers nothing of the
 * kind for an instance that runs with nobody present, which has no session
 * to ask. What the host does see is every call the runtime makes through
 * what the host gave it: each run of a code module and each call of a
 * provider. Work between two such calls runs in one turn of the event loop,
 * since the runtime's queue chains its units with promises, so the
 * instance is idle when no call is in flight across a full turn.
 *
 * What this cannot see: a unit waiting on something other than a call
 * (a person's answer to a confirmation or a request asked at the moment of
 * a call) looks idle while it waits.
 */
import type { CapabilityProvider, CodeRunner, ProviderInstance } from '@openappdefinition/runtime';

/** Counts the calls in flight through the code runner and the providers. */
export class WorkInFlight {
  private count = 0;
  private readonly waiters = new Set<() => void>();

  /** Whether a call is in flight now. */
  get busy(): boolean {
    return this.count > 0;
  }

  /** Counts `work` as in flight until it settles. Returns it. */
  track<T>(work: Promise<T>): Promise<T> {
    this.count++;
    const done = (): void => {
      this.count--;
      if (this.count > 0) return;
      const ws = [...this.waiters];
      this.waiters.clear();
      for (const w of ws) w();
    };
    work.then(done, done);
    return work;
  }

  /** Resolves once no call is in flight across a full turn of the event loop. Never resolves while work never ends. */
  async quiet(): Promise<void> {
    for (;;) {
      if (this.count > 0) await new Promise<void>((resolve) => this.waiters.add(resolve));
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (this.count === 0) return;
    }
  }
}

/** The code runner, with every run counted as in flight. */
export function watchedRunner(runner: CodeRunner, work: WorkInFlight): CodeRunner {
  const out: CodeRunner = { run: (module, input, limits) => work.track(Promise.resolve().then(() => runner.run(module, input, limits))) };
  if (runner.validate !== undefined) out.validate = (module) => work.track(Promise.resolve().then(() => runner.validate!(module)));
  if (runner.dispose !== undefined) out.dispose = () => runner.dispose!();
  return out;
}

function watchedInstance(instance: ProviderInstance, work: WorkInFlight): ProviderInstance {
  if (instance === null || typeof instance !== 'object' || typeof instance.call !== 'function') return instance;
  // Everything else of the instance, its subscriptions included, is its own.
  const out = Object.create(instance) as ProviderInstance;
  out.call = (operation, input, ctx) => work.track(Promise.resolve().then(() => instance.call(operation, input, ctx)));
  return out;
}

/** The providers, with every call of an operation counted as in flight. */
export function watchedProviders(providers: readonly CapabilityProvider[], work: WorkInFlight): CapabilityProvider[] {
  return providers.map((p) => {
    const out = Object.create(p) as CapabilityProvider;
    out.connect = (config, ctx) => {
      const connected = p.connect(config, ctx);
      return connected instanceof Promise ? connected.then((i) => watchedInstance(i, work)) : watchedInstance(connected, work);
    };
    return out;
  });
}
