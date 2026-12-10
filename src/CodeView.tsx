import { useEffect, useRef, useState } from "react";
import { keys } from "./shortcuts";
import { DiffEditor, Editor } from "@monaco-editor/react";
import { addWrapToggle, languageOf, monaco, useEditorOptions } from "./monaco";
import { ipc } from "./ipc";
import { isLightTheme, useSettings } from "./settings";
import { fileKey, samePath, useStore } from "./store";
import { SendComments, useDiffCommenting } from "./DiffCommenting";
import { commentAgent } from "./worktreeModel";
import { MarkdownEditor } from "./MarkdownEditor";
import { RichText } from "./nodes/AgentNode";
import { richBody, withBody } from "./mdDoc";
import { X } from "./icons";
import { ask, askDiscardEdits } from "./ui/Confirm";
import { docsChanged, editAllowed, okToEdit, sharedKind } from "./sharedDocs";
import { findInFiles } from "./fileFindModel";

type Doc ={ text: string; mtime: number; head: string; missing: boolean };

/**
 * A worktree file in Monaco over the stage: edit and save, or compare with HEAD. Follows the agent's edits on disk.
 * A Markdown file opens in 서식, the rich editor (MarkdownEditor.tsx: its body only, the front matter kept as is), with
 * 원문 (Monaco) and 미리보기 (read only, as agent replies are drawn) beside it. One per file tab; the ones not on screen stay mounted (hidden) so switching tabs keeps
 * unsaved edits.
 */
