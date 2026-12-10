import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ipc } from "./ipc";
import { isImeComposing } from "./ime";
import { useBodyKeys } from "./ui/useBodyKeys";
import { useSettings } from "./settings";
import { useStore, type Worktree } from "./store";
import { Play, X } from "./icons";
import { AGENTS, AgentLogo, BranchSelect, ModelSelect, STATUS_LABEL, agentBlocker, defaultAgentOf, infoOf, permissionFor, permissionOf, permissionsFor } from "./agents";
import { branchTaken, maestroBaseArg } from "./agentForm";
import { samePath } from "./attention";
import { bundlePrompt, handOffStart, issueBranch, leadPrompt, mainBranch, mainPrompt, startPrompt, taskName, type BoardRow, type HandOff, type MainRow, type TaskDetail, type TaskKind } from "./tasksModel";
import type { Branch, WorktreeInfo } from "./types";

/** The agent picker's choice for a project folder agent that isn't there yet: made with the default agent first. */
const ROOT_NEW = "__root";

/**
 * 시작 (docs/features/ui/tasks-board.md): where picked issues or PRs of one project go, set before anything starts.
 * - 새 에이전트: which agent (kind, permission, model), one per issue or one for all, in a new worktree (branch,
 *   base, under which agent) or as one more agent in a worktree there is. Its first message is the task in full.
 * - 기존 에이전트: an agent of the project does them itself, or (issues) starts an agent per issue under itself
 *   (`leadPrompt`). No project folder agent yet: one is made with the default agent.
 * A 작업 (`main`) starts the same way, and first where it was talked about (`이 대화에서`: its agent goes on in its own
 * chat); on another agent it moves there (agent_tasks.rs `move`, a new number) and that agent gets it in full.
 * Ctrl+Enter hands off, Esc closes.
 */
