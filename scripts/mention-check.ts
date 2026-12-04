// `@이름` in the chat box (src/nodes/mention.ts): who `@` can name (the agent's workers, then the other agents of its
// worktree), which of them a message names, what goes to it, and when the `@` menu shows. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { mentionChoices, mentionOf, mentionTargets } from "../src/nodes/mention.ts";
import { enterCompletes, isMention, rowLabel, rowsOf } from "../src/slashCommands.ts";

const ws = [
  { name: "리뷰", path: "C:/p|리뷰" },
  { name: "api fix", path: "C:/p/wt/api" },
  { name: "api", path: "C:/p/wt/api2" },
];

// the named worker and the rest; a name with a space is matched whole, the longest first; any case
deepStrictEqual(mentionOf("@리뷰 이거 봐 줘", ws), { to: ws[0], text: "이거 봐 줘" });
deepStrictEqual(mentionOf("@api fix 테스트 돌려", ws), { to: ws[1], text: "테스트 돌려" });
deepStrictEqual(mentionOf("@API 상태?", ws), { to: ws[2], text: "상태?" });
deepStrictEqual(mentionOf("@리뷰\n여러 줄", ws), { to: ws[0], text: "여러 줄" });
deepStrictEqual(mentionOf("@리뷰", ws), { to: ws[0], text: "" });
// not a worker, glued to the name, or not at the start: an ordinary message
equal(mentionOf("@리뷰어 봐", ws), null);
equal(mentionOf("@없는이 봐", ws), null);
equal(mentionOf("리뷰에게 @리뷰 봐", ws), null);
equal(mentionOf("@리뷰 봐", []), null);

// the menu: `@` alone lists everyone, a start narrows it, a whole name and then text closes it
deepStrictEqual(mentionChoices("@", ws), ws);
deepStrictEqual(mentionChoices("@ap", ws), [ws[1], ws[2]]);
deepStrictEqual(mentionChoices("@api", ws), [ws[1], ws[2]]);
equal(mentionChoices("@api fix 돌려", ws), null);
equal(mentionChoices("@리뷰 ", ws), null);
equal(mentionChoices("@zz", ws), null);
equal(mentionChoices("hi", ws), null);
equal(mentionChoices("@", []), null);

// who `@` can name: the workers first, then the other agents of the worktree
const mates = [
  { name: "Codex", path: "C:/p/wt|Codex" },
  { name: "API", path: "C:/p/wt|API" }, // a worker is called "api" already: the worker wins, whatever the case
  { name: "wt", path: "C:/p/wt" },
  { name: "codex", path: "C:/p/wt|codex-2" }, // and of two agents beside it with one name, the first
];
const targets = mentionTargets(ws, mates);
deepStrictEqual(targets, [...ws, mates[0], mates[2]]);
deepStrictEqual(mentionTargets([], mates), [mates[0], mates[1], mates[2]]);
// the one a name doesn't reach is not among them (its chip offers no `@name`: WorkerStrip.tsx), the worker of that name is
equal(targets.some((t) => t.path === mates[1].path), false);
equal(targets.some((t) => t.path === ws[2].path), true);
// no agent beside it: the workers as they were (and nobody at all: nobody)
deepStrictEqual(mentionTargets(ws, []), ws);
deepStrictEqual(mentionTargets([], []), []);
// a message names an agent of the worktree as it names a worker; the shared name still reaches the worker
deepStrictEqual(mentionOf("@Codex 봐", targets), { to: mates[0], text: "봐" });
deepStrictEqual(mentionOf("@codex 봐", targets), { to: mates[0], text: "봐" });
deepStrictEqual(mentionOf("@wt 커밋 전에 알려 줘", targets), { to: mates[2], text: "커밋 전에 알려 줘" });
deepStrictEqual(mentionOf("@API 상태?", targets), { to: ws[2], text: "상태?" });
// the menu lists both groups, the workers first, and narrows over both
deepStrictEqual(mentionChoices("@", targets), [...ws, mates[0], mates[2]]);
deepStrictEqual(mentionChoices("@c", targets), [mates[0]]);
equal(mentionChoices("@Codex 봐", targets), null);

// the menu's rows are told apart by `kind`, never by the word on their right: a command only the runtime reports
// carries the source "에이전트" (commands.rs `with_runtime`), the word an agent of the worktree is listed under too
const runtime = rowsOf("command", [{ name: "review", description: "From MCP", source: "에이전트" }])[0];
const mate = { name: "review", description: "", source: "에이전트", kind: "mate" as const };
const worker = { name: "리뷰", description: "", source: "에이전트", kind: "worker" as const };
equal(isMention(runtime), false);
equal(rowLabel(runtime), "/review");
// (typed in full, Enter sends the command; until then it completes it)
equal(enterCompletes(runtime, "/review"), false);
equal(enterCompletes(runtime, "/rev"), true);
equal(isMention(mate), true);
equal(rowLabel(mate), "@review");
equal(enterCompletes(mate, "@review"), true);
equal(rowLabel(worker), "@리뷰");
equal(enterCompletes(worker, "@"), true);
// a model is its bare name and always goes on Enter; a runbook is named like a command
const model = rowsOf("model", [{ name: "opus", description: "", source: "모델" }])[0];
equal(rowLabel(model), "opus");
equal(enterCompletes(model, "/model opus"), true);
const book = rowsOf("book", [{ name: "배포", description: "", source: "런북" }])[0];
equal(rowLabel(book), "/배포");
equal(isMention(book), false);
// (and a command that happens to be called like the other labels is still a command)
for (const source of ["에이전트", "모델", "런북"]) equal(rowLabel(rowsOf("command", [{ name: "x", description: "", source }])[0]), "/x");

console.log("mention-check ok");
