/**
 * The one static stylesheet of the host interface and of the controls built
 * on it. It is written only against custom properties (see theme.ts), with
 * the default design system's values as fallbacks, and every selector sits
 * under `.oad-root`, so it styles nothing outside the host root even when
 * mounted without a shadow root.
 *
 * The look is a calm data workspace: a cool ground behind white surfaces,
 * dark ink, one accent, pill buttons, generous radii, and hierarchy made
 * with type and space rather than boxes. What the look needs beyond the
 * tokens a design system defines (the ground behind cards, hairlines, tints,
 * shadows) is derived here from the tokens through the `--oad-ui-*`
 * aliases, so an app's own design system still gets a coherent result.
 *
 * One rule holds everywhere: nothing bordered sits directly inside
 * something bordered. A card (a group of high emphasis, or an in-app
 * dialog) draws the box; tables, lists, charts and drawings inside a card
 * drop their own.
 */
const RULES = `
.oad-root, .oad-root .oad-shell, .oad-root .oad-surface {
  --oad-ui-surface: var(--oad-color-surface, #ffffff);
  --oad-ui-text: var(--oad-color-text, #16181d);
  --oad-ui-muted: var(--oad-color-text-muted, #5b6270);
  --oad-ui-outline: var(--oad-color-outline, #868c97);
  --oad-ui-accent: var(--oad-color-accent, #0f6e6e);
  --oad-ui-on-accent: var(--oad-color-on-accent, #ffffff);
  --oad-ui-focus: var(--oad-color-focus, var(--oad-ui-accent));
  --oad-ui-info: var(--oad-color-info, #2456b8);
  --oad-ui-success: var(--oad-color-success, #1d6b45);
  --oad-ui-warning: var(--oad-color-warning, #8a5300);
  --oad-ui-danger: var(--oad-color-danger, #9c2f14);
  --oad-ui-neutral: var(--oad-color-neutral, var(--oad-ui-muted));
  /* Derived: the ground behind cards, hairlines, control borders, secondary ink, tints. */
  --oad-ui-ground: var(--oad-color-surface-sunken, color-mix(in srgb, var(--oad-ui-surface) 96%, var(--oad-ui-text)));
  --oad-ui-raised: var(--oad-color-surface-raised, var(--oad-ui-surface));
  --oad-ui-sunken: var(--oad-ui-ground);
  --oad-ui-border: var(--oad-color-border, color-mix(in srgb, var(--oad-ui-outline) 35%, var(--oad-ui-surface)));
  --oad-ui-hairline: color-mix(in srgb, var(--oad-ui-border) 62%, var(--oad-ui-surface));
  --oad-ui-control: color-mix(in srgb, var(--oad-ui-outline) 55%, var(--oad-ui-surface));
  --oad-ui-secondary: color-mix(in srgb, var(--oad-ui-text) 70%, var(--oad-ui-muted));
  --oad-ui-hover: color-mix(in srgb, var(--oad-ui-text) 4%, var(--oad-ui-surface));
  --oad-ui-press: color-mix(in srgb, var(--oad-ui-text) 8%, var(--oad-ui-surface));
  --oad-ui-track: color-mix(in srgb, var(--oad-ui-text) 11%, var(--oad-ui-surface));
  --oad-ui-tint: color-mix(in srgb, var(--oad-ui-accent) 10%, var(--oad-ui-surface));
  --oad-ui-tint-strong: color-mix(in srgb, var(--oad-ui-accent) 16%, var(--oad-ui-surface));
  --oad-ui-on-tint: color-mix(in srgb, var(--oad-ui-accent) 70%, var(--oad-ui-text));
  --oad-ui-tone-mix: 11%;
  --oad-ui-shadow: 0 1px 2px rgba(16, 18, 22, 0.05), 0 8px 24px rgba(16, 18, 22, 0.06);
  --oad-ui-shadow-high: 0 16px 48px rgba(16, 18, 22, 0.22), 0 2px 6px rgba(16, 18, 22, 0.08);
  --oad-ui-card-edge: transparent;
  --oad-ui-s: var(--oad-space-small, 8px);
  --oad-ui-m: var(--oad-space-medium, 16px);
  --oad-ui-l: var(--oad-space-large, 24px);
  --oad-ui-r-s: var(--oad-radius-small, 6px);
  --oad-ui-r-m: var(--oad-radius-medium, 8px);
  --oad-ui-r-l: var(--oad-radius-large, 20px);
  --oad-ui-r-box: calc(var(--oad-ui-r-m) * 1.5);
  --oad-ui-quick: var(--oad-motion-quick, 120ms);
  --oad-ui-standard: var(--oad-motion-standard, 200ms);
  --oad-ui-family: var(--oad-type-body-family, system-ui, sans-serif);
  --oad-ui-display: var(--oad-type-heading1-family, var(--oad-ui-family));
  --oad-ui-figure-family: var(--oad-type-figure-family, var(--oad-ui-display));
  --oad-ui-size: var(--oad-type-body-size, 15px);
  --oad-ui-small: var(--oad-type-caption-size, 13px);
  --oad-ui-label: calc(var(--oad-ui-small) - 1px);
  --oad-ui-strong: var(--oad-type-emphasis-weight, 600);
  --oad-ui-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  /* How far a field's box sits below the top of the field: its label's line and the gap under it. */
  --oad-ui-label-offset: calc((var(--oad-ui-size) - 1px) * 1.35 + 6px);
}
.oad-root[data-mode="dark"], .oad-root .oad-shell[data-mode="dark"], .oad-root .oad-surface[data-mode="dark"] {
  --oad-ui-hover: color-mix(in srgb, var(--oad-ui-text) 6%, var(--oad-ui-surface));
  --oad-ui-press: color-mix(in srgb, var(--oad-ui-text) 11%, var(--oad-ui-surface));
  --oad-ui-track: color-mix(in srgb, var(--oad-ui-text) 16%, var(--oad-ui-surface));
  --oad-ui-tint: color-mix(in srgb, var(--oad-ui-accent) 17%, var(--oad-ui-surface));
  --oad-ui-tint-strong: color-mix(in srgb, var(--oad-ui-accent) 24%, var(--oad-ui-surface));
  --oad-ui-tone-mix: 18%;
  --oad-ui-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 8px 24px rgba(0, 0, 0, 0.25);
  --oad-ui-shadow-high: 0 16px 48px rgba(0, 0, 0, 0.55), 0 2px 6px rgba(0, 0, 0, 0.3);
  --oad-ui-card-edge: var(--oad-ui-border);
}
.oad-root {
  position: relative;
  box-sizing: border-box;
  min-width: 0;
  color: var(--oad-ui-text);
  background: var(--oad-ui-surface);
  font-family: var(--oad-ui-family);
  font-size: var(--oad-ui-size);
  font-weight: var(--oad-type-body-weight, 400);
  line-height: var(--oad-type-body-line-height, 1.5);
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
  overflow-wrap: anywhere;
  color-scheme: light;
  -webkit-font-smoothing: antialiased;
}
.oad-root[data-mode="dark"] { color-scheme: dark; }
/* An embedded part that reads in its own direction carries the families written for that direction (theme.ts): the aliases and the text in it are taken from them. */
.oad-root [data-oad-region] {
  --oad-ui-family: var(--oad-type-body-family, system-ui, sans-serif);
  --oad-ui-display: var(--oad-type-heading1-family, var(--oad-ui-family));
  --oad-ui-figure-family: var(--oad-type-figure-family, var(--oad-ui-display));
  font-family: var(--oad-ui-family);
}
.oad-root *, .oad-root *::before, .oad-root *::after { box-sizing: inherit; }
.oad-root :where(h1, h2, h3, h4, h5, h6, p, ul, ol, dl, dd, figure, blockquote, fieldset, pre) { margin: 0; }
.oad-root :where(ul, ol) { padding-inline-start: 1.25em; }
.oad-root :where(fieldset) { padding: 0; border: 0; min-width: 0; }
.oad-root :where(legend) { padding: 0; }
.oad-root :where(button, input, select, textarea) { font: inherit; color: inherit; }
.oad-root :where(code, kbd, samp, pre) { font-family: var(--oad-ui-mono); font-size: 0.9em; }
.oad-root :where(a) { color: var(--oad-ui-accent); text-decoration: underline; text-underline-offset: 0.18em; text-decoration-thickness: 1px; }
.oad-root :where(a):hover { color: var(--oad-ui-on-tint); }
.oad-root :where(:focus-visible) { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root :where(h1, h2, h3, h4, h5, h6, [data-card-heading])[tabindex="-1"]:focus { outline: none; }
.oad-root :where([hidden]) { display: none !important; }

/* Regions */
:host { display: block; }
.oad-root { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 100%; }
.oad-root .oad-app { position: relative; z-index: 0; isolation: isolate; contain: layout paint; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.oad-root[data-dialogs="contained"] { height: 100%; overflow: hidden; }
.oad-root[data-dialogs="contained"] .oad-app { overflow: auto; }
.oad-root .oad-app[inert] { user-select: none; }
.oad-root .oad-layer { position: relative; z-index: 1; }

/* Type */
.oad-root .oad-h1 { font-family: var(--oad-type-heading1-family, var(--oad-ui-family)); font-size: var(--oad-type-heading1-size, 26px); font-weight: var(--oad-type-heading1-weight, 600); line-height: var(--oad-type-heading1-line-height, 1.2); letter-spacing: -0.01em; }
.oad-root .oad-h2 { font-family: var(--oad-type-heading2-family, var(--oad-ui-display)); font-size: var(--oad-type-heading2-size, 20px); font-weight: var(--oad-type-heading2-weight, 600); line-height: var(--oad-type-heading2-line-height, 1.3); }
.oad-root .oad-h3 { font-family: var(--oad-type-heading3-family, var(--oad-ui-display)); font-size: var(--oad-type-heading3-size, 17px); font-weight: var(--oad-type-heading3-weight, 600); line-height: var(--oad-type-heading3-line-height, 1.35); }
.oad-root .oad-h4 { font-size: var(--oad-type-emphasis-size, 15px); font-weight: var(--oad-ui-strong); line-height: var(--oad-type-emphasis-line-height, 1.5); }
.oad-root .oad-caption, .oad-root .oad-small { font-size: var(--oad-ui-small); line-height: var(--oad-type-caption-line-height, 1.4); }
.oad-root .oad-muted { color: var(--oad-ui-muted); }
.oad-root .oad-strong { font-weight: var(--oad-ui-strong); }
.oad-root .oad-figure { font-family: var(--oad-ui-figure-family); font-size: var(--oad-type-figure-size, 32px); font-weight: var(--oad-type-figure-weight, 600); line-height: var(--oad-type-figure-line-height, 1.1); font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
.oad-root .oad-mono { font-family: var(--oad-ui-mono); font-size: 0.875em; }
.oad-root .oad-id { font-family: var(--oad-ui-mono); font-size: 0.875em; padding: 0 0.3em; border-radius: var(--oad-ui-r-s); background: var(--oad-ui-ground); overflow-wrap: anywhere; }
.oad-root .oad-visually-hidden { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
/* Right to left, a negative margin would put it one pixel past the end of a box that scrolls. */
.oad-root .oad-visually-hidden:dir(rtl) { margin: 0; }

/* Layout */
.oad-root .oad-page { width: 100%; max-width: 60rem; margin: 0 auto; padding: var(--oad-ui-l) var(--oad-ui-m); }
.oad-root .oad-pad { padding: var(--oad-ui-m); }
.oad-root .oad-stack { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-stack--small { gap: var(--oad-ui-s); }
.oad-root .oad-stack--large { gap: var(--oad-ui-l); }
.oad-root .oad-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--oad-ui-s); min-width: 0; }
.oad-root .oad-spread { justify-content: space-between; }
.oad-root .oad-grow { flex: 1 1 auto; min-width: 0; }

/* Buttons: pills 44 high. Primary is filled with the accent, secondary is white with a border, quiet is text, destructive is the danger tone. */
.oad-root .oad-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 44px; min-width: 44px; padding: 0 20px;
  border: 1px solid var(--oad-ui-control); border-radius: 999px;
  background: var(--oad-ui-surface); color: var(--oad-ui-text);
  font-size: calc(var(--oad-ui-size) - 1px); font-weight: var(--oad-ui-strong); line-height: 1.2; text-align: center;
  cursor: pointer; white-space: nowrap;
  transition: background-color var(--oad-ui-quick) ease, border-color var(--oad-ui-quick) ease, box-shadow var(--oad-ui-quick) ease, color var(--oad-ui-quick) ease;
}
.oad-root .oad-btn .oad-icon { width: 18px; height: 18px; margin-inline-start: -4px; }
.oad-root .oad-btn:hover { background: var(--oad-ui-hover); border-color: var(--oad-ui-outline); }
.oad-root .oad-btn:active { background: var(--oad-ui-press); }
.oad-root .oad-btn:disabled, .oad-root .oad-btn[aria-disabled="true"] { cursor: not-allowed; opacity: 0.45; }
.oad-root .oad-btn:disabled:hover { background: var(--oad-ui-surface); border-color: var(--oad-ui-control); }
.oad-root .oad-btn--primary { background: var(--oad-ui-accent); border-color: var(--oad-ui-accent); color: var(--oad-ui-on-accent); }
.oad-root .oad-btn--primary:hover, .oad-root .oad-btn--primary:disabled:hover { background: var(--oad-ui-accent); border-color: var(--oad-ui-accent); box-shadow: inset 0 0 0 100vmax rgba(0, 0, 0, 0.14); }
.oad-root .oad-btn--danger { background: var(--oad-ui-danger); border-color: var(--oad-ui-danger); color: var(--oad-ui-surface); }
.oad-root .oad-btn--danger:hover, .oad-root .oad-btn--danger:disabled:hover { background: var(--oad-ui-danger); border-color: var(--oad-ui-danger); box-shadow: inset 0 0 0 100vmax rgba(0, 0, 0, 0.14); }
.oad-root .oad-btn--quiet { border-color: transparent; background: transparent; color: var(--oad-ui-accent); padding: 0 14px; }
.oad-root .oad-btn--quiet:hover { background: var(--oad-ui-hover); border-color: transparent; color: var(--oad-ui-on-tint); }
.oad-root .oad-btn--quiet:disabled:hover { background: transparent; border-color: transparent; }
.oad-root .oad-btn--small { min-height: 36px; padding: 0 12px; font-size: var(--oad-ui-small); }
.oad-root .oad-icon-btn { min-width: 44px; padding: 0; }
.oad-root .oad-icon-btn .oad-icon { margin: 0; }
.oad-root .oad-btn--caution { color: var(--oad-ui-danger); }
.oad-root .oad-btn--caution:not(.oad-btn--quiet) { border-color: color-mix(in srgb, var(--oad-ui-danger) 45%, var(--oad-ui-surface)); }
.oad-root .oad-btn--caution:hover { color: var(--oad-ui-danger); background: color-mix(in srgb, var(--oad-ui-danger) 7%, var(--oad-ui-surface)); }

/* Fields: a label above, a 44 high input with radius 8, muted help text and the problem under the field. */
.oad-root .oad-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.oad-root .oad-label { font-size: calc(var(--oad-ui-size) - 1px); font-weight: var(--oad-ui-strong); color: var(--oad-ui-text); line-height: 1.35; }
.oad-root .oad-input, .oad-root .oad-select {
  min-height: 44px; width: 100%; max-width: 100%; padding: 0 12px;
  border: 1px solid var(--oad-ui-outline); border-radius: var(--oad-ui-r-m);
  background: var(--oad-ui-surface); color: var(--oad-ui-text);
  transition: border-color var(--oad-ui-quick) ease, box-shadow var(--oad-ui-quick) ease;
}
.oad-root .oad-input:hover, .oad-root .oad-select:hover { border-color: var(--oad-ui-secondary); }
.oad-root .oad-input:focus-visible, .oad-root .oad-select:focus-visible { border-color: var(--oad-ui-focus); }
.oad-root .oad-input::placeholder { color: var(--oad-ui-muted); opacity: 1; }
.oad-root textarea.oad-input { padding: 10px 12px; min-height: 6.5em; line-height: 1.5; resize: vertical; }
/* Typed text reads in its own direction, line by line, and stays at the start edge of the app: an empty field takes the app's direction. */
.oad-root .oad-input, .oad-root .oad-select, .oad-root .oad-own-order { unicode-bidi: plaintext; }
.oad-root :is(.oad-input, .oad-select, .oad-own-order):dir(ltr) { text-align: left; }
.oad-root :is(.oad-input, .oad-select, .oad-own-order):dir(rtl) { text-align: right; }
/* A telephone number, an email address, a web address and a number read left to right, at the app's start edge. */
.oad-root .oad-input[dir="ltr"] { unicode-bidi: isolate; }
.oad-root .oad-field:dir(rtl) .oad-input[dir="ltr"] { text-align: right; }
.oad-root .oad-input[aria-invalid="true"], .oad-root .oad-select[aria-invalid="true"] { border-color: var(--oad-ui-danger); box-shadow: inset 0 0 0 1px var(--oad-ui-danger); }
.oad-root .oad-help { color: var(--oad-ui-muted); font-size: var(--oad-ui-small); line-height: 1.4; }
.oad-root .oad-field > * { order: 1; }
.oad-root .oad-field > :is(.oad-label, legend) { order: 0; }
.oad-root .oad-field > .oad-help { order: 2; }
.oad-root .oad-field > .oad-error { order: 3; }
.oad-root .oad-error { display: flex; align-items: flex-start; gap: 6px; color: var(--oad-ui-danger); font-size: var(--oad-ui-small); font-weight: 500; line-height: 1.4; }
.oad-root input[type="checkbox"], .oad-root input[type="radio"] { accent-color: var(--oad-ui-accent); width: 18px; height: 18px; margin: 0; flex: none; }
.oad-root .oad-check { display: flex; align-items: flex-start; gap: 10px; min-height: 44px; padding: 11px 0; cursor: pointer; }
.oad-root .oad-check > input { margin-top: 2px; }

/* Cards and notices */
.oad-root .oad-card { background: var(--oad-ui-surface); border: 1px solid var(--oad-ui-card-edge); border-radius: var(--oad-ui-r-l); padding: var(--oad-ui-l); box-shadow: var(--oad-ui-shadow); min-width: 0; }
.oad-root .oad-notice {
  --oad-tone: var(--oad-ui-info);
  display: flex; gap: 12px; align-items: flex-start; padding: 12px 16px; border-radius: var(--oad-ui-r-box);
  background: color-mix(in srgb, var(--oad-tone) var(--oad-ui-tone-mix), var(--oad-ui-surface));
  color: var(--oad-ui-text);
}
.oad-root .oad-notice--warning { --oad-tone: var(--oad-ui-warning); }
.oad-root .oad-notice--danger { --oad-tone: var(--oad-ui-danger); }
.oad-root .oad-notice--success { --oad-tone: var(--oad-ui-success); }
.oad-root .oad-notice--neutral { --oad-tone: var(--oad-ui-neutral); }
.oad-root .oad-notice-mark { flex: none; font-weight: 700; color: var(--oad-tone); }
.oad-root .oad-badge {
  --oad-tone: var(--oad-ui-neutral);
  display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 10px;
  border-radius: 999px; border: 0;
  background: color-mix(in srgb, var(--oad-tone) var(--oad-ui-tone-mix), var(--oad-ui-surface));
  color: color-mix(in srgb, var(--oad-tone) 78%, var(--oad-ui-text));
  font-size: var(--oad-ui-label); line-height: 1; font-weight: var(--oad-ui-strong); white-space: nowrap; letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
}
.oad-root .oad-badge--info { --oad-tone: var(--oad-ui-info); }
.oad-root .oad-badge--success { --oad-tone: var(--oad-ui-success); }
.oad-root .oad-badge--warning { --oad-tone: var(--oad-ui-warning); }
.oad-root .oad-badge--accent { --oad-tone: var(--oad-ui-accent); }
.oad-root .oad-badge--danger { background: var(--oad-ui-danger); color: var(--oad-ui-surface); }

/* What an app says about itself: always labelled, quoted and set apart from host text. */
.oad-root .oad-claim { margin: 0; padding: var(--oad-ui-s) var(--oad-ui-m); border-inline-start: 3px dashed var(--oad-ui-outline); background: var(--oad-ui-ground); border-radius: 0 var(--oad-ui-r-m) var(--oad-ui-r-m) 0; min-width: 0; }
.oad-root .oad-claim-label { display: block; color: var(--oad-ui-muted); font-size: var(--oad-ui-small); font-weight: var(--oad-ui-strong); margin-bottom: 2px; }
.oad-root .oad-claim-text { font-style: italic; white-space: pre-line; unicode-bidi: isolate; }
.oad-root .oad-claim-inline { font-style: italic; unicode-bidi: isolate; }
.oad-root .oad-claim-note { display: block; margin-top: 4px; color: var(--oad-ui-muted); font-size: var(--oad-ui-small); }

/* Dialogs of the host */
.oad-root .oad-dialog {
  display: flex; flex-direction: column;
  width: min(42rem, calc(100vw - 2 * var(--oad-ui-s)));
  max-height: calc(100dvh - 2 * var(--oad-ui-s));
  margin: auto; padding: 0;
  border: 1px solid var(--oad-ui-card-edge); border-radius: var(--oad-ui-r-l);
  background: var(--oad-ui-surface); color: var(--oad-ui-text);
  box-shadow: var(--oad-ui-shadow-high);
  overflow: hidden;
}
.oad-root .oad-dialog:not([open]) { display: none; }
.oad-root .oad-dialog::backdrop { background: rgba(10, 14, 20, 0.45); }
/* A dialog waiting for the focus to come into the window: placed and shaded as a modal one is, without the top layer. */
.oad-root .oad-layer:has(> .oad-dialog[data-waiting]) { position: fixed; inset: 0; background: rgba(10, 14, 20, 0.45); }
.oad-root .oad-dialog[data-waiting] { position: fixed; inset: 0; max-width: calc(100% - 6px - 2em); height: fit-content; }
.oad-root .oad-dialog-head { display: flex; align-items: flex-start; gap: var(--oad-ui-s); padding: var(--oad-ui-l) var(--oad-ui-l) var(--oad-ui-s); }
.oad-root .oad-dialog-head > .oad-grow { padding-top: 6px; }
.oad-root .oad-dialog-body { flex: 1 1 auto; overflow: auto; padding: var(--oad-ui-s) var(--oad-ui-l) var(--oad-ui-l); overscroll-behavior: contain; }
.oad-root .oad-dialog-foot { display: flex; flex-wrap: wrap; gap: var(--oad-ui-s); justify-content: flex-end; align-items: center; padding: var(--oad-ui-m) var(--oad-ui-l) var(--oad-ui-l); border-top: 1px solid var(--oad-ui-border); background: var(--oad-ui-surface); }
.oad-root .oad-dialog-foot > .oad-dialog-status { flex: 1 1 100%; }
.oad-root .oad-host-mark { display: inline-flex; align-items: center; gap: 6px; color: var(--oad-ui-secondary); font-size: var(--oad-ui-small); font-weight: 500; }
.oad-root .oad-host-mark::before { content: ""; width: 10px; height: 10px; border-radius: 3px; background: var(--oad-ui-accent); flex: none; }
.oad-root[data-dialogs="contained"] .oad-layer { position: absolute; inset: 0; display: none; padding: var(--oad-ui-s); background: rgba(10, 14, 20, 0.45); overflow: auto; }
.oad-root[data-dialogs="contained"] .oad-layer[data-active] { display: flex; align-items: center; justify-content: center; }
.oad-root[data-dialogs="contained"] .oad-dialog { position: relative; inset: auto; width: min(42rem, 100%); max-height: 100%; }

/* Permission sheet: one short sheet answered by one act, and the small prompt for a request asked later. */
.oad-root .oad-dialog.oad-sheet-dialog { width: min(32rem, calc(100vw - 2 * var(--oad-ui-s))); }
/* Its foot stays where it is while the person opens a request: the sheet grows upwards and then scrolls inside. */
.oad-root:not([data-dialogs="contained"]) .oad-dialog.oad-sheet-dialog { --oad-sheet-foot: max(8px, calc(50dvh - 330px)); margin: auto auto var(--oad-sheet-foot); max-height: calc(100dvh - var(--oad-sheet-foot) - 8px); }
.oad-root .oad-sheet { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
.oad-root .oad-sheet-top { flex: none; display: flex; flex-direction: column; gap: 14px; padding: 28px 32px 18px; }
.oad-root .oad-sheet-scroll {
  flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 2px 32px 6px;
  background:
    linear-gradient(var(--oad-ui-surface) 30%, transparent) top / 100% 24px no-repeat local,
    linear-gradient(transparent, var(--oad-ui-surface) 70%) bottom / 100% 24px no-repeat local,
    radial-gradient(farthest-side at 50% 0, rgba(16, 18, 22, 0.14), transparent) top / 100% 10px no-repeat scroll,
    radial-gradient(farthest-side at 50% 100%, rgba(16, 18, 22, 0.14), transparent) bottom / 100% 10px no-repeat scroll;
}
.oad-root .oad-sheet-actions { flex: none; display: flex; flex-direction: column; gap: 10px; padding: 16px 32px 26px; }
/* The status line and the two buttons: laid out as members of the actions, until a short window makes them a bar of their own. */
.oad-root .oad-sheet-answer { display: contents; }
.oad-root .oad-host-mark--shield::before { display: none; }
.oad-root .oad-host-mark--shield > svg { width: 16px; height: 16px; }
.oad-root .oad-sheet-head { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.oad-root .oad-sheet-title { font-family: var(--oad-ui-display); font-weight: 600; font-size: 28px; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.oad-root .oad-sheet-lead { color: var(--oad-ui-secondary); }
.oad-root .oad-sheet-rows { display: flex; flex-direction: column; gap: 10px; }
.oad-root .oad-sheet-status:empty { display: none; }
.oad-root .oad-sheet-status { color: var(--oad-ui-danger); font-weight: 500; }
.oad-root .oad-btn--wide { width: 100%; min-height: 48px; font-size: 16px; }
.oad-root .oad-sheet-note { color: var(--oad-ui-muted); font-size: 13px; line-height: 1.45; margin-top: 4px; }
.oad-root .oad-request { border: 1px solid var(--oad-ui-border); border-radius: 16px; padding: 20px; display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.oad-root .oad-request[data-mode="row"] { padding: 0; gap: 0; }
.oad-root .oad-request-head { display: flex; align-items: flex-start; gap: 14px; }
.oad-root .oad-request[data-mode="row"] > .oad-request-head { align-items: center; gap: 4px; padding-inline-end: 12px; }
.oad-root .oad-request-open { flex: 1 1 auto; min-width: 0; min-height: 44px; display: flex; align-items: flex-start; gap: 14px; padding: 14px 8px 14px 16px; border: 0; border-radius: 15px; background: transparent; color: inherit; text-align: start; cursor: pointer; }
.oad-root .oad-request-open:hover { background: var(--oad-ui-hover); }
.oad-root .oad-request-open:focus-visible { outline-offset: -2px; }
.oad-root .oad-request-chevron { flex: none; align-self: center; display: inline-flex; color: var(--oad-ui-muted); transition: transform var(--oad-ui-quick); }
.oad-root .oad-request-chevron > svg { width: 20px; height: 20px; }
.oad-root .oad-request-open[aria-expanded="true"] .oad-request-chevron { transform: rotate(180deg); }
.oad-root .oad-request-icon { flex: none; display: inline-flex; color: var(--oad-ui-accent); padding-top: 1px; }
.oad-root .oad-request-icon > svg { width: 22px; height: 22px; }
.oad-root .oad-request-text { flex: 1 1 auto; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.oad-root .oad-request-title { font-weight: 600; font-size: 16px; line-height: 1.35; color: var(--oad-ui-text); }
.oad-root .oad-request-about { color: var(--oad-ui-muted); font-size: 13px; line-height: 1.4; }
.oad-root .oad-app-word { font-style: italic; unicode-bidi: isolate; }
.oad-root .oad-request-lines { color: var(--oad-ui-secondary); line-height: 1.45; }
.oad-root .oad-request-text > .oad-request-lines { margin-top: 4px; }
.oad-root .oad-request-lines--clamped { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.oad-root .oad-request-note { color: var(--oad-ui-muted); font-size: 13px; }
.oad-root .oad-request-marks { display: flex; flex-wrap: wrap; gap: 2px 12px; margin-top: 4px; font-size: 13px; line-height: 1.4; color: var(--oad-ui-secondary); }
.oad-root .oad-request-mark { display: inline-flex; align-items: center; gap: 6px; }
.oad-root .oad-request-mark--look { color: color-mix(in srgb, var(--oad-ui-warning) 80%, var(--oad-ui-text)); font-weight: 500; }
.oad-root .oad-request-mark--look::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 3px; background: var(--oad-ui-warning); }
.oad-root .oad-request-chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.oad-root .oad-request-chips > li { display: inline-flex; align-items: center; min-height: 28px; padding: 0 12px; border-radius: 14px; font-size: 13px; font-weight: 500; background: color-mix(in srgb, var(--oad-ui-text) 7%, var(--oad-ui-surface)); color: var(--oad-ui-secondary); }
.oad-root .oad-request-chips > li.oad-request-tag { background: color-mix(in srgb, var(--oad-ui-warning) var(--oad-ui-tone-mix), var(--oad-ui-surface)); color: color-mix(in srgb, var(--oad-ui-warning) 75%, var(--oad-ui-text)); }
.oad-root .oad-request-body, .oad-root .oad-request-details { display: flex; flex-direction: column; gap: 16px; padding-top: 16px; border-top: 1px solid var(--oad-ui-hairline); min-width: 0; }
.oad-root .oad-request[data-mode="card"] > .oad-request-details { border-top: 0; padding-top: 0; }
.oad-root .oad-request[data-mode="row"] > .oad-request-details { margin: 0 16px; padding: 14px 0 18px; }
.oad-root .oad-request-fact { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.oad-root .oad-request-fact-label { color: var(--oad-ui-muted); font-size: 12px; }
.oad-root .oad-request-fact-note { color: var(--oad-ui-secondary); font-size: 13px; }
.oad-root .oad-request-fact .oad-id { padding: 0; background: transparent; color: var(--oad-ui-secondary); font-size: 12px; }
.oad-root :is(.oad-request, .oad-info-summary) .oad-claim { padding: 0; border: 0; background: transparent; border-radius: 0; }
.oad-root :is(.oad-request, .oad-info-summary) .oad-claim-label { font-size: 12px; font-weight: 400; margin-bottom: 4px; }
.oad-root :is(.oad-request, .oad-info-summary) .oad-claim-text { color: var(--oad-ui-text); }
.oad-root .oad-request-ids { color: var(--oad-ui-muted); font-size: 12px; }
.oad-root .oad-request-locked { color: var(--oad-ui-danger); font-weight: 500; font-size: 14px; margin-top: 4px; }
.oad-root .oad-request-foot { display: flex; margin: -10px 0 -12px -4px; }
.oad-root .oad-link-btn { min-height: 44px; padding: 0 4px; border: 0; background: transparent; color: var(--oad-ui-on-tint); font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.oad-root .oad-segmented { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; border-radius: 10px; background: color-mix(in srgb, var(--oad-ui-text) 5%, var(--oad-ui-surface)); }
.oad-root .oad-segment { flex: 1 1 auto; min-height: 40px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--oad-ui-secondary); font-weight: 600; font-size: 13px; cursor: pointer; white-space: nowrap; }
.oad-root .oad-segment[aria-pressed="true"] { background: var(--oad-ui-surface); color: var(--oad-ui-text); box-shadow: 0 1px 2px rgba(16, 18, 22, 0.08), 0 0 0 1px color-mix(in srgb, var(--oad-ui-outline) 75%, var(--oad-ui-text)); }
.oad-root .oad-request-switch { position: relative; flex: none; display: inline-flex; align-items: center; min-height: 44px; cursor: pointer; }
.oad-root .oad-switch-input { position: absolute; opacity: 0; width: 44px; height: 26px; margin: 0; cursor: pointer; }
.oad-root .oad-switch-track { width: 44px; height: 26px; border-radius: 13px; background: var(--oad-ui-control); position: relative; transition: background var(--oad-ui-quick); }
.oad-root .oad-switch-track::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 10px; background: #ffffff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); transition: transform var(--oad-ui-quick); }
.oad-root .oad-switch-input:checked + .oad-switch-track { background: var(--oad-ui-accent); }
.oad-root .oad-switch-input:checked + .oad-switch-track::after { transform: translateX(18px); }
.oad-root .oad-switch-input:focus-visible + .oad-switch-track { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root .oad-prompt { display: flex; flex-direction: column; gap: 12px; padding: 20px; }
.oad-root .oad-prompt-title { font-family: var(--oad-ui-display); font-weight: 600; font-size: 18px; line-height: 1.25; }
.oad-root .oad-prompt .oad-request { padding: 0; border: 0; }
.oad-root .oad-facts { display: grid; grid-template-columns: minmax(7rem, max-content) 1fr; gap: 6px var(--oad-ui-m); margin: 0; }
.oad-root .oad-facts > dt { color: var(--oad-ui-muted); font-weight: 500; font-size: var(--oad-ui-small); padding-top: 2px; }
.oad-root .oad-facts > dd { margin: 0; min-width: 0; }
.oad-root .oad-scopes { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.oad-root .oad-scope { display: flex; gap: var(--oad-ui-s); align-items: flex-start; }
.oad-root .oad-choice { display: grid; grid-template-columns: 1fr 1fr; gap: var(--oad-ui-s); }
.oad-root .oad-choice > legend { grid-column: 1 / -1; margin-bottom: 4px; font-weight: var(--oad-ui-strong); }
.oad-root .oad-choice-option { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 var(--oad-ui-m); border: 1px solid var(--oad-ui-control); border-radius: 999px; background: var(--oad-ui-surface); cursor: pointer; font-weight: var(--oad-ui-strong); }
.oad-root .oad-choice-option:has(input:checked) { border-color: var(--oad-ui-accent); background: var(--oad-ui-tint); box-shadow: inset 0 0 0 1px var(--oad-ui-accent); }
.oad-root .oad-choice-option:has(input:focus-visible) { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
/* Values a person is asked about: quiet label and value pairs in one box, each value exactly as it is. */
.oad-root .oad-values { display: grid; grid-template-columns: minmax(5rem, max-content) minmax(0, 1fr); gap: 8px 20px; margin: 0; padding: 14px 16px; border-radius: 12px; background: var(--oad-ui-ground); }
.oad-root .oad-values > dt { color: var(--oad-ui-muted); font-size: 13px; line-height: 1.5; padding-top: 1px; }
.oad-root .oad-values > dd { margin: 0; white-space: pre-wrap; min-width: 0; overflow-wrap: anywhere; }
.oad-root .oad-values--nested { padding: 0; background: transparent; gap: 2px 12px; }
.oad-root .oad-values--single { display: block; }
.oad-root .oad-value-list { margin: 0; padding-inline-start: 1.25em; }
.oad-root .oad-value-number { font-variant-numeric: tabular-nums; }
.oad-root .oad-value-note { display: block; margin-top: 2px; color: var(--oad-ui-muted); font-size: 12px; white-space: normal; }
/* The confirmation of the host: who asks and for whom, the action in the app's words, the values. */
.oad-root .oad-dialog.oad-confirm-dialog { width: min(34rem, calc(100vw - 2 * var(--oad-ui-s))); }
.oad-root .oad-confirm { display: flex; flex-direction: column; gap: 20px; padding: 28px 32px 8px; }
.oad-root .oad-confirm-head { display: flex; flex-direction: column; gap: 6px; }
.oad-root .oad-confirm-title { font-family: var(--oad-ui-display); font-weight: 600; font-size: 24px; line-height: 1.2; }
.oad-root .oad-confirm-lead { color: var(--oad-ui-secondary); }
.oad-root .oad-confirm-action { display: flex; flex-direction: column; gap: 6px; padding: 16px 18px; border: 1px solid var(--oad-ui-border); border-radius: 16px; }
.oad-root :is(.oad-confirm, .oad-ask-details) .oad-claim { padding: 0; border: 0; background: transparent; border-radius: 0; }
.oad-root :is(.oad-confirm, .oad-ask-details) .oad-claim-label { font-size: 12px; font-weight: 400; margin-bottom: 4px; }
.oad-root .oad-confirm-action .oad-claim-text { font-size: 16px; line-height: 1.45; color: var(--oad-ui-text); }
.oad-root .oad-confirm-id { color: var(--oad-ui-muted); font-size: 12px; }
.oad-root :is(.oad-confirm-id, .oad-ask-id) .oad-id { padding: 0; background: transparent; color: var(--oad-ui-secondary); }
.oad-root .oad-confirm-label { color: var(--oad-ui-muted); font-size: 12px; font-weight: 400; margin-bottom: 6px; }
.oad-root .oad-confirm-dialog .oad-dialog-foot { border-top: 0; padding: 16px 32px 28px; }

/* Explanation, report and audit */
.oad-root .oad-view { display: flex; flex-direction: column; gap: var(--oad-ui-l); min-width: 0; }
.oad-root .oad-view > header { display: flex; flex-direction: column; gap: var(--oad-ui-s); }
.oad-root .oad-section { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-section-head { display: flex; align-items: baseline; gap: var(--oad-ui-s); flex-wrap: wrap; padding-bottom: 6px; border-bottom: 1px solid var(--oad-ui-border); }
.oad-root .oad-count { color: var(--oad-ui-muted); font-weight: 400; }
.oad-root .oad-entries { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: var(--oad-ui-s); }
.oad-root .oad-entry { display: flex; flex-direction: column; gap: var(--oad-ui-s); padding: var(--oad-ui-m); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-surface); min-width: 0; }
.oad-root .oad-lines { display: flex; flex-direction: column; gap: 4px; margin: 0; }
.oad-root .oad-lines .oad-lines { margin-top: 4px; }
.oad-root .oad-name { font-weight: var(--oad-ui-strong); }
.oad-root .oad-literal { font-family: var(--oad-ui-mono); font-size: 0.9em; }
.oad-root q.oad-literal, .oad-root q.oad-claim-inline { quotes: "\\201C" "\\201D"; }
.oad-root .oad-formula { font-family: var(--oad-ui-mono); font-size: 0.875em; padding: 0 0.3em; border-radius: var(--oad-ui-r-s); background: var(--oad-ui-ground); }
.oad-root .oad-pointer { color: var(--oad-ui-muted); font-family: var(--oad-ui-mono); font-size: var(--oad-ui-small); }
.oad-root details > summary { cursor: pointer; min-height: 44px; display: flex; align-items: center; gap: var(--oad-ui-s); font-weight: var(--oad-ui-strong); list-style: none; }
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
.oad-root .oad-redacted { display: inline-block; padding: 0 6px; border: 1px dashed var(--oad-ui-outline); border-radius: var(--oad-ui-r-s); color: var(--oad-ui-muted); font-size: var(--oad-ui-small); font-style: normal; }
.oad-root .oad-chain { list-style: none; margin: 0; padding: 0 0 0 var(--oad-ui-m); border-inline-start: 2px solid var(--oad-ui-border); display: flex; flex-direction: column; gap: var(--oad-ui-s); }

/* App surface: the painter's own frame inside the app region, on the ground. Tokens of the app's design are set on it. */
.oad-root .oad-surface {
  position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 100%; min-width: 0;
  color: var(--oad-ui-text); background: var(--oad-ui-ground);
  font-family: var(--oad-ui-family); font-size: var(--oad-ui-size); font-weight: var(--oad-type-body-weight, 400); line-height: var(--oad-type-body-line-height, 1.5);
  color-scheme: light;
}
.oad-root .oad-surface[data-mode="dark"] { color-scheme: dark; }
.oad-root .oad-surface-main { width: 100%; max-width: 76rem; margin: 0 auto; padding: var(--oad-ui-l) 28px 40px; display: flex; flex-direction: column; gap: 20px; min-width: 0; }
.oad-root .oad-surface-bar { display: flex; align-items: center; gap: var(--oad-ui-s); flex-wrap: wrap; min-width: 0; }
.oad-root .oad-surface-back { margin-inline-start: -10px; padding-inline: 8px 14px; }
.oad-root .oad-surface-title { flex: 1 1 auto; min-width: 0; font-family: var(--oad-type-heading1-family, var(--oad-ui-display)); font-size: var(--oad-type-heading1-size, 26px); font-weight: var(--oad-type-heading1-weight, 600); line-height: var(--oad-type-heading1-line-height, 1.2); letter-spacing: -0.01em; text-wrap: balance; }
.oad-root .oad-surface-messages { display: flex; flex-direction: column; gap: var(--oad-ui-s); }
.oad-root .oad-surface-messages:empty { display: none; }
.oad-root .oad-surface-message { align-items: center; }
.oad-root .oad-surface-content { display: flex; flex-direction: column; min-width: 0; }
.oad-root .oad-surface-overlays { position: absolute; inset: 0; pointer-events: none; }
.oad-root .oad-surface-overlays:empty { display: none; }
.oad-root [data-oad-pending] { cursor: progress; }
.oad-root .oad-icon { width: 1.25em; height: 1.25em; flex: none; vertical-align: -0.25em; }
.oad-root .oad-icon--directional:dir(rtl) { transform: scaleX(-1); }
/* The arrow of an unchanged trend points along the line, toward its end. */
.oad-root .oad-c-stat-arrow[data-direction="flat"]:dir(rtl) { display: inline-block; transform: scaleX(-1); }
.oad-root .oad-placeholder { display: flex; align-items: center; gap: 10px; padding: 12px 16px; min-height: 48px; border: 1px dashed var(--oad-ui-control); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-hover); color: var(--oad-ui-muted); min-width: 0; }
.oad-root .oad-placeholder > .oad-icon { color: var(--oad-ui-muted); }
.oad-root .oad-placeholder-text { display: flex; flex-wrap: wrap; gap: 0 0.3em; }
.oad-root .oad-placeholder-text > .oad-strong { color: var(--oad-ui-secondary); }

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
/* In a row, the first piece of content takes the room and what follows keeps its own width, so a label sits at the start and its value or actions at the end. Siblings an each repeats are drawn alike, the first among them too. */
.oad-root .oad-c-stack[data-direction="horizontal"]:not([data-first-repeated]) > :is(.oad-c-text, .oad-c-heading, .oad-c-stack):first-child { flex: 1 1 12rem; }
.oad-root .oad-c-stack[data-direction="horizontal"] > :is(.oad-field, .oad-c-choice, .oad-c-multichoice, .oad-c-form) { flex: 1 1 12rem; max-width: 30rem; }
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-switch { align-self: auto; }
.oad-root .oad-c-stack[data-direction="horizontal"][data-align="stretch"] { align-items: flex-start; }
/* Fields side by side line up by their labels, whatever the row's alignment, with hints or without; a button, switch or link beside them lines up with their boxes. */
.oad-root .oad-c-stack[data-direction="horizontal"]:has(> :is(.oad-field, .oad-c-choice, .oad-c-multichoice, .oad-c-form)) { align-items: flex-start; }
.oad-root .oad-c-stack[data-direction="horizontal"]:has(> :is(.oad-field, .oad-c-choice, .oad-c-multichoice, .oad-c-form)) > :is(.oad-c-button, .oad-c-switch, .oad-c-link) { margin-top: var(--oad-ui-label-offset); }
.oad-root .oad-c-stack[data-direction="horizontal"]:has(> :is(.oad-field, .oad-c-choice, .oad-c-multichoice, .oad-c-form)) > .oad-c-switch { min-height: 44px; }
.oad-root .oad-c-stack[data-direction="horizontal"]:has(> .oad-c-stat + .oad-c-stat) { column-gap: calc(var(--oad-ui-l) + 12px); row-gap: var(--oad-ui-m); align-items: flex-start; }
.oad-root .oad-c-grid {
  --oad-grid-gap: var(--oad-ui-m);
  display: grid; gap: var(--oad-grid-gap); min-width: 0; align-items: start;
  grid-template-columns: repeat(auto-fit, minmax(max(15rem, calc((100% - (var(--oad-grid-columns, 2) - 1) * var(--oad-grid-gap)) / var(--oad-grid-columns, 2))), 1fr));
}
/*
 * A column is at least 15rem wide, so a grid folds onto fewer columns where its share would be narrower. Five or six
 * columns instead stay side by side wherever each still gets 9rem, as beside a sidebar at 1280 pixels: the second term
 * is 15rem while the grid is narrower than six (or five) columns of 9rem and their gaps, and below zero from there on.
 */
.oad-root .oad-c-grid:is([data-columns="5"], [data-columns="6"]) { grid-template-columns: repeat(auto-fit, minmax(max(calc((100% - (var(--oad-grid-columns) - 1) * var(--oad-grid-gap)) / var(--oad-grid-columns)), min(15rem, calc((var(--oad-grid-columns) * 9rem + (var(--oad-grid-columns) - 1) * var(--oad-grid-gap) - 100%) * 1000))), 1fr)); }
.oad-root .oad-c-grid:has(> .oad-c-stat) { --oad-grid-gap: var(--oad-ui-l); grid-template-columns: repeat(auto-fit, minmax(max(9rem, calc((100% - (var(--oad-grid-columns, 2) - 1) * var(--oad-grid-gap)) / var(--oad-grid-columns, 2))), 1fr)); }
.oad-root .oad-c-grid[data-gap="small"] { --oad-grid-gap: var(--oad-ui-s); }
.oad-root .oad-c-grid[data-gap="large"] { --oad-grid-gap: var(--oad-ui-l); }
.oad-root .oad-c-grid > * { min-width: 0; }
/* Charts side by side have one height, so their cards line up. */
.oad-root .oad-c-grid:has(> .oad-c-chart) { align-items: stretch; }
.oad-root .oad-c-grid > .oad-c-chart > .oad-c-chart-plot { flex: 1 1 auto; }
/* Groups: high emphasis is one card on the ground, medium a titled section set apart by space, low plain. A card is never drawn inside a card (see layout.ts). */
.oad-root .oad-c-group { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.oad-root .oad-c-group-head { display: flex; flex-direction: column; gap: 2px; }
.oad-root .oad-c-group-title { font-family: var(--oad-type-heading3-family, var(--oad-ui-display)); font-size: var(--oad-type-heading3-size, 17px); font-weight: var(--oad-type-heading3-weight, 600); line-height: var(--oad-type-heading3-line-height, 1.35); }
.oad-root .oad-c-group-description { font-size: var(--oad-ui-small); line-height: 1.45; color: var(--oad-ui-muted); }
.oad-root .oad-c-group-body { display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-group[data-emphasis="high"] { gap: 20px; padding: calc(var(--oad-ui-l) + 4px); border: 1px solid var(--oad-ui-card-edge); border-radius: var(--oad-ui-r-l); background: var(--oad-ui-surface); box-shadow: var(--oad-ui-shadow); }
.oad-root .oad-c-group[data-emphasis="high"] > .oad-c-group-head .oad-c-group-title { font-family: var(--oad-type-heading2-family, var(--oad-ui-display)); font-size: var(--oad-type-heading2-size, 20px); font-weight: var(--oad-type-heading2-weight, 600); line-height: var(--oad-type-heading2-line-height, 1.3); }
.oad-root .oad-c-group[data-emphasis="low"] { gap: var(--oad-ui-s); }
.oad-root .oad-c-group[data-emphasis="low"] > .oad-c-group-head .oad-c-group-title { font-family: var(--oad-ui-family); font-size: var(--oad-ui-size); font-weight: var(--oad-ui-strong); }
.oad-root .oad-c-group .oad-c-group .oad-c-group:not([data-emphasis="high"]) { padding-inline-start: var(--oad-ui-m); border-inline-start: 2px solid var(--oad-ui-border); }
.oad-root .oad-c-group[data-emphasis="high"] .oad-c-group:not([data-emphasis="high"]) > .oad-c-group-head .oad-c-group-title { font-family: var(--oad-ui-family); font-size: var(--oad-ui-size); font-weight: var(--oad-ui-strong); }
/* A group with actions: the title and the actions share a line (see .oad-c-headline), the description stays under it. The actions are one line of the title high, so their size follows the title's. */
.oad-root .oad-c-group-head.oad-c-headline { flex-direction: row; }
.oad-root .oad-c-group-head.oad-c-headline > .oad-c-group-description { flex: 0 0 100%; margin-top: 2px; }
.oad-root .oad-c-group-head > .oad-c-actions { font-size: var(--oad-type-heading3-size, 17px); line-height: var(--oad-type-heading3-line-height, 1.35); }
.oad-root .oad-c-group[data-emphasis="high"] > .oad-c-group-head > .oad-c-actions { font-size: var(--oad-type-heading2-size, 20px); line-height: var(--oad-type-heading2-line-height, 1.3); }
.oad-root :is(.oad-c-group[data-emphasis="low"], .oad-c-group[data-emphasis="high"] .oad-c-group:not([data-emphasis="high"])) > .oad-c-group-head > .oad-c-actions { font-size: var(--oad-ui-size); }
.oad-root .oad-c-tabs { display: flex; flex-direction: column; min-width: 0; }
.oad-root .oad-c-tablist { display: flex; gap: 4px; border-bottom: 1px solid var(--oad-ui-border); overflow-x: auto; scrollbar-width: none; }
.oad-root .oad-c-tab { position: relative; min-height: 44px; padding: 0 14px; border: 0; background: transparent; color: var(--oad-ui-muted); font-size: calc(var(--oad-ui-size) - 1px); font-weight: var(--oad-ui-strong); cursor: pointer; white-space: nowrap; border-radius: var(--oad-ui-r-m) var(--oad-ui-r-m) 0 0; }
.oad-root .oad-c-tab::after { content: ""; position: absolute; inset-inline: 10px; bottom: -1px; height: 2px; border-radius: 2px; background: transparent; }
.oad-root .oad-c-tab:hover { color: var(--oad-ui-text); background: var(--oad-ui-hover); }
.oad-root .oad-c-tab[aria-selected="true"] { color: var(--oad-ui-text); }
.oad-root .oad-c-tab[aria-selected="true"]::after { background: var(--oad-ui-accent); }
.oad-root .oad-c-tab:focus-visible { outline-offset: -2px; }
.oad-root .oad-c-tabpanel { padding-top: 20px; display: flex; flex-direction: column; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-tabpanel:focus-visible { outline-offset: 4px; border-radius: var(--oad-ui-r-s); }
/* A group that is a tab's panel is named by its tab, so its title is not drawn again; it still names the group for assistive technology, and its description stays. */
.oad-root .oad-c-tabpanel > .oad-c-group > .oad-c-group-head > .oad-c-group-title { display: none; }
.oad-root .oad-c-tabpanel > .oad-c-group > .oad-c-group-head:not(:has(> .oad-c-group-description:not([hidden]))) { display: none; }
.oad-root .oad-c-divider { border-top: 1px solid var(--oad-ui-border); margin: 4px 0; }
.oad-root .oad-c-divider[data-labelled] { border: 0; display: flex; align-items: center; gap: 12px; color: var(--oad-ui-muted); font-size: var(--oad-ui-small); }
.oad-root .oad-c-divider[data-labelled]::before, .oad-root .oad-c-divider[data-labelled]::after { content: ""; flex: 1 1 0; border-top: 1px solid var(--oad-ui-border); }
.oad-root .oad-c-dialog-overlay { position: absolute; inset: 0; pointer-events: auto; padding: 48px var(--oad-ui-m); background: rgba(10, 14, 20, 0.4); }
.oad-root .oad-c-dialog { position: sticky; top: var(--oad-ui-l); margin: 0 auto; width: min(32rem, 100%); max-height: calc(100vh - 96px); overflow: auto; display: flex; flex-direction: column; border: 1px solid var(--oad-ui-card-edge); border-radius: var(--oad-ui-r-l); background: var(--oad-ui-surface); color: var(--oad-ui-text); box-shadow: var(--oad-ui-shadow-high); }
.oad-root .oad-c-dialog-head { display: flex; align-items: flex-start; gap: var(--oad-ui-s); padding-block: var(--oad-ui-l) 0; padding-inline: calc(var(--oad-ui-l) + 4px) var(--oad-ui-m); }
.oad-root .oad-c-dialog-head > h2 { padding-top: 8px; font-family: var(--oad-type-heading2-family, var(--oad-ui-display)); font-size: var(--oad-type-heading2-size, 20px); font-weight: 600; }
.oad-root .oad-c-dialog-body { padding: 12px calc(var(--oad-ui-l) + 4px) calc(var(--oad-ui-l) + 4px); gap: var(--oad-ui-m); }

/* Content controls */
.oad-root .oad-c-text { white-space: pre-line; min-width: 0; text-wrap: pretty; }
.oad-root .oad-c-text[data-style="caption"] { color: var(--oad-ui-muted); font-size: var(--oad-ui-small); line-height: var(--oad-type-caption-line-height, 1.4); }
.oad-root .oad-c-text[data-style="emphasis"] { font-weight: var(--oad-ui-strong); }
/* A formatted text: blocks one after another in the body's rhythm; small headings that stay below the view's own; lists with hanging indents; code in the monospaced face on the quiet ground, a block of it scrolling sideways inside itself; a quotation with a quiet rule at its start; a table drawn as a table's plain form, scrolling sideways inside itself; links as a link control draws them, flowing with the words. */
.oad-root .oad-c-text--formatted { white-space: normal; display: flex; flex-direction: column; gap: 0.75em; }
.oad-root .oad-c-text--formatted :is(p, li, th, td, h5, h6) { white-space: pre-line; }
.oad-root .oad-c-text-quote { display: flex; flex-direction: column; gap: 0.5em; }
.oad-root .oad-c-text--formatted li > * + * { margin-top: 0.25em; }
.oad-root .oad-c-text-h { font-family: var(--oad-ui-display); font-weight: var(--oad-ui-strong); line-height: 1.35; text-wrap: balance; }
.oad-root .oad-c-text-h1 { font-size: calc(var(--oad-ui-size) + 2px); }
.oad-root .oad-c-text-h2 { font-size: var(--oad-ui-size); }
.oad-root .oad-c-text-h3 { font-size: var(--oad-ui-size); color: var(--oad-ui-secondary); }
.oad-root .oad-c-text--formatted > .oad-c-text-h:not(:first-child) { margin-top: 0.5em; }
.oad-root .oad-c-text-list { padding-inline-start: 1.5em; }
.oad-root .oad-c-text-list > li + li { margin-top: 0.3em; }
.oad-root .oad-c-text-list > li::marker { color: var(--oad-ui-muted); }
.oad-root .oad-c-text-code { padding: 0.1em 0.3em; border-radius: var(--oad-ui-r-s); background: color-mix(in srgb, var(--oad-ui-text) 7%, transparent); overflow-wrap: anywhere; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.oad-root .oad-c-text-block { min-width: 0; max-width: 100%; overflow-x: auto; overscroll-behavior-x: contain; padding: 12px 14px; border: 1px solid var(--oad-ui-hairline); border-radius: var(--oad-ui-r-m); background: color-mix(in srgb, var(--oad-ui-text) 4%, transparent); white-space: pre; overflow-wrap: normal; line-height: 1.5; tab-size: 4; }
.oad-root .oad-c-text-block > code { font-size: inherit; }
.oad-root .oad-c-text-quote { padding-inline-start: 14px; border-inline-start: 3px solid var(--oad-ui-border); color: var(--oad-ui-secondary); }
.oad-root .oad-c-text-rule { width: 100%; border: 0; border-top: 1px solid var(--oad-ui-border); margin: 0.25em 0; }
.oad-root .oad-c-text-table { max-width: 100%; }
/* A cell breaks between words, never inside one, so a table too wide for its place scrolls inside itself rather than breaking its words apart. */
.oad-root .oad-c-text-table :is(th, td) { overflow-wrap: normal; min-width: 8em; }
.oad-root .oad-c-text-table :is(th, td)[data-align="center"] { text-align: center; }
.oad-root .oad-c-text-table :is(th, td)[data-align="end"] { text-align: end; }
.oad-root .oad-c-text--formatted .oad-link { display: inline; text-decoration: none; }
.oad-root .oad-c-text--formatted .oad-link .oad-c-link-label { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 0.2em; }
.oad-root .oad-c-text--formatted .oad-link:hover .oad-c-link-label { text-decoration-thickness: 2px; }
.oad-root .oad-c-text--formatted .oad-link--none .oad-c-link-label { text-decoration: none; }
/* The host a link leads to is set apart from its underlined words, as a link control shows it. */
.oad-root .oad-c-text--formatted .oad-link .oad-c-link-host { display: inline-block; }
.oad-root .oad-c-text--formatted .oad-link .oad-icon { display: inline-block; vertical-align: -0.15em; margin-inline-start: 0.2em; }
.oad-root .oad-c-text-more { color: var(--oad-ui-muted); font-size: var(--oad-ui-small); }
/* A line and the caption under it read as one pair. */
.oad-root .oad-c-stack[data-direction="vertical"] > .oad-c-text:not([data-style="caption"]) + .oad-c-text[data-style="caption"] { margin-top: calc(-0.5 * var(--oad-ui-s)); }
/* A label and its value (a caption over one value) read as a pair: the label close to its own value, and pairs side by side where there is room. */
.oad-root .oad-c-stack[data-direction="vertical"]:has(> .oad-c-text[data-style="caption"]:first-child + :last-child) { gap: 2px; }
.oad-root .oad-c-grid:has(> .oad-c-stack > .oad-c-text[data-style="caption"]:first-child + :last-child) { grid-template-columns: repeat(auto-fit, minmax(max(9rem, calc((100% - (var(--oad-grid-columns, 2) - 1) * var(--oad-grid-gap)) / var(--oad-grid-columns, 2))), 1fr)); row-gap: 18px; }
.oad-root .oad-c-heading { min-width: 0; }
.oad-root .oad-c-heading > :is(h2, h3, h4) { text-wrap: balance; }
.oad-root .oad-c-heading > .oad-h1 { font-size: var(--oad-type-heading1-size, 26px); }
.oad-root .oad-c-image { min-width: 0; }
.oad-root .oad-c-image > img { display: block; max-width: 100%; height: auto; border-radius: var(--oad-ui-r-box); background: var(--oad-ui-track); object-fit: contain; }
.oad-root .oad-c-image[data-fit="cover"] > img { object-fit: cover; }
.oad-root .oad-c-image[data-size="small"] > img { width: 64px; height: 64px; border-radius: var(--oad-ui-r-m); }
.oad-root .oad-c-image[data-size="medium"] > img { width: min(100%, 12rem); aspect-ratio: 4 / 3; }
.oad-root .oad-c-image[data-size="large"] > img { width: min(100%, 24rem); aspect-ratio: 4 / 3; }
.oad-root .oad-c-image[data-size="fill"] > img { width: 100%; }
.oad-root .oad-c-image-alt { display: flex; align-items: center; gap: var(--oad-ui-s); min-height: 48px; padding: 12px 16px; border-radius: var(--oad-ui-r-box); background: var(--oad-ui-hover); color: var(--oad-ui-muted); font-size: var(--oad-ui-small); }
.oad-root .oad-c-image[data-size="medium"] > .oad-c-image-alt { width: min(100%, 12rem); aspect-ratio: 4 / 3; flex-direction: column; justify-content: center; text-align: center; }
.oad-root .oad-c-image[data-size="small"] > .oad-c-image-alt { width: 64px; height: 64px; min-height: 0; padding: 4px; font-size: 11px; overflow: hidden; border-radius: var(--oad-ui-r-m); }
.oad-root .oad-c-icon { display: inline-flex; align-items: center; color: var(--oad-ui-secondary); }
.oad-root .oad-badge-mark { font-weight: 700; }
.oad-root .oad-c-badge { align-self: flex-start; }
/* In a row a badge lines up as the row says, beside a button or in a list's row, as its neighbours do. */
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-badge { align-self: auto; }
/* A stat is a figure over a small muted label, with no box of its own. Its size follows where it stands: a row of figures reads as one band, a card gives its figure more room. */
.oad-root .oad-c-stat { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.oad-root .oad-c-stat-value { order: 0; color: var(--oad-ui-text); overflow-wrap: normal; }
/* A date never breaks across lines. */
.oad-root :is(time, .oad-c-table-grid td[data-format="date"], .oad-c-table-grid td[data-format="datetime"]) { white-space: nowrap; }
.oad-root .oad-c-stat-label { order: 1; color: var(--oad-ui-muted); font-size: var(--oad-ui-small); font-weight: 400; line-height: 1.35; }
.oad-root .oad-c-stat-trend { order: 2; display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 4px; margin-top: 2px; font-size: var(--oad-ui-label); color: var(--oad-ui-muted); font-weight: 500; }
.oad-root .oad-c-stat-trend[data-sentiment="positive"] { color: var(--oad-ui-success); }
.oad-root .oad-c-stat-trend[data-sentiment="negative"] { color: var(--oad-ui-danger); }
.oad-root :is(.oad-c-stack[data-direction="horizontal"], .oad-c-grid) > .oad-c-stat .oad-c-stat-value { font-size: calc(var(--oad-type-figure-size, 32px) * 0.75); }
.oad-root :is(.oad-c-stack[data-direction="horizontal"], .oad-c-grid) > .oad-c-stat .oad-c-stat-label { font-size: var(--oad-ui-label); }
.oad-root .oad-c-group[data-emphasis="high"] > .oad-c-group-body > .oad-c-stat .oad-c-stat-value { font-size: calc(var(--oad-type-figure-size, 32px) * 1.125); }
.oad-root .oad-c-group[data-emphasis="high"] > .oad-c-group-body > .oad-c-stack > .oad-c-stat .oad-c-stat-value { font-size: calc(var(--oad-type-figure-size, 32px) * 1.25); }
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-stat:last-child:not(:first-child) { text-align: end; align-items: flex-end; }
/* A card that leads with one figure: the figure large, its label small and muted above it. */
.oad-root .oad-c-group[data-emphasis="high"] > .oad-c-group-body > .oad-c-stat:first-child .oad-c-stat-value { font-size: calc(var(--oad-type-figure-size, 32px) * 1.25); line-height: 1.1; }
.oad-root .oad-c-group[data-emphasis="high"] > .oad-c-group-body > .oad-c-stat:first-child .oad-c-stat-label { order: -1; margin-bottom: 2px; }
/* Fields side by side in a filter row: labels on one line, inputs on one line, and a button level with the inputs. */
.oad-root .oad-c-stack[data-direction="horizontal"]:has(> .oad-field) { align-items: flex-start; }
.oad-root .oad-c-stack[data-direction="horizontal"]:has(> .oad-field > .oad-label) > .oad-c-button { margin-top: calc((var(--oad-ui-size) - 1px) * 1.35 + 6px); }
.oad-root .oad-c-grid > .oad-c-stat:last-child:not(:first-child), .oad-root .oad-c-stack[data-direction="horizontal"]:has(> .oad-c-stat + .oad-c-stat) > .oad-c-stat:last-child { text-align: start; align-items: flex-start; }
.oad-root .oad-c-progress { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.oad-root .oad-c-progress-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0 var(--oad-ui-s); }
.oad-root .oad-c-progress-label { font-size: calc(var(--oad-ui-size) - 1px); font-weight: var(--oad-ui-strong); }
.oad-root .oad-c-progress-amount { font-variant-numeric: tabular-nums; font-size: var(--oad-ui-small); }
.oad-root .oad-c-progress-bar { -webkit-appearance: none; appearance: none; display: block; width: 100%; height: 10px; border: 0; border-radius: 999px; background: var(--oad-ui-track); overflow: hidden; color: var(--oad-ui-accent); accent-color: var(--oad-ui-accent); }
.oad-root .oad-c-progress-bar::-webkit-progress-bar { background: var(--oad-ui-track); border-radius: 999px; }
.oad-root .oad-c-progress-bar::-webkit-progress-value { background: var(--oad-ui-accent); border-radius: 999px; }
.oad-root .oad-c-progress-bar::-moz-progress-bar { background: var(--oad-ui-accent); border-radius: 999px; }
/* No known amount: stripes on the track, in a square tile that repeats exactly; they drift one tile along the bar at a steady pace where motion is welcome, and stand still otherwise. */
.oad-root .oad-c-progress-bar:indeterminate { --oad-progress-stripe: color-mix(in srgb, var(--oad-ui-accent) 22%, var(--oad-ui-track)); background: linear-gradient(-45deg, var(--oad-progress-stripe) 25%, transparent 25% 50%, var(--oad-progress-stripe) 50% 75%, transparent 75%) 0 0 / 22px 22px repeat, var(--oad-ui-track); }
@media (prefers-reduced-motion: no-preference) { .oad-root .oad-c-progress-bar:indeterminate { animation: oad-progress-drift 1.4s linear infinite; } }
@keyframes oad-progress-drift { to { background-position: 22px 0; } }
/* Right to left, the stripes lean the other way and drift toward the inline end. */
.oad-root .oad-c-progress-bar:indeterminate:dir(rtl) { background: linear-gradient(45deg, var(--oad-progress-stripe) 25%, transparent 25% 50%, var(--oad-progress-stripe) 50% 75%, transparent 75%) 0 0 / 22px 22px repeat, var(--oad-ui-track); }
@media (prefers-reduced-motion: no-preference) { .oad-root .oad-c-progress-bar:indeterminate:dir(rtl) { animation-name: oad-progress-drift-back; } }
@keyframes oad-progress-drift-back { to { background-position: -22px 0; } }
.oad-root .oad-c-progress-bar:indeterminate::-webkit-progress-bar { background: transparent; }
.oad-root .oad-c-alert { align-items: flex-start; }
.oad-root .oad-c-alert-icon { display: inline-flex; padding-top: 1px; color: var(--oad-tone); }
.oad-root .oad-c-alert-message { margin-top: 2px; color: var(--oad-ui-secondary); font-size: calc(var(--oad-ui-size) - 1px); }
.oad-root .oad-c-alert > .oad-btn { margin-block: -10px; margin-inline: 0 -10px; }
/* An alert's actions follow its message on its line, centred on the words, or go under them when there is no room; the control to dismiss stays after both. */
.oad-root .oad-c-alert-text { min-width: 0; }
.oad-root .oad-c-alert .oad-c-headline { align-items: center; }
.oad-root .oad-c-alert .oad-c-actions { height: auto; margin-block: -7px; }
.oad-root .oad-c-alert .oad-c-actions[data-wrapped] { margin: 10px 0 0; }

/* Inputs */
.oad-root .oad-required { font-weight: 400; color: var(--oad-ui-muted); font-size: var(--oad-ui-small); }
.oad-root .oad-error-mark { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; margin-top: 1px; border-radius: 999px; background: var(--oad-ui-danger); color: var(--oad-ui-surface); font-weight: 700; font-size: 11px; line-height: 1; }
.oad-root .oad-c-input-box { display: flex; align-items: center; min-height: 44px; border: 1px solid var(--oad-ui-outline); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); min-width: 0; transition: border-color var(--oad-ui-quick) ease; }
.oad-root .oad-c-input-box:hover { border-color: var(--oad-ui-secondary); }
.oad-root .oad-c-input-box > .oad-input { border: 0; min-height: 42px; flex: 1 1 auto; min-width: 0; background: transparent; box-shadow: none; }
.oad-root .oad-c-input-box > .oad-input:focus-visible { outline: none; }
.oad-root .oad-c-input-box:focus-within { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; border-color: var(--oad-ui-focus); }
.oad-root .oad-c-input-box:has(> [aria-invalid="true"]) { border-color: var(--oad-ui-danger); box-shadow: inset 0 0 0 1px var(--oad-ui-danger); }
.oad-root .oad-c-adorn { padding-inline: 12px 0; color: var(--oad-ui-muted); font-weight: 500; white-space: nowrap; }
.oad-root .oad-c-adorn:not([hidden]) + .oad-input { padding-inline-start: 4px; }
.oad-root .oad-input + .oad-c-adorn { padding-inline: 0 12px; }
.oad-root .oad-c-number { font-variant-numeric: tabular-nums; }
.oad-root .oad-input:disabled, .oad-root .oad-select:disabled, .oad-root .oad-c-input-box:has(> :disabled) { opacity: 0.5; cursor: not-allowed; background: var(--oad-ui-hover); }
.oad-root .oad-field:has(.oad-input:disabled, .oad-select:disabled) > .oad-label { color: var(--oad-ui-muted); }
.oad-root .oad-c-switch { position: relative; display: inline-flex; align-items: center; gap: 12px; min-height: 44px; cursor: pointer; align-self: flex-start; max-width: 100%; }
.oad-root input.oad-c-switch-input { position: absolute; inset-inline-start: 0; top: 50%; width: 40px; height: 24px; margin: -12px 0 0; opacity: 0; cursor: pointer; }
.oad-root .oad-c-switch-track { position: relative; flex: none; width: 40px; height: 24px; border-radius: 999px; background: var(--oad-ui-outline); transition: background-color var(--oad-ui-quick) ease; }
.oad-root .oad-c-switch-track::after { content: ""; position: absolute; top: 3px; inset-inline-start: 3px; width: 18px; height: 18px; border-radius: 999px; background: #ffffff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); transition: inset-inline-start var(--oad-ui-quick) ease; }
.oad-root input.oad-c-switch-input:checked + .oad-c-switch-track { background: var(--oad-ui-accent); }
.oad-root input.oad-c-switch-input:checked + .oad-c-switch-track::after { inset-inline-start: 19px; }
.oad-root input.oad-c-switch-input:focus-visible + .oad-c-switch-track { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root input.oad-c-switch-input:disabled + .oad-c-switch-track { opacity: 0.45; }
.oad-root .oad-c-switch:has(input:disabled) { cursor: not-allowed; color: var(--oad-ui-muted); }
.oad-root .oad-c-switch-label { min-width: 0; }
.oad-root .oad-c-switch-text { display: flex; flex-direction: column; min-width: 0; }
/* With a hint under its label, the switch lines up with the label's line. */
.oad-root .oad-c-switch:has(.oad-c-switch-hint:not([hidden])) { align-items: flex-start; padding-block: 10px; }
.oad-root .oad-c-switch-state { display: none; }
.oad-root .oad-c-options { display: flex; flex-direction: column; gap: 0; }
.oad-root .oad-c-choice-set { gap: 2px; }
.oad-root .oad-c-choice-set > legend { margin-bottom: 2px; }
.oad-root .oad-c-option { padding: 11px 0; min-height: 44px; }
.oad-root .oad-c-option-text { display: flex; flex-direction: column; min-width: 0; }
.oad-root .oad-c-choice-set:disabled .oad-c-option { cursor: not-allowed; color: var(--oad-ui-muted); }
.oad-root .oad-c-choice-set[aria-invalid="true"] .oad-c-options { border-inline-start: 2px solid var(--oad-ui-danger); padding-inline-start: 12px; }
/* An option's color or symbol before its label in the radio form, centred on the label's first line. */
.oad-root .oad-c-option-mark { display: inline-flex; flex: none; align-items: center; height: 1lh; color: var(--oad-ui-secondary); }
.oad-root .oad-c-option-mark .oad-c-dot { width: 16px; height: 16px; }
.oad-root .oad-c-option-mark .oad-icon { width: 20px; height: 20px; }
/* A palette: the choice's radio group drawn as its colors or its symbols, where an input sits under its label. Each option is a press target of the icon-only button's size; its label is its name and its tip. */
.oad-root .oad-c-palette { gap: 6px; }
.oad-root .oad-c-palette > legend { margin-bottom: 6px; }
.oad-root .oad-c-palette-box { display: flex; min-width: 0; }
.oad-root .oad-c-palette-row { display: flex; flex-wrap: wrap; min-width: 0; max-width: 100%; }
.oad-root .oad-c-palette-item { position: relative; display: inline-flex; flex: none; align-items: center; justify-content: center; width: 44px; height: 44px; border-radius: 8px; color: var(--oad-ui-secondary); cursor: pointer; }
.oad-root .oad-c-palette-input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: inherit; }
.oad-root .oad-c-palette-mark { display: inline-flex; pointer-events: none; }
.oad-root .oad-c-palette-item .oad-icon { width: 20px; height: 20px; }
.oad-root .oad-c-palette-item:has(> .oad-c-palette-input:focus-visible) { outline: 2px solid var(--oad-ui-focus); outline-offset: -2px; }
.oad-root .oad-c-palette-item:hover > .oad-c-button-tip { opacity: 1; clip-path: inset(0); transition: opacity var(--oad-ui-quick) ease 400ms, clip-path 0s linear 400ms; }
.oad-root .oad-c-palette-item:has(> .oad-c-palette-input:focus-visible) > .oad-c-button-tip { opacity: 1; clip-path: inset(0); transition: none; }
/* Colors: dots of one size, the picked one ringed; the first dot lines up with the label. A hairline inside each dot keeps its edge on a surface of its own color. */
.oad-root .oad-c-palette-row[data-kind="swatch"] { margin-inline-start: -10px; max-width: calc(100% + 10px); }
.oad-root .oad-c-palette-row[data-kind="swatch"] > .oad-c-palette-item { border-radius: 50%; }
.oad-root .oad-c-dot { display: block; flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--oad-c-dot-color, var(--oad-ui-accent)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--oad-ui-text) 24%, transparent); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
/* A dot whose color has too little contrast with what is behind it (data-edge, set where it is drawn) gets an edge of the outline color, or of the text color where the outline has too little contrast too; its color stays. */
.oad-root .oad-c-dot[data-edge] { box-shadow: inset 0 0 0 1px var(--oad-ui-outline); }
.oad-root .oad-c-dot[data-edge="strong"] { box-shadow: inset 0 0 0 1px var(--oad-ui-text); }
.oad-root .oad-c-palette-item[data-checked] .oad-c-dot { outline: 2px solid var(--oad-ui-text); outline-offset: 2px; }
/* Tools: square buttons sitting together, the picked one raised as a pressed segment is. The row is as tall as an input, its buttons each a whole press target, the raised segment drawn 2px inside its button. */
.oad-root .oad-c-palette-row[data-kind="icon"] { border-radius: 10px; background: color-mix(in srgb, var(--oad-ui-text) 5%, var(--oad-ui-surface)); }
.oad-root .oad-c-palette-row[data-kind="icon"] > .oad-c-palette-item:hover { color: var(--oad-ui-text); }
.oad-root .oad-c-palette-row[data-kind="icon"] > .oad-c-palette-item[data-checked] { color: var(--oad-ui-text); }
.oad-root .oad-c-palette-row[data-kind="icon"] > .oad-c-palette-item[data-checked]::before { content: ""; position: absolute; inset: 2px; border-radius: 8px; background: var(--oad-ui-surface); box-shadow: 0 1px 2px rgba(16, 18, 22, 0.08), 0 0 0 1px color-mix(in srgb, var(--oad-ui-outline) 75%, var(--oad-ui-text)); pointer-events: none; }
.oad-root .oad-c-palette-row[data-kind="icon"] .oad-c-palette-mark { position: relative; }
.oad-root .oad-c-palette:disabled .oad-c-palette-item { cursor: not-allowed; color: var(--oad-ui-muted); }
.oad-root .oad-c-palette:disabled .oad-c-dot { opacity: 0.45; }
.oad-root .oad-c-palette[aria-invalid="true"] .oad-c-palette-box { border-inline-start: 2px solid var(--oad-ui-danger); padding-inline-start: 12px; }
.oad-root .oad-select { -webkit-appearance: none; appearance: none; padding-inline-end: 36px; cursor: pointer; background-image: linear-gradient(45deg, transparent 50%, var(--oad-ui-secondary) 50%), linear-gradient(135deg, var(--oad-ui-secondary) 50%, transparent 50%); background-position: calc(100% - 19px) 52%, calc(100% - 14px) 52%; background-size: 5px 5px, 5px 5px; background-repeat: no-repeat; }
.oad-root .oad-select:dir(rtl) { background-position: 14px 52%, 19px 52%; }
/* An iPhone or iPad draws a date or time field at a size of its own: wider than its place, lower than the other fields, its text in the middle. There the page draws it, like every other field. */
@supports (-webkit-touch-callout: none) {
  .oad-root .oad-c-date { -webkit-appearance: none; appearance: none; line-height: 42px; text-align: start; }
  .oad-root .oad-c-date::-webkit-date-and-time-value { text-align: start; margin: 0; }
}
.oad-root .oad-c-range-row { display: flex; align-items: center; gap: var(--oad-ui-m); min-width: 0; }
.oad-root .oad-c-range { flex: 1 1 auto; min-width: 0; min-height: 44px; margin: 0; accent-color: var(--oad-ui-accent); }
.oad-root .oad-c-range-value { min-width: 4ch; text-align: end; font-variant-numeric: tabular-nums; font-weight: var(--oad-ui-strong); }
.oad-root .oad-c-file-row { display: flex; flex-wrap: wrap; gap: var(--oad-ui-s); align-items: center; }
.oad-root .oad-c-files { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
.oad-root .oad-c-file { display: flex; align-items: center; gap: 10px; min-height: 48px; padding-block: 0; padding-inline: 2px 0; border-bottom: 1px solid var(--oad-ui-hairline); min-width: 0; }
.oad-root .oad-c-file:first-child { border-top: 1px solid var(--oad-ui-hairline); }
.oad-root .oad-c-file > .oad-icon { color: var(--oad-ui-muted); }
.oad-root .oad-c-file-name { font-weight: 500; }
.oad-root .oad-c-file .oad-small { margin-inline-start: 6px; }

/* Actions */
.oad-root .oad-c-form { display: flex; flex-direction: column; gap: var(--oad-ui-l); min-width: 0; max-width: 46rem; }
.oad-root .oad-c-group-body > .oad-c-form, .oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-form { max-width: none; }
.oad-root .oad-c-form-body { display: flex; flex-direction: column; gap: 20px; min-width: 0; }
.oad-root .oad-c-form-body > .oad-c-group:not([data-emphasis="high"]) + * { margin-top: 4px; }
.oad-root .oad-c-form-actions { display: flex; flex-wrap: wrap; gap: var(--oad-ui-s); align-items: center; }
.oad-root .oad-c-form-summary { align-self: stretch; }
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-form { flex-direction: row; flex-wrap: nowrap; align-items: flex-start; gap: var(--oad-ui-s); }
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-form > .oad-c-form-body { min-width: 6rem; }
/* A form in a row keeps room for a field of 12rem beside its button: where the row cannot give it that, the form goes onto a line of its own. */
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-form { min-width: min(100%, 19rem); }
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-form > .oad-c-form-actions { margin-top: var(--oad-ui-label-offset); }
.oad-root .oad-c-stack[data-direction="horizontal"] > .oad-c-form > .oad-c-form-body { flex: 1 1 12rem; }
.oad-root .oad-c-button .oad-c-button-icon { display: inline-flex; }
/* A label that does not fit its place wraps onto more lines inside the button, which grows in height; one that fits is drawn on one line as before. In a table cell, whose grid scrolls sideways, it keeps one line. */
.oad-root .oad-c-button { white-space: normal; max-width: 100%; padding-block: 8px; }
.oad-root .oad-c-button > span[dir] { min-width: 0; overflow-wrap: anywhere; }
.oad-root .oad-c-table-grid .oad-c-button { white-space: nowrap; }
/* A button that shows its icon alone is a square of the smallest press target; its label is its name, shown as a tip while the pointer rests on it or keyboard focus is on it, above a table's pinned header. */
.oad-root .oad-c-button.oad-c-button--icon { position: relative; flex: none; width: 44px; min-width: 44px; height: 44px; padding: 0; }
.oad-root .oad-c-button--icon .oad-icon { margin: 0; }
.oad-root .oad-c-button-tip {
  position: absolute; top: calc(100% + 6px); left: 50%; transform: translateX(-50%); z-index: 4;
  width: max-content; max-width: 16rem; padding: 6px 10px; border-radius: 8px;
  background: var(--oad-ui-text); color: var(--oad-ui-surface); box-shadow: var(--oad-ui-shadow);
  font-size: 12px; font-weight: 500; line-height: 1.35; white-space: normal; text-align: center; overflow-wrap: anywhere;
  pointer-events: none; opacity: 0; clip-path: inset(50%); transition: opacity var(--oad-ui-quick) ease, clip-path 0s linear var(--oad-ui-quick);
}
.oad-root .oad-c-button--icon:hover > .oad-c-button-tip { opacity: 1; clip-path: inset(0); transition: opacity var(--oad-ui-quick) ease 400ms, clip-path 0s linear 400ms; }
.oad-root .oad-c-button--icon:focus-visible > .oad-c-button-tip { opacity: 1; clip-path: inset(0); transition: none; }
.oad-root .oad-c-actions .oad-c-button-tip { left: auto; transform: none; inset-inline-end: 0; }
/* While the handler of a press runs, after a short wait: the content is drawn under a turning mark in the same place, so nothing moves. */
.oad-root .oad-btn[data-working] { position: relative; opacity: 1; cursor: progress; }
.oad-root .oad-btn[data-working] > :not(.oad-visually-hidden) { opacity: 0; }
.oad-root .oad-btn[data-working]::after { content: ""; position: absolute; top: 50%; left: 50%; width: 16px; height: 16px; margin: -8px 0 0 -8px; border: 2px solid currentColor; border-inline-end-color: transparent; border-radius: 50%; animation: oad-turn 0.8s linear infinite; }
@keyframes oad-turn { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .oad-root .oad-btn[data-working]::after { animation: none; } }
/* A control's actions (see controls/header.ts): the title takes the room left and wraps as before; the actions keep their size, one line of the title high and centred on it, or under the title, at its start, when they need more than half of the line. */
.oad-root .oad-c-headline { display: flex; flex-direction: row; flex-wrap: wrap; align-items: flex-start; gap: 0 12px; min-width: 0; }
.oad-root .oad-c-headline > :first-child { flex: 1 1 0%; min-width: 50%; }
.oad-root .oad-c-actions { flex: none; display: flex; align-items: center; justify-content: flex-end; gap: 8px; height: 1lh; max-width: 100%; min-width: 0; --oad-actions-lead: 0px; --oad-actions-pull: 0px; }
.oad-root .oad-c-actions[data-wrapped] { height: auto; justify-content: flex-start; margin-top: 8px; }
.oad-root .oad-c-actions[data-alone] { height: auto; margin-inline-start: auto; }
.oad-root :where(.oad-c-actions) > * { font-family: var(--oad-ui-family); font-size: var(--oad-ui-size); font-weight: var(--oad-type-body-weight, 400); line-height: var(--oad-type-body-line-height, 1.5); }
/* Controls among the actions are compact: buttons 36 high in the small size, a choice without its visible label (it stays its name), a row of them close together. */
.oad-root .oad-c-actions .oad-c-stack[data-direction="horizontal"][data-gap] { flex-wrap: nowrap; align-items: center; gap: 8px; }
.oad-root .oad-c-actions .oad-c-stack[data-direction="horizontal"] > :is(.oad-c-button, .oad-c-switch, .oad-c-link, .oad-c-choice, .oad-field, .oad-c-text, .oad-c-badge) { flex: none; margin-top: 0; }
.oad-root .oad-c-actions .oad-c-button:not(.oad-c-button--icon) { min-height: 36px; padding-inline: 14px; font-size: var(--oad-ui-small); }
.oad-root .oad-c-actions .oad-c-button .oad-icon { width: 16px; height: 16px; }
.oad-root .oad-c-actions .oad-c-button--icon .oad-icon { width: 20px; height: 20px; }
/* A button with no box at either end of the actions lines its icon or words up with the edge, as the control to dismiss an alert does.
   Whether the actions sit beside the title or under it is read from where the line put them, so nothing their place changes may change the room they take on the line:
   the trailing button keeps its pull in both places, and under the title the group is moved to the start with a relative offset, which takes no room. A margin there
   would make the group narrower under the title than beside it, and a group that fits beside the title only when narrower would move between the two places on every frame. */
.oad-root .oad-c-actions :is(.oad-c-button--icon.oad-btn--quiet:last-child, .oad-c-stack > .oad-c-button--icon.oad-btn--quiet:last-child) { margin-inline-end: -12px; }
.oad-root .oad-c-actions[data-wrapped] { position: relative; inset-inline-start: calc(var(--oad-actions-lead) + var(--oad-actions-pull)); }
.oad-root .oad-c-actions[data-wrapped]:has(> .oad-btn--quiet:first-child, > .oad-c-stack:first-child > .oad-btn--quiet:first-child) { --oad-actions-lead: -14px; }
.oad-root .oad-c-actions[data-wrapped]:has(> .oad-c-button--icon.oad-btn--quiet:first-child, > .oad-c-stack:first-child > .oad-c-button--icon.oad-btn--quiet:first-child) { --oad-actions-lead: -12px; }
.oad-root .oad-c-actions .oad-btn--quiet:not(.oad-btn--caution) { color: var(--oad-ui-secondary); }
.oad-root .oad-c-actions .oad-btn--quiet:not(.oad-btn--caution):hover { color: var(--oad-ui-text); }
.oad-root .oad-c-actions .oad-label { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
.oad-root .oad-c-actions .oad-select { min-height: 36px; width: auto; font-size: var(--oad-ui-small); }
.oad-root .oad-c-actions .oad-c-options { flex-direction: row; flex-wrap: wrap; gap: 0 14px; }
.oad-root .oad-c-actions .oad-c-option { min-height: 36px; padding: 0; align-items: center; font-size: var(--oad-ui-small); }
.oad-root .oad-c-link { display: inline-flex; align-items: center; min-height: 44px; max-width: 100%; }
.oad-root .oad-link { color: var(--oad-ui-accent); font-weight: 500; text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 0.2em; cursor: pointer; display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0 0.3em; }
.oad-root .oad-link:hover { color: var(--oad-ui-on-tint); text-decoration-thickness: 2px; }
.oad-root .oad-link--none, .oad-root .oad-link[aria-disabled="true"] { color: var(--oad-ui-muted); text-decoration: none; cursor: default; }
.oad-root .oad-c-link-host { color: var(--oad-ui-muted); font-size: var(--oad-ui-small); font-weight: 400; text-decoration: none; }
.oad-root .oad-link .oad-icon { width: 14px; height: 14px; }

/* Collections. A box of their own on the ground; flush inside a card or a dialog, which already draws one. */
.oad-root .oad-c-list { min-width: 0; }
.oad-root .oad-c-list-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-surface); overflow: hidden; }
.oad-root .oad-c-list-item { display: flex; flex-direction: column; justify-content: center; gap: 4px; min-height: 48px; padding: 8px 16px; border-top: 1px solid var(--oad-ui-hairline); min-width: 0; }
.oad-root .oad-c-list-item:first-child { border-top: 0; }
.oad-root .oad-c-list-item[data-selectable] { cursor: pointer; }
.oad-root .oad-c-list-item[data-selectable]:hover { background: var(--oad-ui-hover); }
.oad-root .oad-c-list-item:focus-visible { outline-offset: -2px; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list-items { border: 0; border-radius: 0; background: transparent; overflow: visible; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list-item { padding-inline: 0; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list-item:first-child { border-top: 1px solid var(--oad-ui-hairline); }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list-item[data-selectable] { padding-inline: 8px; margin-inline: -8px; border-radius: var(--oad-ui-r-m); }
.oad-root .oad-c-list-item > .oad-c-stack[data-direction="horizontal"] { align-items: center; }
.oad-root .oad-c-list-item > .oad-c-switch { align-self: stretch; }
/* Items that move between places (paint/move.ts): the Move control and its menu, the raised copy that follows the pointer, the copy that shows an item on its way, and the marks of a drag. Every rule needs a mark the moves put on: a page without movable items is drawn as before. An empty list that takes items is one card high, so that it is easy to let an item go on and the page does not shift when one lands there. Where nothing hovers, or the window is narrow, the Move control always shows. */
.oad-root [data-oad-movable] { position: relative; }
.oad-root .oad-c-list[data-oad-place] > .oad-c-empty { box-sizing: border-box; display: flex; align-items: center; justify-content: center; min-height: 48px; padding: 12px 16px; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list[data-oad-place] > .oad-c-empty { padding: 12px 0; }
.oad-root .oad-c-list[data-oad-place] > .oad-c-empty[hidden] { display: none; }
.oad-root .oad-c-list-item[data-oad-movable] { padding-inline-end: 40px; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list-item[data-oad-movable] { padding-inline-end: 28px; }
.oad-root .oad-move-control { position: absolute; top: max(2px, calc(8px + 0.5lh - 14px)); inset-inline-end: 8px; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; margin: 0; border: 0; border-radius: var(--oad-ui-r-s); background: transparent; color: var(--oad-ui-muted); cursor: grab; touch-action: none; -webkit-tap-highlight-color: transparent; transition: opacity var(--oad-ui-quick) ease, background-color var(--oad-ui-quick) ease, color var(--oad-ui-quick) ease; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list-item[data-oad-movable] > .oad-move-control { inset-inline-end: -4px; }
.oad-root .oad-move-control .oad-icon { width: 18px; height: 18px; stroke-width: 3.2; }
.oad-root .oad-move-control:hover, .oad-root .oad-move-control[aria-expanded="true"] { background: var(--oad-ui-press); color: var(--oad-ui-text); }
.oad-root .oad-move-control:focus-visible { outline-offset: 0; }
.oad-root .oad-move-control[aria-disabled="true"] { cursor: default; }
@media (hover: hover) and (min-width: 641px) {
  .oad-root .oad-move-control { opacity: 0; }
  .oad-root [data-oad-movable]:is(:hover, :focus-within) > .oad-move-control, .oad-root .oad-move-control:is(:focus-visible, [aria-expanded="true"]), .oad-root .oad-move-lift .oad-move-control { opacity: 1; }
}
.oad-root [data-oad-lifted] { opacity: 0.35; }
.oad-root [data-oad-moving], .oad-root .oad-move-on-way { opacity: 0.55; }
.oad-root .oad-move-on-way { pointer-events: none; }
.oad-root .oad-move-on-way[data-oad-done] { opacity: 1; }
.oad-root [data-oad-gliding] { opacity: 0 !important; }
.oad-root [data-oad-away] { position: absolute !important; width: 1px !important; height: 1px !important; min-height: 0 !important; padding: 0 !important; margin: -1px !important; overflow: hidden !important; clip: rect(0 0 0 0) !important; clip-path: inset(50%) !important; white-space: nowrap !important; border: 0 !important; }
.oad-root[data-oad-dragging], .oad-root[data-oad-dragging] * { cursor: grabbing !important; -webkit-user-select: none; user-select: none; }
/* A raised copy may be shown in the top layer as a popover. The browser's own rule for popovers gives it a padding where nothing else does; this rule, which every rule of the page outweighs, takes that back. */
:where(.oad-root .oad-move-lift) { padding: 0; }
.oad-root .oad-move-lift { position: fixed; inset: auto; margin: 0; z-index: 2147483000; pointer-events: none; overflow: hidden; color: inherit; background: var(--oad-ui-surface); border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); box-shadow: var(--oad-ui-shadow-high); }
.oad-root [data-oad-target] { border-radius: var(--oad-ui-r-box); background-color: var(--oad-ui-tint); box-shadow: 0 0 0 6px var(--oad-ui-tint); outline: 2px solid var(--oad-ui-accent); outline-offset: 6px; }
/* Where a dragged item will stand: a line in the gap, out of the flow so that nothing shifts, above the list's items and the place's outline, and under the raised copy and the menu. */
.oad-root .oad-move-line { position: fixed; left: 0; top: 0; height: 2px; margin: 0; padding: 0; border-radius: 1px; background: var(--oad-ui-accent); pointer-events: none; z-index: 2147482999; }
.oad-root .oad-move-line[hidden] { display: none; }
/* The line's faint trace, in the same place, over the raised copy: where the copy covers the line it still shows where the item will stand, and the copy's text stays whole. It may be shown in the top layer as a popover, whose own rule its insets, border and overflow answer. */
.oad-root .oad-move-trace { position: fixed; inset: 0 auto auto 0; height: 2px; margin: 0; padding: 0; border: 0; overflow: visible; border-radius: 1px; background: var(--oad-ui-accent); opacity: 0.25; box-shadow: none; pointer-events: none; z-index: 2147483001; }
.oad-root .oad-move-trace[hidden] { display: none; }
.oad-root [data-oad-landing][hidden] { display: block !important; }
.oad-root .oad-c-list-items[data-oad-landing][hidden] { display: flex !important; }
.oad-root .oad-c-list:has(> .oad-c-list-items[data-oad-landing]) > .oad-c-empty { display: none !important; }
.oad-root .oad-move-menu { position: fixed; inset: auto; left: 0; top: 0; margin: 0; z-index: 2147483001; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; width: max-content; min-width: 184px; max-width: min(296px, calc(100vw - 16px)); padding: 6px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-raised); color: var(--oad-ui-text); box-shadow: var(--oad-ui-shadow-high); font-family: var(--oad-ui-family); font-size: var(--oad-ui-size); font-weight: var(--oad-type-body-weight, 400); line-height: 1.35; text-align: start; white-space: normal; cursor: default; }
/* In dark mode a shadow hardly shows on the dark ground: the menu and the raised copy have the edge the host's raised panels have there. */
.oad-root[data-mode="dark"] :is(.oad-move-menu, .oad-move-lift), .oad-root .oad-shell[data-mode="dark"] :is(.oad-move-menu, .oad-move-lift), .oad-root .oad-surface[data-mode="dark"] :is(.oad-move-menu, .oad-move-lift) { border-color: var(--oad-ui-control); }
.oad-root .oad-move-entry { display: flex; align-items: center; flex: none; width: 100%; min-height: 36px; padding: 6px 12px; border: 0; border-radius: var(--oad-ui-r-m); background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.oad-root .oad-move-entry:hover { background: var(--oad-ui-hover); }
.oad-root .oad-move-rule { flex: none; height: 1px; margin: 3px 8px; background: var(--oad-ui-hairline); }
.oad-root .oad-move-entry:focus { outline: none; background: var(--oad-ui-press); }
.oad-root .oad-move-entry:focus-visible { outline: 2px solid var(--oad-ui-focus); outline-offset: -2px; }
@media (pointer: coarse) { .oad-root .oad-move-entry { min-height: 44px; } }
/* An empty list, table or chart looks alike: the muted words, centred, in the same box the content would have. */
.oad-root .oad-c-empty { padding: 32px 16px; text-align: center; color: var(--oad-ui-muted); }
.oad-root .oad-c-list > .oad-c-empty { border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-surface); }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-list > .oad-c-empty { border: 0; border-top: 1px solid var(--oad-ui-hairline); border-radius: 0; padding: 20px 0; }

/* The data grid: one white box with radius 12 and a hairline border; a 40 high header of small muted labels; 48 high rows with hairline separators. */
.oad-root .oad-c-table { display: flex; flex-direction: column; min-width: 0; }
.oad-root .oad-c-table-box { position: relative; display: flex; flex-direction: column; min-width: 0; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-surface); overflow: hidden; }
.oad-root .oad-c-table-wrap { overflow: auto; min-width: 0; overscroll-behavior-x: contain; background-color: var(--oad-ui-surface); }
/* A grid that scrolls sideways shows a soft shadow at the side that has more (the box's data-more-start and data-more-end). */
.oad-root .oad-c-table-box::after { content: ""; position: absolute; top: 0; bottom: 0; inset-inline-end: 0; width: 28px; z-index: 3; pointer-events: none; opacity: 0; transition: opacity var(--oad-ui-quick); background: linear-gradient(to left, rgba(16, 18, 22, 0.12), rgba(16, 18, 22, 0)); }
.oad-root .oad-c-table-box[data-more-end]::after { opacity: 1; }
.oad-root .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first] { box-shadow: 8px 0 12px -10px rgba(16, 18, 22, 0.35); }
.oad-root .oad-c-table-box[data-more-start] .oad-c-table-grid .oad-c-pick-col { box-shadow: none; }
/* On a dark page a shadow hardly darkens the surface, so the cue there is a faint light of the text color, as the canvas's tool strip shows it. */
.oad-root[data-mode="dark"] .oad-c-table-box::after, .oad-root .oad-shell[data-mode="dark"] .oad-c-table-box::after, .oad-root .oad-surface[data-mode="dark"] .oad-c-table-box::after { background: linear-gradient(to left, color-mix(in srgb, var(--oad-ui-text) 10%, transparent), transparent); }
.oad-root[data-mode="dark"] .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first]:not(.oad-c-pick-col), .oad-root .oad-shell[data-mode="dark"] .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first]:not(.oad-c-pick-col), .oad-root .oad-surface[data-mode="dark"] .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first]:not(.oad-c-pick-col) { box-shadow: 8px 0 12px -10px color-mix(in srgb, var(--oad-ui-text) 30%, transparent); }
.oad-root .oad-c-table-box:dir(rtl)::after { background: linear-gradient(to right, rgba(16, 18, 22, 0.12), rgba(16, 18, 22, 0)); }
.oad-root[data-mode="dark"] .oad-c-table-box:dir(rtl)::after, .oad-root .oad-shell[data-mode="dark"] .oad-c-table-box:dir(rtl)::after, .oad-root .oad-surface[data-mode="dark"] .oad-c-table-box:dir(rtl)::after { background: linear-gradient(to right, color-mix(in srgb, var(--oad-ui-text) 10%, transparent), transparent); }
.oad-root .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first]:dir(rtl) { box-shadow: -8px 0 12px -10px rgba(16, 18, 22, 0.35); }
.oad-root[data-mode="dark"] .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first]:not(.oad-c-pick-col):dir(rtl), .oad-root .oad-shell[data-mode="dark"] .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first]:not(.oad-c-pick-col):dir(rtl), .oad-root .oad-surface[data-mode="dark"] .oad-c-table-box[data-more-start] .oad-c-table-grid :is(th, td)[data-first]:not(.oad-c-pick-col):dir(rtl) { box-shadow: -8px 0 12px -10px color-mix(in srgb, var(--oad-ui-text) 30%, transparent); }
.oad-root .oad-c-table-grid { width: 100%; border-collapse: separate; border-spacing: 0; font-size: calc(var(--oad-ui-size) - 1px); font-variant-numeric: tabular-nums; line-height: 1.4; }
.oad-root .oad-c-table-caption { caption-side: top; }
.oad-root .oad-c-table-grid :is(th, td) { padding: 0 16px; text-align: start; vertical-align: middle; background: var(--oad-ui-surface); }
.oad-root .oad-c-table-grid thead th { position: sticky; top: 0; z-index: 2; height: 40px; border-bottom: 1px solid var(--oad-ui-border); color: var(--oad-ui-muted); font-size: var(--oad-ui-label); font-weight: var(--oad-ui-strong); letter-spacing: 0.02em; white-space: nowrap; }
.oad-root .oad-c-table-grid tbody :is(th, td) { height: 48px; border-bottom: 1px solid var(--oad-ui-hairline); padding-block: 6px; }
.oad-root .oad-c-table-grid tbody tr:last-child > :is(th, td) { border-bottom: 0; }
.oad-root .oad-c-table-grid :is(th, td)[data-numeric] { text-align: end; }
.oad-root .oad-c-table-grid td[data-format]:not([data-format="text"]) { white-space: nowrap; }
.oad-root .oad-c-table-grid td[data-format="custom"] { padding-block: 4px; }
/* The first column has room: it is not wrapped to a sliver while other columns are cut off at the end. */
.oad-root .oad-c-table-grid td[data-first] { font-weight: 500; min-width: 15rem; }
.oad-root .oad-c-table-grid th[data-first] { min-width: 15rem; }
.oad-root .oad-c-table-grid td[data-format="text"] { max-width: 28rem; white-space: nowrap; }
.oad-root .oad-c-table-grid td[data-format="text"][data-long] { white-space: normal; min-width: 14rem; }
.oad-root .oad-c-table-grid td[data-format="text"][data-first] { white-space: normal; }
.oad-root .oad-c-cell-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: break-word; }
.oad-root .oad-c-cell-none { color: var(--oad-ui-muted); }
.oad-root .oad-c-cell-yes { display: inline-flex; color: var(--oad-ui-accent); }
.oad-root .oad-c-cell-yes .oad-icon { width: 18px; height: 18px; }
.oad-root .oad-c-table-grid td > :is(.oad-c-stack, .oad-c-switch) { margin-block: -4px; }
/* Sortable headers are buttons that show their direction. */
.oad-root .oad-c-sort { display: inline-flex; align-items: center; gap: 4px; min-height: 40px; min-width: 44px; margin: 0 -6px; padding: 0 6px; border: 0; border-radius: var(--oad-ui-r-s); background: transparent; color: inherit; font: inherit; font-weight: inherit; letter-spacing: inherit; cursor: pointer; text-align: inherit; }
.oad-root th[data-numeric] .oad-c-sort { flex-direction: row-reverse; }
.oad-root .oad-c-sort:hover { color: var(--oad-ui-text); background: var(--oad-ui-hover); }
.oad-root .oad-c-sort:focus-visible { outline-offset: -2px; }
.oad-root .oad-c-sort-mark { display: inline-flex; width: 14px; height: 14px; }
.oad-root .oad-c-sort-mark .oad-icon { width: 14px; height: 14px; }
.oad-root .oad-c-sort .oad-c-sort-mark[data-sort="none"] { opacity: 0.45; }
.oad-root .oad-c-sort:is(:hover, :focus-visible) .oad-c-sort-mark[data-sort="none"] { opacity: 1; }
.oad-root .oad-c-table-grid th[aria-sort="ascending"], .oad-root .oad-c-table-grid th[aria-sort="descending"] { color: var(--oad-ui-text); }
/* Rows: hover, selection in the accent tint, and the row as one target. */
.oad-root .oad-c-pick-col { width: 48px; min-width: 48px; max-width: 48px; padding-inline: 16px 14px !important; }
.oad-root input.oad-c-row-pick { width: 18px; height: 18px; vertical-align: middle; cursor: pointer; }
.oad-root .oad-c-table[data-selectable] tbody tr { cursor: pointer; }
.oad-root .oad-c-table[data-selectable] tbody tr:hover > :is(th, td) { background: var(--oad-ui-hover); }
.oad-root .oad-c-table-grid tr[data-selected] > :is(th, td), .oad-root .oad-c-table[data-selectable] tbody tr[data-selected]:hover > :is(th, td) { background: var(--oad-ui-tint); }
.oad-root .oad-c-table-grid tbody tr:focus-visible { outline: none; }
.oad-root .oad-c-table-grid tbody tr:focus-visible > :is(th, td) { box-shadow: inset 0 2px 0 var(--oad-ui-focus), inset 0 -2px 0 var(--oad-ui-focus); }
.oad-root .oad-c-table-grid tbody tr:focus-visible > :first-child { box-shadow: inset 2px 2px 0 var(--oad-ui-focus), inset 0 -2px 0 var(--oad-ui-focus); }
.oad-root .oad-c-table-grid tbody tr:focus-visible > :last-child { box-shadow: inset -2px 2px 0 var(--oad-ui-focus), inset 0 -2px 0 var(--oad-ui-focus); }
.oad-root .oad-c-table-grid tbody tr:focus-visible > :first-child:dir(rtl) { box-shadow: inset -2px 2px 0 var(--oad-ui-focus), inset 0 -2px 0 var(--oad-ui-focus); }
.oad-root .oad-c-table-grid tbody tr:focus-visible > :last-child:dir(rtl) { box-shadow: inset 2px 2px 0 var(--oad-ui-focus), inset 0 -2px 0 var(--oad-ui-focus); }
.oad-root .oad-c-table[data-disabled] tbody { color: var(--oad-ui-muted); }
/* The first column stays in view when the grid scrolls sideways. */
.oad-root .oad-c-table-grid :is(th, td)[data-first] { position: sticky; inset-inline-start: 0; z-index: 1; }
.oad-root .oad-c-table-grid thead th[data-first] { z-index: 3; }
.oad-root .oad-c-table-grid .oad-c-pick-col { position: sticky; inset-inline-start: 0; z-index: 1; }
.oad-root .oad-c-table-grid thead .oad-c-pick-col { z-index: 3; }
.oad-root .oad-c-table[data-multiple] .oad-c-table-grid :is(th, td)[data-first] { inset-inline-start: 48px; }
/* One compact paging line under the grid. */
.oad-root .oad-c-pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 0 4px; min-height: 44px; padding-block: 0; padding-inline: 16px 4px; border-top: 1px solid var(--oad-ui-border); background: var(--oad-ui-surface); }
.oad-root .oad-c-pager-text { margin-inline-end: auto; color: var(--oad-ui-muted); font-size: var(--oad-ui-small); font-variant-numeric: tabular-nums; }
.oad-root .oad-c-pager .oad-btn { min-height: 40px; min-width: 44px; padding: 0; border-color: transparent; background: transparent; color: var(--oad-ui-secondary); }
.oad-root .oad-c-pager .oad-btn:hover:not(:disabled) { background: var(--oad-ui-hover); }
.oad-root .oad-c-pager .oad-btn:disabled { opacity: 0.35; }
.oad-root .oad-c-pager .oad-btn .oad-icon { margin: 0; width: 20px; height: 20px; }
.oad-root .oad-c-table-box > .oad-c-empty { padding: 32px 16px; }
.oad-root .oad-c-table-box > .oad-c-table-wrap + .oad-c-empty { border-top: 1px solid var(--oad-ui-hairline); }
/* Inside a card the grid sits flush, with the card's padding as its margin. */
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog, .oad-c-chart-data) .oad-c-table-box { border: 0; border-radius: 0; background: transparent; overflow: visible; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-table-grid :is(th, td):first-child { padding-inline-start: 0; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-table-grid :is(th, td):last-child { padding-inline-end: 0; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-pager { padding-inline: 0; margin-inline-end: -4px; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-table[data-selectable] .oad-c-table-grid :is(th, td):first-child { padding-inline-start: 8px; }
/* A table that is the main content of a view scrolls inside its own box with the header pinned. */
@media (min-width: 640px) and (min-height: 520px) {
  .oad-root .oad-c-table[data-main] .oad-c-table-wrap { max-height: max(22rem, calc(100vh - 13rem)); }
}

/* Chart: quiet axes and gridlines, figures in tabular numerals, the series colours of the design. */
.oad-root .oad-c-chart { margin: 0; display: flex; flex-direction: column; gap: 12px; padding: 20px 20px 12px; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-surface); min-width: 0; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-chart { padding: 0; border: 0; background: transparent; border-radius: 0; }
.oad-root .oad-c-chart-title { font-size: calc(var(--oad-ui-size) - 1px); font-weight: var(--oad-ui-strong); }
.oad-root .oad-c-chart-name { min-width: 0; }
/* A table, a list or a drawing with actions shows its label as the title of a line of its own, as a chart does. */
.oad-root .oad-c-head { margin-bottom: 12px; font-size: calc(var(--oad-ui-size) - 1px); }
.oad-root .oad-c-head-title { font-weight: var(--oad-ui-strong); }
.oad-root .oad-c-legend { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: var(--oad-ui-label); color: var(--oad-ui-secondary); }
.oad-root .oad-c-legend > li { display: inline-flex; align-items: center; gap: 6px; }
.oad-root .oad-c-swatch { flex: none; width: 10px; height: 10px; border-radius: 3px; }
.oad-root .oad-c-swatch--circle { border-radius: 999px; }
.oad-root .oad-c-swatch--triangle { clip-path: polygon(50% 0, 100% 100%, 0 100%); border-radius: 0; }
.oad-root .oad-c-swatch--diamond { clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%); border-radius: 0; }
.oad-root .oad-c-chart-plot { position: relative; width: 100%; min-width: 0; border-radius: var(--oad-ui-r-s); }
.oad-root .oad-c-chart-tip { position: absolute; transform: translate(-50%, calc(-100% - 8px)); pointer-events: none; z-index: 1; max-width: 16rem; padding: 6px 10px; border-radius: 8px; background: var(--oad-ui-text); color: var(--oad-ui-surface); font-size: 12px; font-weight: 500; line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; box-shadow: var(--oad-ui-shadow); }
.oad-root .oad-c-chart-plot:focus-visible { outline-offset: 4px; }
.oad-root .oad-c-chart-svg { display: block; width: 100%; height: auto; overflow: visible; direction: ltr; }
.oad-root .oad-c-chart-grid line { stroke: var(--oad-ui-hairline); stroke-width: 1; }
.oad-root .oad-c-chart-axis line { stroke: var(--oad-ui-border); stroke-width: 1; }
.oad-root .oad-c-chart-tick { fill: var(--oad-ui-muted); font-size: 11px; font-family: var(--oad-ui-family); font-variant-numeric: tabular-nums; }
/* What the axes show: quiet titles in the colour of the figures, level with the text they name. */
.oad-root .oad-c-chart-axis-title { fill: var(--oad-ui-muted); font-size: 11px; font-weight: 500; font-family: var(--oad-ui-family); }
/* A goal: a dashed line over the marks, and its label beside the line, outlined in the surface where it would cross the marks. Over bars and areas the dashes lie on a band of the surface half a pixel wider on each side, and a label crossing them stands on a plate of the surface; over lines and points there is neither, so no data is hidden. */
.oad-root .oad-c-chart-goal { pointer-events: none; }
.oad-root .oad-c-chart-goal line { stroke: var(--oad-ui-muted); stroke-width: 1.5; stroke-dasharray: 4 3; }
.oad-root .oad-c-chart-goal line.oad-c-chart-goal-casing { stroke: var(--oad-ui-surface); stroke-width: 2.5; stroke-dasharray: none; }
.oad-root .oad-c-chart-goal-plate { fill: var(--oad-ui-surface); }
.oad-root .oad-c-chart-goal-label { fill: var(--oad-ui-secondary); font-size: 11px; font-weight: 500; font-family: var(--oad-ui-family); font-variant-numeric: tabular-nums; }
.oad-root .oad-c-chart-goal-label--over { paint-order: stroke; stroke: var(--oad-ui-surface); stroke-width: 3px; stroke-linejoin: round; }
.oad-root .oad-c-chart-note { margin: 0; }
.oad-root .oad-c-chart-table-caption { padding: 10px 12px; text-align: start; font-size: var(--oad-ui-small); color: var(--oad-ui-secondary); }
.oad-root .oad-c-line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.oad-root .oad-c-area { opacity: 0.16; stroke: none; }
/* Several areas over each other stay readable: faint fills, and the lines carry each series. */
.oad-root .oad-c-chart-plot[data-several] .oad-c-area { opacity: 0.06; }
.oad-root .oad-c-chart-plot[data-several][data-stacked] .oad-c-area { opacity: 0.28; }
.oad-root .oad-c-mark { stroke: var(--oad-ui-surface); stroke-width: 1.5; }
.oad-root .oad-c-bar { stroke-width: 0; }
.oad-root .oad-c-chart-plot[data-stacked] .oad-c-bar { stroke-width: 1; }
.oad-root .oad-c-slice { stroke-width: 2; }
/* Two marks over the data, never confused: the selected value keeps a solid outline in the colour of the text, as a pressed mark has had; the place of the keys, shown only while the keyboard is in the plot, is a dashed ring in the focus colour that stands off a bar or a point. */
.oad-root .oad-c-chart-rings { pointer-events: none; }
.oad-root .oad-c-ring { fill: none; }
.oad-root .oad-c-ring--selected { stroke: var(--oad-ui-text); stroke-width: 2.5; stroke-linejoin: round; }
.oad-root .oad-c-ring--keys { stroke: var(--oad-ui-focus); stroke-width: 2; stroke-dasharray: 4 3; }
.oad-root .oad-c-chart-table td[data-selected] { background: var(--oad-ui-tint); font-weight: 600; }
.oad-root .oad-c-chart-plot[data-selectable] .oad-c-mark { cursor: pointer; }
.oad-root .oad-c-chart-plot[data-selectable] .oad-c-mark:hover { opacity: 0.85; }
/* Help for the plot's keys is read with it, and shown only while it has keyboard focus. */
.oad-root .oad-c-chart-hint:not(.oad-c-chart-plot:focus-visible ~ .oad-c-chart-hint) { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
.oad-root .oad-c-chart-plot:focus-visible ~ .oad-c-chart-hint { margin: 0; padding: 4px 10px; align-self: flex-start; border-radius: 999px; background: var(--oad-ui-tint); color: var(--oad-ui-on-tint); }
.oad-root .oad-c-chart-data > summary { min-height: 44px; font-weight: 500; font-size: var(--oad-ui-small); color: var(--oad-ui-accent); width: max-content; max-width: 100%; }
.oad-root .oad-c-chart-data > summary::before { content: none; }
.oad-root .oad-c-chart-data[open] > summary { color: var(--oad-ui-secondary); }
.oad-root .oad-c-chart-data .oad-c-table-wrap { border-top: 1px solid var(--oad-ui-border); }
.oad-root .oad-c-chart-data .oad-c-table-grid tbody :is(th, td) { height: 40px; }
.oad-root .oad-c-chart-table th[scope="row"] { font-weight: 400; color: var(--oad-ui-text); position: static; }
.oad-root .oad-c-chart > .oad-c-empty { padding: 32px 16px; }

/* Canvas */
.oad-root .oad-c-canvas { min-width: 0; }
.oad-root .oad-c-canvas-frame { width: 100%; max-width: 48rem; margin: 0 auto; overflow: hidden; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-surface); }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-canvas-frame { border-color: transparent; }
.oad-root .oad-c-canvas-board { display: block; width: 100%; height: 100%; touch-action: none; }
.oad-root .oad-c-canvas-board:focus-visible { outline: 3px solid var(--oad-ui-focus); outline-offset: -3px; }
.oad-root .oad-c-canvas[data-disabled] { opacity: 0.6; }
/* A canvas with a title bar: the bar (its label and actions) and the surface are one card, so the bar is exactly as wide as the surface. The surface keeps its aspect; the bar is outside the area that takes the pointer. */
.oad-root .oad-c-canvas-card[data-card] { max-width: calc(48rem + 2px); margin: 0 auto; overflow: clip; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-box); background: var(--oad-ui-surface); }
.oad-root .oad-c-canvas-card[data-card] > .oad-c-head { margin: 0; min-height: 48px; padding-block: 2px; padding-inline: 16px 4px; align-items: center; border-bottom: 1px solid var(--oad-ui-hairline); }
.oad-root .oad-c-canvas-card[data-card] > .oad-c-head > .oad-c-actions { height: auto; }
.oad-root .oad-c-canvas-card[data-card] > .oad-c-head > .oad-c-actions[data-wrapped] { margin: 4px 0 6px; --oad-actions-pull: -12px; }
.oad-root .oad-c-canvas-card[data-card] > .oad-c-head > .oad-c-actions :is(.oad-c-button--icon.oad-btn--quiet:last-child, .oad-c-stack > .oad-c-button--icon.oad-btn--quiet:last-child) { margin-inline-end: 0; }
.oad-root .oad-c-canvas-card[data-card] .oad-c-canvas-frame { max-width: none; border: 0; border-radius: 0; }
/* Tools: a strip at the start edge of the surface, its controls one under another with a rule between them; the card is as wide as strip and surface. The strip has a width of its own, one column of 44 pixel cells with its padding and its rule, or two where a palette in it has more than eight options, so nothing in it changes its width. Where the canvas is narrow the strip is a bar above the surface whose controls wrap. In the strip a control's own label and hint are its accessible name and description only. */
.oad-root .oad-c-canvas-card[data-tools] { width: fit-content; max-width: 100%; }
.oad-root .oad-c-canvas-card[data-tools] > .oad-c-canvas-body { display: flex; align-items: flex-start; }
.oad-root .oad-c-canvas-card[data-tools]:not([data-narrow]) .oad-c-canvas-tools { align-self: stretch; }
.oad-root .oad-c-canvas-card[data-tools] .oad-c-canvas-frame { flex: 0 1 auto; align-self: flex-start; width: 48rem; min-width: 0; }
.oad-root .oad-c-canvas-tools { flex: none; display: flex; flex-direction: column; align-items: center; gap: 13px; width: calc(44px + 12px + 1px); padding: 6px; border-inline-end: 1px solid var(--oad-ui-hairline); }
.oad-root .oad-c-canvas-tools:has(.oad-c-palette-row > :nth-child(9)) { width: calc(90px + 12px + 1px); }
.oad-root .oad-c-canvas-tools[data-scrolls] { overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
/* A strip that scrolls shows a soft shadow at the side that has more, as a grid that scrolls sideways does: drawn behind the tools at the strip's edge, which stays in place as the tools scroll. A tool brought into view keeps the strip's padding around it. */
.oad-root .oad-c-canvas-tools[data-scrolls] { scroll-padding-block: 6px; }
.oad-root .oad-c-canvas-tools[data-more-above] { background: linear-gradient(to bottom, rgba(16, 18, 22, 0.12), rgba(16, 18, 22, 0)) top / 100% 28px no-repeat; }
.oad-root .oad-c-canvas-tools[data-more-below] { background: linear-gradient(to top, rgba(16, 18, 22, 0.12), rgba(16, 18, 22, 0)) bottom / 100% 28px no-repeat; }
.oad-root .oad-c-canvas-tools[data-more-above][data-more-below] { background: linear-gradient(to bottom, rgba(16, 18, 22, 0.12), rgba(16, 18, 22, 0)) top / 100% 28px no-repeat, linear-gradient(to top, rgba(16, 18, 22, 0.12), rgba(16, 18, 22, 0)) bottom / 100% 28px no-repeat; }
/* On a dark page a shadow hardly darkens the surface, so the cue there is a faint light of the text color, as far from the surface in lightness as the shadow is on a light page. */
.oad-root[data-mode="dark"] .oad-c-canvas-tools[data-more-above], .oad-root .oad-shell[data-mode="dark"] .oad-c-canvas-tools[data-more-above], .oad-root .oad-surface[data-mode="dark"] .oad-c-canvas-tools[data-more-above] { background: linear-gradient(to bottom, color-mix(in srgb, var(--oad-ui-text) 10%, transparent), transparent) top / 100% 28px no-repeat; }
.oad-root[data-mode="dark"] .oad-c-canvas-tools[data-more-below], .oad-root .oad-shell[data-mode="dark"] .oad-c-canvas-tools[data-more-below], .oad-root .oad-surface[data-mode="dark"] .oad-c-canvas-tools[data-more-below] { background: linear-gradient(to top, color-mix(in srgb, var(--oad-ui-text) 10%, transparent), transparent) bottom / 100% 28px no-repeat; }
.oad-root[data-mode="dark"] .oad-c-canvas-tools[data-more-above][data-more-below], .oad-root .oad-shell[data-mode="dark"] .oad-c-canvas-tools[data-more-above][data-more-below], .oad-root .oad-surface[data-mode="dark"] .oad-c-canvas-tools[data-more-above][data-more-below] { background: linear-gradient(to bottom, color-mix(in srgb, var(--oad-ui-text) 10%, transparent), transparent) top / 100% 28px no-repeat, linear-gradient(to top, color-mix(in srgb, var(--oad-ui-text) 10%, transparent), transparent) bottom / 100% 28px no-repeat; }
.oad-root .oad-c-canvas-card .oad-c-canvas-tools > .oad-c-stack { display: flex; flex-direction: column; align-items: center; gap: 13px; margin: 0; }
.oad-root :is(.oad-c-canvas-tools > :not(.oad-c-stack), .oad-c-canvas-tools > .oad-c-stack > *) { position: relative; flex: none; align-self: stretch; margin: 0; }
.oad-root :is(.oad-c-canvas-tools > .oad-c-button, .oad-c-canvas-tools > .oad-c-stack > .oad-c-button) { align-self: center; }
.oad-root .oad-c-canvas-card .oad-c-canvas-tools > .oad-c-stack { align-self: stretch; }
.oad-root :is(.oad-c-canvas-tools > :not(.oad-c-stack) + :not(.oad-c-stack), .oad-c-canvas-tools > .oad-c-stack > * + *)::before { content: ""; position: absolute; top: -7px; inset-inline: -6px; border-top: 1px solid var(--oad-ui-hairline); pointer-events: none; }
.oad-root .oad-c-canvas-tools :is(.oad-label, .oad-help) { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
.oad-root .oad-c-canvas-tools .oad-c-palette { gap: 0; }
.oad-root .oad-c-canvas-tools .oad-c-palette-row { display: grid; grid-template-columns: 44px; justify-content: center; gap: 2px; width: 100%; padding: 0; margin: 0; max-width: none; background: none; }
.oad-root .oad-c-canvas-tools:has(.oad-c-palette-row > :nth-child(9)) .oad-c-palette-row { grid-template-columns: repeat(2, 44px); }
.oad-root .oad-c-canvas-tools .oad-c-palette-row[data-kind="swatch"] { gap: 0; }
.oad-root .oad-c-canvas-tools .oad-c-palette-row[data-kind="icon"] > .oad-c-palette-item[data-checked] { background: var(--oad-ui-tint); color: var(--oad-ui-on-tint); box-shadow: none; }
.oad-root .oad-c-canvas-tools .oad-c-palette-row[data-kind="icon"] > .oad-c-palette-item[data-checked]::before { content: none; }
.oad-root .oad-c-canvas-tools .oad-btn--quiet:not(.oad-btn--caution) { color: var(--oad-ui-secondary); }
.oad-root .oad-c-canvas-tools .oad-btn--quiet:not(.oad-btn--caution):hover { color: var(--oad-ui-text); }
/* A tool's tip opens beside it, toward the drawing: the side is the strip's, as the app reads, whatever the direction of the tip's own words. */
.oad-root .oad-c-canvas-card:not([data-narrow]) .oad-c-canvas-tools .oad-c-button-tip { top: 50%; left: calc(100% + 6px); right: auto; transform: translateY(-50%); }
.oad-root .oad-c-canvas-card:not([data-narrow]) .oad-c-canvas-tools:dir(rtl) .oad-c-button-tip { left: auto; right: calc(100% + 6px); }
.oad-root .oad-c-canvas-card[data-narrow] > .oad-c-canvas-body { flex-direction: column; align-items: stretch; }
.oad-root .oad-c-canvas-card[data-narrow][data-tools] { width: auto; max-width: calc(48rem + 2px); }
.oad-root .oad-c-canvas-card[data-narrow] .oad-c-canvas-frame { width: auto; }
.oad-root .oad-c-canvas-card[data-narrow] :is(.oad-c-canvas-tools, .oad-c-canvas-tools > .oad-c-stack) { flex-direction: row; flex-wrap: wrap; align-items: center; justify-content: flex-start; gap: 4px 13px; }
.oad-root .oad-c-canvas-card[data-narrow] .oad-c-canvas-tools { width: auto; padding: 4px 6px; border-inline-end: 0; border-bottom: 1px solid var(--oad-ui-hairline); }
.oad-root .oad-c-canvas-card[data-narrow] :is(.oad-c-canvas-tools > :not(.oad-c-stack) + :not(.oad-c-stack), .oad-c-canvas-tools > .oad-c-stack > * + *)::before { top: 0; bottom: 0; inset-inline: -7px auto; border-top: 0; border-inline-start: 1px solid var(--oad-ui-hairline); }
.oad-root .oad-c-canvas-card[data-narrow] .oad-c-canvas-tools [data-line-start]::before { content: none; }
.oad-root .oad-c-canvas-card[data-narrow] .oad-c-palette-row { display: flex; flex-wrap: wrap; }
.oad-root :is(.oad-c-group[data-emphasis="high"], .oad-view[data-card="view"], .oad-c-dialog) .oad-c-canvas-card[data-card] { border-color: transparent; }
/* Settings: the controls of the tools slot that are not tools, in a bar across the foot of the card under strip and surface, with the title bar's height and inset; its own width never widens the card. Each is compact and still itself: a field's label is a short caption before it (cut with an ellipsis), a slider's track is 120 pixels with its value after it, and every box is as tall as an icon button. The settings stand in a row that wraps; where they take more than one line, every caption before its control is as wide as the widest of them and every slider's value as wide as the widest value a slider of the bar can show, so the tracks line up (the control sets data-aligned and the two widths). */
.oad-root .oad-c-canvas-settings { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start; gap: 2px 24px; box-sizing: border-box; min-height: 48px; padding: 2px 16px; border-top: 1px solid var(--oad-ui-hairline); contain: inline-size; font-family: var(--oad-ui-family); font-size: var(--oad-ui-small); font-weight: var(--oad-type-body-weight, 400); line-height: 1.35; }
.oad-root .oad-c-canvas-settings > * { flex: none; min-width: 0; max-width: 100%; margin: 0; }
.oad-root .oad-c-canvas-settings :is(.oad-field, .oad-c-choice-set) { flex-direction: row; flex-wrap: nowrap; align-items: center; gap: 8px; min-height: 44px; margin: 0; padding: 0; border: 0; min-width: 0; }
.oad-root .oad-c-canvas-settings :is(.oad-field, .oad-c-choice-set) > :is(.oad-label, legend) { float: left; flex: 0 1 auto; max-width: 9rem; margin: 0; padding: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--oad-ui-small); font-weight: var(--oad-type-body-weight, 400); color: var(--oad-ui-secondary); }
.oad-root .oad-c-canvas-settings .oad-help { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
.oad-root .oad-c-canvas-settings .oad-error { flex: 0 1 auto; align-items: center; max-width: 12rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.oad-root .oad-c-canvas-settings .oad-c-range-row { flex: none; gap: 8px; }
.oad-root .oad-c-canvas-settings .oad-c-range { flex: none; width: 120px; }
.oad-root .oad-c-canvas-settings .oad-c-range-value { min-width: 2ch; text-align: start; }
.oad-root .oad-c-canvas-settings :is(.oad-input, .oad-select, .oad-c-input-box) { width: auto; min-height: 36px; font-size: var(--oad-ui-small); }
.oad-root .oad-c-canvas-settings .oad-c-input-box > .oad-input { min-height: 34px; }
.oad-root .oad-c-canvas-settings .oad-c-number { width: 5rem; }
.oad-root .oad-c-canvas-settings .oad-input:not(.oad-c-number) { width: 9rem; }
.oad-root .oad-c-canvas-settings .oad-c-options { flex-direction: row; flex-wrap: nowrap; gap: 0 14px; }
.oad-root .oad-c-canvas-settings .oad-c-option { min-height: 44px; padding: 0; align-items: center; font-size: var(--oad-ui-small); }
.oad-root .oad-c-canvas-settings .oad-c-switch { flex-direction: row-reverse; gap: 8px; color: var(--oad-ui-secondary); }
.oad-root .oad-c-canvas-settings .oad-c-button:not(.oad-c-button--icon) { min-height: 36px; padding-inline: 14px; font-size: var(--oad-ui-small); }
.oad-root .oad-c-canvas-settings .oad-c-text { max-width: 12rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--oad-ui-secondary); }
.oad-root .oad-c-canvas-settings[data-aligned] :is(.oad-field, .oad-c-choice-set) > :is(.oad-label, legend):not(.oad-visually-hidden) { width: var(--oad-settings-caption, auto); }
.oad-root .oad-c-canvas-settings[data-aligned] .oad-c-range-value { min-width: var(--oad-settings-value, 2ch); }


/* Diagram: the chart's card and title; tinted bands; boxes on the surface with a thin edge and a top edge in their group's colour; quiet lines with labels on plates of the surface. Sizes match the layout's (diagram-layout.ts). */
.oad-root .oad-c-diagram {
  --oad-dg-ink: var(--oad-ui-text);
  --oad-dg-line: color-mix(in srgb, var(--oad-ui-outline) 88%, var(--oad-ui-surface));
  --oad-dg-faint: color-mix(in srgb, var(--oad-ui-outline) 30%, var(--oad-ui-surface));
  --oad-dg-tint: 7%;
}
.oad-root[data-mode="dark"] .oad-c-diagram, .oad-root .oad-surface[data-mode="dark"] .oad-c-diagram { --oad-dg-tint: 11%; --oad-dg-line: color-mix(in srgb, var(--oad-ui-outline) 85%, var(--oad-ui-text)); --oad-dg-faint: color-mix(in srgb, var(--oad-ui-outline) 40%, var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-top { display: flex; align-items: center; gap: var(--oad-ui-s); min-height: 24px; }
/* With actions the line is a header line (see .oad-c-headline); the actions are one line of the title high. */
.oad-root .oad-c-diagram-top.oad-c-headline { align-items: flex-start; gap: 0 12px; }
.oad-root .oad-c-diagram-top > .oad-c-actions { font-size: calc(var(--oad-ui-size) - 1px); }
.oad-root .oad-c-diagram-title { flex: 1 1 auto; min-width: 0; }
.oad-root .oad-c-diagram-plot { position: relative; width: 100%; min-width: 0; }
.oad-root .oad-c-diagram-stage { position: relative; width: 100%; direction: ltr; }
.oad-root .oad-c-diagram-stage > * { position: absolute; left: 0; top: 0; }
.oad-root .oad-c-diagram-band { border-radius: var(--oad-ui-r-m); background: color-mix(in srgb, var(--oad-dg-color) var(--oad-dg-tint), var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-band[data-unnamed] { background: color-mix(in srgb, var(--oad-ui-outline) 6%, var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-band-name { display: flex; padding: 0 5px; border-radius: var(--oad-ui-r-s); background: color-mix(in srgb, var(--oad-dg-color) var(--oad-dg-tint), var(--oad-ui-surface)); flex-direction: column; font-size: 13px; line-height: 17px; font-weight: 600; color: color-mix(in srgb, var(--oad-dg-color) 45%, var(--oad-ui-text)); white-space: nowrap; }
.oad-root .oad-c-diagram-lines { overflow: visible; pointer-events: none; }
.oad-root .oad-c-diagram-line { fill: none; stroke: var(--oad-dg-line); stroke-width: 1.5; stroke-linejoin: round; transition: stroke var(--oad-ui-quick), stroke-width var(--oad-ui-quick); }
.oad-root .oad-c-diagram-link[data-style="dashed"] .oad-c-diagram-line { stroke-dasharray: 5 4; }
.oad-root .oad-c-diagram-head { fill: var(--oad-dg-line); stroke: none; transition: fill var(--oad-ui-quick); }
.oad-root .oad-c-diagram-tag { display: block; padding: 0 6px; border-radius: var(--oad-ui-r-s); background: var(--oad-ui-surface); color: var(--oad-ui-secondary); font-size: 12px; line-height: 20px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center; pointer-events: none; transition: color var(--oad-ui-quick); }
.oad-root .oad-c-diagram-box {
  display: flex; flex-direction: column; align-items: center; justify-content: center; margin: 0; padding: 12px 12px 10px;
  border: 1px solid color-mix(in srgb, var(--oad-dg-color) 22%, var(--oad-ui-border)); border-top: 3px solid var(--oad-dg-color); border-radius: var(--oad-ui-r-m);
  --oad-dg-ground: var(--oad-ui-surface);
  background: var(--oad-ui-surface); color: var(--oad-dg-ink); font: inherit; text-align: center; cursor: default;
  transition: color var(--oad-ui-quick), border-color var(--oad-ui-quick), background-color var(--oad-ui-quick), outline-color var(--oad-ui-quick);
}
/* What lies behind a box that shows its band through it: the band's own tint, given as the box's background so the two always match. */
.oad-root .oad-c-diagram-plot[data-banded] .oad-c-diagram-box { --oad-dg-ground: color-mix(in srgb, var(--oad-dg-color) var(--oad-dg-tint), var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-plot[data-banded] .oad-c-diagram-box[data-unnamed] { --oad-dg-ground: color-mix(in srgb, var(--oad-ui-outline) 6%, var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-plot[data-selectable] .oad-c-diagram-box { cursor: pointer; }
.oad-root .oad-c-diagram-plot[data-selectable] .oad-c-diagram-box:hover { background: color-mix(in srgb, var(--oad-dg-color) 5%, var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-text { display: flex; flex-direction: column; align-items: center; min-width: 0; max-width: 100%; }
.oad-root .oad-c-diagram-label, .oad-root .oad-c-diagram-detail { display: block; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.oad-root .oad-c-diagram-label { font-size: 14px; line-height: 18px; font-weight: 600; }
.oad-root .oad-c-diagram-detail { font-size: 12px; line-height: 16px; color: var(--oad-ui-muted); transition: color var(--oad-ui-quick); }
.oad-root .oad-c-diagram-label + .oad-c-diagram-detail { margin-top: 2px; }
.oad-root .oad-c-diagram-box[data-kind="person"] { flex-direction: row; gap: 8px; padding-top: 10px; border-top-width: 1px; border-color: color-mix(in srgb, var(--oad-dg-color) 55%, var(--oad-ui-border)); border-radius: 999px; }
/* The stage is laid out left to right in every language; the person symbol stands before the words as the app reads, so at their right in an app read from right to left. */
.oad-root .oad-c-diagram-box[data-kind="person"]:dir(rtl) { flex-direction: row-reverse; }
.oad-root .oad-c-diagram-glyph { flex: none; width: 14px; height: 14px; color: var(--oad-dg-color); transition: color var(--oad-ui-quick); }
.oad-root .oad-c-diagram-box[data-kind="store"] { padding-top: 20px; border: 0; border-radius: 0; background: transparent; }
.oad-root .oad-c-diagram-shape { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
.oad-root .oad-c-diagram-box[data-kind="store"] > .oad-c-diagram-text { position: relative; }
.oad-root .oad-c-diagram-body { fill: var(--oad-ui-surface); stroke: color-mix(in srgb, var(--oad-dg-color) 22%, var(--oad-ui-border)); stroke-width: 1; transition: stroke var(--oad-ui-quick), fill var(--oad-ui-quick); }
.oad-root .oad-c-diagram-rim { fill: color-mix(in srgb, var(--oad-dg-color) 16%, var(--oad-ui-surface)); stroke: var(--oad-dg-color); stroke-width: 2; transition: stroke var(--oad-ui-quick), fill var(--oad-ui-quick); }
.oad-root .oad-c-diagram-plot[data-selectable] .oad-c-diagram-box[data-kind="store"]:hover .oad-c-diagram-body { fill: color-mix(in srgb, var(--oad-dg-color) 5%, var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-box[data-kind="outside"] { border: 1.5px dashed var(--oad-ui-control); background: var(--oad-dg-ground); }
.oad-root .oad-c-diagram-plot[data-selectable] .oad-c-diagram-box[data-kind="outside"]:hover { background: color-mix(in srgb, var(--oad-ui-text) 3%, transparent); }
.oad-root .oad-c-diagram-box:focus-visible { outline: 2px solid var(--oad-ui-focus); outline-offset: 3px; }
/* The selected box: ringed in the accent, its edge in the accent too. */
.oad-root .oad-c-diagram-box[data-selected] { outline: 2px solid var(--oad-ui-accent); outline-offset: 3px; border-color: var(--oad-ui-accent); }
.oad-root .oad-c-diagram-box[data-selected][data-kind="store"] .oad-c-diagram-body { stroke: var(--oad-ui-accent); }
/* Dimmed: the rest steps back to quiet edges and muted words, which still read at 4.5 to 1. */
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-box:not([data-strong]) { --oad-dg-ink: var(--oad-ui-muted); background-color: var(--oad-dg-ground); border-color: color-mix(in srgb, var(--oad-ui-outline) 22%, transparent); border-top-color: color-mix(in srgb, var(--oad-dg-color) 30%, var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-box[data-kind="outside"]:not([data-strong]) { border-color: var(--oad-ui-border); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-box:not([data-strong]) .oad-c-diagram-body { stroke: color-mix(in srgb, var(--oad-ui-outline) 22%, transparent); fill: var(--oad-dg-ground); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-box:not([data-strong]) .oad-c-diagram-rim { stroke: color-mix(in srgb, var(--oad-dg-color) 30%, var(--oad-ui-surface)); fill: var(--oad-dg-ground); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-box:not([data-strong]) .oad-c-diagram-glyph { color: color-mix(in srgb, var(--oad-dg-color) 35%, var(--oad-ui-surface)); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-link:not([data-strong]) .oad-c-diagram-line { stroke: var(--oad-dg-faint); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-link:not([data-strong]) .oad-c-diagram-head { fill: var(--oad-dg-faint); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-link[data-strong] .oad-c-diagram-line { stroke: var(--oad-ui-text); stroke-width: 2; }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-link[data-strong] .oad-c-diagram-head { fill: var(--oad-ui-text); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-tag:not([data-strong]) { color: var(--oad-ui-muted); }
.oad-root .oad-c-diagram-plot[data-focus] .oad-c-diagram-tag[data-strong] { color: var(--oad-ui-text); }
.oad-root .oad-c-diagram[data-disabled] .oad-c-diagram-plot { opacity: 0.6; }
.oad-root .oad-c-diagram-hint:not(.oad-c-diagram-plot:has(:focus-visible) ~ .oad-c-diagram-hint) { position: absolute !important; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
.oad-root .oad-c-diagram-plot:has(:focus-visible) ~ .oad-c-diagram-hint { margin: 0; padding: 4px 10px; align-self: flex-start; border-radius: 999px; background: var(--oad-ui-tint); color: var(--oad-ui-on-tint); }
.oad-root .oad-c-diagram-words { display: flex; flex-direction: column; gap: 6px; padding: 4px 0 8px; border-top: 1px solid var(--oad-ui-border); }
.oad-root .oad-c-diagram-words-head { margin: 10px 0 0; font-size: var(--oad-ui-small); font-weight: var(--oad-ui-strong); color: var(--oad-ui-secondary); }
.oad-root .oad-c-diagram-words ul { margin: 0; padding-inline-start: 1.25em; display: flex; flex-direction: column; gap: 4px; }
.oad-root .oad-c-diagram-words ul ul { margin-top: 2px; gap: 0; font-size: var(--oad-ui-small); color: var(--oad-ui-secondary); }
.oad-root .oad-c-diagram-note { margin: 0; }
@media (forced-colors: active) {
  .oad-root .oad-c-diagram-box { border: 1px solid CanvasText; }
  .oad-root .oad-c-diagram-box[data-selected] { outline-color: Highlight; }
  .oad-root .oad-c-diagram-line { stroke: CanvasText; }
  .oad-root .oad-c-diagram-head { fill: CanvasText; }
}

/* The shell: the app owns the window. Its icon and name, its own sections, one host button, then its views. */
.oad-root .oad-app:has(> .oad-shell) { container-type: inline-size; }
.oad-root .oad-shell { position: relative; display: flex; flex: 1 1 auto; min-height: 100%; min-width: 0; color: var(--oad-ui-text); background: var(--oad-ui-ground); font-family: var(--oad-ui-family); font-size: var(--oad-ui-size); line-height: var(--oad-type-body-line-height, 1.5); color-scheme: light; }
.oad-root .oad-shell[data-mode="dark"] { color-scheme: dark; }
.oad-root .oad-shell[data-nav="side"] { flex-direction: row; }
.oad-root .oad-shell[data-nav="top"] { flex-direction: column; }
.oad-root .oad-shell-nav { display: flex; gap: 20px; min-width: 0; }
.oad-root .oad-shell[data-nav="side"] .oad-shell-nav { flex: 0 0 220px; flex-direction: column; padding: 20px 12px 16px; border-inline-end: 1px solid var(--oad-ui-hairline); background: color-mix(in srgb, var(--oad-ui-surface) 45%, var(--oad-ui-ground)); position: sticky; top: 0; align-self: flex-start; height: 100vh; max-height: 100vh; overflow: auto; }
.oad-root .oad-shell-nav[hidden] { display: none; }
/* A frame whose bar shows only with sections may be in a page as tall as its content: the sidebar is as tall as its own content, at most the window. */
.oad-root .oad-shell[data-bar="sections"][data-nav="side"] .oad-shell-nav { height: auto; }
.oad-root .oad-shell[data-nav="top"] .oad-shell-nav { width: 100%; max-width: 76rem; margin: 0 auto; padding: 20px 28px 0; flex-direction: row; align-items: center; justify-content: space-between; }
.oad-root .oad-shell-brand { display: flex; align-items: center; gap: 10px; padding: 0 8px; min-width: 0; min-height: 44px; }
.oad-root .oad-shell[data-nav="top"] .oad-shell-brand { padding: 0; }
.oad-root .oad-shell-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 8px; background: var(--oad-ui-accent); color: var(--oad-ui-on-accent); }
.oad-root .oad-shell-icon > svg { width: 18px; height: 18px; }
.oad-root .oad-shell-name { font-family: var(--oad-ui-display); font-weight: 600; font-size: 17px; line-height: 1.2; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* In the sidebar a long name takes two lines before it is cut; its whole is a hover away and in App info. */
.oad-root .oad-shell[data-nav="side"] .oad-shell-name { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: break-word; }
.oad-root .oad-shell-sections { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; flex: 1 1 auto; }
.oad-root .oad-shell-section { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 44px; padding: 0 12px; border: 0; border-radius: var(--oad-ui-r-m); background: transparent; color: var(--oad-ui-secondary); font-weight: 500; text-align: start; cursor: pointer; }
.oad-root .oad-shell-section > svg { width: 18px; height: 18px; flex: none; }
.oad-root .oad-shell-section:hover { background: var(--oad-ui-hover); color: var(--oad-ui-text); }
.oad-root .oad-shell-section[aria-current="page"] { background: var(--oad-ui-tint); color: var(--oad-ui-on-tint); font-weight: 600; }
/* A row's label is one line, cut with an ellipsis; its whole is the row's name and shows as a tip. A count stands at the row's end. */
.oad-root .oad-shell-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oad-root .oad-shell-section > .oad-badge { margin-inline-start: auto; }
/* A group: its heading starts where its rows' content starts, small and muted, in the app's own case, set apart from what is above by space. */
.oad-root .oad-shell-sections > li[data-group] { display: flex; flex-direction: column; gap: 2px; }
.oad-root .oad-shell-sections > li[data-group]:not(:first-child) { margin-top: 14px; }
.oad-root .oad-shell-group { display: block; padding: 0 12px 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.oad-root .oad-shell-group:empty { display: none; }
.oad-root .oad-shell-sections .oad-shell-sections { flex: none; overflow: visible; margin: 0; padding: 0; }
/* Sections that were left out: one muted line at the end, not a control. */
.oad-root .oad-shell-sections > li[data-more] { padding: 10px 12px 4px; }
/* The navigation's tip: a section's whole label, or the name of a control drawn as its icon alone, beside the sidebar or under a row of the panel. */
.oad-root .oad-shell-tip { position: absolute; z-index: 4; top: var(--oad-tip-top, 0); inset-inline-start: calc(100% + 8px); transform: translateY(-50%); width: max-content; max-width: 16rem; padding: 6px 10px; border-radius: 8px; background: var(--oad-ui-text); color: var(--oad-ui-surface); box-shadow: var(--oad-ui-shadow); font-size: 12px; font-weight: 500; line-height: 1.35; overflow-wrap: anywhere; pointer-events: none; }
.oad-root .oad-shell-tip[hidden] { display: none; }
.oad-root .oad-shell-tip[data-place="below"] { transform: none; inset-inline-start: var(--oad-tip-start, 0); }
/* The control that folds the sidebar, and the narrow form's control: shown only where their form is drawn. */
.oad-root .oad-shell-fold, .oad-root .oad-shell-menu { display: none; }
@container not (max-width: 760px) {
  /* The sections scroll inside the sidebar; the app's name above and App info below stay where they are. */
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav { overflow: visible; }
  /* While the tip shows, the sidebar is drawn over the views beside it. */
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav:has(> .oad-shell-tip:not([hidden])) { z-index: 1; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav > .oad-shell-sections { min-height: 0; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav > .oad-shell-sections[data-scrolls] { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 4px; margin: -4px; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav > .oad-shell-sections[data-more-below] { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 40px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 40px), transparent); }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav > .oad-shell-sections[data-more-above] { -webkit-mask-image: linear-gradient(to top, #000 calc(100% - 40px), transparent); mask-image: linear-gradient(to top, #000 calc(100% - 40px), transparent); }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav > .oad-shell-sections[data-more-above][data-more-below] { -webkit-mask-image: linear-gradient(to bottom, transparent, #000 40px, #000 calc(100% - 40px), transparent); mask-image: linear-gradient(to bottom, transparent, #000 40px, #000 calc(100% - 40px), transparent); }
  /* At the end of the line of the app's name, in the sidebar's margin, so that the name keeps its place and its lines. */
  .oad-root .oad-shell[data-nav="side"] .oad-shell-brand { position: relative; padding-inline-end: 24px; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-fold { position: absolute; top: 50%; inset-inline-end: 0; transform: translateY(-50%); display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 44px; padding: 0; border: 6px solid transparent; border-inline-width: 0; border-radius: 12px; background: transparent; background-clip: padding-box; color: var(--oad-ui-secondary); cursor: pointer; }
  .oad-root .oad-shell-fold > svg { width: 18px; height: 18px; }
  .oad-root .oad-shell-fold:hover { background-color: var(--oad-ui-hover); color: var(--oad-ui-text); }
  /* Folded: a strip of square icons; the content takes the width that is freed. */
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-nav { flex-basis: 68px; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-brand { padding: 0; justify-content: center; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-brand > .oad-shell-icon, .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-name { display: none; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-fold { position: static; transform: none; width: 44px; border-width: 0; border-radius: var(--oad-ui-r-m); }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-section { position: relative; width: 44px; height: 44px; min-height: 44px; padding: 0; gap: 0; justify-content: center; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-section > .oad-shell-label, .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-section > .oad-badge, .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-group, .oad-root .oad-shell[data-nav="side"][data-folded] li[data-more] > span, .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-info > span:not(.oad-shell-info-mark), .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-language-word { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
  /* A section without an icon shows the first character of its label, as the app wrote it, in the icon's place. Here and below, the second content declaration keeps the drawn text out of what is read aloud, in engines that know that form; the first serves the others. */
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-section[data-initial]::before { content: attr(data-initial); content: attr(data-initial) / ""; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 7px; background: color-mix(in srgb, currentColor 12%, transparent); font-size: 13px; font-weight: 600; line-height: 1; }
  /* A count above zero is a small mark on the icon; the whole count stays in the name. */
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-section[data-mark]::after { content: attr(data-mark); content: attr(data-mark) / ""; position: absolute; top: 2px; inset-inline-end: -3px; white-space: nowrap; min-width: 18px; height: 16px; padding: 0 4px; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; border-radius: 999px; background: var(--oad-ui-accent); color: var(--oad-ui-on-accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--oad-ui-surface) 45%, var(--oad-ui-ground)); font-size: 10px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; }
  /* The widest mark stays inside its square. */
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-section[data-mark="99+"]::after { inset-inline-end: 2px; padding: 0 3px; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-sections > li[data-group]:not(:first-child) { margin-top: 12px; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-sections > li[data-more] { padding: 8px 0 4px; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-sections > li[data-more]::before { content: attr(data-more); content: attr(data-more) / ""; display: block; width: 44px; text-align: center; color: var(--oad-ui-muted); font-size: var(--oad-ui-small); line-height: 1.4; }
  /* App info and Language stay reachable from the strip, as their icons. */
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-info, .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-language { width: 44px; height: 44px; padding: 0; justify-content: center; }
  .oad-root .oad-shell[data-nav="side"][data-folded] .oad-shell-info-mark { position: absolute; top: 7px; inset-inline-end: 7px; }
  /* Language stands at the foot of the sidebar, as wide as App info and 8px above it. */
  .oad-root .oad-shell[data-nav="side"] .oad-shell-language { margin-bottom: -12px; }
}
/* The change of width takes a moment, and nothing else moves. */
@media (prefers-reduced-motion: no-preference) {
  .oad-root .oad-shell[data-folding] .oad-shell-nav { transition: flex-basis 180ms ease; }
  .oad-root .oad-shell-nav[data-open] > .oad-shell-sections { animation: oad-nav-panel 140ms ease-out; }
}
@keyframes oad-nav-panel { from { opacity: 0; } }
.oad-root .oad-shell-info, .oad-root .oad-shell-language { position: relative; display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 14px; border: 1px solid var(--oad-ui-border); border-radius: var(--oad-ui-r-m); background: var(--oad-ui-surface); color: var(--oad-ui-secondary); font-weight: 500; cursor: pointer; flex: none; }
.oad-root .oad-shell-info > svg, .oad-root .oad-shell-language > svg { width: 16px; height: 16px; flex: none; }
.oad-root .oad-shell-info:hover, .oad-root .oad-shell-language:hover { color: var(--oad-ui-text); border-color: var(--oad-ui-control); }
.oad-root .oad-shell[data-nav="top"] .oad-shell-info, .oad-root .oad-shell[data-nav="top"] .oad-shell-language { border-radius: 999px; }
/* The bar on top has no room under its controls, and the app's area paints over what reaches below it: the ring that
   shows the keyboard focus is drawn inside the control, where it is whole. */
.oad-root .oad-shell[data-nav="top"] .oad-shell-info:focus-visible, .oad-root .oad-shell[data-nav="top"] .oad-shell-language:has(> .oad-shell-language-list:focus-visible) { outline-offset: -2px; }
.oad-root .oad-shell-info-mark { width: 8px; height: 8px; border-radius: 999px; background: var(--oad-ui-warning); flex: none; }
/* The choice of the app's language: a button made as App info is, the globe and the word Language. The browser's own
   list lies over the whole of it, unseen, and a press opens the list the system draws, which nothing in the page clips.
   The list holds the focus; its ring is drawn on the button, as App info's is in the same place. */
.oad-root .oad-shell-language > svg { pointer-events: none; }
.oad-root .oad-shell-language:has(> .oad-shell-language-list:focus-visible) { outline: 2px solid var(--oad-ui-focus); outline-offset: 2px; }
.oad-root .oad-shell-language-list { position: absolute; inset: -1px; width: calc(100% + 2px); height: calc(100% + 2px); margin: 0; padding: 0; border: 0; border-radius: inherit; opacity: 0; cursor: pointer; font: inherit; font-size: 16px; color: var(--oad-ui-text); background: var(--oad-ui-surface); -webkit-appearance: none; appearance: none; }
.oad-root .oad-shell-language-list:focus-visible { outline: none; }
/* In the bar on top: at its end, 8px before App info. */
.oad-root .oad-shell[data-nav="top"] .oad-shell-nav[data-language] { position: relative; }
.oad-root .oad-shell[data-nav="top"] .oad-shell-language { margin-inline-start: auto; margin-inline-end: -12px; }
.oad-root .oad-shell-main { position: relative; contain: layout paint; isolation: isolate; flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
.oad-root .oad-shell-main > .oad-surface { min-height: 0; flex: 1 1 auto; }
.oad-root .oad-shell[data-nav="top"] .oad-surface-main { padding-top: 20px; }
.oad-root .oad-shell[data-nav="side"] .oad-surface-main, .oad-root .oad-surface[data-shown="2"] .oad-surface-main { max-width: none; }
/* The top area keeps the edges of what is shown: when a view and a panel beside it take the whole width, so does the bar. */
.oad-root .oad-shell[data-nav="top"]:has(> .oad-shell-main > .oad-surface[data-shown="2"]) .oad-shell-nav { max-width: none; }
.oad-root .oad-surface-close { color: var(--oad-ui-secondary); }
/* While the sheet is up and the app loads: a quiet placeholder of a view, in the frame the app will have. */
.oad-root .oad-shell-loading { width: 100%; max-width: 76rem; margin: 0 auto; padding: var(--oad-ui-l) 28px 40px; display: flex; flex-direction: column; gap: 14px; }
.oad-root .oad-shell[data-nav="top"] .oad-shell-loading { padding-top: 20px; }
.oad-root .oad-shell[data-nav="side"] .oad-shell-loading { max-width: none; }
.oad-root .oad-skeleton { display: block; border-radius: 8px; background: color-mix(in srgb, var(--oad-ui-text) 7%, var(--oad-ui-ground)); }
.oad-root .oad-skeleton--title { width: 11rem; max-width: 60%; height: 30px; }
.oad-root .oad-skeleton--line { width: 16rem; max-width: 75%; height: 14px; }
.oad-root .oad-skeleton--block { height: min(22rem, 45vh); margin-top: 14px; border-radius: 16px; background: color-mix(in srgb, var(--oad-ui-text) 3%, var(--oad-ui-surface)); }
@media (prefers-reduced-motion: no-preference) {
  .oad-root .oad-skeleton { animation: oad-quiet-pulse 1.8s ease-in-out infinite; }
}
@keyframes oad-quiet-pulse { 50% { opacity: 0.55; } }
.oad-root .oad-shell-closed { width: min(34rem, calc(100% - 32px)); margin: 12vh auto 0; padding: 28px; border-radius: 20px; background: var(--oad-ui-surface); border: 1px solid var(--oad-ui-card-edge); box-shadow: var(--oad-ui-shadow); display: flex; flex-direction: column; gap: 12px; }
.oad-root .oad-shell-closed-list { margin: 0; padding-inline-start: 1.25em; }
.oad-root .oad-shell-closed-text { font-size: 17px; line-height: 1.45; }
@container (max-width: 760px) {
  .oad-root .oad-shell[data-nav="side"] { flex-direction: column; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav { flex: none; position: static; height: auto; max-height: none; width: 100%; padding: 12px 16px 0; border: 0; background: transparent; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px; align-items: center; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-brand { padding: 0; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-sections { grid-column: 1 / -1; grid-row: 2; flex-direction: row; overflow-x: auto; gap: 4px; padding-bottom: 4px; scrollbar-width: none; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-section { width: auto; white-space: nowrap; border-radius: 999px; padding: 0 14px; }
  /* More sections than fit: the bar fades at the side that has more. */
  .oad-root .oad-shell-sections[data-more-end] { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent); }
  .oad-root .oad-shell-sections[data-more-start] { -webkit-mask-image: linear-gradient(to left, #000 calc(100% - 48px), transparent); mask-image: linear-gradient(to left, #000 calc(100% - 48px), transparent); }
  .oad-root .oad-shell-sections[data-more-start][data-more-end] { -webkit-mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent); mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent); }
  /* Right to left, the start is the right end: the fades are mirrored. */
  .oad-root .oad-shell-sections[data-more-end]:dir(rtl) { -webkit-mask-image: linear-gradient(to left, #000 calc(100% - 48px), transparent); mask-image: linear-gradient(to left, #000 calc(100% - 48px), transparent); }
  .oad-root .oad-shell-sections[data-more-start]:dir(rtl) { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent); }
  .oad-root .oad-shell-sections[data-more-start][data-more-end]:dir(rtl) { -webkit-mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent); mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent); }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-info, .oad-root .oad-shell[data-nav="top"] .oad-shell-info { grid-column: 2; grid-row: 1; border-radius: 999px; padding: 0 12px; }
  /* Language takes a column of its own between the app's name and App info, which keeps its place at the end, 8px apart. */
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav[data-language] { grid-template-columns: minmax(0, 1fr) auto auto; column-gap: 8px; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav[data-language] > .oad-shell-language { grid-column: 2; grid-row: 1; }
  .oad-root .oad-shell[data-nav="side"] .oad-shell-nav[data-language] > .oad-shell-info { grid-column: 3; }
  /* On a narrow window the app's name needs the room: Language is its globe alone, in a round button of App info's border. */
  .oad-root .oad-shell[data-nav] .oad-shell-language { width: 44px; height: 44px; padding: 0; justify-content: center; border-radius: 999px; }
  .oad-root .oad-shell[data-nav] .oad-shell-language-word { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
  .oad-root .oad-shell[data-nav="top"] .oad-shell-nav { padding: 12px 16px 0; }
  /* A navigation of groups or many sections: one control shows the chosen section and opens the whole navigation as a panel under it. */
  .oad-root .oad-shell[data-nav="side"][data-nav-form="menu"] .oad-shell-nav { position: relative; z-index: 3; overflow: visible; }
  .oad-root .oad-shell[data-nav="side"][data-nav-form="menu"]:has(> .oad-shell-nav[data-open]) { min-height: max(100%, var(--oad-nav-open-height, 0px)); }
  .oad-root .oad-shell[data-nav="side"][data-nav-form="menu"] .oad-shell-menu { grid-column: 1 / -1; grid-row: 2; justify-self: start; display: flex; align-items: center; gap: 10px; max-width: 100%; min-width: 0; min-height: 44px; padding: 0 12px 0 14px; border: 1px solid var(--oad-ui-border); border-radius: 999px; background: var(--oad-ui-surface); color: var(--oad-ui-text); font-weight: 600; text-align: start; cursor: pointer; }
  .oad-root .oad-shell-menu > svg { width: 18px; height: 18px; flex: none; }
  .oad-root .oad-shell-menu > .oad-badge { margin-inline-start: 0; flex: none; }
  .oad-root .oad-shell-menu-mark { display: inline-flex; flex: none; color: var(--oad-ui-secondary); }
  .oad-root .oad-shell-menu-mark > svg { width: 16px; height: 16px; }
  .oad-root .oad-shell[data-nav="side"][data-nav-form="menu"] .oad-shell-nav > .oad-shell-sections { position: absolute; top: calc(100% + 6px); inset-inline-start: 0; grid-row: auto; width: min(22rem, 100%); max-height: var(--oad-nav-panel-max, 60vh); overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; flex-direction: column; gap: 2px; padding: 8px; border: 1px solid var(--oad-ui-hairline); border-radius: 16px; background: var(--oad-ui-surface); box-shadow: 0 12px 40px rgba(16, 18, 22, 0.16); -webkit-mask-image: none; mask-image: none; scrollbar-width: thin; }
  /* In dark mode a shadow does not show on the dark ground: the panel has an edge that does. */
  .oad-root[data-mode="dark"] .oad-shell[data-nav="side"][data-nav-form="menu"] .oad-shell-nav > .oad-shell-sections, .oad-root .oad-shell[data-mode="dark"][data-nav="side"][data-nav-form="menu"] .oad-shell-nav > .oad-shell-sections { border-color: var(--oad-ui-control); }
  .oad-root .oad-shell[data-nav="side"][data-nav-form="menu"] .oad-shell-nav:not([data-open]) > .oad-shell-sections { display: none; }
  .oad-root .oad-shell[data-nav="side"][data-nav-form="menu"] .oad-shell-section { width: 100%; border-radius: var(--oad-ui-r-m); padding: 0 12px; }
  .oad-root .oad-shell[data-nav="side"][data-nav-form="menu"] .oad-shell-sections .oad-shell-sections { flex-direction: column; overflow: visible; padding: 0; gap: 2px; }
}

/* Views of the stack shown side by side: the view, and a panel for what was opened from it. */
.oad-root .oad-surface-views { display: flex; align-items: flex-start; gap: 20px; min-width: 0; }
.oad-root .oad-view { flex: 999 1 30rem; min-width: 0; display: flex; flex-direction: column; gap: 20px; }
.oad-root .oad-view[data-panel] { flex: 0 0 clamp(20rem, 34%, 28rem); max-width: 28rem; padding: 24px; border-radius: 16px; background: var(--oad-ui-surface); border: 1px solid var(--oad-ui-card-edge); box-shadow: var(--oad-ui-shadow); position: sticky; top: 24px; max-height: calc(100vh - 48px); overflow: auto; }
.oad-root .oad-view[data-panel] .oad-surface-bar { align-items: flex-start; flex-wrap: nowrap; }
.oad-root .oad-view[data-panel] .oad-surface-title { font-size: var(--oad-type-heading2-size, 22px); line-height: 1.25; }
.oad-root .oad-surface-close { margin-block: -10px 0; margin-inline: 0 -12px; flex: none; }
.oad-root .oad-view[data-panel] .oad-c-group[data-emphasis="high"] { padding: 0; border: 0; box-shadow: none; background: transparent; }
.oad-root .oad-surface-asks:empty { display: none; }

/* A view's leading figures are its summary: in the band of its title where there is room, otherwise one row under it. */
.oad-root .oad-view[data-summary="band"] { position: relative; }
.oad-root .oad-view[data-summary="band"] > .oad-surface-bar { min-height: var(--oad-summary-h, auto); align-items: flex-start; padding-inline-end: calc(var(--oad-summary-w, 0px) + 32px); }
.oad-root .oad-surface-content [data-oad-summary="band"] { position: absolute; top: 0; inset-inline-end: 0; display: flex; flex-wrap: nowrap; gap: 32px; width: max-content; max-width: 100%; }
.oad-root .oad-surface-content [data-oad-summary="band"] > .oad-c-stat { flex: none; text-align: start; align-items: flex-start; }
.oad-root .oad-surface-content [data-oad-tucked] { margin-top: var(--oad-tuck, 0px); max-width: calc(100% - var(--oad-summary-w, 0px) - 32px); }
.oad-root .oad-surface-content [data-oad-figures="row"] { display: grid; grid-template-columns: repeat(var(--oad-summary-cols, 2), minmax(0, 1fr)); gap: 16px 24px; }
.oad-root .oad-surface-content [data-oad-figures="row"] > .oad-c-stat { text-align: start; align-items: flex-start; }
.oad-root .oad-surface-content [data-oad-summary="row"] { display: grid; grid-template-columns: repeat(var(--oad-summary-cols, 2), minmax(0, 1fr)); gap: 16px 24px; }
.oad-root .oad-surface-content [data-oad-summary="row"] > .oad-c-stat { text-align: start; align-items: flex-start; }
.oad-root :is([data-oad-summary="band"], [data-oad-summary="row"]) > .oad-c-stat .oad-c-stat-value { font-size: calc(var(--oad-type-figure-size, 32px) * 0.75); }
.oad-root :is([data-oad-summary="band"], [data-oad-summary="row"]) > .oad-c-stat .oad-c-stat-label { font-size: var(--oad-ui-label); }

/* A handler's failure at its node: the app's words in the danger tone, the host's in the host's quiet style with a mark. */
.oad-root .oad-node-error { flex-basis: 100%; display: flex; align-items: flex-start; gap: 6px; margin-top: 6px; font-size: var(--oad-ui-small); line-height: 1.4; color: var(--oad-ui-danger); }
.oad-root .oad-node-error > svg { width: 16px; height: 16px; flex: none; margin-top: 1px; }
.oad-root .oad-node-error[data-by="host"] { color: var(--oad-ui-muted); }
.oad-root .oad-c-form > .oad-node-error, .oad-root .oad-node-error:has(+ *) { margin-bottom: 4px; }

/* A confirmation asked in place, at the control that raised it. */
.oad-root .oad-ask { flex-basis: 100%; display: flex; flex-direction: column; gap: 14px; margin-top: 12px; padding: 16px 16px 16px 18px; border-radius: 14px; background: color-mix(in srgb, var(--oad-ui-accent) 7%, var(--oad-ui-surface)); }
.oad-root .oad-ask-message { font-weight: 500; line-height: 1.45; color: var(--oad-ui-text); }
.oad-root .oad-ask-message[data-by="host"] { display: flex; gap: 6px; align-items: flex-start; color: var(--oad-ui-secondary); }
.oad-root .oad-ask-message[data-by="host"] > svg { width: 16px; height: 16px; flex: none; margin-top: 3px; }
.oad-root .oad-ask-input { display: flex; flex-direction: column; gap: 0; }
.oad-root .oad-ask-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.oad-root .oad-ask-toggle { color: var(--oad-ui-secondary); }
.oad-root .oad-ask-toggle[aria-expanded="true"] { color: var(--oad-ui-text); }
.oad-root .oad-ask-label { display: block; color: var(--oad-ui-muted); font-size: 12px; margin-bottom: 4px; }
.oad-root .oad-ask-app { font-style: italic; unicode-bidi: isolate; }
.oad-root .oad-ask-id { color: var(--oad-ui-muted); font-size: 12px; }
.oad-root .oad-ask .oad-values { background: var(--oad-ui-surface); }

/* Dialogs next to what they are about: App info, a request asked later. */
.oad-root .oad-dialog[data-placement="anchor"] { width: min(27rem, calc(100vw - 32px)); max-height: calc(100dvh - 32px); border-radius: 16px; border: 1px solid var(--oad-ui-hairline); box-shadow: 0 12px 40px rgba(16, 18, 22, 0.16); }
.oad-root .oad-dialog[data-placement="anchor"][data-anchored] { position: fixed; inset: auto; }
.oad-root .oad-dialog[data-placement="anchor"]::backdrop { background: rgba(10, 14, 20, 0.12); }
.oad-root .oad-info { display: flex; flex-direction: column; gap: 16px; padding: 20px; overflow: auto; min-height: 0; }
.oad-root .oad-info-head { flex: none; display: flex; align-items: flex-start; gap: 12px; }
.oad-root .oad-info-head > .oad-icon-btn { margin: -10px -10px 0 0; }
.oad-root .oad-info-title { font-family: var(--oad-ui-display); font-weight: 600; font-size: 17px; line-height: 1.3; }
.oad-root .oad-info-sub { color: var(--oad-ui-muted); font-size: 12px; line-height: 1.45; margin-top: 2px; }
.oad-root .oad-info-tabs { flex: none; display: flex; gap: 4px; overflow-x: auto; scrollbar-width: none; padding: 4px; border-radius: 10px; background: color-mix(in srgb, var(--oad-ui-text) 5%, var(--oad-ui-surface)); }
.oad-root .oad-info-tab { flex: 1 0 auto; min-height: 40px; padding: 0 10px; white-space: nowrap; border: 0; border-radius: 8px; background: transparent; color: var(--oad-ui-secondary); font-weight: 600; font-size: 13px; cursor: pointer; }
.oad-root .oad-info-tab[aria-selected="true"] { background: var(--oad-ui-surface); color: var(--oad-ui-text); box-shadow: 0 1px 2px rgba(16, 18, 22, 0.08); }
.oad-root .oad-info-panel { display: flex; flex-direction: column; gap: 12px; line-height: 1.5; }
.oad-root .oad-info-panel:focus-visible { outline-offset: 4px; }
.oad-root .oad-info-summary { display: flex; flex-direction: column; gap: 14px; }
.oad-root .oad-info-pair { display: flex; flex-direction: column; gap: 2px; }
.oad-root .oad-info-line-label { color: var(--oad-ui-muted); font-size: 12px; }
.oad-root .oad-info-rows, .oad-root .oad-info-events { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 14px; }
.oad-root .oad-info-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.oad-root .oad-info-row-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.oad-root .oad-info-row-title { font-weight: 500; }
.oad-root .oad-info-row-note { color: var(--oad-ui-muted); font-size: 12px; }
.oad-root .oad-info-row > .oad-btn { flex: none; min-height: 40px; }
.oad-root .oad-info-event { display: flex; gap: 12px; align-items: baseline; }
.oad-root .oad-info-time { flex: 0 0 3.5rem; color: var(--oad-ui-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.oad-root .oad-info-notes { display: flex; flex-direction: column; gap: 6px; padding: 12px; border-radius: 10px; background: color-mix(in srgb, var(--oad-ui-warning) 8%, var(--oad-ui-surface)); font-size: 13px; }
.oad-root .oad-info-more > summary { cursor: pointer; color: var(--oad-ui-accent); font-weight: 600; min-height: 44px; display: flex; align-items: center; }
.oad-root .oad-dialog.oad-info-dialog[data-part="developer"] { width: min(48rem, calc(100vw - 32px)); }

/* Host notices: the connection, and an app that is no longer available. */
.oad-root .oad-host-banner { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 2; padding: 8px 16px; border-radius: 999px; background: var(--oad-ui-text); color: var(--oad-ui-surface); font-size: 13px; font-weight: 500; box-shadow: var(--oad-ui-shadow-high); }
/* A session that ended: the app's region stays in view, quietened and inert, under the host's notice. */
.oad-root .oad-shell[data-state="ended"] .oad-shell-main { opacity: 0.38; filter: saturate(0.4); transition: opacity var(--oad-ui-standard); }
.oad-root .oad-host-notice { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 2; width: min(28rem, calc(100vw - 32px)); padding: 28px; border-radius: 20px; background: var(--oad-ui-surface); box-shadow: var(--oad-ui-shadow-high); display: flex; flex-direction: column; gap: 10px; }
.oad-root .oad-host-words { color: var(--oad-ui-secondary); }

/* The app's notifications: small notices of the host at the top of the page on the trailing side, the newest on top. */
.oad-root .oad-toasts { position: fixed; top: 12px; inset-inline-end: 16px; z-index: 2; width: min(22rem, calc(100vw - 32px)); display: flex; flex-direction: column; gap: 8px; pointer-events: none; }
.oad-root .oad-host-banner:not([hidden]) ~ .oad-toasts { top: 60px; }
/* A host dialog is never covered: while one is open the notices wait under it, out of sight. */
.oad-root .oad-layer[data-active] > .oad-toasts { visibility: hidden; }
.oad-root .oad-toasts-list { display: flex; flex-direction: column; gap: 8px; }
.oad-root .oad-toast { pointer-events: auto; display: flex; flex-direction: column; gap: 8px; padding: 12px 8px 14px 16px; border-radius: 16px; border: 1px solid var(--oad-ui-hairline); background: var(--oad-ui-surface); color: var(--oad-ui-text); box-shadow: 0 12px 40px rgba(16, 18, 22, 0.16); }
.oad-root .oad-toast-head { display: flex; align-items: center; gap: 8px; min-width: 0; margin-inline-end: -2px; }
.oad-root .oad-toast-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; background: var(--oad-ui-accent); color: var(--oad-ui-on-accent); }
.oad-root .oad-toast-icon > svg { width: 14px; height: 14px; }
.oad-root .oad-toast-app { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--oad-ui-small); font-weight: var(--oad-ui-strong); unicode-bidi: isolate; }
.oad-root .oad-toast-time { flex: none; color: var(--oad-ui-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.oad-root .oad-toast-dismiss { flex: none; min-height: 32px; min-width: 32px; margin-block: -6px; color: var(--oad-ui-secondary); }
.oad-root .oad-toast-words { margin-inline-end: 8px; padding-inline-start: 10px; border-inline-start: 3px dashed var(--oad-ui-border); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.oad-root .oad-toast-title { font-weight: 600; line-height: 1.35; unicode-bidi: isolate; }
.oad-root .oad-toast-body { color: var(--oad-ui-secondary); font-size: var(--oad-ui-small); line-height: 1.4; unicode-bidi: isolate; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
.oad-root .oad-toast-note { margin-inline-end: 8px; color: var(--oad-ui-muted); font-size: 12px; line-height: 1.4; }
.oad-root .oad-toast-actions { display: flex; gap: 8px; }
.oad-root .oad-toasts-more { pointer-events: auto; align-self: flex-end; min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--oad-ui-hairline); background: var(--oad-ui-surface); color: var(--oad-ui-accent); font-size: var(--oad-ui-small); font-weight: 600; cursor: pointer; box-shadow: var(--oad-ui-shadow); }
.oad-root .oad-toasts-more:hover { background: var(--oad-ui-hover); }
@media (prefers-reduced-motion: no-preference) {
  .oad-root .oad-toast { animation: oad-toast-in var(--oad-ui-standard) ease-out; }
}
@keyframes oad-toast-in { from { opacity: 0; } }

/* What the app says it did after the person's act: one line at the foot of the views, in the notices' surface and edge, with the app's words in their quiet frame. */
.oad-root .oad-said { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); z-index: 2; box-sizing: border-box; width: max-content; max-width: min(36rem, calc(100vw - 32px)); display: flex; align-items: center; gap: 4px; padding: 8px 6px 8px 14px; border-radius: 16px; border: 1px solid var(--oad-ui-hairline); background: var(--oad-ui-surface); color: var(--oad-ui-text); box-shadow: 0 12px 40px rgba(16, 18, 22, 0.16); transition: opacity var(--oad-ui-standard) ease-out; }
.oad-root .oad-said[data-leaving] { opacity: 0; }
/* A host dialog is never covered: while one is open the message waits under it, out of sight. */
.oad-root .oad-layer[data-active] > .oad-said { visibility: hidden; }
.oad-root .oad-said-words { flex: 1 1 auto; margin-inline-end: 0; }
.oad-root .oad-said-text { overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; }
.oad-root .oad-said-dismiss { flex: none; min-height: 32px; min-width: 32px; color: var(--oad-ui-secondary); }
@media (prefers-reduced-motion: no-preference) {
  .oad-root .oad-said { animation: oad-toast-in var(--oad-ui-standard) ease-out; }
}
/* The list of App info's Notifications part. */
.oad-root .oad-info-notifications { display: flex; flex-direction: column; gap: 12px; }
.oad-root .oad-info-notification { align-items: flex-start; }
.oad-root .oad-info-notification-when { flex: 0 0 4.5rem; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding-top: 2px; }
.oad-root .oad-info-notification-when > .oad-info-time { flex: none; }
.oad-root .oad-info-notification-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.oad-root .oad-info-notification-text > .oad-toast-words { align-self: stretch; margin-inline-end: 0; }
.oad-root .oad-info-notification > .oad-btn { flex: none; }
.oad-root .oad-info-notifications-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.oad-root .oad-info-notifications-background { align-self: flex-start; white-space: normal; text-align: start; min-height: 40px; padding-block: 6px; line-height: 1.3; }

/* Narrow screens */
@media (max-width: 640px) {
  .oad-root .oad-surface-main, .oad-root .oad-shell-loading { padding: 20px 16px 32px; gap: 16px; }
  .oad-root .oad-c-group[data-emphasis="high"] { padding: 20px; border-radius: calc(var(--oad-ui-r-l) * 0.8); }
  .oad-root .oad-c-chart { padding: 16px 16px 8px; }
  .oad-root .oad-c-table-grid td[data-first] { min-width: 9rem; max-width: 12rem; }
  .oad-root .oad-c-table-grid td[data-format="text"][data-long] { min-width: 12rem; max-width: 16rem; }
  .oad-root .oad-c-stack[data-direction="horizontal"]:has(> .oad-c-stat + .oad-c-stat) { column-gap: var(--oad-ui-m); }
  .oad-root .oad-c-stack[data-direction="horizontal"]:has(> .oad-c-stat + .oad-c-stat) > .oad-c-stat { flex: 1 1 calc(50% - var(--oad-ui-m)); }
  .oad-root .oad-c-dialog-overlay { padding: var(--oad-ui-s) 4px; }
  .oad-root .oad-toasts { inset-inline: 16px; width: auto; }
}
@media (max-width: 480px) {
  .oad-root .oad-facts, .oad-root .oad-values { grid-template-columns: 1fr; gap: 2px; }
  .oad-root .oad-facts > dd, .oad-root .oad-values > dd { margin-bottom: var(--oad-ui-s); }
  .oad-root .oad-confirm { padding: 22px 20px 4px; }
  .oad-root .oad-confirm-dialog .oad-dialog-foot { padding: 12px 20px 20px; }
  .oad-root .oad-confirm-title { font-size: 21px; }
  .oad-root .oad-choice { grid-template-columns: 1fr; }
  .oad-root .oad-dialog-foot { flex-direction: column; align-items: stretch; padding-inline: var(--oad-ui-m); }
  .oad-root .oad-dialog-foot > .oad-dialog-status:empty { display: none; }
  .oad-root .oad-dialog-foot > .oad-btn { width: 100%; }
  .oad-root .oad-dialog { width: calc(100vw - 2 * 4px); max-height: calc(100dvh - 2 * 4px); }
  .oad-root .oad-dialog-head, .oad-root .oad-dialog-body { padding-inline: var(--oad-ui-m); }
  .oad-root .oad-request[data-mode="card"] { padding: 16px; }
  .oad-root .oad-sheet-top { padding: 22px 20px 14px; }
  .oad-root .oad-sheet-scroll { padding-inline: 20px; }
  .oad-root .oad-sheet-actions { padding: 14px 20px 20px; }
  .oad-root .oad-sheet-title { font-size: 22px; }
  .oad-root:not([data-dialogs="contained"]) .oad-dialog.oad-sheet-dialog { --oad-sheet-foot: 4px; width: calc(100vw - 2 * 4px); }
}
/*
 * Short windows (a frame in a chat, a phone on its side, a page zoomed in): the heading and the two stacked
 * buttons would leave the requests less room than one request takes, or not fit at all. A taller window keeps
 * the sheet as it is. The whole sheet scrolls instead, the footnote comes after the requests, and the buttons
 * stand side by side in a bar that stays at the foot of the sheet, with a line above it that the content
 * passes under. The status line is a strip lying over the foot of the content, just above the bar, so that its
 * words appearing, changing or wrapping never move the buttons; the content ends with room for it. A control the
 * focus moves to is scrolled clear of the bar and the strip.
 */
@media (max-height: 420px) {
  .oad-root .oad-sheet {
    overflow-y: auto; overscroll-behavior: contain; scroll-padding-block: 12px 96px;
    background:
      linear-gradient(var(--oad-ui-surface) 30%, transparent) top / 100% 24px no-repeat local,
      radial-gradient(farthest-side at 50% 0, rgba(16, 18, 22, 0.14), transparent) top / 100% 10px no-repeat scroll;
  }
  .oad-root .oad-sheet-top { gap: 10px; padding: 18px 20px 10px; }
  .oad-root .oad-sheet-title { font-size: 22px; }
  .oad-root .oad-sheet-scroll { flex: none; overflow: visible; padding: 2px 20px 12px; background: none; }
  .oad-root .oad-sheet-actions { display: contents; }
  .oad-root .oad-sheet-note { order: 1; margin: 0; padding: 0 20px 12px; }
  /* Two columns that share the row by what each button says; a label longer than its share wraps inside its button. */
  .oad-root .oad-sheet-answer { order: 2; position: sticky; bottom: 0; z-index: 1; display: grid; grid-template-columns: auto auto; gap: 8px; margin-top: auto; padding: 10px 12px 12px; border-top: 1px solid var(--oad-ui-border); background: var(--oad-ui-surface); }
  .oad-root .oad-sheet-answer > .oad-sheet-status { position: absolute; inset-inline: 0; bottom: 100%; padding: 8px 20px; border-top: 1px solid var(--oad-ui-border); background: var(--oad-ui-surface); }
  /* Room at the end of the content for the strip: a line of it always, more for a sheet that has words in it from the start. */
  .oad-root .oad-sheet::after { content: ""; order: 1; flex: none; height: 40px; }
  .oad-root .oad-sheet[data-told]::after { height: 120px; }
  .oad-root .oad-sheet:has(.oad-sheet-status:not(:empty)) { scroll-padding-bottom: 116px; }
  .oad-root .oad-sheet-answer > .oad-btn--wide { width: auto; min-width: 0; min-height: 44px; padding-inline: 14px; font-size: 15px; white-space: normal; }
  /*
   * Drawn inside the root: a root whose container gives it no height of its own is as tall as the app's content,
   * which may run past the window. The sheet then starts at the top of the root and is no taller than the window.
   */
  .oad-root[data-dialogs="contained"] .oad-dialog.oad-sheet-dialog { margin-top: 0; max-height: min(100%, calc(100dvh - 2 * var(--oad-ui-s))); }
}

@media (prefers-reduced-motion: reduce) {
  .oad-root *, .oad-root *::before, .oad-root *::after { transition-duration: 0s !important; animation-duration: 0s !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; }
}

@media (forced-colors: active) {
  .oad-root .oad-btn, .oad-root .oad-choice-option, .oad-root .oad-badge, .oad-root .oad-request, .oad-root .oad-c-group[data-emphasis="high"], .oad-root .oad-c-table-box, .oad-root .oad-c-list-items, .oad-root .oad-notice { border: 1px solid CanvasText; }
  .oad-root .oad-btn--primary, .oad-root .oad-btn--danger { forced-color-adjust: none; background: Highlight; color: HighlightText; }
  .oad-root .oad-choice-option:has(input:checked) { outline: 2px solid Highlight; }
  .oad-root .oad-c-switch-track, .oad-root .oad-c-progress-bar, .oad-root .oad-c-input-box, .oad-root .oad-c-chart, .oad-root .oad-placeholder { border: 1px solid CanvasText; }
  .oad-root input.oad-c-switch-input:checked + .oad-c-switch-track { background: Highlight; }
  .oad-root .oad-c-tab[aria-selected="true"]::after { background: Highlight; }
  .oad-root .oad-c-table-grid tr[data-selected] > :is(th, td) { forced-color-adjust: none; background: Highlight; color: HighlightText; }
  .oad-root .oad-c-ring--selected { forced-color-adjust: none; stroke: Highlight; stroke-width: 3; }
  .oad-root .oad-c-ring--keys { forced-color-adjust: none; stroke: CanvasText; }
  .oad-root .oad-c-chart-table td[data-selected] { forced-color-adjust: none; background: Highlight; color: HighlightText; }
  .oad-root .oad-move-menu, .oad-root .oad-move-lift { border: 1px solid CanvasText; }
  .oad-root .oad-move-control { color: ButtonText; }
  .oad-root .oad-move-entry:focus { outline: 2px solid Highlight; outline-offset: -2px; }
  .oad-root [data-oad-target] { outline-color: Highlight; }
  .oad-root :is(.oad-move-line, .oad-move-trace) { forced-color-adjust: none; background: Highlight; }
  .oad-root .oad-move-rule { forced-color-adjust: none; background: GrayText; }
  .oad-root .oad-c-dot { forced-color-adjust: none; border: 1px solid CanvasText; }
  .oad-root .oad-c-palette-item[data-checked] .oad-c-dot { outline-color: Highlight; }
  .oad-root .oad-c-palette-row[data-kind="icon"] { border: 1px solid CanvasText; }
  .oad-root .oad-c-palette-row[data-kind="icon"] > .oad-c-palette-item[data-checked] { outline: 2px solid Highlight; outline-offset: -2px; }
}
.oad-root .oad-shell-closed-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.oad-root .oad-info-row-ask { display: flex; flex-direction: column; gap: 6px; max-width: 18rem; }
.oad-root .oad-info-row-ask-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.oad-root .oad-ask-details { display: flex; flex-direction: column; gap: 12px; padding-top: 14px; border-top: 1px solid color-mix(in srgb, var(--oad-ui-accent) 14%, var(--oad-ui-surface)); font-size: 14px; }
.oad-root .oad-node-error[data-by="host"] > svg, .oad-root .oad-ask-message[data-by="host"] > svg, .oad-root .oad-surface-ended > svg, .oad-root .oad-surface-unconfirmed > svg { color: var(--oad-ui-accent); }
.oad-root .oad-surface-unconfirmed > span { flex: 1 1 auto; min-width: 0; }
/*
 * An app of one view and no navigation is drawn as one card: no bar on top, no page heading, the view's title in
 * the card's head, the card as wide as its content needs (at most the width of a canvas card), centered with room
 * above, and the app's name and App info in one quiet line under it. The card is the view itself (data-card="view"),
 * or, when the view's body is one control that draws a card with a head of its own, that control (data-app-card).
 */
.oad-root .oad-surface[data-form="card"] .oad-surface-main { width: fit-content; min-width: min(calc(30rem + 56px), 100%); max-width: min(calc(48rem + 58px), 100%); padding-top: clamp(24px, 9vh, 88px); gap: 12px; }
.oad-root .oad-surface[data-form="card"] .oad-surface-main:has(.oad-c-chart, .oad-c-table, .oad-c-list, .oad-c-canvas-card, .oad-c-tabs) { width: calc(48rem + 58px); }
.oad-root .oad-surface[data-form="card"] .oad-surface-views { flex-direction: column; align-items: stretch; }
.oad-root .oad-surface[data-form="card"] .oad-view { flex: none; }
.oad-root .oad-view[data-card="view"] { --oad-card-pad: calc(var(--oad-ui-l) + 4px); gap: 20px; padding: var(--oad-card-pad); border: 1px solid var(--oad-ui-card-edge); border-radius: var(--oad-ui-r-l); background: var(--oad-ui-surface); box-shadow: var(--oad-ui-shadow); }
.oad-root .oad-view[data-card="view"] .oad-surface-content [data-oad-summary="band"] { top: var(--oad-card-pad); inset-inline-end: var(--oad-card-pad); max-width: calc(100% - 2 * var(--oad-card-pad)); }
/* Figures that do not fit beside the card's title are a row of their own under the head, in even columns across the card, with the room above and below them that the card gives its content at its edge. */
.oad-root .oad-view[data-card="view"] .oad-surface-content > .oad-c-stack > [data-oad-summary="row"]:first-child, .oad-root .oad-view[data-card="view"] .oad-surface-content > [data-oad-summary="row"] { margin-block: max(0px, calc(var(--oad-card-pad) - 20px)) max(0px, calc(var(--oad-card-pad) - 24px)); }
.oad-root .oad-view[data-card="view"] .oad-surface-title { font-family: var(--oad-type-heading2-family, var(--oad-ui-display)); font-size: var(--oad-type-heading2-size, 20px); font-weight: var(--oad-type-heading2-weight, 600); line-height: var(--oad-type-heading2-line-height, 1.3); letter-spacing: 0; }
.oad-root .oad-view[data-card="view"] .oad-c-group[data-emphasis="high"] { padding: 0; border: 0; border-radius: 0; background: transparent; box-shadow: none; gap: 12px; }
.oad-root .oad-view[data-card="view"] .oad-c-group[data-emphasis="high"] > .oad-c-group-head .oad-c-group-title { font-family: var(--oad-type-heading3-family, var(--oad-ui-display)); font-size: var(--oad-type-heading3-size, 17px); line-height: var(--oad-type-heading3-line-height, 1.35); }
.oad-root .oad-view[data-card="view"] .oad-c-canvas-card[data-card], .oad-root .oad-view[data-card="view"] .oad-c-canvas-frame { border-color: var(--oad-ui-hairline); }
.oad-root :is(.oad-c-canvas-card, .oad-c-chart, .oad-c-table, .oad-c-list, .oad-c-group)[data-app-card] { border: 1px solid var(--oad-ui-card-edge); border-radius: var(--oad-ui-r-l); background: var(--oad-ui-surface); box-shadow: var(--oad-ui-shadow); }
.oad-root .oad-c-canvas-card[data-app-card] { max-width: none; width: 100%; }
.oad-root .oad-c-canvas-card[data-app-card] > .oad-c-head { min-height: 56px; padding-block: 4px; padding-inline: 16px 6px; }
.oad-root .oad-c-canvas-card[data-app-card] > .oad-c-head > .oad-c-actions[data-wrapped] { --oad-actions-pull: 0px; }
/* The head of the app's card keeps its actions on the title's line whenever both fit there; only when they do not do the actions go under the title, lined up with it. */
.oad-root [data-app-card] > .oad-c-headline > :first-child { flex: 1 1 auto; min-width: 0; }
/* A canvas that is the card fits the window with the line under it: the surface keeps its aspect and is no taller than the window leaves (--oad-card-rest, measured by the painter), and never narrower than 18rem, below which the page scrolls. A frame whose height follows its content, as in a chat, has no window height to fit, and neither has an app drawn inside another page (the painter marks the surface of an app that is the page itself with data-window). */
.oad-root .oad-shell:not([data-bar="sections"]) .oad-surface[data-form="card"][data-window] .oad-surface-main:has(> .oad-surface-views > .oad-view[data-fit]) { width: fit-content; min-width: 0; }
.oad-root .oad-shell:not([data-bar="sections"]) .oad-surface[data-window] .oad-view[data-fit] .oad-c-canvas-card[data-app-card] { width: fit-content; max-width: 100%; }
.oad-root .oad-shell:not([data-bar="sections"]) .oad-surface[data-window] .oad-view[data-fit] .oad-c-canvas-card[data-app-card] .oad-c-canvas-frame { width: min(48rem, max(18rem, calc((100dvh - var(--oad-card-rest, 160px)) * var(--oad-card-aspect, 1)))); max-width: 100%; }
.oad-root :is(.oad-c-canvas-card, .oad-c-table, .oad-c-list)[data-app-card] > .oad-c-head .oad-c-head-title, .oad-root .oad-c-chart[data-app-card] > .oad-c-chart-title, .oad-root .oad-c-diagram[data-app-card] > .oad-c-diagram-top > .oad-c-diagram-title { font-family: var(--oad-type-heading3-family, var(--oad-ui-display)); font-size: var(--oad-type-heading3-size, 17px); font-weight: var(--oad-type-heading3-weight, 600); line-height: var(--oad-type-heading3-line-height, 1.35); }
.oad-root .oad-c-chart[data-app-card] { padding: 20px 24px 14px; gap: 16px; }
.oad-root :is(.oad-c-table, .oad-c-list)[data-app-card] { overflow: clip; }
.oad-root :is(.oad-c-table, .oad-c-list)[data-app-card] > .oad-c-head { margin: 0; min-height: 56px; padding-block: 4px; padding-inline: 16px 8px; align-items: center; border-bottom: 1px solid var(--oad-ui-hairline); }
.oad-root .oad-c-table[data-app-card] .oad-c-table-box, .oad-root .oad-c-list[data-app-card] .oad-c-list-items { border: 0; border-radius: 0; }
.oad-root .oad-c-list[data-app-card] .oad-c-list-items { padding-inline: 0; }
/* A frame whose height follows its content, as in a chat: the card alone with a small gutter, and no room taken from the window's height. */
.oad-root .oad-shell[data-bar="sections"] .oad-surface[data-form="card"] .oad-surface-main { padding: 12px; width: 100%; max-width: calc(48rem + 26px); }
.oad-root .oad-shell[data-form="card"] .oad-shell-loading { max-width: calc(48rem + 58px); padding-top: clamp(24px, 9vh, 88px); }
.oad-root .oad-shell[data-bar="sections"][data-form="card"] .oad-shell-loading { max-width: calc(48rem + 26px); padding: 12px; }
.oad-root .oad-shell-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; padding-block: 0; padding-inline: 6px 2px; color: var(--oad-ui-secondary); font-size: var(--oad-ui-small); line-height: 1.3; }
.oad-root .oad-shell-foot[hidden] { display: none; }
.oad-root .oad-shell-foot-app { display: inline-flex; align-items: center; gap: 8px; min-width: 0; }
.oad-root .oad-shell-foot-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 6px; background: color-mix(in srgb, var(--oad-ui-accent) 14%, transparent); color: var(--oad-ui-accent); }
.oad-root .oad-shell-foot-icon > svg { width: 13px; height: 13px; }
.oad-root .oad-shell-foot-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.oad-root .oad-shell-foot .oad-shell-info { min-height: 36px; padding: 0 10px; gap: 6px; border: 0; border-radius: 999px; background: transparent; color: var(--oad-ui-secondary); font-size: var(--oad-ui-small); font-weight: 500; }
.oad-root .oad-shell-foot .oad-shell-info:hover { color: var(--oad-ui-text); background: color-mix(in srgb, var(--oad-ui-text) 6%, transparent); }
.oad-root .oad-shell-foot .oad-shell-info > svg { width: 14px; height: 14px; }
@media (max-width: 640px) {
  .oad-root .oad-surface[data-form="card"] .oad-surface-main { padding-top: 16px; width: 100%; min-width: 0; }
  .oad-root .oad-view[data-card="view"] { --oad-card-pad: 18px; }
}
`;

