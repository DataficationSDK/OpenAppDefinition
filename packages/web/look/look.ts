/**
 * The look page: the real painter on hand-built trees, with no runtime, no
 * providers and no network. `?scene=<name>` picks a scene, `?mode=dark` or
 * `?mode=light` the colour mode (the system's otherwise), and
 * `?design=brand` a second design system, to see that an app's own design
 * still gets a coherent result.
 */
import { DEFAULT_DESIGN, createHostRoot, mount, resolveTokens } from '../src/index.ts';
import type { ControlRenderer, FileAccess, Tokens } from '../src/index.ts';
import type { DesignTokens, ResolvedDesign } from '@openappdefinition/view';
import brand from '../../view/test/fixtures/brand.oaddesign.json' with { type: 'json' };
import { LookSession } from './session.ts';
import { SCENES } from './scenes.ts';

const params = new URLSearchParams(location.search);
const sceneName = params.get('scene') ?? 'workspace';
const modeParam = params.get('mode');
const useBrand = params.get('design') === 'brand';
const design = useBrand ? (brand as unknown) : DEFAULT_DESIGN;

const GROUPS = ['color', 'space', 'type', 'radius', 'motion'] as const;

/** The tokens of a mode, with tokens the design lacks taken from the default design's same mode, as the presenter does. */
function resolved(mode: string | null): ResolvedDesign {
  const fallback = resolveTokens(DEFAULT_DESIGN, mode ?? undefined).tokens;
  const own: Tokens = useBrand ? resolveTokens(design, mode ?? undefined).tokens : {};
  const tokens = {} as Record<string, Record<string, unknown>>;
  for (const g of GROUPS) tokens[g] = { ...(fallback[g] ?? {}), ...(own[g] ?? {}) };
  if (useBrand) delete tokens['color']!['broken'];
  return { id: useBrand ? 'com.example.brand' : 'org.openappdefinition.design.default', version: '1.0.0', mode, tokens: tokens as unknown as DesignTokens };
}

const stage = document.getElementById('stage') as HTMLElement;
const nav = document.getElementById('scenes') as HTMLElement;
for (const name of Object.keys(SCENES)) {
  const a = document.createElement('a');
  const q = new URLSearchParams(params);
  q.set('scene', name);
  a.href = `?${q.toString()}`;
  a.textContent = name;
  if (name === sceneName) a.setAttribute('aria-current', 'page');
  nav.append(a);
}

const scene = SCENES[sceneName];
if (scene === undefined) {
  stage.textContent = `There is no scene called ${sceneName}.`;
  document.body.dataset['ready'] = 'failed';
} else {
  const mode = modeParam === 'dark' || modeParam === 'light' ? modeParam : 'auto';
  const root = createHostRoot(stage, { design, mode, label: 'App' });
  const session = new LookSession(scene, resolved, root.mode === 'light' ? null : root.mode);
  // A renderer that always fails, to show how a control that cannot be drawn looks.
  const broken: ControlRenderer = () => {
    throw new Error('this renderer fails on purpose');
  };
  // Files a person chooses are only named here: nothing is read or kept.
  let fileCount = 0;
  const files: FileAccess = { url: () => undefined, add: async (chosen) => chosen.map((f) => ({ id: `look-file-${++fileCount}`, name: f.name, mediaType: f.type || 'application/octet-stream', size: f.size })) };
  const mounted = mount(session, root, { files, renderers: { 'com.example.look:broken': broken }, onRenderError: () => {}, locale: 'en-US', timeZone: 'Europe/Lisbon', currency: 'USD', assets: './', onSimplified: (parts) => (document.body.dataset['simplified'] = String(parts.length)) });
  (window as unknown as { __look: unknown }).__look = { session, mounted, root };
  document.body.dataset['ready'] = 'yes';
}
