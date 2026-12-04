import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const nm = (p: string) => fileURLToPath(new URL(`./node_modules/${p}`, import.meta.url));

/** A file-icon pack as src/fileIcons.tsx reads it: names → svg names, and the svgs. */
type Names = Record<string, string>;
type Pack = {
  /** the name → icon table (`map.json`): the plain icons, by extension, file name, folder name and opened folder name,
   * and the light theme's own where the pack has them */
  map: () => object;
  /** every svg's name */
  names: () => string[];
  svg: (name: string) => Buffer | string;
  /** the pack's copyright and permission notice, copied with the icons */
  license: () => Buffer | string;
};

const lower = (t: Names) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k.toLowerCase(), v]));

/** Material Icon Theme (MIT): svgs and `material-icons.json` as the VS Code extension ships them. */
function material(): Pack {
  const pkg = nm("material-icon-theme/");
  return {
    map: () => {
      const m = JSON.parse(readFileSync(`${pkg}dist/material-icons.json`, "utf8"));
      // ids → the svg's own name (they are almost always the same, but the definitions are what count)
      const file = (id: string) => /([^/]+)\.svg$/.exec(m.iconDefinitions[id]?.iconPath ?? "")?.[1];
      const names = (t: Names = {}) => Object.fromEntries(Object.entries(t).flatMap(([k, id]) => (file(id) ? [[k, file(id)!]] : [])));
      const part = (s: any) => ({ ext: names(s.fileExtensions), files: names(s.fileNames), folders: names(s.folderNames), open: names(s.folderNamesExpanded) });
      return { file: file(m.file), folder: file(m.folder), folderOpen: file(m.folderExpanded), ...part(m), light: part(m.light ?? {}) };
    },
    names: () => readdirSync(`${pkg}icons`).filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4)),
    svg: (name) => readFileSync(`${pkg}icons/${name}.svg`),
    license: () => readFileSync(`${pkg}LICENSE`),
  };
}

/** vscode-icons (MIT): the name → icon tables of `vscode-icons-js`, the svgs from the Iconify set of the same icons. */
function vscodeIcons(): Pack {
  const gen = (f: string) => require(`vscode-icons-js/dist/generated/${f}.js`) as Record<string, Names>;
  let set: { icons: Record<string, { body: string; width?: number; height?: number; left?: number; top?: number }>; aliases?: Record<string, { parent: string }>; width?: number; height?: number } | null = null;
  const icons = () => (set ??= JSON.parse(readFileSync(nm("@iconify-json/vscode-icons/icons.json"), "utf8")));
  const svgName = (v: string) => v.replace(/\.svg$/, "");
  const names = (t: Names) => Object.fromEntries(Object.entries(lower(t)).map(([k, v]) => [k, svgName(v)]));
  return {
    map: () => {
      const folders = names(gen("FolderNamesToIcon").FolderNamesToIcon);
      return {
        file: "default_file",
        folder: "default_folder",
        folderOpen: "default_folder_opened",
        // (as `getIconForFile`: a language's icon by extension last, then one extension, then two)
        ext: { ...names(gen("LanguagesToIcon").LanguagesToIcon), ...names(gen("FileExtensions1ToIcon").FileExtensions1ToIcon), ...names(gen("FileExtensions2ToIcon").FileExtensions2ToIcon) },
        files: names(gen("FileNamesToIcon").FileNamesToIcon),
        folders,
        // (as `getIconForOpenFolder`)
        open: Object.fromEntries(Object.entries(folders).map(([k, v]) => [k, `${v}_opened`])),
        light: { ext: {}, files: {}, folders: {}, open: {} },
      };
    },
    // the ones the tables name (Iconify's own names are these with `-` for `_`, `svg` turns them back)
    names() {
      const m = this.map() as { file: string; folder: string; folderOpen: string } & Record<"ext" | "files" | "folders" | "open", Names>;
      return [m.file, m.folder, m.folderOpen, ...(["ext", "files", "folders", "open"] as const).flatMap((k) => Object.values(m[k]))];
    },
    svg: (name) => {
      const s = icons();
      let id = name.replace(/_/g, "-");
      for (let i = 0; i < 4 && !s.icons[id] && s.aliases?.[id]; i++) id = s.aliases[id].parent;
      const ic = s.icons[id];
      if (!ic) throw new Error(`no icon ${name}`);
      const [w, h] = [ic.width ?? s.width ?? 32, ic.height ?? s.height ?? 32];
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ic.left ?? 0} ${ic.top ?? 0} ${w} ${h}">${ic.body}</svg>`;
    },
    license: () =>
      `vscode-icons: MIT License, by Roberto Huertas and contributors (https://github.com/vscode-icons/vscode-icons/blob/master/LICENSE)\n` +
      `The svgs come from the Iconify set @iconify-json/vscode-icons; the name tables from vscode-icons-js:\n\n${readFileSync(nm("vscode-icons-js/LICENSE"), "utf8")}`,
  };
}

/**
 * File-type icons: served at `/file-icons/<pack>/<name>.svg`, with `/file-icons/<pack>/map.json` (src/fileIcons.tsx).
 * Served from node_modules while developing and copied into the build, so the app's code never imports the
 * thousands of files one by one.
 */
function fileIcons(): Plugin {
  const packs: Record<string, Pack> = { material: material(), vscode: vscodeIcons() };
  const maps: Record<string, string> = {};
  const mapOf = (p: string) => (maps[p] ??= JSON.stringify(packs[p].map()));
  return {
    name: "maestro-file-icons",
    configureServer(server) {
      server.middlewares.use("/file-icons/", (req, res, next) => {
        const m = /^\/?([a-z]+)\/([\w.-]+)$/.exec(decodeURIComponent((req.url ?? "").split("?")[0]));
        const pack = m && packs[m[1]];
        if (!m || !pack) return next();
        try {
          if (m[2] === "map.json") {
            res.setHeader("Content-Type", "application/json");
            return res.end(mapOf(m[1]));
          }
          if (!m[2].endsWith(".svg")) return next();
          res.setHeader("Content-Type", "image/svg+xml");
          res.setHeader("Cache-Control", "max-age=86400");
          return res.end(pack.svg(m[2].slice(0, -4)));
        } catch {
          return next();
        }
      });
    },
    generateBundle() {
      for (const [id, pack] of Object.entries(packs)) {
        this.emitFile({ type: "asset", fileName: `file-icons/${id}/map.json`, source: mapOf(id) });
        // MIT: the copyright and permission notice goes with the copied icons
        this.emitFile({ type: "asset", fileName: `file-icons/${id}/LICENSE`, source: pack.license() });
        for (const n of new Set(pack.names())) this.emitFile({ type: "asset", fileName: `file-icons/${id}/${n}.svg`, source: pack.svg(n) });
      }
    },
  };
}

// Tauri expects a fixed dev port
export default defineConfig({
  plugins: [react(), fileIcons()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
