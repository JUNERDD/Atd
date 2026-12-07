interface BrowserIdentity {
  platform: string;
  userAgent: string;
  userAgentData?: { platform: string };
}

export function extensionEnvironment(browser: BrowserIdentity) {
  const platform = browser.userAgentData?.platform || browser.platform;
  const os = /^win/i.test(platform) ? 'windows' : /^mac/i.test(platform) ? 'macos' : 'other';
  const scheme = os === 'windows' && /\bEdg\//.test(browser.userAgent) ? 'edge' : 'chrome';
  return { os, extensionsPage: `${scheme}://extensions` } as const;
}

export const extensionPlatform = extensionEnvironment(navigator);
