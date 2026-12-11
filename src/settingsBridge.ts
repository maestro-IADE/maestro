import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSettings } from "./settings";
import { useStore } from "./store";

/**
 * The app's own `maestro` commands (docs/features/ui/util-chat.md, src-tauri/src/app_routes.rs) on the main window:
 * a setting set from the command applies at once (checked against the key list there first), the settings go back
 * to Rust on every change (what `maestro settings get` reads), and a project or agent opened from a command comes
 * on screen.
 */
export function installSettingsBridge() {
  const mirror = () => {
    const { set: _set, ...prefs } = useSettings.getState();
    void invoke("settings_mirror", { prefs }).catch(() => {});
  };
  mirror();
  useSettings.subscribe(mirror);
  void listen<{ key: string; value: unknown }>("maestro://settings-set", (e) => {
    useSettings.getState().set({ [e.payload.key]: e.payload.value } as never);
  });
  void listen<{ root: string }>("maestro://open-project", (e) => useStore.getState().setActive(e.payload.root));
  void listen<{ root: string; path: string }>("maestro://open-agent", (e) => {
    useStore.getState().setActive(e.payload.root);
    useStore.getState().select(e.payload.path);
  });
}
