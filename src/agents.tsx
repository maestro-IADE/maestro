import { useEffect, useState } from "react";
import { ipc } from "./ipc";
import type { AgentDef, Branch, CliAgentStatus, CliStatus, ModelChoice } from "./types";

// The agent catalog and the small pieces every screen that names or picks an agent shares (moved out of
// NewAgentDialog.tsx so the sidebar, settings, cards and tabs don't import a dialog).

// Brand marks: Claude, OpenAI, GitHub Copilot and Mistral from simple-icons (CC0); Grok, Kimi, OpenCode and pi from
// LobeHub icons (MIT); Antigravity from the gradient mark its app ships. Droid and Hermes: Maestro's own simple marks.
const LOGOS = import.meta.glob<string>("./assets/agents/*", { eager: true, import: "default" });

/** The backend's agent catalog (catalog.rs), loaded once before the first render (main.tsx). */
export let AGENTS: AgentDef[] = [];
export async function loadAgents() {
  AGENTS = await ipc.agentCatalog();
}

export const agentDef = (id?: string) => AGENTS.find((a) => a.id === id);

/** Agents whose mark is white: it turns dark on a light theme when it has no dark tile behind it. */
const MONO = new Set(["codex", "opencode", "pi", "copilot", "grok", "kimi", "droid", "hermes"]);

/** Can run as a worktree agent now (has a runtime). */
export const agentLaunchable = (id?: string) => !!agentDef(id)?.runtimes.length;

/** Runs in the chat view only, with no terminal view (Codex for now): it always shows the chat. */
export const chatOnly = (id?: string) => {
  const d = agentDef(id);
  return !!d && d.runtimes.length > 0 && !d.runtimes.includes("pty");
};

/** What runs an agent's chat, for tooltips ("채팅: …"). */
export const chatEngine = (id?: string) =>
  id === "codex" ? "Codex app-server" : id === "pi" ? "pi rpc" : id === "claude-code" ? "Claude Agent(ACP)" : `${agentLabel(id)}(ACP)`;

export const agentLabel = (id?: string) => agentDef(id)?.name ?? id ?? "";

/**
 * An agent's mark. By default it sits on a dark rounded tile with a hairline border (styles.css `.agent-logo-tile`),
 * the same on every theme and background; `bare` gives the mark alone, cut out (inside the chat box's round button).
 */
export const AgentLogo = ({ id, size = 16, bare }: { id?: string; size?: number; bare?: boolean }) => {
  const a = agentDef(id);
  const src = a && LOGOS[`./assets/agents/${a.logo}`];
  if (!src) return null;
  // a white mark (Codex) turns dark on a light theme when it has no dark tile behind it
  if (bare) return <img className="agent-logo" data-mono={MONO.has(a.id) || undefined} src={src} width={size} height={size} alt="" />;
  const mark = Math.round(size * 0.72);
  return (
    <span className="agent-logo agent-logo-tile" style={{ width: size, height: size }}>
      <img src={src} width={mark} height={mark} alt="" />
    </span>
  );
};

/** 미설치 / 버전 낮음 / 로그인 필요 / 준비됨 */
export const STATUS_LABEL: Record<CliAgentStatus, string> = { missing: "설치 필요", tooOld: "버전 낮음", loginRequired: "로그인 필요", ready: "준비됨" };

/**
 * Can be picked for a new worktree: launchable, installed in a version that works, and not switched off in
 * settings. A login that looks missing doesn't block (it's read from files and can be wrong); the start says so.
 */
export const agentUsable = (id: string, cli: CliStatus | null, disabled: string[]) => {
  const st = cli?.agents.find((c) => c.id === id)?.status;
  return agentLaunchable(id) && (st === "ready" || st === "loginRequired") && !disabled.includes(id);
};

/** A permission mode as the UI names it: the full name, the agent header chip's short one, and what it means. */
export type Permission = { id: string; label: string; short: string; hint: string; warn?: boolean };

/**
 * Every permission mode by its id (docs/features/ui/terms.md "권한 모드"): its name and the short one an agent
 * header's chip shows. `warn`: drawn in the warning colour (모두 허용).
 */
export const PERMISSION_NAMES: Record<string, Omit<Permission, "id">> = {
  default: { label: "매번 묻기", short: "매번 묻기", hint: "파일 수정과 명령 실행을 모두 승인 카드로 물어봐요" },
  acceptEdits: { label: "파일 수정 자동 허용", short: "수정 자동", hint: "파일 수정은 묻지 않고 허용해요. 명령 실행 등 다른 도구는 승인 카드로 물어봐요" },
  auto: { label: "자동 판단", short: "자동 판단", hint: "에이전트가 안전하다고 판단한 작업은 묻지 않아요" },
  bypassPermissions: { label: "모두 허용 (주의)", short: "모두 허용", hint: "묻지 않고 모든 도구를 실행해요. 작업 폴더 밖 파일도 바뀔 수 있어요", warn: true },
  plan: { label: "계획만", short: "계획만", hint: "파일을 바꾸지 않고 계획만 세워요" },
};

