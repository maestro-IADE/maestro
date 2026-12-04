// File-type icons from the Material Icon Theme (MIT), as VS Code's icon themes pick them: a file by its whole name,
// then by its extensions (longest first: `d.ts` before `ts`), a folder by its name, else the plain file or folder
// icon. The svgs and the name → icon table come from `/file-icons/` (vite.config.ts serves and copies them). Off in
// 설정 → 편집기 → 파일 아이콘, or until the table has loaded, the tree's own line icons show.
// Docs: docs/features/editor/file-explorer.md "파일 아이콘".
import { useEffect, useState } from "react";
import { File, Folder, FolderOpen } from "./icons";
import { isLightTheme, useSettings } from "./settings";

type Names = Record<string, string>;
type Part = { ext: Names; files: Names; folders: Names; open: Names };
type IconMap = Part & { file: string; folder: string; folderOpen: string; light: Part };

let map: IconMap | null = null;
let loading: Promise<void> | null = null;
const waiting = new Set<() => void>();
const load = () =>
  (loading ??= fetch("/file-icons/map.json")
    .then((r) => (r.ok ? (r.json() as Promise<IconMap>) : null))
    .then((m) => {
      map = m;
      for (const f of waiting) f();
    })
    .catch(() => {}));

/** The svg name for a file or folder (its name only, or a path whose last part is the name). */
export function iconName(m: IconMap, path: string, kind: "file" | "folder" | "open", light: boolean): string {
  const name = path.split(/[\\/]/).pop()!.toLowerCase();
  const pick = (key: keyof Part, k: string) => (light ? m.light[key][k] : undefined) ?? m[key][k];
  if (kind !== "file") return pick(kind === "open" ? "open" : "folders", name) ?? (kind === "open" ? m.folderOpen : m.folder);
  const byName = pick("files", name);
  if (byName) return byName;
  const parts = name.split(".");
  for (let i = 1; i < parts.length; i++) {
    const hit = pick("ext", parts.slice(i).join("."));
    if (hit) return hit;
  }
  return m.file;
}

/** The icon table once loaded, while 파일 아이콘 is on; null otherwise (the line icons show). */
function useIconMap(): IconMap | null {
  const on = useSettings((s) => s.fileIcons !== "off");
  const [, bump] = useState(0);
  useEffect(() => {
    if (!on || map) return;
    const f = () => bump((n) => n + 1);
    waiting.add(f);
    void load();
    return () => void waiting.delete(f);
  }, [on]);
  return on ? map : null;
}

const LINE = { file: File, folder: Folder, open: FolderOpen };

/** A file's or folder's icon at `size` (14 in the tree, the changes list and the tabs). */
export function FileIcon({ path, kind = "file", size = 14, className }: { path: string; kind?: "file" | "folder" | "open"; size?: number; className?: string }) {
  const m = useIconMap();
  const light = useSettings((s) => isLightTheme(s.theme));
  if (!m) {
    const I = LINE[kind];
    return <I className={className} data-kind={kind} size={size} />;
  }
  return <img className={className} data-kind={kind} data-material="" src={`/file-icons/${iconName(m, path, kind, light)}.svg`} width={size} height={size} alt="" aria-hidden draggable={false} />;
}
