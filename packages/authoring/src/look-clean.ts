/**
 * Text that came from a definition or a sample, cleaned as the host cleans
 * text for a terminal, and file names for a reader. The cleaning itself is
 * in `look-clean-text.ts`, which reaches nothing of Node; it is exported
 * here too under the same names.
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

export { LOOK_TIME_ZONE, MAX_LINE, clean, cleanLine, cleanText } from './look-clean-text.ts';

/** A file named for a reader: by its path relative to `folder` when it lies under it, otherwise by its base name. Never an absolute path. */
export function fileName(path: string, folder: string): string {
  const rel = relative(folder, path);
  if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return rel;
  return basename(path);
}

/** Kept of what follows "could not be read:" in a message: the reasons that quote nothing from the file. */
const SAFE_REASON = /^(?:not a catalog, definition or design system with an id and a semantic version|larger than \d+ bytes|it is not a directory)$/;
/** Words of a parser about a text that is not JSON. */
const PARSER = /JSON|Unexpected|Expected|position|Unterminated|Bad control|Bad escaped/;
/** Where the paths of a machine begin, besides the folders a look knows. */
const MACHINE = /(^|[\s'"(=])((?:\/(?:Users|home|root|tmp|private|var|etc|opt|usr|mnt|media|Volumes|srv|Library|System)|[A-Za-z]:\\)[^\s'"]*)/g;

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Names files for a reader, without any path of the machine and without
 * anything quoted from a file: a file under the definition's folder by its
 * path relative to it, any other by its base name; the words a parser quotes
 * from a file that is not JSON are cut, and a message about such a file says
 * so and no more.
 */
export class FileNames {
  private readonly folders: string[];
  private readonly others: string[];

  constructor(definition: unknown, registry: unknown) {
    const def = typeof definition === 'string' && definition !== '' ? resolve(definition) : resolve('app.oad.json');
    const folder = dirname(def);
    this.folders = [folder, real(folder)].filter((f, i, all) => all.indexOf(f) === i);
    const others = [join(dirname(folder), 'catalogs'), homedir(), process.cwd(), ...(Array.isArray(registry) ? registry.filter((d): d is string => typeof d === 'string').map((d) => resolve(d)) : [])];
    this.others = [...others, ...others.map(real)].filter((f, i, all) => f !== '' && f !== '/' && all.indexOf(f) === i);
  }

  /** A message with its files named for a reader and nothing of a file's content. */
  words(message: string): string {
    let m = message;
    const notJson = m.indexOf(' is not valid JSON:');
    if (notJson >= 0) m = `${m.slice(0, notJson)} is not valid JSON.`;
    const notText = m.indexOf(' could not be read as UTF-8 text:');
    if (notText >= 0) m = `${m.slice(0, notText)} could not be read as UTF-8 text.`;
    const unread = m.indexOf(' could not be read: ');
    if (unread >= 0) {
      const reason = m.slice(unread + ' could not be read: '.length).trim();
      const code = /^(E[A-Z0-9]+)\b/.exec(reason)?.[1];
      const head = m.slice(0, unread);
      if (code !== undefined) m = `${head} could not be read (${code}).`;
      else if (SAFE_REASON.test(reason)) m = `${head} could not be read: ${reason}`;
      else if (PARSER.test(reason)) m = `${head} is not valid JSON.`;
      else m = `${head} could not be read.`;
    }
    const roots = [...this.folders.map((f) => ({ f, own: true })), ...this.others.map((f) => ({ f, own: false }))].sort((a, b) => b.f.length - a.f.length);
    for (const { f, own } of roots) {
      m = m.replace(new RegExp(`${escaped(f)}(?:[\\\\/]([^\\s'"]*))?`, 'g'), (_all, rest: string | undefined) => {
        if (rest === undefined || rest === '') return own ? '.' : basename(f);
        return own ? rest : basename(rest);
      });
    }
    return m.replace(MACHINE, (_all, before: string, path: string) => `${before}${basename(path.replace(/[\\/]+$/, '')) || 'a file'}`);
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
