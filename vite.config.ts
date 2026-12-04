import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * File-type icons (Material Icon Theme, MIT): served at `/file-icons/<name>.svg`, with `/file-icons/map.json`, the
 * theme's name → icon table cut to what the file tree uses (src/fileIcons.tsx). Served from node_modules while
 * developing and copied into the build, so the app's code never imports the 1,200+ files one by one.
 */
function fileIcons(): Plugin {
  const pkg = fileURLToPath(new URL("./node_modules/material-icon-theme/", import.meta.url));
  const svg = (name: string) => readFileSync(`${pkg}icons/${name}.svg`);
  const map = () => {
    const m = JSON.parse(readFileSync(`${pkg}dist/material-icons.json`, "utf8"));
    // ids → the svg's own name (they are almost always the same, but the definitions are what count)
    const file = (id: string) => /([^/]+)\.svg$/.exec(m.iconDefinitions[id]?.iconPath ?? "")?.[1];
    const names = (t: Record<string, string> = {}) => Object.fromEntries(Object.entries(t).flatMap(([k, id]) => (file(id) ? [[k, file(id)]] : [])));
    const part = (s: any) => ({ ext: names(s.fileExtensions), files: names(s.fileNames), folders: names(s.folderNames), open: names(s.folderNamesExpanded) });
    return JSON.stringify({ file: file(m.file), folder: file(m.folder), folderOpen: file(m.folderExpanded), ...part(m), light: part(m.light ?? {}) });
  };
  return {
    name: "maestro-file-icons",
    configureServer(server) {
      server.middlewares.use("/file-icons/", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0].replace(/^\//, ""));
        try {
          if (name === "map.json") {
            res.setHeader("Content-Type", "application/json");
            return res.end(map());
          }
          const m = /^([\w.-]+)\.svg$/.exec(name);
          if (!m) return next();
          res.setHeader("Content-Type", "image/svg+xml");
          res.setHeader("Cache-Control", "max-age=86400");
          return res.end(svg(m[1]));
        } catch {
          return next();
        }
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "file-icons/map.json", source: map() });
      // MIT: its copyright and permission notice goes with the copied icons
      this.emitFile({ type: "asset", fileName: "file-icons/LICENSE", source: readFileSync(`${pkg}LICENSE`) });
      for (const f of readdirSync(`${pkg}icons`)) if (f.endsWith(".svg")) this.emitFile({ type: "asset", fileName: `file-icons/${f}`, source: svg(f.slice(0, -4)) });
    },
  };
}

// Tauri expects a fixed dev port
export default defineConfig({
  plugins: [react(), fileIcons()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
