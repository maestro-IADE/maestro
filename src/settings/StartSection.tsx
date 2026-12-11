import { useEffect, useState, type ReactNode } from "react";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted } from "@tauri-apps/plugin-notification";
import { AGENTS, AgentLogo, agentLabel, agentLaunchable, agentUsable } from "../agents";
import { useSettings } from "../settings";
import { useStore } from "../store";
import { addProject, cloneProject, newProject } from "../Sidebar";
import { deliver } from "../ui/useOsNotify";
import { Bell, Check, FolderOpen, FolderPlus, Link } from "../icons";
import {
  MILESTONES, SETUP_STEPS, countAgents, countRunning, doneCount, firstRunAtLaunch, firstRunDone, firstRunLoaded, firstRunPick, firstRunPickStep, markSeen,
  type CheckId, type FirstRunFacts, type Milestone,
} from "../firstRunModel";
import { DefaultAgentSelect, InstallHelp, SetupTerminal } from "./AgentsSection";
import { agentRowState } from "./agentState";
import { Seg } from "./parts";

// 설정 → 시작하기 (docs/features/ui/first-run.md): a checklist worked out from the real state every time. Left: 설정
// (the setup steps) and 마일스톤 (the app seen working), each with its count; right: the picked step and its controls.
// Any step opens in any order. At launch it opens by itself while a core step is left and it was never closed.

const TITLES: Record<CheckId, string> = {
  agent: "에이전트 설치",
  default: "기본 에이전트 선택",
  notify: "OS 알림 켜기",
  project: "프로젝트 추가",
  start: "첫 에이전트 만들기",
  parallel: "두 에이전트 동시에 일하기",
  canvas: "캔버스에 시각 받기",
};
const LINES: Record<CheckId, string> = {
  agent: "일을 맡길 CLI를 설치하고 로그인해요",
  default: "새 에이전트가 처음 고르는 에이전트예요",
  notify: "창이 뒤에 있을 때 에이전트가 기다리면 알려요",
  project: "에이전트가 일할 Git 폴더예요",
  start: "에이전트마다 따로 된 작업 폴더에서 일해요",
  parallel: "두 에이전트가 한꺼번에 일해요",
  canvas: "에이전트가 캔버스에 시각을 띄워요",
};

/** The OS's answer about notifications (null: not known yet), re-asked whenever the page or the nav ring mounts. */
const useGranted = create<{ v: boolean | null }>(() => ({ v: null }));
function useNotifyGranted() {
  const v = useGranted((s) => s.v);
  useEffect(() => void isPermissionGranted().then((ok) => useGranted.setState({ v: ok })).catch(() => {}), []);
  return v;
}

function useFacts(granted: boolean | null): FirstRunFacts {
  const cli = useStore((s) => s.cli);
  const projects = useStore((s) => s.repos.length);
  const agents = useStore((s) => countAgents(s.worktrees));
  const running = useStore((s) => countRunning(s.worktrees));
  const defaultAgent = useSettings((s) => s.defaultAgent);
  const disabled = useSettings((s) => s.disabledAgents);
  const osNotify = useSettings((s) => s.osNotify);
  const seen = useSettings((s) => s.firstRunSeen);
  return {
    cli: cli?.agents ?? null, launchable: agentLaunchable, defaultAgent, defaultUsable: agentUsable(defaultAgent, cli, disabled),
    osNotify, notifyGranted: granted, projects, agents, running, seen,
  };
}

/** Every step done or not, now. */
export function useChecklist() {
  return firstRunDone(useFacts(useNotifyGranted()));
}

/** Opens 설정 → 시작하기 once at launch when a core step is left and it was never closed (App.tsx). */
export function useFirstRunAtLaunch() {
  const facts = useFacts(null);
  // decided once, when the CLI statuses and every project's agents are read (not on `ready` alone: see firstRunLoaded)
  const loaded = useStore((s) => firstRunLoaded(s.ready, s.repos.map((r) => r.root), s.scanned));
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (asked || !loaded || !facts.cli) return;
    setAsked(true);
    const st = useStore.getState();
    if (!st.settings && firstRunAtLaunch(facts, useSettings.getState().firstRunClosed)) st.openSettings({ section: "start" });
  }, [loaded, facts.cli]);
}

const markMilestone = (m: Milestone) => {
  const s = useSettings.getState();
  const next = markSeen(s.firstRunSeen ?? [], m);
  if (next !== s.firstRunSeen) s.set({ firstRunSeen: next });
};

/**
 * The milestones, kept once seen (App.tsx, main window): two agents working a turn at once; an agent putting
 * something on its canvas (`maestro://draw`, control.rs `enqueue`: the agent's `maestro canvas` commands).
 */
export function useMilestones() {
  const two = useStore((s) => countRunning(s.worktrees) >= 2);
  useEffect(() => void (two && markMilestone("parallel")), [two]);
  useEffect(() => {
    const un = listen<string>("maestro://draw", () => markMilestone("canvas"));
    return () => void un.then((f) => f());
  }, []);
}

/** The nav's mark: a ring filled as far as the checklist is done. */
export function StartRing() {
  const d = useChecklist();
  const all: CheckId[] = [...SETUP_STEPS, ...MILESTONES];
  const p = doneCount(d, all) / all.length;
  const c = 2 * Math.PI * 6;
  return (
    <svg className="start-ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity=".3" strokeWidth="1.5" />
      {p > 0 && <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray={`${c * p} ${c}`} transform="rotate(-90 8 8)" />}
    </svg>
  );
}