/** A mode by its id; one this build doesn't name shows as its id. */
export const permissionOf = (id: string): Permission => ({ id, ...(PERMISSION_NAMES[id] ?? { label: id, short: id, hint: "" }) });

/** A reasoning level as the UI names it (catalog.rs `efforts`; Claude Code's `--effort`). */
export const EFFORT_NAMES: Record<string, string> = { off: "끔", minimal: "최소", low: "낮음", medium: "중간", high: "높음", xhigh: "매우 높음", max: "최대" };
export const effortLabel = (id: string) => EFFORT_NAMES[id] ?? id;

/**
 * auto (agent.rs `suggest_level`, docs/features/agents/auto-toggle.md): on, the agent uses Maestro's own ways (canvas
 * questions, view blocks, what its 정보량 draws) without offering them first; off, it offers them at big steps.
 * Saved as the agent's `suggest`: "auto" = on.
 */
export const autoOn = (suggest?: string | null): boolean => suggest === "auto";
/** auto's tooltip (the dialogs' switch, the 권한 panel's row) */
export const AUTO_TITLE = "Maestro 방식을 묻지 않고 바로 써요";

/**
 * 정보량, from words to pictures (agent.rs `INFO_LEVELS`, docs/features/agents/info-level.md): how much of what the
 * agent explains it shows as pictures. Apart from auto, which is about offering Maestro's ways first or not.
 */
export const INFO_NAMES: Record<string, string> = { text: "텍스트", visual: "시각", both: "텍스트+시각", max: "시각 max" };
/** The 정보량 an agent works with (the backend always says it: `agent::info_of`); unknown is 시각. */
export const infoOf = (id?: string | null): string => (id && INFO_NAMES[id] ? id : "visual");
export const INFO_LEVELS = Object.keys(INFO_NAMES);

/** Every permission mode, in picker order (an agent takes only some of them: `permissionsFor`). */
export const PERMISSIONS: Permission[] = Object.keys(PERMISSION_NAMES).map(permissionOf);

/**
 * The modes agent `id` takes, in its catalog order (catalog.rs `permission_modes`): Antigravity has no 매번 묻기.
 * An agent the catalog doesn't know gets the whole list (the backend refuses what it can't take).
 */
export const permissionsFor = (id?: string): Permission[] => {
  const modes = agentDef(id)?.permissionModes;
  return modes?.length ? modes.map(permissionOf) : PERMISSIONS;
};

/** `wanted` if agent `id` takes it, else 파일 수정 자동 허용, else its first mode (a default that doesn't fit the agent). */
export const permissionFor = (id: string | undefined, wanted: string): string => {
  const list = permissionsFor(id);
  return (list.find((p) => p.id === wanted) ?? list.find((p) => p.id === "acceptEdits") ?? list[0])?.id ?? wanted;
};

/** The agent new agents start with: the settings' default when it can be used, else ("auto") the first usable one. */
export const defaultAgentOf = (defaultAgent: string, cli: CliStatus | null, disabled: string[]) =>
  agentUsable(defaultAgent, cli, disabled) ? defaultAgent : (AGENTS.find((a) => agentUsable(a.id, cli, disabled))?.id ?? AGENTS[0]?.id ?? "");

/**
 * Why agent `id` can't be picked for a new agent ("" when it can): not launchable yet, switched off, or its CLI
 * missing or too old. A login that looks missing doesn't block (see `agentUsable`).
 */
export const agentBlocker = (id: string, cli: CliStatus | null, disabled: string[]): "" | "준비 중" | "꺼 둠" | "설치 필요" | "버전 낮음" => {
  if (!agentLaunchable(id)) return "준비 중";
  if (disabled.includes(id)) return "꺼 둠";
  const st = cli?.agents.find((c) => c.id === id)?.status;
  return st === "missing" ? "설치 필요" : st === "tooOld" ? "버전 낮음" : "";
};

/**
 * An agent's models, asked once per run of the app (the message box's chip: it may not start a CLI on every mount).
 * All of them, also the ones the pickers don't offer (`listed` false): a chip names whatever the agent was given.
 */
const asked = new Map<string, Promise<ModelChoice[]>>();
export const modelsOnce = (id: string): Promise<ModelChoice[]> => {
  if (!agentDef(id)) return Promise.resolve([]);
  let p = asked.get(id);
  if (!p) {
    p = ipc.agentModels(id);
    asked.set(id, p);
    p.catch(() => asked.delete(id));
  }
  return p;
};

/** A model picker of an agent: `list` (value, name) as offered, `now` the one shown picked, `name` for a chip. */
export type ModelPick = { list: Array<[string, string]>; now: string; name: string; pick: (v: string) => string };

