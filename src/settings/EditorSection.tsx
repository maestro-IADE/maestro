import { EDITOR_SIZES, useSettings } from "../settings";
import { Group, Row, Seg, Switch } from "./parts";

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

      <Group>
        <Row label="파일 아이콘">
          <Seg value={s.fileIcons} options={[["material", "Material"], ["off", "끔"]]} onChange={(v) => s.set({ fileIcons: v })} />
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
