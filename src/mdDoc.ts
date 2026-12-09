// A markdown file in the rich editor (CodeView's 서식, MarkdownEditor.tsx): the editor gets only the body; what it
// writes back is put into the file as the file was (its front matter untouched, its line ends, its last newline).
// docs/features/ui/file-editor.md; tested by scripts/md-doc-check.ts.

const FRONT = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** A file's front matter (`---` … `---` at the very top, line ends kept) and the rest. */
export function splitFront(text: string): { front: string; body: string } {
  const m = FRONT.exec(text);
  return m ? { front: m[0], body: text.slice(m[0].length) } : { front: "", body: text };
}

/** The body the rich editor reads: without the front matter, the blank lines before it, or CR. */
export const richBody = (text: string): string => splitFront(text).body.replace(/\r\n/g, "\n").replace(/^\n+/, "");

/**
 * The file after the rich editor wrote `md` for the body of `was`: `was`'s front matter as it is and the blank lines
 * after it, `md` in `was`'s line ends (CRLF if it had any), ending in a newline only if `was` did.
 */
export function withBody(was: string, md: string): string {
  const { front, body } = splitFront(was);
  const gap = /^(?:\r?\n)*/.exec(body)![0].replace(/\r\n/g, "\n");
  const ends = /\n$/.test(was) || (!body && /\n$/.test(front));
  let out = gap + md.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (ends && out) out += "\n";
  if (was.includes("\r\n")) out = out.replace(/\n/g, "\r\n");
  return front + out;
}
