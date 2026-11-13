/**
 * The one static stylesheet of the host interface and of the controls built
 * on it. It is written only against custom properties (see theme.ts), with
 * the default design system's values as fallbacks, and every selector sits
 * under `.oad-root`, so it styles nothing outside the host root even when
 * mounted without a shadow root.
 *
 * Tokens that a design system is not required to define (`surfaceRaised`,
 * `surfaceSunken`, `border`, `focus`, the type scale) fall back to required
 * ones through the `--oad-ui-*` aliases below.
 */
export const BASE_CSS = `
.oad-root, .oad-root .oad-surface {
  --oad-ui-surface: var(--oad-color-surface, #ffffff);
  --oad-ui-raised: var(--oad-color-surface-raised, var(--oad-ui-surface));
  --oad-ui-sunken: var(--oad-color-surface-sunken, var(--oad-ui-raised));
  --oad-ui-text: var(--oad-color-text, #1b1f24);
  --oad-ui-muted: var(--oad-color-text-muted, #59616b);
  --oad-ui-outline: var(--oad-color-outline, #7b838d);
  --oad-ui-border: var(--oad-color-border, var(--oad-ui-outline));
  --oad-ui-accent: var(--oad-color-accent, #2a5bd7);
  --oad-ui-on-accent: var(--oad-color-on-accent, #ffffff);
  --oad-ui-focus: var(--oad-color-focus, var(--oad-ui-accent));
  --oad-ui-info: var(--oad-color-info, #1f6fb2);
  --oad-ui-success: var(--oad-color-success, #1e7a46);
  --oad-ui-warning: var(--oad-color-warning, #965500);
  --oad-ui-danger: var(--oad-color-danger, #c0352b);
  --oad-ui-neutral: var(--oad-color-neutral, var(--oad-ui-muted));
  --oad-ui-s: var(--oad-space-small, 8px);
  --oad-ui-m: var(--oad-space-medium, 16px);
  --oad-ui-l: var(--oad-space-large, 32px);
  --oad-ui-r-s: var(--oad-radius-small, 4px);
  --oad-ui-r-m: var(--oad-radius-medium, 8px);
  --oad-ui-r-l: var(--oad-radius-large, 16px);
  --oad-ui-quick: var(--oad-motion-quick, 120ms);
  --oad-ui-standard: var(--oad-motion-standard, 200ms);
  --oad-ui-family: var(--oad-type-body-family, system-ui, sans-serif);
  --oad-ui-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.oad-root {
  position: relative;
  box-sizing: border-box;
  min-width: 0;
  color: var(--oad-ui-text);
  background: var(--oad-ui-surface);
  font-family: var(--oad-ui-family);
  font-size: var(--oad-type-body-size, 16px);
  font-weight: var(--oad-type-body-weight, 400);
  line-height: var(--oad-type-body-line-height, 1.5);
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
  overflow-wrap: anywhere;
  color-scheme: light;
}
.oad-root[data-mode="dark"] { color-scheme: dark; }
.oad-root *, .oad-root *::before, .oad-root *::after { box-sizing: inherit; }
.oad-root :where(h1, h2, h3, h4, h5, h6, p, ul, ol, dl, dd, figure, blockquote, fieldset, pre) { margin: 0; }
.oad-root :where(ul, ol) { padding-inline-start: 1.25em; }
.oad-root :where(fieldset) { padding: 0; border: 0; min-width: 0; }
.oad-root :where(legend) { padding: 0; }
.oad-root :where(button, input, select, textarea) { font: inherit; color: inherit; }
.oad-root :where(code, kbd, samp, pre) { font-family: var(--oad-ui-mono); font-size: 0.9em; }
.oad-root :where(a) { color: var(--oad-ui-accent); text-decoration: underline; text-underline-offset: 0.15em; }
.oad-root :where(:focus-visible) { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root :where(h1, h2, h3, h4, h5, h6)[tabindex="-1"]:focus { outline: none; }
.oad-root :where([hidden]) { display: none !important; }

/* Regions */
:host { display: block; }
.oad-root { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 100%; }
.oad-root .oad-app { position: relative; z-index: 0; isolation: isolate; contain: layout paint; flex: 1 1 auto; min-height: 0; }
.oad-root[data-dialogs="contained"] { height: 100%; overflow: hidden; }
.oad-root[data-dialogs="contained"] .oad-app { overflow: auto; }
.oad-root .oad-app[inert] { user-select: none; }
.oad-root .oad-layer { position: relative; z-index: 1; }

/* Type */
.oad-root .oad-h1 { font-family: var(--oad-type-heading1-family, var(--oad-ui-family)); font-size: var(--oad-type-heading1-size, 28px); font-weight: var(--oad-type-heading1-weight, 700); line-height: var(--oad-type-heading1-line-height, 1.2); }
.oad-root .oad-h2 { font-family: var(--oad-type-heading2-family, var(--oad-ui-family)); font-size: var(--oad-type-heading2-size, 22px); font-weight: var(--oad-type-heading2-weight, 600); line-height: var(--oad-type-heading2-line-height, 1.25); }
.oad-root .oad-h3 { font-family: var(--oad-type-heading3-family, var(--oad-ui-family)); font-size: var(--oad-type-heading3-size, 18px); font-weight: var(--oad-type-heading3-weight, 600); line-height: var(--oad-type-heading3-line-height, 1.3); }
.oad-root .oad-h4 { font-size: var(--oad-type-emphasis-size, 16px); font-weight: var(--oad-type-emphasis-weight, 600); line-height: var(--oad-type-emphasis-line-height, 1.5); }
.oad-root .oad-caption, .oad-root .oad-small { font-size: var(--oad-type-caption-size, 13px); line-height: var(--oad-type-caption-line-height, 1.4); }
.oad-root .oad-muted { color: var(--oad-ui-muted); }
.oad-root .oad-strong { font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-figure { font-size: var(--oad-type-figure-size, 32px); font-weight: var(--oad-type-figure-weight, 600); line-height: var(--oad-type-figure-line-height, 1.1); }
.oad-root .oad-mono { font-family: var(--oad-ui-mono); font-size: 0.875em; }
.oad-root .oad-id { font-family: var(--oad-ui-mono); font-size: 0.875em; padding: 0 0.3em; border-radius: var(--oad-ui-r-s); background: var(--oad-ui-sunken); border: 1px solid var(--oad-ui-border); overflow-wrap: anywhere; }
.oad-root .oad-visually-hidden { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

/* Layout */
.oad-root .oad-page { width: 100%; max-width: 60rem; margin: 0 auto; padding: var(--oad-ui-l) var(--oad-ui-m); }
.oad-root .oad-pad { padding: var(--oad-ui-m); }
.oad-root .oad-stack { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-stack--small { gap: var(--oad-ui-s); }
.oad-root .oad-stack--large { gap: var(--oad-ui-l); }
.oad-root .oad-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--oad-ui-s); min-width: 0; }
.oad-root .oad-spread { justify-content: space-between; }
.oad-root .oad-grow { flex: 1 1 auto; min-width: 0; }

/* Buttons */
.oad-root .oad-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: var(--oad-ui-s);
  min-height: 44px; min-width: 44px; padding: 0 var(--oad-ui-m);
  border: 1px solid var(--oad-ui-outline); border-radius: var(--oad-ui-r-m);
  background: var(--oad-ui-surface); color: var(--oad-ui-text);
  font-weight: var(--oad-type-emphasis-weight, 600); line-height: 1.2; text-align: center;
  cursor: pointer;
  transition: background-color var(--oad-ui-quick) ease, border-color var(--oad-ui-quick) ease, box-shadow var(--oad-ui-quick) ease;
}
.oad-root .oad-btn:hover { background: var(--oad-ui-sunken); }
.oad-root .oad-btn:active { box-shadow: inset 0 0 0 1px var(--oad-ui-outline); }
.oad-root .oad-btn:disabled, .oad-root .oad-btn[aria-disabled="true"] { cursor: not-allowed; opacity: 0.55; }
.oad-root .oad-btn--primary { background: var(--oad-ui-accent); border-color: var(--oad-ui-accent); color: var(--oad-ui-on-accent); }
.oad-root .oad-btn--primary:hover { background: var(--oad-ui-accent); box-shadow: inset 0 0 0 100vmax rgba(0, 0, 0, 0.12); }
.oad-root .oad-btn--danger { background: var(--oad-ui-danger); border-color: var(--oad-ui-danger); color: var(--oad-ui-on-accent); }
.oad-root .oad-btn--quiet { border-color: transparent; background: transparent; color: var(--oad-ui-accent); }
.oad-root .oad-btn--quiet:hover { background: var(--oad-ui-sunken); }
.oad-root .oad-btn--small { min-height: 36px; padding: 0 var(--oad-ui-s); font-size: var(--oad-type-caption-size, 13px); }
.oad-root .oad-icon-btn { min-width: 44px; padding: 0; }

/* Fields */
.oad-root .oad-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.oad-root .oad-label { font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-input, .oad-root .oad-select {
  min-height: 44px; width: 100%; max-width: 100%; padding: 0 var(--oad-ui-s);
  border: 1px solid var(--oad-ui-outline); border-radius: var(--oad-ui-r-m);
  background: var(--oad-ui-surface); color: var(--oad-ui-text);
}
.oad-root textarea.oad-input { padding: var(--oad-ui-s); min-height: 6em; }
.oad-root .oad-input[aria-invalid="true"] { border-color: var(--oad-ui-danger); border-width: 2px; }
.oad-root .oad-help { color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); }
.oad-root .oad-error { color: var(--oad-ui-danger); font-size: var(--oad-type-caption-size, 13px); }
.oad-root input[type="checkbox"], .oad-root input[type="radio"] { accent-color: var(--oad-ui-accent); width: 20px; height: 20px; margin: 0; flex: none; }
.oad-root .oad-check { display: flex; align-items: flex-start; gap: var(--oad-ui-s); min-height: 44px; padding: 6px 0; cursor: pointer; }
.oad-root .oad-check > input { margin-top: 2px; }

/* Cards and notices */
.oad-root .oad-card { background: var(--oad-ui-raised); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-l); padding: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-notice { display: flex; gap: var(--oad-ui-s); align-items: flex-start; padding: var(--oad-ui-s) var(--oad-ui-m); border-radius: var(--oad-ui-r-m); border: 1px solid var(--oad-ui-border); border-inline-start: 4px solid var(--oad-ui-info); background: var(--oad-ui-sunken); }
.oad-root .oad-notice--warning { border-inline-start-color: var(--oad-ui-warning); }
.oad-root .oad-notice--danger { border-inline-start-color: var(--oad-ui-danger); }
.oad-root .oad-notice--success { border-inline-start-color: var(--oad-ui-success); }
.oad-root .oad-notice-mark { flex: none; font-weight: 700; }
.oad-root .oad-badge {
  display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px;
  border: 1px solid currentColor; border-radius: 999px;
  font-size: var(--oad-type-caption-size, 13px); line-height: 1.5; font-weight: var(--oad-type-emphasis-weight, 600);
  color: var(--oad-ui-neutral); white-space: nowrap;
}
.oad-root .oad-badge--info { color: var(--oad-ui-info); }
.oad-root .oad-badge--success { color: var(--oad-ui-success); }
.oad-root .oad-badge--warning { color: var(--oad-ui-warning); }
.oad-root .oad-badge--danger { color: var(--oad-ui-danger); }
.oad-root .oad-badge--accent { color: var(--oad-ui-accent); }

/* What an app says about itself: always labelled, quoted and set apart from host text. */
.oad-root .oad-claim { margin: 0; padding: var(--oad-ui-s) var(--oad-ui-m); border-inline-start: 3px dashed var(--oad-ui-outline); background: var(--oad-ui-sunken); border-radius: 0 var(--oad-ui-r-m) var(--oad-ui-r-m) 0; min-width: 0; }
.oad-root .oad-claim-label { display: block; color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); font-weight: var(--oad-type-emphasis-weight, 600); margin-bottom: 2px; }
.oad-root .oad-claim-text { font-style: italic; white-space: pre-line; unicode-bidi: isolate; }
.oad-root .oad-claim-inline { font-style: italic; unicode-bidi: isolate; }
.oad-root .oad-claim-note { display: block; margin-top: 4px; color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); }

/* Dialogs */
.oad-root .oad-dialog {
  display: flex; flex-direction: column;
  width: min(42rem, calc(100vw - 2 * var(--oad-ui-s)));
  max-height: calc(100dvh - 2 * var(--oad-ui-s));
  margin: auto; padding: 0;
  border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-l);
  background: var(--oad-ui-surface); color: var(--oad-ui-text);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28), 0 2px 8px rgba(0, 0, 0, 0.12);
  overflow: hidden;
}
.oad-root .oad-dialog:not([open]) { display: none; }
.oad-root .oad-dialog::backdrop { background: rgba(10, 14, 20, 0.55); }
.oad-root .oad-dialog-head { display: flex; align-items: flex-start; gap: var(--oad-ui-s); padding: var(--oad-ui-m) var(--oad-ui-m) var(--oad-ui-s); border-bottom: 1px solid var(--oad-ui-border); }
.oad-root .oad-dialog-head > .oad-grow { padding-top: 6px; }
.oad-root .oad-dialog-body { flex: 1 1 auto; overflow: auto; padding: var(--oad-ui-m); overscroll-behavior: contain; }
.oad-root .oad-dialog-foot { display: flex; flex-wrap: wrap; gap: var(--oad-ui-s); justify-content: flex-end; align-items: center; padding: var(--oad-ui-s) var(--oad-ui-m) var(--oad-ui-m); border-top: 1px solid var(--oad-ui-border); background: var(--oad-ui-surface); }
.oad-root .oad-dialog-foot > .oad-dialog-status { flex: 1 1 100%; }
.oad-root .oad-host-mark { display: inline-flex; align-items: center; gap: 6px; color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-host-mark::before { content: ""; width: 10px; height: 10px; border-radius: 2px; background: var(--oad-ui-accent); flex: none; }
.oad-root[data-dialogs="contained"] .oad-layer { position: absolute; inset: 0; display: none; padding: var(--oad-ui-s); background: rgba(10, 14, 20, 0.55); overflow: auto; }
.oad-root[data-dialogs="contained"] .oad-layer[data-active] { display: flex; align-items: center; justify-content: center; }
.oad-root[data-dialogs="contained"] .oad-dialog { position: relative; inset: auto; width: min(42rem, 100%); max-height: 100%; }

/* Permission sheet and confirmation */
.oad-root .oad-requests { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: var(--oad-ui-m); }
.oad-root .oad-request { border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-l); padding: var(--oad-ui-m); background: var(--oad-ui-raised); display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-request[data-attention] { border-color: var(--oad-ui-danger); box-shadow: 0 0 0 1px var(--oad-ui-danger); }
.oad-root .oad-request-head { display: flex; flex-direction: column; gap: 6px; }
.oad-root .oad-facts { display: grid; grid-template-columns: minmax(7rem, max-content) 1fr; gap: 6px var(--oad-ui-m); margin: 0; }
.oad-root .oad-facts > dt { color: var(--oad-ui-muted); font-weight: var(--oad-type-emphasis-weight, 600); font-size: var(--oad-type-caption-size, 13px); padding-top: 2px; }
.oad-root .oad-facts > dd { margin: 0; min-width: 0; }
.oad-root .oad-scopes { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.oad-root .oad-scope { display: flex; gap: var(--oad-ui-s); align-items: flex-start; }
.oad-root .oad-choice { display: grid; grid-template-columns: 1fr 1fr; gap: var(--oad-ui-s); }
.oad-root .oad-choice > legend { grid-column: 1 / -1; margin-bottom: 4px; font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-choice-option { display: flex; align-items: center; gap: var(--oad-ui-s); min-height: 44px; padding: 0 var(--oad-ui-m); border: 1px solid var(--oad-ui-outline); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); cursor: pointer; font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-choice-option:has(input:checked) { border-color: var(--oad-ui-accent); box-shadow: inset 0 0 0 1px var(--oad-ui-accent); }
.oad-root .oad-choice-option:has(input:focus-visible) { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root .oad-values { display: grid; grid-template-columns: minmax(6rem, max-content) 1fr; gap: 4px var(--oad-ui-m); margin: 0; padding: var(--oad-ui-s) var(--oad-ui-m); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-sunken); }
.oad-root .oad-values > dt { font-family: var(--oad-ui-mono); font-size: 0.875em; color: var(--oad-ui-muted); }
.oad-root .oad-values > dd { margin: 0; white-space: pre-wrap; min-width: 0; }

/* Explanation, report and audit */
.oad-root .oad-view { display: flex; flex-direction: column; gap: var(--oad-ui-l); min-width: 0; }
.oad-root .oad-view > header { display: flex; flex-direction: column; gap: var(--oad-ui-s); }
.oad-root .oad-section { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-section-head { display: flex; align-items: baseline; gap: var(--oad-ui-s); flex-wrap: wrap; padding-bottom: 4px; border-bottom: 1px solid var(--oad-ui-border); }
.oad-root .oad-count { color: var(--oad-ui-muted); font-weight: 400; }
.oad-root .oad-entries { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: var(--oad-ui-s); }
.oad-root .oad-entry { display: flex; flex-direction: column; gap: var(--oad-ui-s); padding: var(--oad-ui-m); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-raised); min-width: 0; }
.oad-root .oad-lines { display: flex; flex-direction: column; gap: 4px; margin: 0; }
.oad-root .oad-lines .oad-lines { margin-top: 4px; }
.oad-root .oad-name { font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-literal { font-family: var(--oad-ui-mono); font-size: 0.9em; }
.oad-root q.oad-literal, .oad-root q.oad-claim-inline { quotes: "\\201C" "\\201D"; }
.oad-root .oad-formula { font-family: var(--oad-ui-mono); font-size: 0.875em; padding: 0 0.3em; border-radius: var(--oad-ui-r-s); background: var(--oad-ui-sunken); }
.oad-root .oad-pointer { color: var(--oad-ui-muted); font-family: var(--oad-ui-mono); font-size: var(--oad-type-caption-size, 13px); }
.oad-root details > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; gap: var(--oad-ui-s); font-weight: var(--oad-type-emphasis-weight, 600); list-style: none; }
.oad-root details > summary::-webkit-details-marker { display: none; }
.oad-root details > summary::before { content: "\\25B8"; flex: none; width: 1em; color: var(--oad-ui-muted); }
.oad-root details[open] > summary::before { content: "\\25BE"; }
.oad-root .oad-audit details > summary { min-height: 32px; }
.oad-root .oad-audit .oad-entry { gap: 4px; }
.oad-root .oad-status-mark { display: inline-flex; align-items: center; justify-content: center; width: 1.5em; height: 1.5em; border-radius: 999px; border: 1px solid currentColor; font-size: 0.8em; font-weight: 700; flex: none; }
.oad-root .oad-tone-danger { color: var(--oad-ui-danger); }
.oad-root .oad-tone-warning { color: var(--oad-ui-warning); }
.oad-root .oad-tone-success { color: var(--oad-ui-success); }
.oad-root .oad-tone-info { color: var(--oad-ui-info); }
.oad-root .oad-audit-meta { display: flex; flex-wrap: wrap; gap: 4px var(--oad-ui-m); align-items: baseline; }
.oad-root .oad-redacted { display: inline-block; padding: 0 6px; border: 1px dashed var(--oad-ui-outline); border-radius: var(--oad-ui-r-s); color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); font-style: normal; }
.oad-root .oad-chain { list-style: none; margin: 0; padding: 0 0 0 var(--oad-ui-m); border-inline-start: 2px solid var(--oad-ui-border); display: flex; flex-direction: column; gap: var(--oad-ui-s); }

/* App surface: the painter's own frame inside the app region. Tokens of the app's design are set on it. */
.oad-root .oad-surface {
  position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 100%; min-width: 0;
  color: var(--oad-ui-text); background: var(--oad-ui-surface);
  font-family: var(--oad-ui-family); font-size: var(--oad-type-body-size, 16px); font-weight: var(--oad-type-body-weight, 400); line-height: var(--oad-type-body-line-height, 1.5);
  color-scheme: light;
}
.oad-root .oad-surface[data-mode="dark"] { color-scheme: dark; }
.oad-root .oad-surface-main { width: 100%; max-width: 68rem; margin: 0 auto; padding: var(--oad-ui-m) var(--oad-ui-m) var(--oad-ui-l); display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-surface-bar { display: flex; align-items: center; gap: var(--oad-ui-s); flex-wrap: wrap; min-width: 0; }
.oad-root .oad-surface-back { margin-inline-start: calc(-1 * var(--oad-ui-s)); padding-inline: var(--oad-ui-s) var(--oad-ui-m); }
.oad-root .oad-surface-title { flex: 1 1 auto; min-width: 0; font-size: var(--oad-type-heading1-size, 28px); font-weight: var(--oad-type-heading1-weight, 700); line-height: var(--oad-type-heading1-line-height, 1.2); }
.oad-root .oad-surface-notes { color: var(--oad-ui-muted); }
.oad-root .oad-surface-notes > summary { min-height: 32px; font-weight: 400; }
.oad-root .oad-surface-messages { display: flex; flex-direction: column; gap: var(--oad-ui-s); }
.oad-root .oad-surface-messages:empty { display: none; }
.oad-root .oad-surface-message { align-items: center; }
.oad-root .oad-surface-content { display: flex; flex-direction: column; min-width: 0; }
.oad-root .oad-surface-overlays { position: absolute; inset: 0; pointer-events: none; }
.oad-root .oad-surface-overlays:empty { display: none; }
.oad-root [data-oad-pending] { cursor: progress; }
.oad-root .oad-icon { width: 1.25em; height: 1.25em; flex: none; vertical-align: -0.25em; }
.oad-root .oad-icon--directional:dir(rtl) { transform: scaleX(-1); }
.oad-root .oad-placeholder { display: flex; align-items: center; gap: var(--oad-ui-s); padding: var(--oad-ui-s) var(--oad-ui-m); min-height: 44px; border: 1px dashed var(--oad-ui-outline); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-sunken); color: var(--oad-ui-muted); min-width: 0; }
.oad-root .oad-placeholder-text { display: flex; flex-wrap: wrap; gap: 0 0.3em; }

/* Layout controls */
.oad-root .oad-c-stack { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-stack[data-gap="small"] { gap: var(--oad-ui-s); }
.oad-root .oad-c-stack[data-gap="large"] { gap: var(--oad-ui-l); }
.oad-root .oad-c-stack[data-align="start"] { align-items: flex-start; }
.oad-root .oad-c-stack[data-align="center"] { align-items: center; }
.oad-root .oad-c-stack[data-align="end"] { align-items: flex-end; }
.oad-root .oad-c-stack[data-align="stretch"] { align-items: stretch; }
.oad-root :is(.oad-c-stack[data-direction="vertical"][data-align="stretch"], .oad-c-group-body, .oad-c-form-body, .oad-c-tabpanel, .oad-c-dialog-body, .oad-surface-content, .oad-c-list-item) > :is(.oad-c-button, .oad-c-badge, .oad-c-link) { align-self: flex-start; }
.oad-root .oad-c-stack[data-direction="horizontal"] { flex-direction: row; flex-wrap: wrap; }
.oad-root .oad-c-stack[data-direction="horizontal"] > * { min-width: 0; }
.oad-root .oad-c-stack[data-direction="horizontal"] > :is(.oad-field, .oad-c-choice, .oad-c-multichoice, .oad-c-form, .oad-c-text) { flex: 1 1 14rem; }
.oad-root .oad-c-stack[data-direction="horizontal"][data-align="stretch"] { align-items: flex-end; }
.oad-root .oad-c-grid {
  --oad-grid-gap: var(--oad-ui-m);
  display: grid; gap: var(--oad-grid-gap); min-width: 0;
  grid-template-columns: repeat(auto-fit, minmax(max(10rem, calc((100% - (var(--oad-grid-columns, 2) - 1) * var(--oad-grid-gap)) / var(--oad-grid-columns, 2))), 1fr));
}
.oad-root .oad-c-grid[data-gap="small"] { --oad-grid-gap: var(--oad-ui-s); }
.oad-root .oad-c-grid[data-gap="large"] { --oad-grid-gap: var(--oad-ui-l); }
.oad-root .oad-c-grid > * { min-width: 0; }
.oad-root .oad-c-group { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-group[data-emphasis="medium"], .oad-root .oad-c-group[data-emphasis="high"] { padding: var(--oad-ui-m); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-l); background: var(--oad-ui-raised); }
.oad-root .oad-c-group[data-emphasis="high"] { border-inline-start: 4px solid var(--oad-ui-accent); }
.oad-root .oad-c-group .oad-c-group[data-emphasis="medium"] { background: var(--oad-ui-surface); }
.oad-root .oad-c-group-head { display: flex; flex-direction: column; gap: 2px; }
.oad-root .oad-c-group-description { font-size: var(--oad-type-caption-size, 13px); line-height: var(--oad-type-caption-line-height, 1.4); }
.oad-root .oad-c-group-body { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-tabs { display: flex; flex-direction: column; min-width: 0; }
.oad-root .oad-c-tablist { display: flex; gap: 4px; border-bottom: 1px solid var(--oad-ui-border); overflow-x: auto; }
.oad-root .oad-c-tab { min-height: 44px; padding: 0 var(--oad-ui-m); border: 0; border-bottom: 3px solid transparent; background: transparent; color: var(--oad-ui-muted); font-weight: var(--oad-type-emphasis-weight, 600); cursor: pointer; white-space: nowrap; }
.oad-root .oad-c-tab:hover { color: var(--oad-ui-text); }
.oad-root .oad-c-tab[aria-selected="true"] { color: var(--oad-ui-text); border-bottom-color: var(--oad-ui-accent); }
.oad-root .oad-c-tab:focus-visible { outline-offset: -2px; }
.oad-root .oad-c-tabpanel { padding-top: var(--oad-ui-m); display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-divider { border-top: 1px solid var(--oad-ui-border); margin: var(--oad-ui-s) 0; }
.oad-root .oad-c-divider[data-labelled] { border: 0; display: flex; align-items: center; gap: var(--oad-ui-s); color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); }
.oad-root .oad-c-divider[data-labelled]::before, .oad-root .oad-c-divider[data-labelled]::after { content: ""; flex: 1 1 0; border-top: 1px solid var(--oad-ui-border); }
.oad-root .oad-c-dialog-overlay { position: absolute; inset: 0; pointer-events: auto; padding: var(--oad-ui-l) var(--oad-ui-s); background: rgba(10, 14, 20, 0.5); }
.oad-root .oad-c-dialog { position: sticky; top: var(--oad-ui-m); margin: 0 auto; width: min(36rem, 100%); max-height: calc(100vh - 2 * var(--oad-ui-l)); overflow: auto; display: flex; flex-direction: column; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-l); background: var(--oad-ui-surface); color: var(--oad-ui-text); box-shadow: 0 16px 48px rgba(0, 0, 0, 0.25); }
.oad-root .oad-c-dialog-head { display: flex; align-items: flex-start; gap: var(--oad-ui-s); padding: var(--oad-ui-m) var(--oad-ui-m) 0; }
.oad-root .oad-c-dialog-head > h2 { padding-top: 8px; }
.oad-root .oad-c-dialog-body { padding: var(--oad-ui-m); }

/* Content controls */
.oad-root .oad-c-text { white-space: pre-line; min-width: 0; }
.oad-root .oad-c-text[data-style="caption"] { color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); line-height: var(--oad-type-caption-line-height, 1.4); }
.oad-root .oad-c-text[data-style="emphasis"] { font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-c-heading { min-width: 0; }
.oad-root .oad-c-image { min-width: 0; }
.oad-root .oad-c-image > img { display: block; max-width: 100%; height: auto; border-radius: var(--oad-ui-r-m); background: var(--oad-ui-sunken); object-fit: contain; }
.oad-root .oad-c-image[data-fit="cover"] > img { object-fit: cover; }
.oad-root .oad-c-image[data-size="small"] > img { width: 64px; height: 64px; }
.oad-root .oad-c-image[data-size="medium"] > img { width: min(100%, 12rem); aspect-ratio: 4 / 3; }
.oad-root .oad-c-image[data-size="large"] > img { width: min(100%, 24rem); aspect-ratio: 4 / 3; }
.oad-root .oad-c-image[data-size="fill"] > img { width: 100%; }
.oad-root .oad-c-image-alt { display: flex; align-items: center; gap: var(--oad-ui-s); min-height: 44px; padding: var(--oad-ui-s) var(--oad-ui-m); border: 1px dashed var(--oad-ui-outline); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-sunken); color: var(--oad-ui-muted); }
.oad-root .oad-c-image[data-size="small"] > .oad-c-image-alt { width: 64px; height: 64px; min-height: 0; padding: 4px; font-size: 11px; overflow: hidden; }
.oad-root .oad-c-icon { display: inline-flex; align-items: center; }
.oad-root .oad-badge-mark { font-weight: 700; }
.oad-root .oad-c-badge { align-self: flex-start; }
.oad-root .oad-c-stat { display: flex; flex-direction: column; gap: 4px; padding: var(--oad-ui-m); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-raised); min-width: 0; }
.oad-root .oad-c-group .oad-c-stat { background: var(--oad-ui-surface); }
.oad-root .oad-c-stat-label { color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-c-stat-value { font-variant-numeric: tabular-nums; }
.oad-root .oad-c-stat-trend { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 4px; font-size: var(--oad-type-caption-size, 13px); color: var(--oad-ui-muted); font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-c-stat-trend[data-sentiment="positive"] { color: var(--oad-ui-success); }
.oad-root .oad-c-stat-trend[data-sentiment="negative"] { color: var(--oad-ui-danger); }
.oad-root .oad-c-progress { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.oad-root .oad-c-progress-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 var(--oad-ui-s); }
.oad-root .oad-c-progress-label { font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-c-progress-amount { font-variant-numeric: tabular-nums; }
.oad-root .oad-c-progress-bar { -webkit-appearance: none; appearance: none; display: block; width: 100%; height: 12px; border: 1px solid var(--oad-ui-outline); border-radius: 999px; background: var(--oad-ui-sunken); overflow: hidden; color: var(--oad-ui-accent); accent-color: var(--oad-ui-accent); }
.oad-root .oad-c-progress-bar::-webkit-progress-bar { background: var(--oad-ui-sunken); }
.oad-root .oad-c-progress-bar::-webkit-progress-value { background: var(--oad-ui-accent); border-radius: 999px; }
.oad-root .oad-c-progress-bar::-moz-progress-bar { background: var(--oad-ui-accent); border-radius: 999px; }
.oad-root .oad-notice--neutral { border-inline-start-color: var(--oad-ui-neutral); }
.oad-root .oad-c-alert { align-items: flex-start; }
.oad-root .oad-c-alert-icon { display: inline-flex; padding-top: 2px; color: var(--oad-ui-info); }
.oad-root .oad-notice--success .oad-c-alert-icon { color: var(--oad-ui-success); }
.oad-root .oad-notice--warning .oad-c-alert-icon { color: var(--oad-ui-warning); }
.oad-root .oad-notice--danger .oad-c-alert-icon { color: var(--oad-ui-danger); }
.oad-root .oad-notice--neutral .oad-c-alert-icon { color: var(--oad-ui-neutral); }
.oad-root .oad-c-alert-message { margin-top: 2px; }

/* Inputs */
.oad-root .oad-required { font-weight: 400; color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); }
.oad-root .oad-error-mark { display: inline-flex; align-items: center; justify-content: center; width: 1.3em; height: 1.3em; border-radius: 999px; border: 1px solid currentColor; font-weight: 700; font-size: 0.85em; }
.oad-root .oad-error { font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-c-input-box { display: flex; align-items: center; min-height: 44px; border: 1px solid var(--oad-ui-outline); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); min-width: 0; }
.oad-root .oad-c-input-box > .oad-input { border: 0; min-height: 42px; flex: 1 1 auto; min-width: 0; background: transparent; }
.oad-root .oad-c-input-box > .oad-input:focus-visible { outline: none; }
.oad-root .oad-c-input-box:focus-within { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root .oad-c-input-box:has(> [aria-invalid="true"]) { border-color: var(--oad-ui-danger); border-width: 2px; }
.oad-root .oad-c-adorn { padding-inline: var(--oad-ui-s) 0; color: var(--oad-ui-muted); font-weight: var(--oad-type-emphasis-weight, 600); white-space: nowrap; }
.oad-root .oad-c-adorn + .oad-input { padding-inline-start: 4px; }
.oad-root .oad-input + .oad-c-adorn { padding-inline: 0 var(--oad-ui-s); }
.oad-root .oad-c-number { font-variant-numeric: tabular-nums; }
.oad-root .oad-input:disabled, .oad-root .oad-select:disabled, .oad-root .oad-c-input-box:has(> :disabled) { opacity: 0.6; cursor: not-allowed; }
.oad-root .oad-c-switch { position: relative; display: inline-flex; align-items: center; gap: var(--oad-ui-s); min-height: 44px; cursor: pointer; align-self: flex-start; max-width: 100%; }
.oad-root input.oad-c-switch-input { position: absolute; inset-inline-start: 0; top: 50%; width: 46px; height: 28px; margin: -14px 0 0; opacity: 0; cursor: pointer; }
.oad-root .oad-c-switch-track { position: relative; flex: none; width: 46px; height: 28px; border-radius: 999px; border: 2px solid var(--oad-ui-outline); background: var(--oad-ui-sunken); transition: background-color var(--oad-ui-quick) ease, border-color var(--oad-ui-quick) ease; }
.oad-root .oad-c-switch-track::after { content: ""; position: absolute; top: 3px; inset-inline-start: 3px; width: 18px; height: 18px; border-radius: 999px; background: var(--oad-ui-outline); transition: inset-inline-start var(--oad-ui-quick) ease; }
.oad-root input.oad-c-switch-input:checked + .oad-c-switch-track { background: var(--oad-ui-accent); border-color: var(--oad-ui-accent); }
.oad-root input.oad-c-switch-input:checked + .oad-c-switch-track::after { inset-inline-start: 21px; background: var(--oad-ui-on-accent); }
.oad-root input.oad-c-switch-input:focus-visible + .oad-c-switch-track { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root input.oad-c-switch-input:disabled + .oad-c-switch-track { opacity: 0.55; }
.oad-root .oad-c-switch-label { min-width: 0; }
.oad-root .oad-c-switch:has(input:checked) .oad-c-switch-label { text-decoration: none; }
.oad-root .oad-c-options { display: flex; flex-direction: column; gap: 0; }
.oad-root .oad-c-choice-set > legend { margin-bottom: 2px; }
.oad-root .oad-c-option { padding: 4px 0; }
.oad-root .oad-c-option-text { display: flex; flex-direction: column; min-width: 0; }
.oad-root .oad-c-choice-set[aria-invalid="true"] .oad-c-options { border-inline-start: 3px solid var(--oad-ui-danger); padding-inline-start: var(--oad-ui-s); }
.oad-root .oad-select[aria-invalid="true"] { border-color: var(--oad-ui-danger); border-width: 2px; }
.oad-root .oad-c-range-row { display: flex; align-items: center; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-range { flex: 1 1 auto; min-width: 0; min-height: 44px; margin: 0; accent-color: var(--oad-ui-accent); }
.oad-root .oad-c-range-value { min-width: 4ch; text-align: end; font-variant-numeric: tabular-nums; font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-c-file-row { display: flex; flex-wrap: wrap; gap: var(--oad-ui-s); align-items: center; }
.oad-root .oad-c-files { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.oad-root .oad-c-file { display: flex; align-items: center; gap: var(--oad-ui-s); padding: 2px 2px 2px var(--oad-ui-s); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); min-width: 0; }
.oad-root .oad-c-file-name { font-weight: var(--oad-type-emphasis-weight, 600); }

/* Actions */
.oad-root .oad-c-form { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-form-body { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-form-actions { display: flex; flex-wrap: wrap; gap: var(--oad-ui-s); align-items: center; }
.oad-root .oad-c-form-summary { align-self: stretch; }
.oad-root .oad-c-button .oad-c-button-icon { display: inline-flex; }
.oad-root .oad-btn--caution { color: var(--oad-ui-danger); border-color: var(--oad-ui-danger); }
.oad-root .oad-btn--quiet.oad-btn--caution { border-color: transparent; }
.oad-root .oad-c-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; }
.oad-root .oad-link { color: var(--oad-ui-accent); text-decoration: underline; text-underline-offset: 0.15em; cursor: pointer; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0 0.25em; }
.oad-root .oad-link--none { color: var(--oad-ui-muted); text-decoration: none; cursor: default; }
.oad-root .oad-c-link-host { color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); text-decoration: none; }
.oad-root .oad-link .oad-icon { width: 1em; height: 1em; }

/* Collections */
.oad-root .oad-c-list { min-width: 0; }
.oad-root .oad-c-list-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); overflow: hidden; }
.oad-root .oad-c-list-item { display: flex; flex-direction: column; justify-content: center; gap: 4px; min-height: 44px; padding: 4px var(--oad-ui-m); border-top: 1px solid var(--oad-ui-border); min-width: 0; }
.oad-root .oad-c-list-item:first-child { border-top: 0; }
.oad-root .oad-c-list-item[data-selectable] { cursor: pointer; }
.oad-root .oad-c-list-item[data-selectable]:hover { background: var(--oad-ui-sunken); }
.oad-root .oad-c-list-item:focus-visible { outline-offset: -2px; }
.oad-root .oad-c-empty { padding: var(--oad-ui-m); border: 1px dashed var(--oad-ui-border); border-radius: var(--oad-ui-r-m); text-align: center; }
.oad-root .oad-c-table { display: flex; flex-direction: column; gap: var(--oad-ui-s); min-width: 0; container-type: inline-size; }
.oad-root .oad-c-table-wrap { overflow-x: auto; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); }
.oad-root .oad-c-table-grid { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
.oad-root .oad-c-table-caption { caption-side: top; text-align: start; padding: var(--oad-ui-s) var(--oad-ui-m); font-weight: var(--oad-type-emphasis-weight, 600); border-bottom: 1px solid var(--oad-ui-border); }
.oad-root .oad-c-table-grid :is(th, td) { padding: 6px var(--oad-ui-m); text-align: start; vertical-align: middle; border-bottom: 1px solid var(--oad-ui-border); }
.oad-root .oad-c-table-grid thead th { background: var(--oad-ui-sunken); color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); font-weight: var(--oad-type-emphasis-weight, 600); white-space: nowrap; height: 44px; padding-block: 0; }
.oad-root .oad-c-table-grid tbody tr:last-child > :is(th, td) { border-bottom: 0; }
.oad-root .oad-c-table-grid [data-numeric] { text-align: end; }
.oad-root .oad-c-table-grid td { min-height: 44px; }
.oad-root .oad-c-sort { display: inline-flex; align-items: center; gap: 4px; min-height: 44px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; font-weight: inherit; cursor: pointer; text-align: inherit; }
.oad-root .oad-c-sort:hover { color: var(--oad-ui-text); }
.oad-root .oad-c-sort-mark { font-size: 0.85em; }
.oad-root .oad-c-table-grid th[aria-sort="ascending"], .oad-root .oad-c-table-grid th[aria-sort="descending"] { color: var(--oad-ui-text); }
.oad-root .oad-c-pick-col { width: 44px; padding-inline-end: 0; }
.oad-root input.oad-c-row-pick { width: 22px; height: 22px; }
.oad-root .oad-c-table[data-selectable] tbody tr { cursor: pointer; }
.oad-root .oad-c-table[data-selectable] tbody tr:hover > td { background: var(--oad-ui-sunken); }
.oad-root .oad-c-table-grid tr[data-selected] > td { background: var(--oad-ui-sunken); }
.oad-root .oad-c-table-grid tr[data-selected] > td:first-child { box-shadow: inset 4px 0 0 var(--oad-ui-accent); }
.oad-root .oad-c-pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--oad-ui-s); }
.oad-root .oad-c-pager-text { color: var(--oad-ui-muted); font-variant-numeric: tabular-nums; }
@container (max-width: 36rem) {
  .oad-root .oad-c-table-wrap { overflow-x: visible; }
  .oad-root .oad-c-table-grid, .oad-root .oad-c-table-grid tbody, .oad-root .oad-c-table-grid caption { display: block; width: 100%; }
  .oad-root .oad-c-table-grid thead { display: block; }
  .oad-root .oad-c-table-grid thead tr { display: flex; flex-wrap: wrap; gap: 4px var(--oad-ui-s); padding: 4px var(--oad-ui-m); background: var(--oad-ui-sunken); border-bottom: 1px solid var(--oad-ui-border); }
  .oad-root .oad-c-table-grid thead th { display: none; }
  .oad-root .oad-c-table-grid thead th[data-sortable] { display: block; background: transparent; padding: 0; height: auto; border: 0; }
  .oad-root .oad-c-table-grid thead tr:not(:has(th[data-sortable])) { display: none; }
  .oad-root .oad-c-table-grid tbody tr { display: block; padding: var(--oad-ui-s) var(--oad-ui-m); border-bottom: 1px solid var(--oad-ui-border); }
  .oad-root .oad-c-table-grid tbody tr:last-child { border-bottom: 0; }
  .oad-root .oad-c-table-grid tbody td { display: flex; justify-content: space-between; align-items: center; gap: var(--oad-ui-m); padding: 2px 0; border: 0; min-height: 32px; text-align: end; }
  .oad-root .oad-c-table-grid tbody td::before { content: attr(data-label); flex: none; max-width: 45%; color: var(--oad-ui-muted); font-size: var(--oad-type-caption-size, 13px); font-weight: var(--oad-type-emphasis-weight, 600); text-align: start; }
  .oad-root .oad-c-table-grid tbody td:empty { display: none; }
  .oad-root .oad-c-table-grid tbody td.oad-c-pick-col { width: auto; }
  .oad-root .oad-c-table-grid tbody td.oad-c-pick-col::before { content: "Selected"; }
  .oad-root .oad-c-table-grid tr[data-selected] > td:first-child { box-shadow: none; }
  .oad-root .oad-c-table-grid tr[data-selected] { box-shadow: inset 4px 0 0 var(--oad-ui-accent); background: var(--oad-ui-sunken); }
  .oad-root .oad-c-pager { justify-content: space-between; }
}

/* Chart */
.oad-root .oad-c-chart { margin: 0; display: flex; flex-direction: column; gap: var(--oad-ui-s); padding: var(--oad-ui-m); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-l); background: var(--oad-ui-surface); min-width: 0; }
.oad-root .oad-c-chart-title { font-weight: var(--oad-type-emphasis-weight, 600); }
.oad-root .oad-c-legend { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px var(--oad-ui-m); font-size: var(--oad-type-caption-size, 13px); }
.oad-root .oad-c-legend > li { display: inline-flex; align-items: center; gap: 6px; }
.oad-root .oad-c-swatch { flex: none; width: 12px; height: 12px; border-radius: 2px; }
.oad-root .oad-c-swatch--circle { border-radius: 999px; }
.oad-root .oad-c-swatch--triangle { clip-path: polygon(50% 0, 100% 100%, 0 100%); border-radius: 0; }
.oad-root .oad-c-swatch--diamond { clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); border-radius: 0; }
.oad-root .oad-c-chart-plot { width: 100%; min-width: 0; border-radius: var(--oad-ui-r-s); }
.oad-root .oad-c-chart-svg { display: block; width: 100%; height: auto; overflow: visible; }
.oad-root .oad-c-chart-grid line { stroke: var(--oad-ui-border); stroke-width: 1; }
.oad-root .oad-c-chart-axis line { stroke: var(--oad-ui-outline); stroke-width: 1; }
.oad-root .oad-c-chart-tick { fill: var(--oad-ui-muted); font-size: 12px; font-family: var(--oad-ui-family); }
.oad-root .oad-c-line { fill: none; stroke-width: 2.5; stroke-linejoin: round; stroke-linecap: round; }
.oad-root .oad-c-area { opacity: 0.22; stroke: none; }
.oad-root .oad-c-mark { stroke: var(--oad-ui-surface); stroke-width: 1; }
.oad-root .oad-c-mark--active { stroke: var(--oad-ui-text); stroke-width: 3; }
.oad-root .oad-c-chart-plot[data-selectable] .oad-c-mark { cursor: pointer; }
.oad-root .oad-c-chart-hint { margin: 0; }
.oad-root .oad-c-chart-data > summary { min-height: 44px; font-weight: 400; color: var(--oad-ui-accent); }
.oad-root .oad-c-chart-table th[scope="row"] { font-weight: 400; color: var(--oad-ui-text); }

/* Canvas */
.oad-root .oad-c-canvas { min-width: 0; }
.oad-root .oad-c-canvas-frame { width: 100%; max-width: 48rem; margin: 0 auto; overflow: hidden; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); }
.oad-root .oad-c-canvas-board { display: block; width: 100%; height: 100%; touch-action: none; }
.oad-root .oad-c-canvas-board:focus-visible { outline: 3px solid var(--oad-ui-focus); outline-offset: -3px; }
.oad-root .oad-c-canvas[data-disabled] { opacity: 0.6; }

/* Narrow screens */
@media (max-width: 480px) {
  .oad-root .oad-facts, .oad-root .oad-values { grid-template-columns: 1fr; gap: 2px; }
  .oad-root .oad-facts > dd, .oad-root .oad-values > dd { margin-bottom: var(--oad-ui-s); }
  .oad-root .oad-choice { grid-template-columns: 1fr; }
  .oad-root .oad-dialog-foot { flex-direction: column; align-items: stretch; padding-inline: var(--oad-ui-s); }
  .oad-root .oad-dialog-foot > .oad-dialog-status:empty { display: none; }
  .oad-root .oad-dialog-foot > .oad-btn { width: 100%; }
  .oad-root .oad-dialog { width: calc(100vw - 2 * 4px); max-height: calc(100dvh - 2 * 4px); }
  .oad-root .oad-dialog-head, .oad-root .oad-dialog-body { padding-inline: var(--oad-ui-s); }
  .oad-root .oad-request { padding: var(--oad-ui-s); }
  .oad-root .oad-surface-main { padding: var(--oad-ui-s) var(--oad-ui-s) var(--oad-ui-l); }
  .oad-root .oad-c-group[data-emphasis="medium"], .oad-root .oad-c-group[data-emphasis="high"], .oad-root .oad-c-chart { padding: var(--oad-ui-s); }
  .oad-root .oad-c-dialog-overlay { padding: var(--oad-ui-s) 4px; }
}

@media (prefers-reduced-motion: reduce) {
  .oad-root *, .oad-root *::before, .oad-root *::after { transition-duration: 0s !important; animation-duration: 0s !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; }
}

@media (forced-colors: active) {
  .oad-root .oad-btn, .oad-root .oad-choice-option, .oad-root .oad-badge, .oad-root .oad-request { border-color: CanvasText; }
  .oad-root .oad-btn--primary { forced-color-adjust: none; background: Highlight; color: HighlightText; }
  .oad-root .oad-choice-option:has(input:checked) { outline: 2px solid Highlight; }
  .oad-root .oad-c-switch-track, .oad-root .oad-c-progress-bar, .oad-root .oad-c-input-box, .oad-root .oad-c-stat, .oad-root .oad-c-chart, .oad-root .oad-placeholder { border-color: CanvasText; }
  .oad-root input.oad-c-switch-input:checked + .oad-c-switch-track { background: Highlight; }
  .oad-root .oad-c-tab[aria-selected="true"] { border-bottom-color: Highlight; }
  .oad-root .oad-c-mark--active { stroke: Highlight; }
}
`;

