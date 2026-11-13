/**
 * Rendering of explanations and change explanations as plain text or
 * Markdown. Author text is always set inside quotation marks after a label
 * this package writes, never at the start of a line, and never as markup:
 * in Markdown every character with a meaning is escaped, so an author's
 * words cannot become a heading, a link, an image or a line that looks like
 * one of the statements this package makes.
 */
import type { Change, ChangeExplanation, Entry, Explanation, Line, RenderFormat, RenderOptions, Segment, Text } from './model.ts';
import { clean, codeSpan, unquote } from './text.ts';

/** Escapes every character Markdown or HTML could give a meaning to, including the starts of autolinks. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]<>()#+\-.!|~&:="'$^@]/g, (ch) => `\\${ch}`);
}

/** Escaping for text this package writes itself: it holds no links or markup, only characters that could be read as emphasis. */
function escapeGenerated(text: string): string {
  return text.replace(/[\\`*_[\]<>#|~]/g, (ch) => `\\${ch}`);
}

function segment(seg: Segment, format: RenderFormat): string {
  const e = format === 'markdown' ? escapeMarkdown : (s: string): string => s;
  switch (seg.type) {
    case 'text':
    case 'name':
      return format === 'markdown' ? escapeGenerated(seg.text) : seg.text;
    case 'author':
      return `“${e(unquote(seg.text))}”`;
    case 'literal':
      return seg.quoted === false ? e(unquote(seg.text)) : `“${e(unquote(seg.text))}”`;
    case 'formula':
      return codeSpan(seg.text);
  }
}

/** One text as a string in the given format. A full stop after a quotation that already ends a sentence is dropped. */
export function renderText(text: Text, format: RenderFormat = 'text'): string {
  const out = text.map((s) => segment(s, format)).join('');
  return format === 'markdown' ? out.replace(/(\\[.!?]|[!?])”\./g, '$1”') : out.replace(/([.!?])”\./g, '$1”');
}

function sentence(text: Text, format: RenderFormat): string {
  const s = renderText(text, format);
  return s.length > 0 && /[a-z]/.test(s.charAt(0)) ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function pointerNote(pointer: string | undefined, format: RenderFormat, options: RenderOptions): string {
  if (options.pointers !== true || pointer === undefined) return '';
  const shown = pointer === '' ? '/' : clean(pointer, 300);
  return format === 'markdown' ? ` ${codeSpan(shown)}` : ` [${shown}]`;
}

function lines(out: string[], items: Line[], depth: number, format: RenderFormat, options: RenderOptions): void {
  for (const l of items) {
    const indent = format === 'markdown' ? '  '.repeat(depth) : '    '.repeat(depth);
    out.push(`${indent}- ${sentence(l.text, format)}${pointerNote(l.pointer, format, options)}`);
    if (l.children !== undefined) lines(out, l.children, depth + 1, format, options);
  }
}

function descriptionLabel(entry: Entry): string {
  switch (entry.kind) {
    case 'grant':
    case 'partGrant':
      return 'Reason given';
    case 'agent':
      return 'Instructions for agents';
    default:
      return 'Described as';
  }
}

function heading(out: string[], title: string, level: number, format: RenderFormat): void {
  if (format === 'markdown') {
    out.push(`${'#'.repeat(level)} ${title}`);
  } else if (level === 1) {
    out.push(title);
    out.push('='.repeat([...title].length));
  } else {
    out.push(title.toUpperCase());
    out.push('-'.repeat([...title].length));
  }
}

/** Renders an explanation as plain text or Markdown. Deterministic. */
export function renderExplanation(explanation: Explanation, format: RenderFormat = 'text', options: RenderOptions = {}): string {
  const out: string[] = [];
  heading(out, `App: ${renderText(explanation.name, format)}`, 1, format);
  out.push('');
  heading(out, 'Summary', 2, format);
  out.push('');
  lines(out, explanation.summary, 0, format, options);
  for (const section of explanation.sections) {
    out.push('');
    heading(out, section.entries.length > 0 ? `${section.title} (${section.entries.length})` : section.title, 2, format);
    out.push('');
    section.intro.forEach((intro, i) => {
      if (i > 0 && format === 'markdown') out.push('');
      out.push(`${sentence(intro.text, format)}${pointerNote(intro.pointer, format, options)}`);
    });
    for (const entry of section.entries) {
      out.push('');
      const title = sentence(entry.title, format);
      if (format === 'markdown') out.push(`### ${title}${pointerNote(entry.pointer, format, options)}`);
      else out.push(`* ${title}${pointerNote(entry.pointer, format, options)}`);
      if (format === 'markdown') out.push('');
      if (entry.description !== undefined) {
        const label = `${descriptionLabel(entry)}: ${renderText(entry.description, format)}`;
        if (format === 'markdown') {
          out.push(label);
          out.push('');
        } else out.push(`    ${label}`);
      }
      lines(out, entry.lines, format === 'markdown' ? 0 : 1, format, options);
    }
  }
  return `${out.join('\n')}\n`;
}

function changeLines(out: string[], changes: Change[], format: RenderFormat, options: RenderOptions, marker: (c: Change) => string): void {
  for (const c of changes) {
    out.push(`- ${marker(c)}${sentence(c.text, format)}${pointerNote(c.pointer, format, options)}`);
    lines(out, c.details, 1, format, options);
  }
}

const KIND_LABEL: Record<string, string> = { added: 'Added', removed: 'Removed', changed: 'Changed' };

/** Renders a change explanation as plain text or Markdown. Permission changes come first and are marked. */
export function renderChange(change: ChangeExplanation, format: RenderFormat = 'text', options: RenderOptions = {}): string {
  const out: string[] = [];
  heading(out, `Changes to ${renderText(change.after.name, format)}`, 1, format);
  out.push('');
  change.summary.forEach((s, i) => {
    if (i > 0 && format === 'markdown') out.push('');
    out.push(`${sentence(s.text, format)}${pointerNote(s.pointer, format, options)}`);
  });
  out.push('');
  heading(out, `What it may touch and what it does outside (${change.permissions.length})`, 2, format);
  out.push('');
  if (change.permissions.length === 0) out.push('Nothing that affects what the app may touch, what it does outside, or who may make it act, has changed.');
  else {
    const strong = format === 'markdown' ? (s: string): string => `**${s}**` : (s: string): string => s.toUpperCase();
    const label = (c: Change): string => {
      if (c.permission && c.widens) return 'Wider';
      if (c.outside) return c.kind === 'added' ? 'New outside action' : 'Changed outside action';
      return KIND_LABEL[c.kind] ?? 'Changed';
    };
    changeLines(out, change.permissions, format, options, (c) => `${strong(label(c))}: `);
  }
  out.push('');
  heading(out, `Other changes (${change.changes.length})`, 2, format);
  out.push('');
  if (change.changes.length === 0) out.push('There are no other changes.');
  else changeLines(out, change.changes, format, options, (c) => `${KIND_LABEL[c.kind] ?? 'Changed'}: `);
  return `${out.join('\n')}\n`;
}
