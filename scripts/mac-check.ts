// macOS's words and keys (src/shortcuts.ts `keysFor`, src/platform.ts), docs/features/ui/macos.md. Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { IS_MAC, isMacPlatform, keysFor, tip } from "../src/shortcuts.ts";
import { codeFont, nodeInstallHint } from "../src/platform.ts";
import { gestureFactor, wheelFactor, zoomAt } from "../src/canvasZoom.ts";
import { readFileSync } from "node:fs";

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

// code font: macOS's own monospace first; elsewhere unchanged
ok(codeFont("MacIntel").startsWith("ui-monospace") && codeFont("MacIntel").includes("Menlo"));
equal(codeFont("Win32"), "Cascadia Mono, Consolas, monospace");
equal(codeFont("Linux x86_64"), "Cascadia Mono, Consolas, monospace");

// canvas zoom: the point under the cursor stays put, the zoom stays in its range
const v = { x: 10, y: 20, zoom: 1 };
const z = zoomAt(v, 2, 110, 120, 0.15, 2);
deepStrictEqual(z, { x: -90, y: -80, zoom: 2 });
// the world point under (110, 120) before and after
equal((110 - v.x) / v.zoom, (110 - z.x) / z.zoom);
equal(zoomAt(v, 10, 0, 0, 0.15, 2).zoom, 2);
equal(zoomAt(v, 0.01, 0, 0, 0.15, 2).zoom, 0.15);
// a pinch: scale runs from 1, each step the ratio to the last; steps multiply to the whole pinch
let last = 1, f = 1;
for (const s of [1.1, 1.25, 1.5]) {
  f *= gestureFactor(s, last);
  last = s;
}
ok(Math.abs(f - 1.5) < 1e-12);
equal(gestureFactor(1.2, 0), 1);
// the wheel: up zooms in, down out, lines count 20 pixels
ok(wheelFactor(-100, 0) > 1 && wheelFactor(100, 0) < 1);
equal(wheelFactor(1, 1), wheelFactor(20, 0));

// the app icon: a macOS bundle takes its icon from an .icns in the list (else it builds one from the 128px PNG), and
// that .icns is drawn on Apple's grid (icon-source-mac.svg: an 824 tile in a 1024 canvas), or macOS 26 frames it
const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
ok(conf.bundle.icon.includes("icons/icon.icns"), "the bundle lists icon.icns");
const mac = readFileSync(new URL("../src-tauri/icons/icon-source-mac.svg", import.meta.url), "utf8");
ok(/<rect x="100" y="100" width="824" height="824"/.test(mac), "the macOS tile sits on Apple's icon grid");

console.log("mac-check: ok");
