import { useEffect, useState } from "react";
import { AGENTS, AgentLogo, agentLabel, agentLaunchable } from "./agents";
import { useSettings } from "./settings";
import { useStore } from "./store";
import { addProject, cloneProject, newProject } from "./Sidebar";
import { InstallHelp, SetupTerminal } from "./settings/AgentsSection";
import { agentRowState } from "./settings/agentState";
import { FIRST_RUN_STEPS, countAgents, firstRunAtLaunch, firstRunLoaded, firstRunDone, firstRunPick, firstRunStep, type FirstRunFacts, type FirstRunStep } from "./firstRunModel";
import { Check, FolderOpen, FolderPlus, Link, X } from "./icons";

// The first-run guide (docs/features/ui/first-run.md): an agent installed and logged in, a project, the first agent,
// one step at a time, skipping what's done. Closed at any step; 설정 → 일반 → 첫 실행 안내 opens it again.

const TITLES: Record<FirstRunStep, string> = { agent: "에이전트", project: "프로젝트", start: "첫 에이전트" };

function useFacts(): FirstRunFacts {
  const cli = useStore((s) => s.cli);
  const projects = useStore((s) => s.repos.length);
  const agents = useStore((s) => countAgents(s.worktrees));
  return { cli: cli?.agents ?? null, launchable: agentLaunchable, projects, agents };
}

/** Opens the guide once at launch when something is left to do and it was never closed (App.tsx). */
export function useFirstRunAtLaunch() {
  const facts = useFacts();
  // decided once, when the CLI statuses and every project's agents are read (not on `ready` alone: see firstRunLoaded)
  const loaded = useStore((s) => firstRunLoaded(s.ready, s.repos.map((r) => r.root), s.scanned));
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (asked || !loaded || !facts.cli) return;
    setAsked(true);
    if (firstRunAtLaunch(facts, useSettings.getState().firstRunClosed)) useStore.getState().setFirstRun(true);
  }, [loaded, facts.cli]);
}

export function FirstRunHost() {
  const open = useStore((s) => s.firstRun);
  return open ? <FirstRunDialog /> : null;
}

function FirstRunDialog() {
  const facts = useFacts();
  const done = firstRunDone(facts);
  const next = firstRunStep(facts);
  // the step on screen: the first one left, until a step tab is pressed
  const [picked, setPicked] = useState<FirstRunStep | null>(null);
  const step = picked ?? next ?? "start";
  // a step finished while on screen moves on by itself
  useEffect(() => setPicked(null), [next]);
  const close = () => {
    useSettings.getState().set({ firstRunClosed: true });
    useStore.getState().setFirstRun(false);
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal first-run" role="dialog" aria-label="첫 실행 안내">
        <div className="modal-title">
          <h3>Maestro 시작하기</h3>
          <span className="spacer" />
          <button className="icon" title="닫기" aria-label="닫기" onClick={close}><X size={14} /></button>
        </div>
        <ol className="first-run-steps">
          {FIRST_RUN_STEPS.map((s, i) => (
            <li key={s}>
              <button data-on={s === step || undefined} data-done={done[s] || undefined} onClick={() => setPicked(s)}>
                <span className="first-run-num">{done[s] ? <Check size={12} /> : i + 1}</span>
                {TITLES[s]}
              </button>
            </li>
          ))}
        </ol>
        {step === "agent" && <AgentStep />}
        {step === "project" && <ProjectStep />}
        {step === "start" && <StartStep />}
        <div className="first-run-foot small muted">
          {next === null ? "모두 마쳤어요" : "닫아도 설정 → 일반에서 다시 열 수 있어요"}
          <span className="spacer" />
          <button onClick={close}>{next === null ? "끝내기" : "나중에"}</button>
        </div>
      </div>
    </div>
  );
}

/** Pick an agent, then install it and log in, in the app's terminal (the settings' own install terminal). */
function AgentStep() {
  const cli = useStore((s) => s.cli);
  const [id, setId] = useState<string | null>(null);
  if (!cli) return <p className="muted small">에이전트를 확인하는 중…</p>;
  const list = AGENTS.filter((a) => agentLaunchable(a.id));
  const cur = id ?? firstRunPick(cli.agents, agentLaunchable);
  const st = cli.agents.find((a) => a.id === cur);
  return (
    <>
      <p className="small muted">일을 맡길 에이전트를 하나 고르세요</p>
      <div className="first-run-agents">
        {list.map((a) => {
          const s = cli.agents.find((c) => c.id === a.id);
          const state = agentRowState(s, true, true);
          return (
            <button key={a.id} data-on={a.id === cur || undefined} onClick={() => setId(a.id)}>
              <AgentLogo id={a.id} size={18} />
              {agentLabel(a.id)}
              <span className="agent-state small" data-tone={state.tone}>{s?.status === "ready" ? "준비됨" : state.label}</span>
            </button>
          );
        })}
      </div>
      {cur && st && (
        <div className="first-run-setup" key={cur}>
          {st.status === "ready" ? (
            <p className="small">{agentLabel(cur)}는 준비됐어요</p>
          ) : st.status === "loginRequired" ? (
            <SetupTerminal id={cur} installed />
          ) : (
            <InstallHelp id={cur} st={st} npm={cli.npm} />
          )}
        </div>
      )}
    </>
  );
}

function ProjectStep() {
  return (
    <>
      <p className="small muted">에이전트가 일할 Git 폴더를 추가하세요</p>
      <div className="first-run-acts">
        <button onClick={() => void addProject()}><FolderOpen size={14} />폴더 열기</button>
        <button onClick={() => void cloneProject()}><Link size={14} />저장소 클론</button>
        <button onClick={() => void newProject()}><FolderPlus size={14} />새 프로젝트</button>
      </div>
    </>
  );
}

/** The new agent dialog for a project; the guide steps aside so the dialog is the one on screen. */
function StartStep() {
  const repos = useStore((s) => s.repos);
  const [root, setRoot] = useState("");
  const cur = root || repos[0]?.root || "";
  if (!repos.length) return <p className="small muted">프로젝트를 먼저 추가하세요</p>;
  const go = () => {
    const s = useStore.getState();
    s.setFirstRun(false);
    s.setActive(cur);
    s.openNewAgent({ root: cur, mode: "agent" });
  };
  return (
    <>
      <p className="small muted">프로젝트에 첫 에이전트를 만들어요. 에이전트마다 따로 된 작업 폴더가 생겨요</p>
      <div className="first-run-acts">
        {repos.length > 1 && (
          <select aria-label="프로젝트" value={cur} onChange={(e) => setRoot(e.target.value)}>
            {repos.map((r) => <option key={r.root} value={r.root}>{r.name}</option>)}
          </select>
        )}
        <button className="primary" onClick={go}>에이전트 만들기</button>
      </div>
    </>
  );
}
