/**
 * The strip's entry of an app's languages, as a test reads it in a real
 * browser and as a person uses it: a press that opens the system's own
 * list, the arrow keys and Enter.
 */

/** What the entry shows: none when the strip has no entry. */
export interface EntryShown {
  /** The language's name on the entry's face, its `lang`, and whether it is shown. */
  face: string;
  faceLang: string;
  faceShown: boolean;
  /** The accessible name of the list, and the text, value and `lang` of each of its options; the value marked. */
  label: string | null;
  options: { text: string; value: string; lang: string }[];
  value: string;
  /** Whether the globe is drawn, and whether the entry stands before Download in the strip. */
  globe: boolean;
  beforeDownload: boolean;
  /** Whether every button of the strip and the entry lie inside the frame's width. */
  inside: boolean;
}

export const ENTRY = `(() => {
  const entry = document.querySelector('.oad-screen-language');
  if (entry === null || !entry.isConnected) return null;
  const s = entry.querySelector('select');
  const name = entry.querySelector('.oad-screen-language-name');
  const download = [...document.querySelectorAll('.oad-screen-caption button')].find((b) => b.textContent === 'Download');
  const parts = [entry, ...document.querySelectorAll('.oad-screen-caption button')].filter((e) => !e.hidden && e.getBoundingClientRect().width > 0);
  return {
    face: name.textContent,
    faceLang: name.lang,
    faceShown: getComputedStyle(name).display !== 'none',
    label: s.getAttribute('aria-label'),
    options: [...s.options].map((o) => ({ text: o.textContent, value: o.value, lang: o.lang })),
    value: s.value,
    globe: entry.querySelector('svg path') !== null && entry.querySelector('svg').getBoundingClientRect().width > 0,
    beforeDownload: download !== undefined && entry.nextElementSibling === download,
    inside: parts.every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5; }),
  };
})()`;

/** The middle of the entry's list, in the frame, as a person aims a press at it. */
export const ENTRY_AT = `(() => { const s = document.querySelector('.oad-screen-language select'); if (s === null) return null; const r = s.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

export interface Pressing {
  inFrame<T>(expression: string): Promise<T>;
  pressAt(expression: string): Promise<boolean>;
  key(key: string, code: string, keyCode: number, text?: string): Promise<void>;
}

/**
 * Chooses the option named `name` as a person at a keyboard does: a press
 * on the entry gives it the focus and opens the system's list, Escape
 * closes the list, and the first letter of the name picks its option (the
 * list a browser draws outside the page takes no input a test can send).
 */
export async function chooseFromEntry(p: Pressing, name: string): Promise<void> {
  const want = await p.inFrame<number>(`[...document.querySelector('.oad-screen-language select').options].findIndex((o) => o.textContent === ${JSON.stringify(name)})`);
  if (want < 0) throw new Error(`the entry offers no ${name}`);
  // A press that landed while the frame was still moving is made again, as a person presses again.
  let focused = false;
  for (let attempt = 0; attempt < 3 && !focused; attempt++) {
    if (!(await p.pressAt(ENTRY_AT))) throw new Error('the entry is not drawn');
    await new Promise((r) => setTimeout(r, 300));
    await p.key('Escape', 'Escape', 27);
    await new Promise((r) => setTimeout(r, 200));
    focused = await p.inFrame<boolean>(`document.activeElement === document.querySelector('.oad-screen-language select')`);
  }
  if (!focused) throw new Error('the entry did not take the focus');
  const first = [...name][0]!;
  await p.key(first, '', first.toUpperCase().charCodeAt(0), first);
}
