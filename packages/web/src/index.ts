/**
 * @openappdefinition/web: the browser side of the OAD reference host. The
 * element helper, design tokens, base styles and host root that interfaces
 * are built on; the painter that draws an app's own views and the renderers
 * of the core controls; the host's own interface (the permission sheet, the
 * confirmation dialog, and views of explanations, resolution reports and
 * audit records); and a code runner backed by a Web Worker.
 */
export { clean, clear, defaultDocument, displayText, elements, ElementError, exactString, safeStyleValue, safeUrl, setAttr, setProps, setStyle, setSvgAttr, uniqueId } from './dom.ts';
export type { Child, ElementProperties, Elements, Props, SafeUrl, SvgProps, UrlScheme } from './dom.ts';
export { applyTokens, contrastRatio, familyValue, kebab, modesOf, readableMuted, resolveTokens, tokenDeclarations, tokenProperty, tokenVar } from './theme.ts';
export type { DesignSystem, TokenGroup, TokenProblem, TokenResult, Tokens, TypeToken } from './theme.ts';
export { DEFAULT_DESIGN } from './default-design.ts';
export { BASE_CSS, adoptBaseStyles } from './styles.ts';
export type { StyleOptions } from './styles.ts';
export { ACTIVATION_DELAY_MS, anchorPosition, createHostRoot } from './root.ts';
export type { Activation, AnchorRect, DialogContent, DialogControl, DialogHandle, DialogSpec, HostRoot, HostRootOptions } from './root.ts';
export { CHANGED_MARK, DEFAULT_DURATIONS, NARROWER_MARK, cameWithFile, changeWords, claimBlock, createApprover, idText, isNarrowing, requestKey, requestTags, requestWords, shorterDurations } from './approver.ts';
export type { AppDescription, ApproverOptions, WebApprover } from './approver.ts';
export { createConfirm, exactText, valueNode, valuesBox } from './confirm.ts';
export type { ConfirmFunction, ConfirmOptions, ConfirmPrompt, CutValues } from './confirm.ts';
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
export { leadingFigures, mount, summaryLayout } from './paint/mount.ts';
export type { ControlRenderer, ControlView, FileAccess, FileRefLike, Formats, MountOptions, Mounted, Pacer, PaintError, RenderContext, RequestOptions, SimplifiedPart } from './paint/types.ts';
export { FONT_FILES, assetsBase, fontFaceRules, installFontData, installFonts, servedWithoutRightToLeftScript } from './paint/fonts.ts';
export type { FontFile } from './paint/fonts.ts';
export { groupEmphasis } from './controls/layout.ts';
export { CORE_CONTROLS, coreRenderers, webControls } from './controls/index.ts';
export { columnDigits } from './controls/common.ts';
export { ICON_NAMES, hasIcon, iconElement } from './controls/icons.ts';
export { hitTest, shapesOf } from './controls/canvas.ts';
export type { CanvasPoint, CanvasShape } from './controls/canvas.ts';
export { listMoveOffer } from './controls/collections.ts';
export type { ListMoveOffer } from './controls/collections.ts';
export { MOVE_WORDS } from './paint/move.ts';
export { parseLocaleNumber } from './controls/inputs.ts';
export { MAX_PAGE_LANGUAGES, pageLanguages, pagePlace } from './page-place.ts';
export type { PagePlace } from './page-place.ts';
export { languageChoices } from './language-names.ts';
export type { LanguageChoice } from './language-names.ts';
export { createShell, createShellRouter, appInfoFromApp, declinedPermissions, fileAccessFor, mountLocalApp, mountRemoteApp, sectionsOf } from './shell.ts';
export type { AppIdentity, FileAccessOptions, FrameSection, LocalApp, LocalAppOptions, LocalInfoOptions, RemoteAppOptions, RemoteOpen, Shell, ShellOptions, ShellRouter, TurnedOffPermission } from './shell.ts';
export { activityLine, catalogWords, downloadNameOf, downloadWords, fileHolds, infoPanel, notAloneWords, limitPhrases, permissionTitle, shortTime } from './info.ts';
export { carryReason, catalogsUsed } from './carry-words.ts';
export type { CarryPlace } from './carry-words.ts';
export type { ActivityPage, AppInfoSource, DownloadOffer, InfoPart, PeoplePage, PermissionEntry, PersonEntry } from './info.ts';
export { askStep, createInteractionHost, hostLine } from './interactions.ts';
export type { InteractionOptions, SavedFile, StepFrame, StepOptions } from './interactions.ts';
export { MAX_NOTICES, createNotices, noticeEntries, noticeTime, notificationsPart, pageBrowserNotifications } from './notices.ts';
export type { BrowserNotifications, NoticeEntry, NoticeOptions, NoticePage, Notices, NotificationSource } from './notices.ts';
export { SAID_STAY_MS, SAID_WORDS, createSaid } from './said.ts';
export type { Said, SaidOptions } from './said.ts';
export { createDeviceHost } from './device.ts';
export type { DeviceAbilities, DeviceAnswer, DeviceAsker, DeviceHost, DeviceOptions, DeviceQuestion } from './device.ts';
export { CONNECTION_LOST_WORDS, COPY_STEP_WORDS, NOT_CONFIRMED_WORDS, NOTIFICATION_WORDS, PASTE_STEP_WORDS, RETURNING_WORDS, STOPPED_LOOKING_WORDS, endedWords, quotedName, quotedText, shortTitle, sizeWords, unquoted } from './words.ts';
export { NAVIGATION_WORDS } from './words.ts';
export { AssetBytes, assetBoundsWords, assetEntryAt, bytesFitEntry, linkedAt, takeApartAssets } from './assets.ts';
export type { TakenApart } from './assets.ts';