export function TaskHandOff({ kind, rows, labels, main, onClose, onDone }: {
  /** a 작업 to start instead of `rows` (then empty) */
  main?: MainRow;
  kind: TaskKind;
  /** the tasks, all of one project */
  rows: BoardRow[];
  /** the label filter on now: said to an agent that splits them */
  labels: string[];
  onClose: () => void;
  /** handed off: the rows are picked no more */
  onDone: () => void;
}) {
  const root = main?.root ?? rows[0].root;
  const slug = rows[0]?.slug ?? "";
  const repo = useStore((s) => s.repos.find((r) => r.root === root));
  const worktrees = useStore((s) => s.worktrees);
  const cli = useStore((s) => s.cli);
  const { defaultAgent, defaultPermission, disabledAgents, agentModels } = useSettings();
  // the project's agents (a closed helper isn't one to hand to), the project folder's first
  const agents = useMemo(() => worktrees.filter((w) => w.root === root && !w.closed && !!w.adapterId).sort((a, b) => Number(b.isMaestro) - Number(a.isMaestro)), [worktrees, root]);
  const rootAgent = agents.find((w) => w.isMaestro);
  // the worktrees an agent can be added to: each folder once, by its first agent
  const folders = useMemo(() => agents.filter((w) => !w.here && !w.peer), [agents]);
  const prAgent = kind === "pr" && rows.length === 1 ? agents.find((w) => !w.isMaestro && w.branch === rows[0].headRefName) : undefined;
  // a 작업's own agent: it goes on where it was talked about
  const owner = main ? agents.find((w) => samePath(w.path, main.agent)) : undefined;

  const [plan, setPlan] = useState<HandOff>(() => {
    if (main) return owner ? { to: "here", how: "self", agent: owner.path } : { to: "agent", how: "self", agent: rootAgent?.path ?? ROOT_NEW };
    const p = handOffStart(kind, rows.length, rootAgent?.path, prAgent?.path);
    return { ...p, agent: p.agent || ROOT_NEW };
  });
  const set = (p: Partial<HandOff>) => setPlan((was) => ({ ...was, ...p }));

  // 새 에이전트: the kind, permission and model (the settings' defaults first)
  const [adapter, setAdapterState] = useState(() => defaultAgentOf(defaultAgent, cli, disabledAgents));
  const [perm, setPerm] = useState(() => permissionFor(adapter, defaultPermission));
  const [chosen, setModel] = useState<string | null>(null);
  const model = chosen ?? agentModels[adapter] ?? "";
  const setAdapter = (id: string) => {
    setAdapterState(id);
    setPerm((p) => permissionFor(id, p));
    setModel(null);
  };
  const blocker = cli ? agentBlocker(adapter, cli, disabledAgents) : "";
  const permNow = permissionsFor(adapter).find((p) => p.id === perm) ?? permissionOf(perm);
  // several tasks: an agent each, or one for all of them
  const [each, setEach] = useState(true);
  // where it works: a new worktree (its branch, base and parent) or one more agent in a worktree there is
  const [place, setPlace] = useState<"new" | "folder">("new");
  const [folder, setFolder] = useState(() => folders[0]?.path ?? "");
  const [parent, setParent] = useState("");
  const [branches, setBranches] = useState<Branch[] | null>(null);
  useEffect(() => void ipc.listBranches(root).then(setBranches).catch(() => setBranches([])), [root]);
  const [base, setBase] = useState(() => rootAgent?.baseBranch ?? repo?.defaultBranch ?? "");
  // the branch is asked for when one worktree is made for issues; an agent each gets `issue-N` each, a PR its own
  const oneBranch = !!main || (kind === "issue" && (rows.length === 1 || !each));
  const [typed, setTyped] = useState<string | null>(null);
  const branch = typed ?? (main ? mainBranch(branches, main.id) : issueBranch(branches, rows[0].number));
  const taken = oneBranch && branchTaken(branches, branch);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const can =
    !busy &&
    (plan.to === "here" ? !!owner : plan.to === "agent" ? !!plan.agent : !blocker && (place === "folder" ? !!folder : !oneBranch || (!!branch.trim() && !taken)));

  /** No project folder agent yet: made with the default agent, as handing issues to it always did. */
  const makeRootAgent = async (): Promise<string> => {
    const s = useStore.getState();
    const a = defaultAgentOf(defaultAgent, s.cli, disabledAgents);
    const blocked = agentBlocker(a, s.cli, disabledAgents);
    if (blocked) throw new Error(`기본 에이전트를 쓸 수 없어요 (${blocked}). 설정 > 에이전트에서 골라 주세요`);
    const info = await ipc.createMaestro({
      projectRoot: root,
      adapterId: a,
      permissionMode: permissionFor(a, defaultPermission),
      model: agentModels[a] ?? "",
      baseBranch: maestroBaseArg(repo?.defaultBranch ?? "", repo?.defaultBranch ?? ""),
      infoLevel: infoOf(undefined),
    });
    s.upsert(root, info);
    return info.path;
  };

  /** One new agent for tasks `ds` (a 작업: its title, `text` its first message): made where it was set, opened, and
   * sent them (not waited on). */
  const makeOne = async (ds: TaskDetail[], text?: (path: string) => Promise<string>) => {
    const s = useStore.getState();
    const d = ds[0];
    const name = main ? (main.title.length > 40 ? `${main.title.slice(0, 39).trimEnd()}…` : main.title) : ds.length > 1 ? `${taskName(d)} 외 ${ds.length - 1}개` : taskName(d);
    let info: WorktreeInfo;
    if (place === "folder") {
      info = await ipc.addAgent({ projectRoot: root, folder, adapterId: adapter, permissionMode: perm, model, name, description: d.url, infoLevel: infoOf(undefined) });
      s.upsert(root, info);
    } else {
      info = await ipc.createAgent({
        projectRoot: root,
        adapterId: adapter,
        permissionMode: perm,
        branchName: kind === "pr" ? d.headRefName : oneBranch ? branch.trim() : issueBranch(branches, d.number),
        baseBranch: base.trim() || "HEAD",
        existingBranch: kind === "pr",
        name,
        description: d.url,
        model,
        suggest: useSettings.getState().defaultAuto ? "auto" : "",
        infoLevel: infoOf(undefined),
      });
      s.upsert(root, info);
      if (parent) {
        await ipc.linkWorktrees(root, parent, info.path);
        await s.refreshWorktrees(root);
      }
    }
    s.select(info.path, true);
    const msg = text ? await text(info.path) : bundlePrompt(kind, ds, slug);
    void ipc.send(root, info.path, msg).catch((e) => {
      useStore.getState().seedComposer(info.path, msg);
      useStore.getState().setError(e);
    });
    return info.path;
  };

  /** A 작업 started: on its own agent in its chat, else moved to the agent picked or made, which gets it in full. */
  const startMain = async (m: MainRow) => {
    const s = useStore.getState();
    const say = async (path: string, text: string) => {
      s.select(path, true);
      await ipc.send(root, path, text).catch((e) => {
        useStore.getState().seedComposer(path, text);
        throw e;
      });
    };
    // moved to `to`: its number there, and the message that hands it over
    const moveTo = async (to: string) => {
      const out = await ipc.agentTaskCall(root, m.agent, "move", { id: String(m.id), to });
      return mainPrompt(m, Number(out.id));
    };
    if (plan.to === "here" || (plan.to === "agent" && samePath(plan.agent, m.agent))) {
      await ipc.agentTaskAct(root, m.agent, "reopen", String(m.id));
      return say(m.agent, startPrompt(m));
    }
    if (plan.to === "agent") {
      const to = plan.agent === ROOT_NEW ? await makeRootAgent() : plan.agent;
      return say(to, await moveTo(to));
    }
    const d: TaskDetail = { number: m.id, title: m.title, body: m.now, url: "", headRefName: "", cross: false };
    await makeOne([d], moveTo);
  };

  const submit = async () => {
    if (!can) return;
    setBusy(true);
    setErr("");
    try {
      if (main) {
        await startMain(main);
        onDone();
        onClose();
        return;
      }
      const ds = await Promise.all(rows.map((r) => ipc.taskDetail(root, kind, r.number)));
      if (kind === "pr" && ds.some((d) => d.cross)) throw new Error("포크에서 온 PR은 아직 시작할 수 없어요");
      if (plan.to === "agent") {
        const path = plan.agent === ROOT_NEW ? await makeRootAgent() : plan.agent;
        const text = plan.how === "split" && kind === "issue" ? leadPrompt(slug, rows, labels) : bundlePrompt(kind, ds, slug);
        useStore.getState().select(path, true);
        await ipc.send(root, path, text).catch((e) => {
          useStore.getState().seedComposer(path, text);
          throw e;
        });
      } else {
        for (const g of rows.length > 1 && each ? ds.map((d) => [d]) : [ds]) await makeOne(g);
      }
      onDone();
      onClose();
    } catch (e) {
      setErr(String(e));
      setBusy(false);
    }
  };

  const onKey = (e: React.KeyboardEvent | KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === "Escape" && !busy) {
      e.stopPropagation();
      return onClose();
    }
    if (e.key !== "Enter") return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      void submit();
    } else if (e.target instanceof HTMLInputElement) e.preventDefault();
  };
  useBodyKeys(onKey);

  const what = kind === "pr" ? "PR" : "이슈";
  const title = main ? `시작 · 작업 ${main.id}` : rows.length === 1 ? `시작 · #${rows[0].number}` : `시작 · ${what} ${rows.length}개`;
  const nameOf = (w: Worktree) => `${w.name ?? w.branch}${w.isMaestro ? " · 프로젝트 폴더" : w.peer || w.here ? "" : ` · ${w.branch}`}`;
  const shown = rows.slice(0, 4);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="modal form-dialog new-agent task-handoff" onSubmit={(e) => (e.preventDefault(), void submit())} onKeyDown={onKey} aria-label={title}>
        <h3 className="modal-title">
          <Play size={16} />
          <span className="ellipsis">{title}</span>
          <button type="button" className="icon modal-x" title="닫기 (Esc)" aria-label="닫기" disabled={busy} onClick={onClose}>
            <X size={14} />
          </button>
        </h3>
        <ul className="handoff-tasks">
          {main && (
            <li>
              <span className="tasks-num">작업 {main.id}</span>
              <span className="ellipsis">{main.title}</span>
            </li>
          )}
          {shown.map((r) => (
            <li key={r.url}>
              <span className="tasks-num">#{r.number}</span>
              <span className="ellipsis">{r.title}</span>
            </li>
          ))}
          {rows.length > shown.length && <li className="muted">외 {rows.length - shown.length}개</li>}
        </ul>
        <Choice
          label="에이전트"
          value={plan.to}
          disabled={busy}
          onChange={(to) => set({ to })}
          options={owner ? [["here", "이 대화에서"], ["new", "새 에이전트"], ["agent", "기존 에이전트"]] : [["new", "새 에이전트"], ["agent", "기존 에이전트"]]}
        />
        {plan.to === "here" ? null : plan.to === "agent" ? (
          <div className="field-row">
            <label className="field">
              <span className="field-label">고르기</span>
              <select value={plan.agent} disabled={busy} onChange={(e) => set({ agent: e.target.value })}>
                {!rootAgent && <option value={ROOT_NEW}>프로젝트 폴더 에이전트 (새로 만듦)</option>}
                {agents.map((w) => (
                  <option key={w.path} value={w.path}>{nameOf(w)}</option>
                ))}
              </select>
            </label>
            {kind === "issue" && !main && (
              <Choice label="작업 방식" value={plan.how} disabled={busy} onChange={(how) => set({ how })} options={[["self", "직접"], ["split", "하위 에이전트에 분배"]]} />
            )}
          </div>
        ) : (
          <>
            <div className="field-row new-agent-row">
              <label className="field">
                <span className="field-label">종류</span>
                <span className="agent-select">
                  <AgentLogo id={adapter} size={18} />
                  <select value={adapter} disabled={busy} onChange={(e) => setAdapter(e.target.value)}>
                    {AGENTS.map((a) => {
                      const why = cli ? agentBlocker(a.id, cli, disabledAgents) : "";
                      const st = cli?.agents.find((c) => c.id === a.id)?.status;
                      return (
                        <option key={a.id} value={a.id}>
                          {a.name}{why ? ` · ${why}` : st === "loginRequired" ? ` · ${STATUS_LABEL[st]}` : ""}
                        </option>
                      );
                    })}
                  </select>
                </span>
              </label>
              <label className="field">
                <span className="field-label">권한</span>
                <select value={perm} disabled={busy} onChange={(e) => setPerm(e.target.value)}>
                  {permissionsFor(adapter).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="field-label">모델</span>
                <ModelSelect agent={adapter} value={model} disabled={busy} onChange={setModel} />
              </label>
            </div>
            {permNow.warn && <p className="field-hint" data-warn>{permNow.hint}</p>}
            {rows.length > 1 && (
              <Choice label="에이전트 수" value={each ? "each" : "one"} disabled={busy} onChange={(v) => setEach(v === "each")} options={[["each", `${what}마다`], ["one", "하나로"]]} />
            )}
            <Choice
              label="워크트리"
              value={place}
              disabled={busy}
              onChange={setPlace}
              options={[["new", "새 워크트리"], ["folder", "기존 워크트리"]]}
              off={folders.length ? undefined : "folder"}
            />
            {place === "new" ? (
              <div className="field-row">
                {oneBranch && (
                  <label className="field">
                    <span className="field-label">새 브랜치</span>
                    <input value={branch} disabled={busy} aria-invalid={taken || undefined} onChange={(e) => setTyped(e.target.value)} />
                    {taken && <span className="field-hint" data-err>이미 있는 브랜치예요</span>}
                  </label>
                )}
                {kind === "issue" && (
                  <label className="field">
                    <span className="field-label">기준 브랜치</span>
                    <BranchSelect branches={branches} value={base} onChange={setBase} disabled={busy} />
                  </label>
                )}
                <label className="field">
                  <span className="field-label">상위 에이전트</span>
                  <select value={parent} disabled={busy} onChange={(e) => setParent(e.target.value)}>
                    <option value="">없음</option>
                    {agents.filter((w) => !w.here).map((w) => (
                      <option key={w.path} value={w.path}>{nameOf(w)}</option>
                    ))}
                  </select>
                </label>
              </div>
            ) : (
              <label className="field">
                <span className="field-label">워크트리</span>
                <select value={folder} disabled={busy} onChange={(e) => setFolder(e.target.value)}>
                  {folders.map((w) => (
                    <option key={w.path} value={w.path}>{samePath(w.path, root) ? `프로젝트 폴더 · ${w.branch}` : `${w.name ?? w.branch} · ${w.branch}`}</option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {plan.to === "new" && blocker && <div className="dialog-error" role="alert">{blocker}</div>}
        {err && <div className="dialog-error" role="alert"><span className="wrap">{err}</span></div>}
        <div className="dialog-foot">
          <button type="submit" className="primary" disabled={!can}>
            {busy ? "시작하는 중…" : "시작"}
            {!busy && <kbd className="keycap">Ctrl ↵</kbd>}
          </button>
        </div>
      </form>
    </div>
  );
}

/** A labelled 2-way choice (`.seg`); `off`: the option that can't be picked now. */
export function Choice<T extends string>({ label, value, options, onChange, disabled, off }: {
  label: ReactNode;
  value: T;
  options: Array<[T, string]>;
  onChange: (v: T) => void;
  disabled?: boolean;
  off?: T;
}) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <span className="seg" role="radiogroup" aria-label={typeof label === "string" ? label : undefined}>
        {options.map(([id, name]) => (
          <button key={id} type="button" role="radio" aria-checked={value === id} data-on={value === id || undefined} disabled={disabled || off === id} onClick={() => onChange(id)}>
            {name}
          </button>
        ))}
      </span>
    </div>
  );
}
