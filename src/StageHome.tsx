import { LogoMotion } from "./LogoMotion";
import { addProject, cloneProject, newProject } from "./Sidebar";
import { keysOf, type ShortcutId } from "./shortcuts";
import { useAttentionCount, useStore } from "./store";
import { FolderOpen, FolderPlus, Link } from "./icons";

// The stage with nothing chosen (docs/features/ui/stage-home.md): the logo, the three ways to add a project and the
// keys that get somewhere from here. Quiet on purpose; the one live thing is how many 확인할 일 wait.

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
  const waiting = useAttentionCount().all;
  return (
    <div className="stage-home">
      <LogoMotion height={72} className="logo" />
      {hasProjects && <p className="muted">왼쪽에서 프로젝트를 고르세요</p>}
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
              {k.id === "nextAttention" && waiting > 0 && <span className="stage-home-count">{waiting}</span>}
            </dt>
            <dd>{caps(keysOf(k.id)).map((c, i) => <kbd key={i} className="keycap">{c}</kbd>)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
