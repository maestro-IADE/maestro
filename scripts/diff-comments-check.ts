// Line comments on a diff (src/diffComments.ts). Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { agentKey, clearComments, commentMessage, putComment, setComment, useDiffComments } from "../src/diffComments.ts";

// one per line; a second replaces it; empty removes it; file then line order
let list = putComment([], { rel: "src/b.ts", line: 9, quote: "  b()  ", text: " 이름 바꾸기 " });
list = putComment(list, { rel: "src/a.ts", line: 30, quote: "x", text: "여기" });
list = putComment(list, { rel: "src/a.ts", line: 3, quote: "y", text: "저기" });
deepStrictEqual(list.map((c) => `${c.rel}:${c.line}`), ["src/a.ts:3", "src/a.ts:30", "src/b.ts:9"]);
equal(list[2].text, "이름 바꾸기");
equal(list[2].quote, "b()");
list = putComment(list, { rel: "src/a.ts", line: 3, quote: "y", text: "다시" });
equal(list.length, 3);
equal(list[0].text, "다시");
list = putComment(list, { rel: "src/a.ts", line: 30, quote: "x", text: "   " });
deepStrictEqual(list.map((c) => c.line), [3, 9]);

// the message: numbered, place, the quoted line, the text (each of its lines indented)
const msg = commentMessage([...list, { rel: "c.md", line: 1, quote: "", text: "첫 줄\n둘째 줄" }]);
ok(msg.startsWith("바뀐 코드에 남긴 리뷰 코멘트 3개예요"));
ok(msg.includes("1. src/a.ts:3\n   > y\n   다시"));
ok(msg.includes("3. c.md:1\n   첫 줄\n   둘째 줄"), "no quote line when the line was empty");

// kept per agent, whatever the spelling of its folder
setComment("C:\\work\\wt-1\\", { rel: "a.ts", line: 1, quote: "", text: "x" });
setComment("c:/work/wt-1", { rel: "a.ts", line: 2, quote: "", text: "y" });
equal(useDiffComments.getState().byAgent[agentKey("C:/Work/WT-1")].length, 2);
clearComments("C:/work/wt-1");
equal(useDiffComments.getState().byAgent[agentKey("C:/work/wt-1")], undefined);

console.log("diff-comments-check: ok");
