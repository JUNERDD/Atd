import { MAX_REQUEST_TEXT } from './messages/request-limit.ts';

export interface BrowserIdentity {
  platform: string;
  userAgent: string;
  userAgentData?: { platform: string };
}

export type ExtensionOs = 'windows' | 'macos' | 'other';

export interface ExtensionEnvironment {
  readonly os: ExtensionOs;
  readonly extensionsPage: 'chrome://extensions' | 'edge://extensions';
}

export type PanelNoticeKey =
  | 'connecting'
  | 'disconnected'
  | 'otherHost'
  | 'serviceUnavailable'
  | 'hostMissing'
  | 'browserNotVerified'
  | 'browserMismatch';

export type PanelNoticeBodyOverride =
  | 'notice.connecting.windowsBody'
  | 'notice.hostMissing.windowsBody'
  | 'notice.browserNotVerified.windowsBody'
  | 'notice.browserMismatch.windowsBody';

export interface PlatformCopyPolicy {
  readonly otherPage: 'compose.otherPage' | 'compose.otherPageWindows';
  readonly placeholderNoPage: 'compose.placeholderNoPage' | 'compose.placeholderNoPageWindows';
  readonly shortcutsFooter: 'shortcuts.footer' | 'shortcuts.footerWindows';
  readonly noticeBodyOverrides: Readonly<Partial<Record<PanelNoticeKey, PanelNoticeBodyOverride>>>;
}

/**
 * Cohesive browser platform policy derived once at each extension entrypoint (background worker,
 * content script, panel, options page) and injected into modules and tests.
 *
 * Encapsulates the two browser security and lifecycle modes:
 * - Full-tab mode (macOS / other): durable site allowlist, full tab ownership (open, adopt,
 *   replace), full CDP sessions, queued content-port outbox, and auto-attached panel page chip.
 * - Selected-document-only mode (Windows): no durable site permissions, explicit per-document
 *   attachment, single-document capture/scroll with receipts, bound element picks, trusted picker
 *   input, redacted diagnostics, and Control-based shortcuts.
 */
export interface PlatformPolicy {
  readonly os: ExtensionOs;
  readonly extensionsPage: ExtensionEnvironment['extensionsPage'];
  readonly shortcutsPage: `${ExtensionEnvironment['extensionsPage']}/shortcuts`;
  /** Whether durable origin-level site permissions and confirmation access grants are enabled. */
  readonly sitesEnabled: boolean;
  /** Whether runs may own tabs beyond an explicitly selected document (open/adopt/replace/CDP). */
  readonly fullTabOwnership: boolean;
  /** Whether browser access is restricted to the explicitly selected, visible top-level document. */
  readonly selectedCaptureOnly: boolean;
  /** Whether the panel requires explicit page attachment and authorization-generation checks. */
  readonly explicitPageAttachment: boolean;
  /** Whether diagnostic batches are scrubbed to fixed background state codes before sending. */
  readonly redactDiagnostics: boolean;
  /** Whether the element picker ignores untrusted synthetic DOM events. */
  readonly requireTrustedPickerInput: boolean;
  /** Whether picked elements stay bound to the current document nonce and re-verify on submit. */
  readonly bindElementPicksToDocument: boolean;
  /** Whether HUD and reply shortcuts use Windows Control chords instead of macOS Command chords. */
  readonly useControlShortcuts: boolean;
  /** Whether a done extension HUD stays visible while waiting for a late answer without a result. */
  readonly keepDoneHudWithoutResult: boolean;
  /** Whether the in-page HUD exposes Save as automation (`run.followUp`). */
  readonly supportsHudFollowUp: boolean;
  /** Whether the in-page HUD exposes Take over / Hand back (`run.hold`). */
  readonly supportsHudTakeOver: boolean;
  /** Maximum characters accepted in the ask and panel composer fields. */
  readonly composerMaxText: number;
  /** Whether request text length is enforced in UTF-16 code units against `MAX_REQUEST_TEXT`. */
  readonly enforceUtf16RequestLimit: boolean;
  /** Capability fields advertised to the native shell in the `hello` handshake. */
  readonly helloCapabilities: { readonly selectedCapture: 1 } | { readonly scopedSiteAccess: true };
  /** Platform-specific i18n copy keys. */
  readonly copy: PlatformCopyPolicy;
}

export function extensionEnvironment(browser: BrowserIdentity): ExtensionEnvironment {
  const platform = browser.userAgentData?.platform || browser.platform;
  const os: ExtensionOs = /^win/i.test(platform)
    ? 'windows'
    : /^mac/i.test(platform)
      ? 'macos'
      : 'other';
  const scheme = os === 'windows' && /\bEdg\//.test(browser.userAgent) ? 'edge' : 'chrome';
  return { os, extensionsPage: `${scheme}://extensions` } as const;
}

export function createPlatformPolicy(env: ExtensionEnvironment): PlatformPolicy {
  const selectedOnly = env.os === 'windows';
  const shortcutsPage = `${env.extensionsPage}/shortcuts` as const;
  return {
    os: env.os,
    extensionsPage: env.extensionsPage,
    shortcutsPage,
    sitesEnabled: !selectedOnly,
    fullTabOwnership: !selectedOnly,
    selectedCaptureOnly: selectedOnly,
    explicitPageAttachment: selectedOnly,
    redactDiagnostics: selectedOnly,
    requireTrustedPickerInput: selectedOnly,
    bindElementPicksToDocument: selectedOnly,
    useControlShortcuts: selectedOnly,
    keepDoneHudWithoutResult: selectedOnly,
    supportsHudFollowUp: !selectedOnly,
    supportsHudTakeOver: !selectedOnly,
    composerMaxText: selectedOnly ? MAX_REQUEST_TEXT : 90_000,
    enforceUtf16RequestLimit: selectedOnly,
    helloCapabilities: selectedOnly ? { selectedCapture: 1 as const } : { scopedSiteAccess: true },
    copy: selectedOnly
      ? {
          otherPage: 'compose.otherPageWindows',
          placeholderNoPage: 'compose.placeholderNoPageWindows',
          shortcutsFooter: 'shortcuts.footerWindows',
          noticeBodyOverrides: {
            connecting: 'notice.connecting.windowsBody',
            hostMissing: 'notice.hostMissing.windowsBody',
            browserNotVerified: 'notice.browserNotVerified.windowsBody',
            browserMismatch: 'notice.browserMismatch.windowsBody',
          },
        }
      : {
          otherPage: 'compose.otherPage',
          placeholderNoPage: 'compose.placeholderNoPage',
          shortcutsFooter: 'shortcuts.footer',
          noticeBodyOverrides: {},
        },
  };
}

export function detectPlatformPolicy(browser: BrowserIdentity = navigator): PlatformPolicy {
  return createPlatformPolicy(extensionEnvironment(browser));
}

let activePolicy: PlatformPolicy | undefined;

/** Binds the runtime fallback policy for entrypoints or tests; pass `undefined` to reset. */
export function setPlatformPolicy(policy: PlatformPolicy | undefined): void {
  activePolicy = policy;
}

/** Returns the bound runtime policy, deriving it lazily from `navigator` only on first read. */
export function getPlatformPolicy(): PlatformPolicy {
  activePolicy ??= detectPlatformPolicy();
  return activePolicy;
}
