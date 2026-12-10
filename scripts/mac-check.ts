// macOS's words and keys (src/shortcuts.ts `keysFor`, src/platform.ts), docs/features/ui/macos.md. Run: `npm test`.
import { equal, ok } from "node:assert/strict";
import { IS_MAC, isMacPlatform, keysFor, tip } from "../src/shortcuts.ts";
import { nodeInstallHint } from "../src/platform.ts";

ok(isMacPlatform("MacIntel") && isMacPlatform(" macppc"));
ok(!isMacPlatform("Win32") && !isMacPlatform("Linux x86_64") && !isMacPlatform(""));

// off macOS the keys stay as written
equal(keysFor("Ctrl+Shift+F", false), "Ctrl+Shift+F");
// on macOS: symbols run together
equal(keysFor("Ctrl+Shift+F", true), "⌘⇧F");
equal(keysFor("Ctrl+,", true), "⌘,");
equal(keysFor("Alt+←", true), "⌥←");
equal(keysFor("파일 검색 (Ctrl+Shift+F)", true), "파일 검색 (⌘⇧F)");
equal(keysFor("Ctrl+더블클릭", true), "⌘더블클릭");
equal(keysFor("되돌리기: Ctrl+Z", true), "되돌리기: ⌘Z");
// a key name alone, not followed by +, stays
equal(keysFor("Shift Enter F2", true), "Shift Enter F2");
// tooltips follow the OS this runs on (Node has `navigator.platform`: "MacIntel" on a Mac)
equal(tip("findFile"), IS_MAC ? "파일 찾기 (⌘P)" : "파일 찾기 (Ctrl+P)");

equal(nodeInstallHint("MacIntel"), "brew install node");
equal(nodeInstallHint("Win32"), "winget install OpenJS.NodeJS.LTS");
equal(nodeInstallHint("Linux x86_64"), "nodejs.org에서 설치");

console.log("mac-check: ok");
