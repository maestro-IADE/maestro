// Which OS the window runs on, and the words that differ there (keys: shortcuts.ts `keysFor`) (docs/features/ui/macos.md). Pure helpers
// take the platform as an argument so scripts/mac-check.ts can test them without a browser.

/** Whether a `navigator.platform` string is macOS ("MacIntel", "MacPPC" …). */
const isMacPlatform = (platform: string) => /^mac/i.test(platform.trim());

/** How to install Node.js on the OS of `platform` (a `navigator.platform`), as one short hint. */
export function nodeInstallHint(platform: string): string {
  if (isMacPlatform(platform)) return "brew install node";
  if (/^win/i.test(platform.trim())) return "winget install OpenJS.NodeJS.LTS";
  return "nodejs.org에서 설치";
}

/**
 * The code font (the editor, terminals) on the OS of `platform`: macOS's own monospace (SF Mono through
 * `ui-monospace`, else Menlo), elsewhere Cascadia Mono / Consolas as before. A Mac has neither of those, and WebKit's
 * plain `monospace` is Courier.
 */
export function codeFont(platform: string): string {
  return isMacPlatform(platform) ? 'ui-monospace, "SF Mono", Menlo, Monaco, monospace' : "Cascadia Mono, Consolas, monospace";
}
