/**
 * The playground's first module. It makes `<oad-playground>` an element of
 * the page, and each element takes one of two forms:
 *
 * - the full playground (no `show` attribute): a visitor chooses a sample,
 *   or a document of their own, sees the real app running in the real host
 *   beside the one document that describes it, edits the document and sees
 *   the check's findings and the app change as they type (`full.ts`). One
 *   element of a page holds it: the first to enter the page.
 * - one app on its own (`show="app"`): the sample the attribute `example`
 *   names, running and nothing around it, at the size the page gives the
 *   element (`alone.ts`). A page may hold any number of these.
 *
 * This module fetches only the chunk of the forms the page holds, and the
 * engine (`engine.ts`: the check, the runtime, the providers) beside it, so
 * that an app on its own never fetches the editor, and both forms share the
 * same engine and host files, and so the browser's cache of them.
 *
 * Everything is drawn in each element's shadow root; every file is
 * addressed from this module's own address; nothing is sent anywhere, and
 * nothing is asked of another web address.
 */
import { addFonts, claimFull, e } from './common.ts';
import type { AloneApp } from './alone.ts';

const TAG = 'oad-playground';

let started = false;
/** The engine and host.js, fetched as soon as the first element enters the page, beside the chunk of its form. */
function fetchEngine(): void {
  if (started) return;
  started = true;
  void import('./engine.ts').catch(() => undefined);
  void import('../src/index.ts').catch(() => undefined);
}

let aloneModule: Promise<typeof import('./alone.ts')> | undefined;

class PlaygroundElement extends HTMLElement {
  static observedAttributes = ['example', 'view'];
  /** The form this element took when it first entered the page: it does not change after. */
  private form: 'full' | 'app' | 'second' | undefined;
  private app: AloneApp | undefined;

  connectedCallback(): void {
    addFonts();
    this.form ??= this.getAttribute('show') === 'app' ? 'app' : claimFull(this) ? 'full' : 'second';
    fetchEngine();
    if (this.form === 'full') {
      void import('./full.ts');
      return;
    }
    if (this.form === 'second') {
      // A page holds one full playground; a second element says so rather than staying blank.
      const shadow = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      shadow.replaceChildren(e.h('p', null, 'This page already holds the playground. An element with show="app" shows one app on its own.'));
      return;
    }
    aloneModule ??= import('./alone.ts');
    void aloneModule.then((m) => {
      if (!this.isConnected) return;
      this.app ??= m.aloneApp(this);
      this.app.connect();
    });
  }

  disconnectedCallback(): void {
    this.app?.disconnect();
  }

  attributeChangedCallback(): void {
    if (this.isConnected) this.app?.update();
  }
}

if (customElements.get(TAG) === undefined) customElements.define(TAG, PlaygroundElement);
// A page with no element of its own gets one, as the playground's own page always had.
if (document.querySelector(TAG) === null) document.body.appendChild(document.createElement(TAG));