/**
 * `saved` ("" = no model given: the CLI runs its own default) in a picker of `names` (null while loading). There is
 * no "기본" entry: the model the CLI runs then is shown picked. Choosing it again saves "" (it keeps following the
 * CLI), `pick`. When it isn't one of the offered models it comes first under its own name, "자동" when the CLI
 * doesn't say which it is. `base`: the model "" stands for when not the CLI's (the 보조 모델's own).
 */
export function modelPick(names: ModelChoice[] | null, saved: string, base?: string): ModelPick {
  const all = names ?? [];
  const d = base ? (all.find((m) => m.id === base) ?? { id: base, label: base, listed: false, default: true }) : all.find((m) => m.default);
  // (a model saved from before that the list doesn't offer is still listed, as what is picked)
  const list = all.filter((m) => m.listed || (saved !== "" && m.id === saved)).map((m): [string, string] => [m.id, m.label]);
  if (saved && !all.some((m) => m.id === saved)) list.unshift([saved, saved]);
  const inList = !!d && list.some(([v]) => v === d.id);
  if (names && !inList) list.unshift(["", d?.label ?? "자동"]);
  return {
    list,
    now: saved || (inList ? d.id : ""),
    name: saved ? (all.find((m) => m.id === saved)?.label ?? saved) : (d?.label ?? (names ? "자동" : "…")),
    pick: (v) => (inList && v === d.id ? "" : v),
  };
}

/**
 * `saved` effort ("" = none given) in a picker of agent `efforts`, like `modelPick`: no "기본" entry, the effort the
 * model `model` ("" = the CLI's own) then runs at is shown picked, and choosing it saves "". When that isn't known,
 * "자동" comes first.
 */
export function effortPick(names: ModelChoice[] | null, model: string, efforts: readonly string[], saved: string): ModelPick {
  const all = names ?? [];
  const m = model ? all.find((x) => x.id === model) : all.find((x) => x.default);
  const d = m?.effort && efforts.includes(m.effort) ? m.effort : "";
  const list = efforts.map((e): [string, string] => [e, effortLabel(e)]);
  if (saved && !efforts.includes(saved)) list.unshift([saved, effortLabel(saved)]);
  if (!d) list.unshift(["", "자동"]);
  return { list, now: saved || d, name: saved ? effortLabel(saved) : d ? effortLabel(d) : "", pick: (v) => (d && v === d ? "" : v) };
}

/** An agent's models, asked afresh (a dialog: the CLI's own setting may have changed). null while loading. */
export function useModelChoices(id: string) {
  const [models, setModels] = useState<ModelChoice[] | null>(null);
  useEffect(() => {
    setModels(null);
    if (!agentDef(id)) return setModels([]);
    let live = true;
    ipc.agentModels(id).then((m) => live && setModels(m)).catch(() => live && setModels([]));
    return () => {
      live = false;
    };
  }, [id]);
  return models;
}

/** The effort select of the agent settings dialog (`effortPick`) for model `model`. */
export function EffortSelect({ agent, model, value, onChange, disabled }: { agent: string; model: string; value: string; onChange: (effort: string) => void; disabled?: boolean }) {
  const names = useModelChoices(agent);
  const p = effortPick(names, model, agentDef(agent)?.efforts ?? [], value);
  return (
    <select value={p.now} disabled={disabled || !names} onChange={(e) => onChange(p.pick(e.target.value))}>
      {p.list.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select>
  );
}

/** The model select of the dialogs and settings (`modelPick`): `value` "" = the CLI's own (or `base`). */
export function ModelSelect({ agent, value, onChange, base, disabled, label, selectRef }: {
  agent: string;
  value: string;
  onChange: (model: string) => void;
  base?: string;
  disabled?: boolean;
  label?: string;
  selectRef?: React.Ref<HTMLSelectElement>;
}) {
  const names = useModelChoices(agent);
  const p = modelPick(names, value, base);
  return (
    <select ref={selectRef} aria-label={label} value={p.now} disabled={disabled || !names} onChange={(e) => onChange(p.pick(e.target.value))}>
      {p.list.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
    </select>
  );
}

/**
 * The repo's branches (local, then remote-only). `pickable`: for checking a branch out, so branches already
 * checked out somewhere are disabled (git refuses them). A value the list doesn't have still shows.
 */
export function BranchSelect({ branches, value, onChange, pickable, disabled, className }: {
  branches: Branch[] | null;
  value: string;
  onChange: (name: string) => void;
  pickable?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const list = branches ?? [];
  return (
    <select className={className} value={value} disabled={!branches || disabled} onChange={(e) => onChange(e.target.value)}>
      {!list.some((b) => b.name === value) && <option value={value}>{branches ? value : "브랜치 읽는 중…"}</option>}
      {list.map((b) => (
        <option key={b.name} value={b.name} disabled={pickable && b.inUse}>
          {b.name}{b.remote ? " · 원격" : ""}{b.inUse ? " · 사용 중" : ""}
        </option>
      ))}
    </select>
  );
}
