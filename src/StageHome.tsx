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
        <LogoLive size={112} className="stage-home-logo" />
      </div>
      {hasProjects && <p className="muted">왼쪽에서 프로젝트를 고르세요</p>}
      {/* a head line like the keys' (name left, how many right), then the list under a hairline: no box */}
      <section className="stage-home-attn" aria-label="확인할 일">
        <div className="stage-home-head">
          <span>확인할 일</span>
          <span>{items.length || "없음"}</span>
        </div>
        {items.length > 0 && (
          <div className="stage-home-list nowheel">
            <AttentionGroups items={items} onDiff={setDiff} />
          </div>
        )}
      </section>
      <div className="stage-home-acts">
        <button onClick={() => void addProject()}><FolderOpen size={14} />폴더 열기</button>
        <button onClick={() => void cloneProject()}><Link size={14} />저장소 클론</button>
        <button onClick={() => void newProject()}><FolderPlus size={14} />새 프로젝트</button>
      </div>
      <dl className="stage-home-keys">
        {KEYS.map((k) => (
          <div key={k.id}>
            <dt>
              {k.label}
            </dt>
            <dd>{caps(keysOf(k.id)).map((c, i) => <kbd key={i} className="keycap">{c}</kbd>)}</dd>
          </div>
        ))}
      </dl>
      {diff != null && <MergeDiff id={diff} onClose={() => setDiff(null)} />}
    </div>
  );
}
