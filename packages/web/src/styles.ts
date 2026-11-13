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
.oad-root {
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
}

@media (prefers-reduced-motion: reduce) {
  .oad-root *, .oad-root *::before, .oad-root *::after { transition-duration: 0s !important; animation-duration: 0s !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; }
}

@media (forced-colors: active) {
  .oad-root .oad-btn, .oad-root .oad-choice-option, .oad-root .oad-badge, .oad-root .oad-request { border-color: CanvasText; }
  .oad-root .oad-btn--primary { forced-color-adjust: none; background: Highlight; color: HighlightText; }
  .oad-root .oad-choice-option:has(input:checked) { outline: 2px solid Highlight; }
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