export default function CodeView({ groupId, base, rel, diff, against, active }: { groupId: string; base: string; rel: string; diff: boolean; against?: string; active: boolean }) {
  const openEditor = useStore((s) => s.openEditor);
  const closeTab = useStore((s) => s.closeTab);
  const setFileDirty = useStore((s) => s.setFileDirty);
  const theme = useSettings((s) => (isLightTheme(s.theme) ? "maestro-light" : "maestro-dark"));
  const autoSave = useSettings((s) => s.autoSave);
  const options = useEditorOptions();
  const key = fileKey(base, rel);
  const loaded = useRef(false);
  const autoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const draftTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pendingDraft = useRef<string | null | undefined>(undefined); // typed but not yet sent to the backend
  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;
  const [doc, setDoc] = useState<Doc | null>(null);
  const [err, setErr] = useState("");
  const [dirty, setDirty] = useState(false);
  const [stale, setStale] = useState(false); // changed on disk while there are unsaved edits
  const isMd = /\.(md|markdown|mdx)$/i.test(rel);
  const isHtml = /\.html?$/i.test(rel); // 편집 | 미리보기 (the page drawn in a sandbox) | 변경 비교
  // a Markdown file's view: 서식 (the rich editor, where it opens), 미리보기 (rendered, read only), or 원문 (Monaco)
  const [mdView, setMdView] = useState<"rich" | "preview" | "edit">(isMd && !diff ? "rich" : "edit");
  const rich = mdView === "rich";
  const preview = mdView === "preview";
  const ed = useRef<monaco.editor.ICodeEditor | null>(null); // the editable one (the right side of a diff)
  const [edReady, setEdReady] = useState(0); // bumped when an editor mounts (a place to show may be waiting)
  // a place to show in this file (검색's hit): shown once the editor is up, then forgotten
  const reveal = useStore((s) => (s.reveal?.key === key ? s.reveal : null));
  useEffect(() => {
    if (!reveal) return;
    // Markdown opens in 서식: the source, to show the line
    if (rich || preview) return setMdView("edit");
    const e = ed.current;
    if (!e || !doc) return;
    const range = { startLineNumber: reveal.line, startColumn: reveal.col, endLineNumber: reveal.line, endColumn: reveal.end };
    e.setSelection(range);
    e.revealRangeInCenter(range);
    e.focus();
    useStore.setState((s) => (s.reveal?.n === reveal.n ? { reveal: null } : {}));
  }, [reveal?.n, edReady, mdView, !!doc]);
  // line comments on the diff's right side, when this is an agent's folder (DiffCommenting.tsx)
  const [diffEd, setDiffEd] = useState<monaco.editor.ICodeEditor | null>(null);
  const owner = useStore((s) => s.worktrees.find((w) => samePath(w.path, base))?.root ?? s.repos.find((r) => samePath(r.root, base))?.root ?? null);
  // whose notes they are: the agent on screen under this file when it works in the file's folder (the user is reading
  // that agent's changes), else the folder's first agent
  const under = useStore((s) => s.groups[groupId]?.path ?? null);
  const agent = owner ? commentAgent(base, under) : null;
  const commenting = useDiffCommenting(diff ? diffEd : null, agent, rel);
  useEffect(() => void (!diff && setDiffEd(null)), [diff]);
  const saved = useRef(""); // text on disk as last read or written
  const draft = useRef<string | null>(null); // carries unsaved edits across an edit ↔ diff switch
  const mtime = useRef(0);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  // a runbook, persona or document of Maestro's own (~/.maestro): a word before editing, and 기본값으로 when it is
  // a built-in file that no longer says what Maestro ships
  const full = `${base.replace(/\\/g, "/")}/${rel}`;
  const shared = sharedKind(full);
  const [builtin, setBuiltin] = useState<"none" | "same" | "edited">("none");
  // 서식 types straight into the file: a shared file stays read-only there until the user says yes (okToEdit), asked on
  // the first key that would change it or a toolbar press
  const [mayEdit, setMayEdit] = useState(!shared || editAllowed(full));
  // bumped on every read from disk: 서식 reads its text once, so it opens again on what was read
  const [reads, setReads] = useState(0);
  const checkBuiltin = () => void (shared && ipc.docsDefaultState(full).then(setBuiltin, () => {}));

  const load = async () => {
    try {
      // the left side: HEAD, or where the branch left the base (the 변경 panel's 브랜치 전체)
      const head = await (against ? ipc.fileAtRev(base, against, rel) : ipc.fileAtHead(base, rel));
      const f = await ipc.readTextFile(base, rel).catch((e) => {
        // deleted in the worktree: still worth comparing with HEAD
        if (head) return { text: "", mtime: 0, missing: true };
        throw e;
      });
      saved.current = f.text;
      mtime.current = f.mtime;
      if (!loaded.current) {
        // first open: this tab may have come from another group with unsaved edits
        loaded.current = true;
        const d = await ipc.wsDraftGet(key).catch(() => null);
        draft.current = d ?? null;
        setDirty(d != null && d !== f.text);
      } else {
        // re-read (the agent changed it, or "디스크 내용 불러오기"): nothing unsaved any more
        draft.current = null;
        void ipc.wsDraftSet(key, null);
        setDirty(false);
      }
      setDoc({ text: f.text, mtime: f.mtime, head, missing: "missing" in f });
      setReads((n) => n + 1);
      ed.current?.getModel()?.setValue(draft.current ?? f.text);
      setStale(false);
      setErr("");
      checkBuiltin();
    } catch (e) {
      setErr(String(e));
    }
  };

  const save = async (force = false) => {
    // in 서식 Monaco is unmounted (its model disposed): the draft holds the text
    const text = ed.current?.getModel() ? ed.current.getValue() : draft.current;
    if (text == null || doc?.missing) return;
    try {
      mtime.current = await ipc.writeTextFile(base, rel, text, mtime.current, force);
      saved.current = text;
      clearTimeout(draftTimer.current);
      void ipc.wsDraftSet(key, null);
      setDirty(ed.current?.getModel() ? ed.current.getValue() !== text : false); // typed on while it saved
      setStale(false);
      if (shared) {
        checkBuiltin();
        docsChanged();
      }
    } catch (e) {
      if (String(e) === "CHANGED") setStale(true);
      else setErr(String(e));
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    load();
    // the agent may be editing this very file
    const t = setInterval(async () => {
      const m = await ipc.fileMtime(base, rel).catch(() => mtime.current);
      if (m === mtime.current) return;
      if (dirtyRef.current) setStale(true);
      else load();
    }, 2000);
    return () => clearInterval(t);
  }, [base, rel]);
  // the other diff range (HEAD ↔ the whole branch): only the left side is read again, unsaved edits stay
  const firstAgainst = useRef(against);
  useEffect(() => {
    if (against === firstAgainst.current) return;
    firstAgainst.current = against;
    void (against ? ipc.fileAtRev(base, against, rel) : ipc.fileAtHead(base, rel)).then((head) => setDoc((d) => (d ? { ...d, head } : d)), (e) => setErr(String(e)));
  }, [against]);

  /** The file's text after an edit, in Monaco or in 서식. */
  const edited = (v: string) => {
    draft.current = v;
    // kept by the backend (debounced), so the tab keeps its edits in whatever window or group it moves to
    clearTimeout(draftTimer.current);
    pendingDraft.current = v !== saved.current ? v : null;
    draftTimer.current = setTimeout(() => {
      pendingDraft.current = undefined;
      void ipc.wsDraftSet(key, v !== saved.current ? v : null);
    }, 300);
    setDirty(v !== saved.current);
    // auto-save (settings → 파일): a second after typing stops
    clearTimeout(autoTimer.current);
    if (autoSaveRef.current && v !== saved.current) autoTimer.current = setTimeout(() => saveRef.current(), 1000);
  };

  // 서식's keys: Ctrl+S saves; in a shared file not yet allowed, a key that would change the text asks (moving,
  // selecting and copying don't), and so does the toolbar. The read-only editor can't take the key itself: the box
  // around it (tabIndex -1) gets the focus when the text is clicked
  const richKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      e.stopPropagation();
      return void saveRef.current();
    }
    if (mayEdit || !shared) return;
    if (/^(Arrow|Home|End|Page|Escape|Shift|Control|Alt|Meta|Tab|F\d)/.test(e.key)) return;
    if ((e.ctrlKey || e.metaKey) && /^[acf]$/i.test(e.key)) return;
    askToEdit(e);
  };
  const askToEdit = (e: React.SyntheticEvent) => {
    if (mayEdit || !shared) return;
    e.preventDefault();
    e.stopPropagation();
    void okToEdit(full, shared, builtin !== "none").then((ok) => ok && setMayEdit(true));
  };

  const mount = (e: monaco.editor.IStandaloneCodeEditor) => {
    ed.current = e;
    setEdReady((n) => n + 1);
    if (draft.current != null) e.setValue(draft.current);
    e.onDidChangeModelContent(() => edited(e.getValue()));
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
    addWrapToggle(e);
    // the app's 파일 찾기 and 파일에서 검색, which the editor would otherwise keep (the window's shortcuts skip it);
    // 검색 starts from the selected text, if any
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyP, () => useStore.getState().setFindOpen(true));
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, () => {
      const sel = e.getSelection();
      const text = sel && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber ? e.getModel()?.getValueInRange(sel) : undefined;
      findInFiles(text);
    });
  };

  // the tab shows ● and asks before closing; an edit also keeps the tab (no longer a preview)
  useEffect(() => {
    setFileDirty(key, dirty);
    if (dirty) useStore.getState().pinTab({ kind: "file", base, rel, diff }, groupId);
  }, [dirty]);
  useEffect(
    () => () => {
      clearTimeout(autoTimer.current);
      clearTimeout(draftTimer.current);
      // the tab moved to another group or window (still open somewhere): its last keystrokes go with it
      const stillOpen = Object.values(useStore.getState().groups).some((g) => g.tabs.some((t) => t.kind === "file" && t.base === base && t.rel === rel));
      if (stillOpen && pendingDraft.current !== undefined) void ipc.wsDraftSet(key, pendingDraft.current);
      setFileDirty(key, false);
    },
    [],
  );
  // auto-save turned on with edits waiting: save them now rather than on the next keystroke
  useEffect(() => void (autoSave && dirtyRef.current && saveRef.current()), [autoSave]);

  const close = async () => {
    if (dirty && !(await askDiscardEdits(rel))) return;
    closeTab({ kind: "file", base, rel, diff }, groupId);
  };
  // per group: the same file open in two split groups gets two models (a shared one would be disposed by
  // whichever editor unmounts first)
  const uri = `file:///${groupId}/${base.replace(/\\/g, "/")}/${rel}`;
  const mode = diff ? "diff" : mdView;
  const setMode = async (m: typeof mode) => {
    if ((m === "edit" || m === "diff") && shared && !(await okToEdit(full, shared, builtin !== "none"))) return;
    if ((m === "edit" || m === "diff") && shared) setMayEdit(true);
    if (m !== "diff") setMdView(m);
    openEditor({ base, rel, diff: m === "diff", ...(against ? { against } : {}) });
  };
  // a built-in file back to what Maestro ships; unsaved edits go too
  const reset = async () => {
    if (!(await ask({ title: "기본값으로 되돌릴까요?", body: "Maestro가 처음 넣어 둔 내용으로 바꿔요. 지금 내용은 사라져요", list: [rel], confirm: "되돌리기", danger: true }))) return;
    clearTimeout(autoTimer.current);
    clearTimeout(draftTimer.current);
    pendingDraft.current = undefined;
    try {
      await ipc.docsRestore(full);
    } catch (e) {
      return setErr(String(e));
    }
    await load();
    docsChanged();
  };

  return (
    // nokey: React Flow (still mounted underneath) skips keys from here. Monaco types through EditContext, not a
    // textarea, so React Flow would otherwise take Space for panning and Backspace for deleting canvas blocks.
    <div className="code-view nokey" hidden={!active}>
      <div className="cv-head">
        <span className="cv-path ellipsis" title={rel}>
          {rel}
          {dirty && <span className="cv-dirty" title={keys("저장하지 않음 (Ctrl+S로 저장)")}> ●</span>}
        </span>
        <span className="spacer" />
        {builtin === "edited" && <button className="cv-reset" onClick={reset}>기본값으로</button>}
        {owner && agent && <SendComments agent={agent} root={owner} />}
        <span className="seg">
          {isMd && <button data-on={mode === "rich" || undefined} onClick={() => setMode("rich")}>서식</button>}
          <button data-on={mode === "edit" || undefined} onClick={() => setMode("edit")}>{isMd ? "원문" : "편집"}</button>
          {(isMd || isHtml) && <button data-on={mode === "preview" || undefined} onClick={() => setMode("preview")}>미리보기</button>}
          <button data-on={mode === "diff" || undefined} onClick={() => setMode("diff")}>변경 비교</button>
        </span>
        <button className="icon" title="닫기" aria-label="닫기" onClick={close}><X size={14} /></button>
      </div>
      {stale && (
        <div className="cv-banner">
          <span>에이전트가 이 파일을 바꿨어요</span>
          <button onClick={load}>디스크 내용 불러오기</button>
          <button onClick={() => save(true)}>내 편집으로 덮어쓰기</button>
        </div>
      )}
      {err && <div className="err small wrap cv-err">{err}</div>}
      {commenting.pop}
      <div className="cv-body">
        {!doc ? null : diff ? (
          <DiffEditor
            original={doc.head}
            modified={draft.current ?? doc.text}
            language={languageOf(rel)}
            originalModelPath={`inmemory://${against ?? "head"}/${groupId}/${rel}`}
            modifiedModelPath={uri}
            theme={theme}
            options={{ ...options, readOnly: doc.missing, originalEditable: false, glyphMargin: !!owner }}
            onMount={(d) => {
              mount(d.getModifiedEditor());
              setDiffEd(d.getModifiedEditor());
            }}
          />
        ) : preview && isHtml ? (
          // the page from the unsaved text if there is one, in a sandbox with nothing allowed: no scripts, no forms, no
          // reach into the app. Files it links by relative path (styles, images) don't load
          <iframe className="cv-html" title={rel} sandbox="" srcDoc={draft.current ?? doc.text} />
        ) : preview ? (
          // read only, rendered like agent replies (with the file's HTML too), from the unsaved text if there is one
          <RichText className="cv-md" text={draft.current ?? doc.text} html />
        ) : rich ? (
          // the body in the rich editor, from the unsaved text if there is one; what it writes goes back between the
          // file's own front matter and line ends (mdDoc.ts). Opened again on each read from disk
          <div className="cv-rich" tabIndex={-1} onKeyDownCapture={richKey} onClickCapture={(e) => (e.target as Element).closest(".md-editor-bar") && askToEdit(e)}>
            <MarkdownEditor
              key={reads}
              value={richBody(draft.current ?? doc.text)}
              onChange={(md) => edited(withBody(draft.current ?? saved.current, md))}
              label={rel}
              disabled={doc.missing}
              readOnly={!mayEdit}
            />
          </div>
        ) : (
          <Editor path={uri} defaultValue={draft.current ?? doc.text} theme={theme} options={options} onMount={mount} />
        )}
      </div>
    </div>
  );
}
