// `@이름` in the chat box (src/nodes/mention.ts): which worker a message names, what goes to it, and when the `@` menu
// shows. Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { mentionChoices, mentionOf } from "../src/nodes/mention.ts";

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

console.log("mention-check ok");
