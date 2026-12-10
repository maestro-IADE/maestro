import { useEffect, useRef, type ReactNode } from "react";
import { keys } from "./shortcuts";
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, rootCtx } from "@milkdown/kit/core";
import {
  commonmark,
  createCodeBlockCommand,
  insertHrCommand,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleBlockquoteCommand,
  toggleBulletListCommand,
  toggleOrderedListCommand,
  toggleStrongCommand,
  wrapInHeadingCommand,
} from "@milkdown/kit/preset/commonmark";
import { gfm, toggleStrikethroughCommand, toggleTaskListCommand } from "@milkdown/kit/preset/gfm";
import { history } from "@milkdown/kit/plugin/history";
import { listener, listenerCtx } from "@milkdown/kit/plugin/listener";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { callCommand } from "@milkdown/kit/utils";
import { Milkdown, MilkdownProvider, useEditor, useInstance } from "@milkdown/react";
import { Bold, Code, Heading1, Heading2, Heading3, Italic, ListBullet, ListChecks, ListOrdered, Minus, SquareCode, Strikethrough, TextQuote } from "./icons";

/**
 * A markdown editor that shows the formatting as it is written (Milkdown: ProseMirror read and written through
 * remark, so what comes out is plain GitHub markdown), with a toolbar over it. `value` is read once, when it opens;
 * `onChange` gets the markdown after every change. `disabled`: dimmed and fixed; `readOnly`: readable and fixed (a
 * shared file before the user said yes). 새 이슈's body (NewIssue.tsx), CodeView's 서식; docs/features/ui/tasks-board.md.
 */
type Props = { value: string; onChange: (md: string) => void; placeholder?: string; disabled?: boolean; readOnly?: boolean; label?: string };

export function MarkdownEditor(props: Props) {
  return (
    <MilkdownProvider>
      <Inner {...props} />
    </MilkdownProvider>
  );
}

type Cmd = ReturnType<typeof callCommand>;

function Inner({ value, onChange, placeholder, disabled, readOnly, label }: Props) {
  const changed = useRef(onChange);
  changed.current = onChange;
  const locked = useRef(!!disabled);
  locked.current = !!disabled || !!readOnly;
  useEditor(
    (root) =>
      Editor.make()
        .config((ctx) => {
          ctx.set(rootCtx, root);
          ctx.set(defaultValueCtx, value);
          ctx.update(editorViewOptionsCtx, (o) => ({ ...o, editable: () => !locked.current, attributes: { "aria-label": label ?? "", role: "textbox", "aria-multiline": "true" } }));
          ctx.get(listenerCtx).markdownUpdated((_, md) => changed.current(md));
        })
        .use(commonmark)
        .use(gfm)
        .use(history)
        .use(listener)
        .use(clipboard),
    [],
  );
  const [loading, get] = useInstance();
  // fixed or free again: the view asks `editable` only on an update, so it gets one
  useEffect(() => {
    if (!loading) get().action((ctx) => ctx.get(editorViewCtx).setProps({}));
  }, [disabled, readOnly, loading]);
  // a command from the toolbar, then the writing goes on where it was
  const run = (cmd: Cmd) => {
    if (!loading && !locked.current) get().action(cmd);
  };
  // the toolbar keeps the selection: a press doesn't take the focus from the text
  const keep = (e: React.MouseEvent) => e.preventDefault();
  const tool = (title: string, icon: ReactNode, cmd: Cmd) => (
    <button type="button" className="icon" title={title} aria-label={title} disabled={disabled} onMouseDown={keep} onClick={() => run(cmd)}>
      {icon}
    </button>
  );
  return (
    <div className="md-editor" data-disabled={disabled || undefined} style={placeholder ? ({ "--md-placeholder": JSON.stringify(placeholder) } as React.CSSProperties) : undefined}>
      <div className="md-editor-bar" role="toolbar" aria-label="서식">
        {tool("제목 1", <Heading1 />, callCommand(wrapInHeadingCommand.key, 1))}
        {tool("제목 2", <Heading2 />, callCommand(wrapInHeadingCommand.key, 2))}
        {tool("제목 3", <Heading3 />, callCommand(wrapInHeadingCommand.key, 3))}
        <span className="md-editor-sep" />
        {tool(keys("굵게 (Ctrl+B)"), <Bold />, callCommand(toggleStrongCommand.key))}
        {tool(keys("기울임 (Ctrl+I)"), <Italic />, callCommand(toggleEmphasisCommand.key))}
        {tool("취소선", <Strikethrough />, callCommand(toggleStrikethroughCommand.key))}
        {tool("코드", <Code />, callCommand(toggleInlineCodeCommand.key))}
        <span className="md-editor-sep" />
        {tool("목록", <ListBullet />, callCommand(toggleBulletListCommand.key))}
        {tool("번호 목록", <ListOrdered />, callCommand(toggleOrderedListCommand.key))}
        {tool("체크리스트", <ListChecks />, callCommand(toggleTaskListCommand.key))}
        <span className="md-editor-sep" />
        {tool("인용", <TextQuote />, callCommand(toggleBlockquoteCommand.key))}
        {tool("코드 블록", <SquareCode />, callCommand(createCodeBlockCommand.key))}
        {tool("구분선", <Minus />, callCommand(insertHrCommand.key))}
      </div>
      <div className="md md-editor-text">
        <Milkdown />
      </div>
    </div>
  );
}
