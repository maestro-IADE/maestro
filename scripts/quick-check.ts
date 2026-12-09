// 빠른 이동's pure parts (src/quickModel.ts): match tiers, scores, ranking, the highlighted row. Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { foldRows, matchTier, moveHot, normQuery, pushRecent, quickScore, quickSections, rankQuick, rotateTab, type QuickItem } from "../src/quickModel.ts";

const item = (id: string, label: string, keywords: string[] = [], kind: QuickItem["kind"] = "agent"): QuickItem => ({ id, kind, label, keywords });
const ids = (list: QuickItem[]) => list.map((x) => x.id);

// a: normalizing
equal(normQuery("  Api   Test "), "api test");
equal(normQuery("\t"), "");

// b: how a term sits in a text
equal(matchTier("설정", "설정"), 4, "the whole text");
equal(matchTier("설정 화면", "설정"), 3, "its start");
equal(matchTier("에이전트 설정", "설정"), 2, "a word's start");
equal(matchTier("agent-3", "3"), 2, "after a dash");
equal(matchTier("feat/login", "login"), 2, "after a slash");
equal(matchTier("환경설정", "설정"), 1, "inside a word");
equal(matchTier("abcab", "ab"), 3);
equal(matchTier("xab ab", "ab"), 2, "a later word start beats an earlier inside match");
equal(matchTier("api", "x"), 0);
equal(matchTier("api", ""), 0);

// c: ranking: start > word start > inside, the whole label first
{
  const items = [item("in", "환경설정"), item("word", "에이전트 설정"), item("start", "설정 화면"), item("none", "로그인"), item("exact", "설정", [], "action")];
  deepStrictEqual(ids(rankQuick(items, "설정")), ["exact", "start", "word", "in"]);
  deepStrictEqual(ids(rankQuick(items, "  설정 ")), ["exact", "start", "word", "in"], "spaces around don't count");
}

// d: case doesn't matter
deepStrictEqual(ids(rankQuick([item("a", "API 테스트"), item("b", "rapid")], "api")), ["a", "b"]);

// e: a keyword match comes after every label match, and only matches when nothing in the label does
{
  const items = [item("branch", "로그인 화면", ["maestro", "main"]), item("label", "domain fix")];
  deepStrictEqual(ids(rankQuick(items, "main")), ["label", "branch"]);
  ok(quickScore(items[0], "main") > 0 && quickScore(items[0], "main") < quickScore(items[1], "main"));
}

// f: several words: each one somewhere (label or keyword), in any order
{
  const items = [item("a", "로그인 화면 고치기", ["maestro", "agent-3"]), item("b", "로그인 api", ["other"]), item("c", "실험", ["maestro"])];
  deepStrictEqual(ids(rankQuick(items, "maestro 로그인")), ["a"]);
  deepStrictEqual(ids(rankQuick(items, "고치기 로그인")), ["a"], "words in any order");
  deepStrictEqual(ids(rankQuick(items, "화면 고")), ["a"], "the whole query in the label");
  ok(quickScore(items[0], "화면 고") > quickScore(items[0], "고치기 로그인"), "the whole query beats its words apart");
  deepStrictEqual(ids(rankQuick(items, "로그인 없음")), [], "a word found nowhere: no match");
}

// g: ties keep the given order; an empty query keeps every item; the limit
{
  const items = [item("p1", "maestro", [], "project"), item("a1", "maestro", [], "agent"), item("x", "기타", [], "action")];
  deepStrictEqual(ids(rankQuick(items, "maestro")), ["p1", "a1"], "equal scores: as given");
  deepStrictEqual(ids(rankQuick(items, "")), ["p1", "a1", "x"]);
  deepStrictEqual(ids(rankQuick(items, " ")), ["p1", "a1", "x"]);
  deepStrictEqual(ids(rankQuick(items, "", 2)), ["p1", "a1"]);
  deepStrictEqual(ids(rankQuick(items, "maestro", 1)), ["p1"]);
  ok(rankQuick(items, "") !== items, "a copy, not the list itself");
}

// h: the highlighted row goes round
equal(moveHot(0, 3, 1), 1);
equal(moveHot(2, 3, 1), 0, "past the last: the first");
equal(moveHot(0, 3, -1), 2, "before the first: the last");
equal(moveHot(-1, 3, 1), 0, "none yet, down: the first");
equal(moveHot(-1, 3, -1), 2, "none yet, up: the last");
equal(moveHot(5, 3, 1), 0, "out of range after the list shrank");
equal(moveHot(0, 0, 1), -1, "nothing to highlight");

