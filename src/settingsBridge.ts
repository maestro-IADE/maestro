import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSettings } from "./settings";
import { useStore } from "./store";
import { applyVoiceSetting, useVoice, voiceMirror } from "./voice/voiceSettings";
import { showBoard } from "./TaskMain";

/**
 * The app's own `maestro` commands (docs/features/ui/util-chat.md, src-tauri/src/app_routes.rs) on the main window:
 * a setting set from the command applies at once (checked against the key list there first), the settings go back
 * to Rust on every change (what `maestro settings get` reads), and a project or agent opened from a command comes
 * on screen.
 */
export function installSettingsBridge() {
  const mirror = () => {
    const { set: _set, ...prefs } = useSettings.getState();
    // 음성's values ride along as `voice.*` (their own store, voice/voiceSettings.ts; the cloud key is never there)
    void invoke("settings_mirror", { prefs: { ...prefs, ...voiceMirror() } }).catch(() => {});
  };
  mirror();
  useSettings.subscribe(mirror);
  useVoice.subscribe(mirror);
  void listen<{ key: string; value: unknown }>("maestro://settings-set", (e) => {
    if (applyVoiceSetting(e.payload.key, e.payload.value)) return;
    useSettings.getState().set({ [e.payload.key]: e.payload.value } as never);
  });
  void listen<{ root: string }>("maestro://open-project", (e) => useStore.getState().setActive(e.payload.root));
  // `maestro view open`: 설정 (a section), a project's 작업 board, or Maestro's own documents and playbooks
  void listen<{ view: string; section: string; root: string | null }>("maestro://open-view", (e) => {
    const { view, section, root } = e.payload;
    const s = useStore.getState();
    if (view === "settings") s.openSettings(section ? { section } : {});
    else if (view === "tasks") {
      const at = root ?? s.activeRoot;
      if (at) showBoard(at);
      else s.openSystem("tasks");
    } else if (view === "docs" || view === "playbooks") s.openSystem(view);
  });
  void listen<{ root: string; path: string }>("maestro://open-agent", (e) => {
    useStore.getState().setActive(e.payload.root);
    useStore.getState().select(e.payload.path);
  });
}