/** Every custom property the rules read or declare that a design system's tokens reach. */
function tokenVariables(css: string): string[] {
  const names = new Set<string>();
  for (const m of css.matchAll(/--oad-(?:ui|color|type|space|radius|motion)-[a-z0-9-]+/g)) names.add(m[0]);
  return [...names].sort();
}

/**
 * The properties a host element takes from the host's own values: every
 * custom property the rules use that tokens reach. The root copies each one,
 * computed from the host's own design for the current colour mode, into
 * `--oad-host-*`, which no token can name; everything the host draws
 * (`.oad-hosted`: the App info button, its notes mark, the notices, the
 * host's words in the app's region and the whole host layer) takes them back
 * from there. An app's tokens on the frame or its drawing cannot reach it.
 */
export const HOST_VARIABLES: readonly string[] = Object.freeze(tokenVariables(RULES));

/** `--oad-ui-surface` as the host keeps it: `--oad-host-ui-surface`. */
export function hostVariable(name: string): string {
  return `--oad-host-${name.slice('--oad-'.length)}`;
}

const HOST_RULES = `
.oad-root { ${HOST_VARIABLES.map((v) => `${hostVariable(v)}: var(${v});`).join(' ')} }
.oad-root .oad-hosted { ${HOST_VARIABLES.map((v) => `${v}: var(${hostVariable(v)});`).join(' ')} }
`;

export const BASE_CSS = RULES + HOST_RULES;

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
