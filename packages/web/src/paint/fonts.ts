/**
 * The typefaces of the default design system, Inter for text and Space
 * Grotesk for headings and figures, declared for the page from the address
 * where the host serves this package's assets.
 *
 * Fonts are only ever loaded from the page's own origin: the address must
 * be http or https on the same origin as the document, with no credentials,
 * and is written into the rules only after it passed those checks and a
 * strict character check, so nothing can reach outside the `url()`. Without
 * an acceptable address nothing is declared and the families fall back to
 * system fonts. A Content Security Policy needs `font-src 'self'` for them.
 */

export interface FontFile {
  family: string;
  file: string;
  weight: string;
  /** The scripts the file holds letters for, as ISO 15924 codes. */
  scripts: readonly string[];
}

/** The files the build copies into `fonts/` under the assets address. */
export const FONT_FILES: readonly FontFile[] = Object.freeze([
  Object.freeze({ family: 'Inter', file: 'fonts/InterVariable.woff2', weight: '100 900', scripts: Object.freeze(['Latn', 'Grek', 'Cyrl']) }),
  Object.freeze({ family: 'Space Grotesk', file: 'fonts/SpaceGrotesk-Variable.woff2', weight: '300 700', scripts: Object.freeze(['Latn']) }),
]);

/** The scripts written right to left, as ISO 15924 codes. */
const RIGHT_TO_LEFT_SCRIPTS: ReadonlySet<string> = new Set(['Adlm', 'Arab', 'Hebr', 'Mand', 'Nkoo', 'Rohg', 'Samr', 'Syrc', 'Thaa', 'Yezi']);

/**
 * Whether `family` is a typeface the host serves itself (one of
 * `FONT_FILES`) that holds no script written right to left. In a region
 * that reads right to left such a typeface would leave every letter to the
 * browser's fallback, so the painter writes the system's interface typeface
 * there in its place. A family the host does not serve may be installed on
 * the device with the script, so it is never named here.
 */
export function servedWithoutRightToLeftScript(family: string): boolean {
  const name = family.toLowerCase();
  const file = FONT_FILES.find((f) => f.family.toLowerCase() === name);
  return file !== undefined && !file.scripts.some((s) => RIGHT_TO_LEFT_SCRIPTS.has(s));
}

// Characters an address may hold once the URL parser normalized it. Quotes, backslashes, parentheses and white space are not among them.
const SAFE_ADDRESS = /^https?:\/\/[A-Za-z0-9.:[\]-]+(?:\/[A-Za-z0-9\-._~!$&*+,;=:@%/]*)?$/;

/**
 * The base address for the package's assets, resolved against the
 * document, or undefined when it is not acceptable: another origin, another
 * scheme, credentials, a query or fragment, or characters that a CSS
 * string could not hold as they are.
 */
export function assetsBase(doc: Document, assets: unknown): string | undefined {
  if (typeof assets !== 'string' || assets === '' || assets.length > 2048) return undefined;
  let base: URL;
  let url: URL;
  try {
    base = new URL(doc.baseURI);
    url = new URL(assets, base);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.origin !== base.origin || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return undefined;
  const href = url.href.endsWith('/') ? url.href : `${url.href}/`;
  return SAFE_ADDRESS.test(href) ? href : undefined;
}

/** The `@font-face` rules for an accepted base address, with `font-display: swap`. */
export function fontFaceRules(base: string): string {
  return FONT_FILES.map((f) => `@font-face { font-family: "${f.family}"; src: url("${base}${f.file}") format("woff2"); font-weight: ${f.weight}; font-style: normal; font-display: swap; }`).join('\n');
}

const installed = new WeakMap<Document, Set<string>>();

/**
 * Declares the typefaces for the document once per base address. Font
 * faces belong to the document, so they also serve text inside a shadow
 * root. Returns whether the address was accepted.
 */
export function installFonts(doc: Document, assets: unknown): boolean {
  const base = assetsBase(doc, assets);
  if (base === undefined) return false;
  const done = installed.get(doc) ?? new Set<string>();
  if (done.has(base)) return true;
  const win = doc.defaultView as (typeof globalThis & { CSSStyleSheet?: { new (): CSSStyleSheet; prototype: CSSStyleSheet } }) | null;
  const Sheet = win?.CSSStyleSheet;
  const adopter = doc as unknown as { adoptedStyleSheets?: CSSStyleSheet[] };
  try {
    if (Sheet !== undefined && typeof Sheet.prototype.replaceSync === 'function' && Array.isArray(adopter.adoptedStyleSheets)) {
      const sheet = new Sheet();
      sheet.replaceSync(fontFaceRules(base));
      adopter.adoptedStyleSheets = [...adopter.adoptedStyleSheets, sheet];
    } else {
      // Without constructable stylesheets the same faces are added through the font loading interface.
      const Face = (win as unknown as { FontFace?: new (family: string, source: string, descriptors: Record<string, string>) => FontFace } | null)?.FontFace;
      const fonts = (doc as unknown as { fonts?: { add(face: FontFace): unknown } }).fonts;
      if (Face === undefined || fonts === undefined) return false;
      for (const f of FONT_FILES) fonts.add(new Face(f.family, `url("${base}${f.file}") format("woff2")`, { weight: f.weight, style: 'normal', display: 'swap' }));
    }
  } catch {
    return false;
  }
  done.add(base);
  installed.set(doc, done);
  return true;
}

/**
 * Declares the typefaces for the document from the contents of their files,
 * which `read` gives for each file's address under the accepted base. For a
 * page that draws apps in documents of its own (frames): each document
 * would otherwise ask for every file again, and a server that sends no
 * cache headers sends them again. The document counts as having the
 * typefaces of that address at once, so `installFonts` declares nothing
 * more for it; a face shows when its file has been read, and a file that
 * cannot be read leaves the system's font in its place. Returns whether the
 * address was accepted.
 */
export function installFontData(doc: Document, assets: unknown, read: (url: string) => Promise<ArrayBuffer | undefined>): boolean {
  const base = assetsBase(doc, assets);
  if (base === undefined) return false;
  const done = installed.get(doc) ?? new Set<string>();
  if (done.has(base)) return true;
  const Face = (doc.defaultView as unknown as { FontFace?: new (family: string, source: ArrayBuffer, descriptors: Record<string, string>) => FontFace } | null)?.FontFace;
  const fonts = (doc as unknown as { fonts?: { add(face: FontFace): unknown } }).fonts;
  if (Face === undefined || fonts === undefined) return installFonts(doc, assets);
  done.add(base);
  installed.set(doc, done);
  for (const f of FONT_FILES) {
    void read(`${base}${f.file}`).then(
      (data) => {
        if (data !== undefined) fonts.add(new Face(f.family, data, { weight: f.weight, style: 'normal', display: 'swap' }));
      },
      () => undefined,
    );
  }
  return true;
}
