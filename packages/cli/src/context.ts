/** What every command is given: its input and output, colour for each stream, and path resolution. */
import { isAbsolute, relative } from 'node:path';
import { all } from './args.ts';
import type { Parsed } from './args.ts';
import { resolvePath } from './files.ts';
import { Registries } from './registry.ts';
import { inline, painter } from './text.ts';
import type { Paint } from './text.ts';
import type { Io } from './types.ts';

export const EXIT_OK = 0;
export const EXIT_PROBLEM = 1;
export const EXIT_USAGE = 2;
export const EXIT_CONSENT = 3;

export interface Context {
  io: Io;
  out(text: string): void;
  err(text: string): void;
  paintOut: Paint;
  paintErr: Paint;
  /** An absolute path for a path given on the command line. */
  path(path: string): string;
  /** A path for messages: relative to the working directory when it lies inside it, made safe to print. */
  display(path: string): string;
}

export function makeContext(io: Io): Context {
  return {
    io,
    out: (text) => io.stdout(text),
    err: (text) => io.stderr(text),
    paintOut: painter(io, 'stdout'),
    paintErr: painter(io, 'stderr'),
    path: (path) => resolvePath(io.cwd, path),
    display: (path) => {
      const rel = relative(io.cwd, path);
      return inline(rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path, 1000);
    },
  };
}

/** Registries for the `--registry` directories given, reporting unreadable files on standard error. */
export function registries(ctx: Context, parsed: Parsed): Registries {
  return new Registries(all(parsed, 'registry').map((d) => ctx.path(d)), (line) => ctx.err(`${line}\n`));
}

/** A path as shown in messages: the way it was given, made safe to print. */
export function shown(path: string): string {
  return inline(path, 1000);
}
