import { EDITOR_SIZES, useSettings } from "../settings";
import { Group, Row, Seg, Switch } from "./parts";
import { FILE_ICON_THEMES, type FileIconTheme } from "../fileIcons";
import { FILE_SORTS, type FileSort } from "../fileFindModel";

/**
 * 편집기: the code editor's (Monaco) wrap, text size, line numbers, minimap, whitespace and auto save, for every file
 * tab and the merge request's comparison, and the file-type icons of the tree, changes and tabs (fileIcons.tsx). A
 * change reaches open editors at once. Docs: docs/features/editor/code-editor.md.
 */
export function EditorSection() {
  const s = useSettings();
  return (
    <>
      <Group>
        <Row label="줄 바꿈" desc="Alt+Z">
          <Switch label="줄 바꿈" on={s.editorWrap} onChange={(v) => s.set({ editorWrap: v })} />
        </Row>
        <Row label="글자 크기">
          <select aria-label="글자 크기" value={s.editorFontSize} onChange={(e) => s.set({ editorFontSize: Number(e.target.value) })}>
            {EDITOR_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </Row>
        <Row label="줄 번호">
          <Switch label="줄 번호" on={s.editorLineNumbers} onChange={(v) => s.set({ editorLineNumbers: v })} />
        </Row>
        <Row label="미니맵">
          <Switch label="미니맵" on={s.editorMinimap} onChange={(v) => s.set({ editorMinimap: v })} />
        </Row>
        <Row label="공백 표시">
          <Seg value={s.editorWhitespace} options={[["selection", "선택할 때"], ["all", "늘"], ["none", "끔"]]} onChange={(v) => s.set({ editorWhitespace: v })} />
        </Row>
      </Group>

      <Group title="파일 목록">
        <Row label="파일 정렬">
          <select aria-label="파일 정렬" value={s.fileSort} onChange={(e) => s.set({ fileSort: e.target.value as FileSort })}>
            {FILE_SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Row>
        <Row label="숨긴 파일 보기">
          <Switch label="숨긴 파일 보기" on={s.showHidden} onChange={(v) => s.set({ showHidden: v })} />
        </Row>
        <Row label="gitignore 파일 보기">
          <Switch label="gitignore 파일 보기" on={s.showIgnored} onChange={(v) => s.set({ showIgnored: v })} />
        </Row>
        <Row label="파일 아이콘">
          <select aria-label="파일 아이콘" value={s.fileIcons} onChange={(e) => s.set({ fileIcons: e.target.value as FileIconTheme })}>
            {FILE_ICON_THEMES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Row>
      </Group>

      <Group title="저장">
        <Row label="자동 저장">
          <Switch label="자동 저장" on={s.autoSave} onChange={(v) => s.set({ autoSave: v })} />
        </Row>
      </Group>
    </>
  );
}
