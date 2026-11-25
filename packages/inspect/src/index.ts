/**
 * @openappdefinition/inspect: plain-language explanations of app
 * definitions, expressions in words, agent discovery manifests and
 * explanations of edits, all computed from the definition alone, without
 * running it. Every function is pure and deterministic.
 */
export { explain, partGrants } from './explain.ts';
export type { ExplainOptions, PartGrant } from './explain.ts';
export { describeExpression, phraseExpression, expressionKind } from './expression.ts';
export type { ExpressionContext } from './expression.ts';
export { describeSteps, describeValue } from './steps.ts';
export type { StepContext, ValueWords } from './steps.ts';
export { renderExplanation, renderChange, renderText, escapeMarkdown } from './render.ts';
export { agentManifest, withHeldGrants, MANIFEST_FORMAT } from './manifest.ts';
export type { AgentManifest, ManifestTool, ManifestResource, ManifestEvent, ManifestRequest, ManifestSection, ManifestSectionGroup, HeldGrant, ManifestOptions } from './manifest.ts';
export { explainChange } from './change.ts';
export { agentTools, agentResources, agentEvents, egressOrigins, reachableOrigins } from './surface.ts';
export type { EgressOrigin, OriginGrant, ReachableOrigin } from './surface.ts';
export type {
  Segment,
  Text,
  Line,
  Entry,
  Section,
  SectionId,
  Explanation,
  RenderFormat,
  RenderOptions,
  Change,
  ChangeKind,
  ChangeExplanation,
} from './model.ts';
