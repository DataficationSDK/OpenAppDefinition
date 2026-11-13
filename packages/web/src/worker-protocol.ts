/**
 * Messages between the page and the code worker. Every request carries an
 * id, and every answer names the id it answers.
 */

export type WorkerRequest =
  | { type: 'run'; id: number; module: { runtime: 'js'; source: string }; input: unknown; limits?: { timeMs?: number; memoryMb?: number } }
  | { type: 'validate'; id: number; module: { runtime: 'js'; source: string } };

export type WorkerAnswer =
  | { type: 'ready' }
  | { type: 'unavailable'; detail: string }
  | { type: 'result'; id: number; ok: true; value: unknown }
  | { type: 'result'; id: number; ok: false; error: { code: string; message: string; detail?: string } };

/** What the worker is told when it starts. */
export interface WorkerInit {
  type: 'init';
  /** Where to fetch the engine binary, relative to the worker. */
  wasmUrl?: string;
  /** Ceilings on the limits a module may ask for. */
  maxLimits?: { timeMs?: number; memoryMb?: number };
}
