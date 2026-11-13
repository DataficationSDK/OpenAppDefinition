/**
 * @openappdefinition/web: the browser side of the OAD reference host. The
 * element helper, design tokens, base styles and host root that interfaces
 * are built on; the host's own interface (the permission sheet, the
 * confirmation dialog, and views of explanations, resolution reports and
 * audit records); and a code runner backed by a Web Worker.
 */
export { clean, clear, defaultDocument, displayText, elements, ElementError, safeStyleValue, safeUrl, setAttr, setProps, setStyle, uniqueId } from './dom.ts';
export type { Child, ElementProperties, Elements, Props, SafeUrl, UrlScheme } from './dom.ts';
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