const cache = new WeakMap<object, CSSStyleSheet>();

function constructable(win: typeof globalThis | undefined): CSSStyleSheet | undefined {
  const Ctor = (win as { CSSStyleSheet?: { new (): CSSStyleSheet; prototype: CSSStyleSheet } } | undefined)?.CSSStyleSheet;
  if (Ctor === undefined || typeof Ctor.prototype.replaceSync !== 'function') return undefined;
  const key = Ctor as object;
  let sheet = cache.get(key);
  if (sheet === undefined) {
    try {
      sheet = new Ctor();
      sheet.replaceSync(BASE_CSS);
    } catch {
      return undefined;
    }
    cache.set(key, sheet);
  }
  return sheet;
}

export interface StyleOptions {
  /** Nonce for the `<style>` fallback, for pages whose Content Security Policy needs one. */
  nonce?: string;
}

/**
 * Adds the base stylesheet to a shadow root or document: a shared
 * constructable stylesheet where supported, otherwise one `<style>` element
 * holding the static text above. Adding twice is harmless.
 */
export function adoptBaseStyles(target: ShadowRoot | Document, options: StyleOptions = {}): void {
  const doc = 'ownerDocument' in target && target.ownerDocument !== null ? target.ownerDocument : (target as Document);
  const win = (doc.defaultView ?? undefined) as typeof globalThis | undefined;
  const sheet = constructable(win);
  const adopter = target as unknown as { adoptedStyleSheets?: CSSStyleSheet[] };
  if (sheet !== undefined && Array.isArray(adopter.adoptedStyleSheets)) {
    if (!adopter.adoptedStyleSheets.includes(sheet)) adopter.adoptedStyleSheets = [...adopter.adoptedStyleSheets, sheet];
    return;
  }
  const container: ParentNode = 'host' in target ? target : (doc.head ?? doc.documentElement);
  for (const el of Array.from(container.children)) if (el.localName === 'style' && el.getAttribute('data-oad-base') !== null) return;
  const style = doc.createElement('style');
  style.setAttribute('data-oad-base', '');
  if (options.nonce !== undefined) style.setAttribute('nonce', options.nonce);
  style.textContent = BASE_CSS;
  container.insertBefore(style, container.firstChild);
}
