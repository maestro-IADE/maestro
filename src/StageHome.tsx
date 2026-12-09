import { useEffect, useState } from "react";
import { ipc } from "./ipc";
import { LogoLive } from "./LogoLive";
import { AttentionGroups, MergeDiff } from "./nodes/Attention";
import { addProject, cloneProject, newProject } from "./Sidebar";
import { keysOf, type ShortcutId } from "./shortcuts";
import { useAttention, useStore } from "./store";
import { FolderOpen, FolderPlus, Link, StarIcon } from "./icons";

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

const REPO_URL = "https://github.com/maestro-IADE/maestro";

/**
 * "GitHub에서 Star 주기": with a gh account (star.rs) a press stars the repository right here and the button turns to
 * "당신의 Star에 감사합니다"; without one, or if starring fails, it opens the repository page. Never starred without the press.
 */
function StarButton() {
  const [st, setSt] = useState<{ signedIn: boolean; starred: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    ipc.starStatus().then((s) => live && setSt(s)).catch(() => live && setSt({ signedIn: false, starred: false }));
    return () => {
      live = false;
    };
  }, []);
  const page = () => void ipc.openLink(REPO_URL).catch(useStore.getState().setError);
  const press = async () => {
    if (!st?.signedIn || st.starred) return page();
    setBusy(true);
    try {
      await ipc.starRepo();
      setSt({ signedIn: true, starred: true });
    } catch {
      page();
    } finally {
      setBusy(false);
    }
  };
  const on = !!st?.starred;
  return (
    <button className="stage-home-star" data-on={on || undefined} disabled={busy} title={REPO_URL} onClick={() => void press()}>
      <StarIcon size={14} fill={on ? "currentColor" : "none"} />
      {on ? "당신의 Star에 감사합니다" : "GitHub에서 Star 주기"}
    </button>
  );
}

export function StageHome() {
  const hasProjects = useStore((s) => s.repos.length > 0);
  const items = useAttention();
  const [diff, setDiff] = useState<number | null>(null);
  return (
    <div className="stage-home">
      <StarButton />
      {/* the mark in a rounded tile like the app icon, moving as on the website (LogoLive.tsx) */}
      <div className="stage-home-icon">
        <LogoLive size={138} className="stage-home-logo" />
      </div>
      <h1 className="stage-home-title">Maestro</h1>
      <p className="stage-home-sub">
        {hasProjects ? "사이드바에서 프로젝트를 고르거나 새로 시작하세요" : "프로젝트를 추가해 시작하세요"}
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
