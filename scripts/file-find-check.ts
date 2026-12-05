// The file tree's order and toggles, and 파일 찾기's matching (src/fileFindModel.ts). Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { arrange, extOf, hitPreview, matchPath, rankPaths, type DirItem } from "../src/fileFindModel.ts";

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
// words split by spaces: each on its own, any order, all needed
const tokens = rankPaths(["lib/store.js", "src/stage.tsx", "src/store.ts"], "ts store", 10).map((m) => m.path);
equal(tokens[0], "src/store.ts", "both words together first");
ok(!tokens.includes("src/stage.tsx"), "one word missing: no match");
deepStrictEqual(matchPath("store ts", "src/store.ts")!.hits, [4, 5, 6, 7, 8, 10, 11], "both words' letters, once each, in order");
equal(matchPath("store zz", "src/store.ts"), null);

// hitPreview: a short lead stays whole; a long one keeps its last words after …, not starting mid-word
deepStrictEqual(hitPreview("const hello = 1;", 6, 11), { before: "const ", match: "hello", after: " = 1;" });
const long = "if (someCondition && anotherThing) return target;";
const at = long.indexOf("target");
const p = hitPreview(long, at, at + 6);
equal(p.match, "target");
equal(p.before, "…return ", "the last whole words before it");
equal(p.after, ";");
const kor = "가나다라마바사아자차카타파하 한글검색어 찾기 그리고 찾은것";
const ka = [...kor].lastIndexOf("찾");
// the last 12 chars start inside 한글검색어, so the cut moves to the next word
equal(hitPreview(kor, ka, ka + 3).before, "…찾기 그리고 ", "Hangul counts as word letters");

// nothing typed: the list as it is
deepStrictEqual(rankPaths(files, " ", 2).map((m) => m.path), ["src/App.tsx", "src/apps/index.ts"]);

console.log("file-find-check: ok");
