// CodeView's 서식 (the rich markdown editor): the front matter stays as it was, and so do the line ends.
import { equal } from "node:assert/strict";
import { richBody, splitFront, withBody } from "../src/mdDoc.ts";

const doc = "---\ntitle: 작업\nfiles: [a]\n---\n\n# 요약\n\n본문\n";
equal(splitFront(doc).front, "---\ntitle: 작업\nfiles: [a]\n---\n");
equal(richBody(doc), "# 요약\n\n본문\n", "the editor sees the body only");
equal(withBody(doc, "# 요약\n\n고친 본문\n"), "---\ntitle: 작업\nfiles: [a]\n---\n\n# 요약\n\n고친 본문\n", "front matter and the blank line after it kept");
equal(withBody(doc, "# 요약\n\n본문\n\n\n"), doc, "trailing blank lines the editor adds: one newline, as the file had");

// CRLF files stay CRLF; a file without a last newline gets none
const crlf = doc.replace(/\n/g, "\r\n");
equal(richBody(crlf), "# 요약\n\n본문\n");
equal(withBody(crlf, "# 요약\n\n본문\n"), crlf);
equal(withBody("a", "b\n"), "b");

// no front matter: the whole text is the body; a rule further down is not front matter
equal(splitFront("# t\n\n---\nx\n---\n").front, "");
equal(withBody("# t\n", "# u\n"), "# u\n");
// only front matter
equal(withBody("---\na: 1\n---\n", "새 글"), "---\na: 1\n---\n새 글\n");

console.log("md-doc-check: ok");
