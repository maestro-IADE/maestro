// The file tree's order and toggles, and 파일 찾기's matching (src/fileFindModel.ts). Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { arrange, extOf, matchPath, rankPaths, type DirItem } from "../src/fileFindModel.ts";

const it = (name: string, isDir = false, mtime = 0, ignored = false): DirItem => ({ name, isDir, ignored, mtime });
const names = (xs: DirItem[]) => xs.map((x) => x.name);
const folder = [it("b.ts", false, 3), it("src", true, 1), it("file10.md", false, 5), it(".env", false, 9), it("A.json", false, 2), it("file2.md", false, 4), it("node_modules", true, 8, true), it("Docs", true, 7)];

// extOf: the last part after a dot, a leading dot is a name
equal(extOf("app.test.ts"), "ts");
equal(extOf(".gitignore"), "");
equal(extOf("Makefile"), "");

// name: folders first, case ignored, numbers by value
deepStrictEqual(names(arrange(folder, "name", true, true)), ["Docs", "node_modules", "src", ".env", "A.json", "b.ts", "file2.md", "file10.md"]);
// mixed: folders among the files
deepStrictEqual(names(arrange(folder, "mixed", true, true)), [".env", "A.json", "b.ts", "Docs", "file2.md", "file10.md", "node_modules", "src"]);
// type: files by extension (none first), then name
deepStrictEqual(names(arrange(folder, "type", true, true)), ["Docs", "node_modules", "src", ".env", "A.json", "file2.md", "file10.md", "b.ts"]);
// modified: the newest first, folders still on top
deepStrictEqual(names(arrange(folder, "modified", true, true)), ["node_modules", "Docs", "src", ".env", "file10.md", "file2.md", "b.ts", "A.json"]);
// the toggles: dotfiles, and what git ignores
deepStrictEqual(names(arrange(folder, "name", false, true)), ["Docs", "node_modules", "src", "A.json", "b.ts", "file2.md", "file10.md"]);
deepStrictEqual(names(arrange(folder, "name", true, false)), ["Docs", "src", ".env", "A.json", "b.ts", "file2.md", "file10.md"]);

// matchPath: in the name beats in the path beats spread out; nothing when a letter is missing
const files = ["src/App.tsx", "src/apps/index.ts", "docs/app-notes.md", "src/nodes/AgentNode.tsx", "scripts/a-p-p.ts", "README.md"];
const order = (q: string) => rankPaths(files, q, 10).map((m) => m.path);
deepStrictEqual(order("app").slice(0, 2), ["src/App.tsx", "docs/app-notes.md"], "the name starts with it");
ok(order("app").indexOf("src/apps/index.ts") < order("app").indexOf("scripts/a-p-p.ts"), "together in the path before spread out");
equal(matchPath("xyz", "src/App.tsx"), null);
deepStrictEqual(matchPath("app", "src/App.tsx")!.hits, [4, 5, 6], "the matched letters, for bold");
equal(order("agnode")[0], "src/nodes/AgentNode.tsx", "spread-out letters match, best where they start words in the name");
equal(order("agent node")[0], "src/nodes/AgentNode.tsx", "spaces are ignored");
// nothing typed: the list as it is
deepStrictEqual(rankPaths(files, " ", 2).map((m) => m.path), ["src/App.tsx", "src/apps/index.ts"]);

console.log("file-find-check: ok");
