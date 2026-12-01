// 채팅 입력창 기억 (src/nodes/composerHistory.ts): which prompts ↑ goes back through, the steps of ↑/↓, and when the
// arrows go through the history rather than move the caret. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { atEdge, promptHistory, recall } from "../src/nodes/composerHistory.ts";
import type { ChatItem } from "../src/chatFold.ts";

const user = (text: string, via: "prompt" | "command" | "shell" = "prompt") => ({ kind: "user", key: text, turnId: null, id: text, via, text, files: [] }) as ChatItem;
const said = (text: string) => ({ kind: "text", key: `t${text}`, turnId: null, id: text, text }) as ChatItem;

// the chat's prompts and commands in order, no shell lines, no blank ones, no repeats in a row
deepStrictEqual(promptHistory([user("a"), said("ok"), user("/clear", "command"), user("ls", "shell"), user("b"), user("b"), user(" ")]), ["a", "/clear", "b"]);
// sent here and not in the chat yet (queued, or the chat not loaded) comes after
deepStrictEqual(promptHistory([user("a")], ["a", "c"]), ["a", "c"]);
deepStrictEqual(promptHistory([], ["x"]), ["x"]);

// ↑ from the draft goes to the newest, then older, and stops at the oldest; ↓ comes back and past the newest is the draft
const h = ["a", "b", "c"];
equal(recall(h, null, -1), 2);
equal(recall(h, 2, -1), 1);
equal(recall(h, 0, -1), 0);
equal(recall(h, 1, 1), 2);
equal(recall(h, 2, 1), null);
equal(recall(h, null, 1), null);
equal(recall([], null, -1), null);

// the arrows go through the history only from the first (↑) or last (↓) line, with nothing selected
equal(atEdge("hello", 3, 3, -1), true);
equal(atEdge("one\ntwo", 5, 5, -1), false);
equal(atEdge("one\ntwo", 2, 2, 1), false);
equal(atEdge("one\ntwo", 5, 5, 1), true);
equal(atEdge("hello", 0, 5, -1), false);
console.log("composer-history-check ok");
