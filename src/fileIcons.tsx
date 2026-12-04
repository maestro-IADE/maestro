// File-type icons as VS Code's icon themes pick them: a file by its whole name, then by its extensions (longest first:
// `d.ts` before `ts`), a folder by its name, else the plain file or folder icon. Two packs, Material Icon Theme and
// vscode-icons (both MIT); each also "with plain folders" (the folder names' icons left out). The svgs and the name →
// icon tables come from `/file-icons/<pack>/` (vite.config.ts serves and copies them). Off in 설정 → 편집기 → 파일 아이콘,
// or until the table has loaded, the tree's own line icons show. Docs: docs/features/editor/file-explorer.md "파일 아이콘".
import { useEffect, useState } from "react";
import { File, Folder, FolderOpen } from "./icons";
import { isLightTheme, useSettings } from "./settings";

/** 설정 → 편집기 → 파일 아이콘: the choices, in the dropdown's order */
export const FILE_ICON_THEMES = [
  ["material", "Material"],
  ["material-plain", "Material · 기본 폴더"],
  ["vscode", "VSCode Icons"],
  ["vscode-plain", "VSCode Icons · 기본 폴더"],
  ["off", "끔"],
] as const;
export type FileIconTheme = (typeof FILE_ICON_THEMES)[number][0];

type Names = Record<string, string>;
type Part = { ext: Names; files: Names; folders: Names; open: Names };
export type IconMap = Part & { file: string; folder: string; folderOpen: string; light: Part };

const packOf = (t: FileIconTheme) => (t.startsWith("vscode") ? "vscode" : "material");

const maps: Record<string, IconMap | null> = {};
const loading: Record<string, Promise<void>> = {};
const waiting = new Set<() => void>();
const load = (pack: string) =>
  (loading[pack] ??= fetch(`/file-icons/${pack}/map.json`)
    .then((r) => (r.ok ? (r.json() as Promise<IconMap>) : null))
    .then((m) => {
      maps[pack] = m;
      for (const f of waiting) f();
    })
    .catch(() => {}));

/** The svg name for a file or folder (its name only, or a path whose last part is the name). `plain`: folders get the
 * plain folder icon. */
export function iconName(m: IconMap, path: string, kind: "file" | "folder" | "open", light: boolean, plain = false): string {
  const name = path.split(/[\\/]/).pop()!.toLowerCase();
  const pick = (key: keyof Part, k: string) => (light ? m.light[key][k] : undefined) ?? m[key][k];
  if (kind !== "file") return (plain ? undefined : pick(kind === "open" ? "open" : "folders", name)) ?? (kind === "open" ? m.folderOpen : m.folder);
  const byName = pick("files", name);
  if (byName) return byName;
  const parts = name.split(".");
  for (let i = 1; i < parts.length; i++) {
    const hit = pick("ext", parts.slice(i).join("."));
    if (hit) return hit;
  }
  return m.file;
}

/** The chosen theme with its table once loaded; null while off or loading (the line icons show). */
function useIconMap(): { theme: FileIconTheme; pack: string; map: IconMap } | null {
  const theme = useSettings((s) => s.fileIcons ?? "material");
  const pack = packOf(theme);
  const [, bump] = useState(0);
  useEffect(() => {
    if (theme === "off" || maps[pack]) return;
    const f = () => bump((n) => n + 1);
    waiting.add(f);
    void load(pack);
    return () => void waiting.delete(f);
  }, [theme]);
  const map = theme === "off" ? null : maps[pack];
  return map ? { theme, pack, map } : null;
}

const LINE = { file: File, folder: Folder, open: FolderOpen };

/** A file's or folder's icon at `size` (14 in the tree, the changes list, the tabs, 파일 찾기 and 검색). */
export function FileIcon({ path, kind = "file", size = 14, className }: { path: string; kind?: "file" | "folder" | "open"; size?: number; className?: string }) {
  const got = useIconMap();
  const light = useSettings((s) => isLightTheme(s.theme));
  if (!got) {
    const I = LINE[kind];
    return <I className={className} data-kind={kind} size={size} />;
  }
  const name = iconName(got.map, path, kind, light, got.theme.endsWith("-plain"));
  return <img className={className} data-kind={kind} data-material="" src={`/file-icons/${got.pack}/${name}.svg`} width={size} height={size} alt="" aria-hidden draggable={false} />;
}