export function StartSection() {
  const d = useChecklist();
  const [sel, setSel] = useState<CheckId>(() => firstRunPickStep(d));
  const group = (title: string, ids: CheckId[]) => (
    <section className="start-group" aria-label={title}>
      <div className="start-group-head">
        <span>{title}</span>
        <span>{doneCount(d, ids)}/{ids.length}</span>
      </div>
      {ids.map((id, i) => (
        <button key={id} className="start-row" data-on={id === sel || undefined} data-done={d[id] || undefined} aria-current={id === sel || undefined} onClick={() => setSel(id)}>
          <span className="start-num">{d[id] ? <Check size={12} /> : i + 1}</span>
          {TITLES[id]}
        </button>
      ))}
    </section>
  );
  return (
    <div className="start-page">
      <div className="start-list">
        {group("설정", SETUP_STEPS)}
        {group("마일스톤", MILESTONES)}
      </div>
      <div className="start-detail">
        <header className="start-detail-head">
          <h4>{TITLES[sel]}</h4>
          {d[sel] && <span className="start-done"><Check size={14} />완료</span>}
        </header>
        <p className="start-line">{LINES[sel]}</p>
        {CONTROLS[sel]?.()}
      </div>
    </div>
  );
}

const CONTROLS: Partial<Record<CheckId, () => ReactNode>> = {
  agent: () => <AgentControls />,
  default: () => <div className="start-acts"><DefaultAgentSelect /></div>,
  notify: () => <NotifyControls />,
  project: () => <ProjectControls />,
  start: () => <NewAgentControls />,
  parallel: () => <NewAgentControls />,
};

/** Pick an agent, then install it and log in, in the settings' own install terminal. */
function AgentControls() {
  const cli = useStore((s) => s.cli);
  const [id, setId] = useState<string | null>(null);
  if (!cli) return <p className="muted small">확인하는 중…</p>;
  const list = AGENTS.filter((a) => agentLaunchable(a.id));
  const cur = id ?? firstRunPick(cli.agents, agentLaunchable);
  const st = cli.agents.find((a) => a.id === cur);
  return (
    <>
      <div className="start-agents" role="listbox" aria-label="에이전트">
        {list.map((a) => {
          const s = cli.agents.find((c) => c.id === a.id);
          const state = agentRowState(s, true, true);
          return (
            <button key={a.id} role="option" aria-selected={a.id === cur} data-on={a.id === cur || undefined} onClick={() => setId(a.id)}>
              <AgentLogo id={a.id} size={16} />
              {agentLabel(a.id)}
              <span className="agent-state small" data-tone={state.tone}>{s?.status === "ready" ? "준비됨" : state.label}</span>
            </button>
          );
        })}
      </div>
      {cur && st && st.status !== "ready" && (
        <div className="start-setup" key={cur}>
          {st.status === "loginRequired" ? <SetupTerminal id={cur} installed /> : <InstallHelp id={cur} st={st} npm={cli.npm} />}
        </div>
      )}
    </>
  );
}

/** 설정 → 일반's OS 알림, and a notification sent now (asks the OS the first time). */
function NotifyControls() {
  const osNotify = useSettings((s) => s.osNotify);
  const [sent, setSent] = useState("");
  const test = async () => {
    const r = await deliver([{ title: "Maestro", body: "테스트 알림" }], false);
    if (r === "denied") useGranted.setState({ v: false });
    if (r === "sent") useGranted.setState({ v: true });
    setSent(r === "denied" ? "OS가 막았어요" : "보냈어요");
  };
  return (
    <div className="start-acts">
      <Seg value={osNotify} options={[["all", "모두"], ["waiting", "기다릴 때만"], ["off", "끔"]]} onChange={(v) => useSettings.getState().set({ osNotify: v })} />
      <button disabled={osNotify === "off"} onClick={() => void test()}><Bell size={14} />테스트 알림</button>
      {sent && <span className="small muted">{sent}</span>}
    </div>
  );
}

function ProjectControls() {
  return (
    <div className="start-acts">
      <button onClick={() => void addProject()}><FolderOpen size={14} />폴더 열기</button>
      <button onClick={() => void cloneProject()}><Link size={14} />저장소 클론</button>
      <button onClick={() => void newProject()}><FolderPlus size={14} />새 프로젝트</button>
    </div>
  );
}

/** The new agent dialog for a project; settings step aside (not counted as closing the page: firstRunClosed stays). */
function NewAgentControls() {
  const repos = useStore((s) => s.repos);
  const [root, setRoot] = useState("");
  const cur = repos.some((r) => r.root === root) ? root : (repos[0]?.root ?? "");
  if (!repos.length) return <p className="small muted">프로젝트를 먼저 추가하세요</p>;
  const go = () => {
    const s = useStore.getState();
    s.closeSettings();
    s.setActive(cur);
    s.openNewAgent({ root: cur, mode: "agent" });
  };
  return (
    <div className="start-acts">
      {repos.length > 1 && (
        <select aria-label="프로젝트" value={cur} onChange={(e) => setRoot(e.target.value)}>
          {repos.map((r) => <option key={r.root} value={r.root}>{r.name}</option>)}
        </select>
      )}
      <button className="primary" onClick={go}>에이전트 만들기</button>
    </div>
  );
}
