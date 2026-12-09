import { useState } from "react";
import { LogoLive } from "./LogoLive";
import { AttentionGroups, MergeDiff } from "./nodes/Attention";
import { addProject, cloneProject, newProject } from "./Sidebar";
import { keysOf, type ShortcutId } from "./shortcuts";
import { useAttention, useStore } from "./store";
import { FolderOpen, FolderPlus, Link } from "./icons";

// The stage with nothing chosen (docs/features/ui/stage-home.md): the logo, the 확인할 일 (always there: answered right
// here as in the top bar's popover, or one quiet line when nothing waits), the three ways to add a project and the keys that get somewhere from here.

const KEYS: { id: ShortcutId; label: string }[] = [
  { id: "quickSwitch", label: "빠른 이동" },
  { id: "nextAttention", label: "다음 확인할 일" },
  { id: "nextAgent", label: "다음 에이전트" },
  { id: "settings", label: "설정" },
];

/** "Ctrl+Shift+↓" as keycaps: Ctrl, Shift, ↓ ("Ctrl+," keeps its comma) */
const caps = (keys: string) => keys.split(/\+(?=.)/);

export function StageHome() {
  const hasProjects = useStore((s) => s.repos.length > 0);
  const items = useAttention();
  const [diff, setDiff] = useState<number | null>(null);
  return (
    <div className="stage-home">
      {/* the mark in a rounded tile like the app icon, moving as on the website (LogoLive.tsx) */}
      <div className="stage-home-icon">
        <LogoLive size={150} className="stage-home-logo" />
      </div>
      <h1 className="stage-home-title">Maestro</h1>
      <p className="stage-home-sub">
        {hasProjects ? <>사이드바에서 <b>프로젝트</b>를 고르거나 새로 시작하세요</> : <><b>프로젝트</b>를 추가해 시작하세요</>}
      </p>
      <div className="stage-home-acts">
        <button onClick={() => void addProject()}><FolderOpen size={14} />폴더 열기</button>
        <button onClick={() => void cloneProject()}><Link size={14} />저장소 클론</button>
        <button onClick={() => void newProject()}><FolderPlus size={14} />새 프로젝트</button>
      </div>
      <dl className="stage-home-keys">
        {KEYS.map((k) => (
          <div key={k.id}>
            <dt>{k.label}</dt>
            <dd>{caps(keysOf(k.id)).map((c, i) => <kbd key={i} className="keycap">{c}</kbd>)}</dd>
          </div>
        ))}
      </dl>
      {/* last: a box a step off the stage, its head line (name, how many), the list under a hairline */}
      <section className="stage-home-attn" aria-label="확인할 일">
        <div className="stage-home-head">
          <span>확인할 일</span>
          <b data-on={items.length > 0 || undefined}>{items.length || "없음"}</b>
        </div>
        {items.length > 0 && (
          <div className="stage-home-list nowheel">
            <AttentionGroups items={items} onDiff={setDiff} />
          </div>
        )}
      </section>
      {diff != null && <MergeDiff id={diff} onClose={() => setDiff(null)} />}
    </div>
  );
}
