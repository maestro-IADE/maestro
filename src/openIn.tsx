import { CodeXml, FolderOpen } from "./icons";
import { ipc } from "./ipc";
import { useStore } from "./store";
import type { MenuItem } from "./ui/Menu";

/**
 * "…에서 열기" / "…로 열기" in the agent and project menus (docs/features/ui/menus-and-dialogs.md), as Orca's "Open in":
 * the folder in the OS file manager, and in each code editor found on PATH (openin.rs). The app's PATH is fixed
 * once it starts, so the editors are read once, when this module loads: the menu itself opens at once.
 */
export type Editor = { id: string; label: string };

let editors: Editor[] = [];
let reading = false;
function readEditors() {
  if (reading) return;
  reading = true;
  void ipc
    .editors()
    .then((e) => void (editors = e))
    .catch(() => void (reading = false));
}
readEditors();

const os = navigator.platform.toLowerCase();
const FILES = os.includes("mac") ? "Finder에서 열기" : os.includes("win") ? "탐색기에서 열기" : "파일 관리자에서 열기";

export function openInItems(path: string): MenuItem[] {
  readEditors();
  const open = (app: string) => void ipc.openIn(path, app).catch(useStore.getState().setError);
  return [
    { label: FILES, icon: <FolderOpen size={14} />, onSelect: () => open("files") },
    ...editors.map((e) => ({ label: `${e.label}로 열기`, icon: <CodeXml size={14} />, onSelect: () => open(e.id) })),
  ];
}
