/**
 * @openappdefinition/web: the browser side of the OAD reference host. The
 * element helper, design tokens, base styles and host root that interfaces
 * are built on; the painter that draws an app's own views and the renderers
 * of the core controls; the host's own interface (the permission sheet, the
 * confirmation dialog, and views of explanations, resolution reports and
 * audit records); and a code runner backed by a Web Worker.
 */
export { clean, clear, defaultDocument, displayText, elements, ElementError, safeStyleValue, safeUrl, setAttr, setProps, setStyle, setSvgAttr, uniqueId } from './dom.ts';
export type { Child, ElementProperties, Elements, Props, SafeUrl, SvgProps, UrlScheme } from './dom.ts';
export { applyTokens, familyValue, kebab, modesOf, resolveTokens, tokenDeclarations, tokenProperty, tokenVar } from './theme.ts';
export type { DesignSystem, TokenGroup, TokenProblem, TokenResult, Tokens, TypeToken } from './theme.ts';
export { DEFAULT_DESIGN } from './default-design.ts';
export { BASE_CSS, adoptBaseStyles } from './styles.ts';
export type { StyleOptions } from './styles.ts';
export { ACTIVATION_DELAY_MS, createHostRoot } from './root.ts';
export type { DialogContent, DialogControl, DialogHandle, DialogSpec, HostRoot, HostRootOptions } from './root.ts';
export { DEFAULT_DURATIONS, claimBlock, createApprover, idText, isNarrowing, requestKey, shorterDurations } from './approver.ts';
export type { AppDescription, ApproverOptions, WebApprover } from './approver.ts';
export { createConfirm, valueNode } from './confirm.ts';
export type { ConfirmFunction, ConfirmOptions, ConfirmPrompt } from './confirm.ts';
export { explanationView } from './views/explanation.ts';
export type { ExplanationViewOptions } from './views/explanation.ts';
export { reportView } from './views/report.ts';
export type { ReportViewOptions } from './views/report.ts';
export { auditView } from './views/audit.ts';
export type { AuditViewOptions } from './views/audit.ts';
export { renderSegments, segmentsText } from './segments.ts';
export { durationWords, pricingWords, principalWords, rateWords, sensitivityOf, timeWords } from './words.ts';
export { WorkerCodeError, createWorkerCodeRunner } from './worker-runner.ts';
export type { WorkerCodeErrorCode, WorkerCodeRunner, WorkerCodeRunnerOptions, WorkerPort } from './worker-runner.ts';
export type { WorkerAnswer, WorkerInit, WorkerRequest } from './worker-protocol.ts';
export { mount } from './paint/mount.ts';
export type { ControlRenderer, ControlView, FileAccess, FileRefLike, Formats, MountOptions, Mounted, Pacer, PaintError, RenderContext, RequestOptions, SimplifiedPart } from './paint/types.ts';
export { FONT_FILES, assetsBase, fontFaceRules, installFonts } from './paint/fonts.ts';
export type { FontFile } from './paint/fonts.ts';
export { groupEmphasis } from './controls/layout.ts';
export { CORE_CONTROLS, coreRenderers, webControls } from './controls/index.ts';
export { ICON_NAMES, hasIcon, iconElement } from './controls/icons.ts';
export { hitTest, shapesOf } from './controls/canvas.ts';
export type { CanvasShape } from './controls/canvas.ts';
export { parseLocaleNumber } from './controls/inputs.ts';