// h: tabs and sections (Ctrl+K's 전체 / 에이전트 / 동작)
equal(rotateTab("all", 1), "agents");
equal(rotateTab("actions", 1), "files");
equal(rotateTab("files", 1), "all", "past the last tab: the first");
equal(rotateTab("all", -1), "files", "before the first: the last");
const pool: QuickItem[] = [
  item("agent:a", "api"), item("agent:b", "billing"), item("agent:c", "chat"), item("agent:d", "docs"),
  item("project:m", "maestro", [], "project"),
  item("settings", "설정", ["settings"], "action"), item("files", "파일 열기", [], "action"),
];
const secs = (q: string, tab: Parameters<typeof quickSections>[2], recent: string[] = []) => quickSections(pool, q, tab, recent).map((s) => [s.id, s.rows.map((r) => r.item.id)]);
deepStrictEqual(secs("", "all", ["agent:d", "agent:a", "agent:b", "agent:c"]), [["recent", ["agent:d", "agent:a", "agent:b"]], ["action", ["settings", "files"]]], "전체, nothing typed: three recent agents, then the actions");
deepStrictEqual(secs("", "all", ["agent:gone", "project:m"]), [["action", ["settings", "files"]]], "gone or non-agent recents drop; an empty section is left out");
deepStrictEqual(secs("", "agents"), [["project", ["agent:a", "agent:b", "agent:c", "agent:d", "project:m"]]], "에이전트: rows with no folder stand on their own");
deepStrictEqual(secs("", "actions"), [["action", ["settings", "files"]]]);
deepStrictEqual(secs("설정", "all"), [["action", ["settings"]]], "typed: only kinds with a match");
deepStrictEqual(secs("ma", "all").map((s) => s[0]), ["project"], "maestro matches; nothing else holds ma");
deepStrictEqual(secs("a", "all").map((s) => s[0]), ["agent", "project"], "the kind with the best match first (api starts with a; maestro has it inside)");
deepStrictEqual(secs("설정", "agents"), [], "a tab searches only its own kinds");
deepStrictEqual(secs("", "files"), [], "파일 has no item sections");
deepStrictEqual(pushRecent(["a", "b", "c"], "b"), ["b", "a", "c"], "a revisit moves to the front");
deepStrictEqual(pushRecent(["a", "b"], "c", 2), ["c", "a"], "kept short");

// i: folders (nothing typed)
const tree: QuickItem[] = [
  { id: "agent:a", kind: "agent", label: "api", parent: "project:m" },
  { id: "agent:b", kind: "agent", label: "billing", parent: "project:m" },
  { id: "agent:x", kind: "agent", label: "xeno", parent: "project:gone" },
  { id: "project:m", kind: "project", label: "maestro" },
  { id: "project:e", kind: "project", label: "empty" },
  { id: "fold:new", kind: "action", label: "새 에이전트", folderOnly: true },
  { id: "new:m", kind: "action", label: "새 에이전트 · maestro", parent: "fold:new" },
  { id: "fold:lead", kind: "action", label: "프로젝트 폴더 에이전트 만들기", folderOnly: true },
  { id: "lead:m", kind: "action", label: "프로젝트 폴더 에이전트 만들기 · maestro", parent: "fold:lead" },
  { id: "lead:e", kind: "action", label: "프로젝트 폴더 에이전트 만들기 · empty", parent: "fold:lead" },
  { id: "fold:none", kind: "action", label: "빈 폴더", folderOnly: true },
];
const shape = (rows: ReturnType<typeof foldRows<QuickItem>>) => rows.map((r) => `${"  ".repeat(r.depth)}${r.item.id}${r.open === undefined ? "" : r.open ? " v" : " >"}`);
deepStrictEqual(shape(foldRows(tree, new Set())), ["agent:x", "project:m >", "project:e", "new:m", "fold:lead >"], "closed: folders only; a folder-only folder of one gives way to its row; no-row folders and lost parents stand alone");
deepStrictEqual(shape(foldRows(tree, new Set(["project:m", "fold:lead"]))), ["agent:x", "project:m v", "  agent:a", "  agent:b", "project:e", "new:m", "fold:lead v", "  lead:m", "  lead:e"], "open: the rows right under their folder");
deepStrictEqual(quickSections(tree, "", "agents", [], Infinity, new Set(["project:m"])).map((s) => [s.id, s.rows.length]), [["project", 5]], "에이전트: the projects as folders");
deepStrictEqual(quickSections(tree, "maestro", "actions").map((s) => s.rows.map((r) => r.item.id)), [["new:m", "lead:m"]], "typed: no folders, folder-only rows left out, rows in folders found flat");

console.log("ok quick");
