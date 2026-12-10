import { AWAY_CHOICES, useSettings } from "../settings";
import { useStore } from "../store";
import { Group, Row, Seg } from "./parts";

/**
 * 일반: the sidebar's rows, where new terminals open, OS notifications and the away stop (how agents show, chat or terminal, is 에이전트's;
 * the code editor's, auto save included, are 편집기's). Every value is `useSettings` (`maestro.settings`), under
 * its old key.
 */
export function GeneralSection() {
  const s = useSettings();
  const reopen = () => {
    const st = useStore.getState();
    st.closeSettings();
    st.setFirstRun(true);
  };
  return (
    <>
      <Group>
        <Row label="첫 실행 안내" desc="에이전트 설치부터 첫 에이전트까지">
          <button onClick={reopen}>열기</button>
        </Row>
      </Group>

      <Group title="사이드바">
        <Row label="사이드바 줄">
          <Seg value={s.sidebarDensity} options={[["two", "두 줄"], ["one", "한 줄"]]} onChange={(v) => s.set({ sidebarDensity: v })} />
        </Row>
        <Row label="에이전트 없는 워크트리">
          <Seg value={s.showBareWorktrees ? "show" : "hide"} options={[["hide", "숨기기"], ["show", "보이기"]]} onChange={(v) => s.set({ showBareWorktrees: v === "show" })} />
        </Row>
      </Group>

      <Group title="터미널">
        <Row label="새 터미널">
          <Seg value={s.termPlace} options={[["side", "유틸"], ["center", "탭"]]} onChange={(v) => s.set({ termPlace: v })} />
        </Row>
      </Group>

      {/* no heading: a bare "알림" would be mistaken for 확인할 일 (docs/features/ui/terms.md) */}
      <Group>
        <Row label="OS 알림">
          <Seg value={s.osNotify} options={[["all", "모두"], ["waiting", "기다릴 때만"], ["off", "끔"]]} onChange={(v) => s.set({ osNotify: v })} />
        </Row>
      </Group>

      <Group title="자리 비움">
        <Row
          label="자리 비운 프로젝트 정리"
          desc="쉬는 에이전트를 꺼요. 돌아오면 대화를 이어서 켜요"
        >
          <select aria-label="자리 비운 프로젝트 정리" value={s.awayMinutes} onChange={(e) => s.set({ awayMinutes: Number(e.target.value) })}>
            {AWAY_CHOICES.map((c) => <option key={c.minutes} value={c.minutes}>{c.label}</option>)}
          </select>
        </Row>
      </Group>
    </>
  );
}
