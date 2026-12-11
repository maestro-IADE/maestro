import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ReactFlowProvider } from "@xyflow/react";
import App from "./App";
import { WorkspaceWindow } from "./Workspace";
import { loadAgents } from "./agents";
import { IS_WINDOW } from "./store";
import { installSettingsBridge } from "./settingsBridge";
import { blockPageMenu } from "./ui/nativeMenu";
import { installTooltips } from "./ui/tooltip";
import { blockBrowserKeys } from "./ui/browserKeys";
import { hideDragImages } from "./ui/dragImage";
import { getCurrentWindow } from "@tauri-apps/api/window";
// bundled, so the app looks the same offline: Geist for Latin, Geist Mono for figures and code, Pretendard for Korean
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./styles.css";

// only the app's own right-click menus, in every window (ui/nativeMenu.ts)
blockPageMenu();
// `maestro settings`, `project open`, `agent open` (app_routes.rs) act on the main window
if (!IS_WINDOW) installSettingsBridge();
// macOS draws its own three window buttons over the top bar's left end; the bar leaves room and draws no buttons of
// its own (docs/features/ui/window-frame.md). In full screen those buttons are gone, and so is the room
if (/Mac/i.test(navigator.platform)) {
  const root = document.documentElement;
  root.dataset.os = "mac";
  const win = getCurrentWindow();
  const full = () =>
    void win
      .isFullscreen()
      .then((on) => (on ? (root.dataset.fullscreen = "") : delete root.dataset.fullscreen))
      .catch(() => {});
  full();
  void win.onResized(full).catch(() => {});
}
// every `title` shows in the app's own tooltip box (ui/tooltip.ts)
installTooltips();
// none of the WebView's browser keys that leave or bend the page (ui/browserKeys.ts)
blockBrowserKeys();
// no see-through copy of a dragged element under the pointer, in every window (ui/dragImage.ts)
hideDragImages();

// the agent catalog first: names, logos and pickers read it synchronously
loadAgents()
  .catch((e) => console.error("agent catalog", e))
  .finally(() =>
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        {/* `?ws=1`: a pop-out window (from the backend's pool); otherwise the main window */}
        <ReactFlowProvider>{IS_WINDOW ? <WorkspaceWindow /> : <App />}</ReactFlowProvider>
      </StrictMode>,
    ),
  );
