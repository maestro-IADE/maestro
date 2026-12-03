import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AGENTS, AgentLogo, agentLabel, agentUsable, defaultAgentOf, permissionFor, permissionsFor, sharesFolder, useModels } from "./agents";
import { addAgentNow } from "./agentActions";
import { Check } from "./icons";
import { isImeComposing } from "./ime";
import { useSettings } from "./settings";
import { useStore, type AddAgentTarget } from "./store";
import { place } from "./ui/Menu";

/**
 * 에이전트 추가 (docs/features/worktrees/create-worktree.md "에이전트 추가"): one more agent in a worktree that has one
 * already. A small panel in the menu's look, where the menu item or the inner tab row's "+" was pressed: the kind,
 * the model, the permission mode and a name, then 추가. Not the new agent dialog: that one is built around a new
 * worktree (할 일, a branch, its base), and none of it applies to a folder that is already there.
 *
 * Only the kinds that can share a folder and can be used now are offered (Antigravity keeps one conversation per
 * folder). An empty name is the backend's to give: the kind's name, numbered when taken. Closes like a menu: Esc, a
 * press or the wheel outside, the window losing the focus or resizing; a refused add (a name taken) stays open and
 * says why in a toast.
 */
export function AddAgentPopup({ target, onClose }: { target: AddAgentTarget; onClose: () => void }) {
  const cli = useStore((s) => s.cli);
  const { defaultAgent, defaultPermission, disabledAgents } = useSettings();
  const kinds = AGENTS.filter((a) => sharesFolder(a.id) && agentUsable(a.id, cli, disabledAgents));
  // the kind: the one picked here or by the "+", else the one new agents start with when it can share a folder, else
  // the first. Worked out on every render: which kinds can be used is known only once the CLIs were looked up
  const [picked, setPicked] = useState(target.adapterId ?? "");
  const usual = defaultAgentOf(defaultAgent, cli, disabledAgents);
  const offered = (id: string) => kinds.some((a) => a.id === id);
  const agent = offered(picked) ? picked : offered(usual) ? usual : (kinds[0]?.id ?? "");
  const [model, setModel] = useState(""); // "" = the default (settings' model for this kind, else the CLI's)
  // (the mode picked, as far as this kind takes it)
  const [wanted, setWanted] = useState(defaultPermission);
  const perm = permissionFor(agent, wanted);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const models = useModels(agent);
  const setAgent = (id: string) => {
    setPicked(id);
    setModel("");
  };

  const box = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  // as a menu (ui/Menu.tsx `place`): at the point, kept inside the window; measured before paint, and again when the
  // kinds arrive and the panel grows
  useLayoutEffect(() => {
    const el = box.current;
    if (el) setPos(place(target.at, el.offsetWidth, el.offsetHeight));
  }, [kinds.length]);

  // (the add may come back after the popup closed, or after another one opened: only its own close is its to call)
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    const before = document.activeElement as HTMLElement | null;
    (nameRef.current ?? box.current)?.focus({ preventScroll: true });
    const inside = (t: EventTarget | null) => t instanceof Node && !!box.current?.contains(t);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const onDown = (e: PointerEvent) => !inside(e.target) && onClose();
    const onWheel = (e: Event) => !inside(e.target) && onClose();
    // (a select's own list, while open, may hold the focus outside the page: that is not the user leaving)
    const onBlur = () => !(document.activeElement instanceof HTMLSelectElement && inside(document.activeElement)) && onClose();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("wheel", onWheel, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onClose);
    return () => {
      live.current = false;
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onClose);
      if (before?.isConnected && inside(document.activeElement)) before.focus({ preventScroll: true });
    };
  }, []);

  const submit = async () => {
    if (busy || !agent) return;
    setBusy(true);
    try {
      await addAgentNow(target.root, target.folder, agent, { name: name.trim(), model, permissionMode: perm });
      if (live.current) onClose();
    } catch (e) {
      // refused (the name is taken, the folder's first agent is gone…): the backend's words, and the popup stays
      useStore.getState().setError(e);
      if (live.current) setBusy(false);
    }
  };

  return (
    <div
      ref={box}
      className="menu add-agent nodrag nopan nowheel"
      role="dialog"
      aria-label="에이전트 추가"
      tabIndex={-1}
      style={{ left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? undefined : "hidden" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {kinds.length === 0 ? (
        <div className="menu-heading">쓸 수 있는 에이전트가 없어요</div>
      ) : (
        <>
          <div role="listbox" aria-label="에이전트" className="add-agent-kinds">
            <div className="menu-heading">에이전트</div>
            {kinds.map((a) => (
              <button key={a.id} type="button" role="option" aria-selected={a.id === agent} className="menu-item" disabled={busy} onClick={() => setAgent(a.id)}>
                <span className="menu-icon" aria-hidden><AgentLogo id={a.id} size={14} /></span>
                <span className="menu-label ellipsis">{a.name}</span>
                <span className="menu-icon" aria-hidden>{a.id === agent && <Check size={14} />}</span>
              </button>
            ))}
          </div>
          <hr className="menu-sep" />
          <label className="add-agent-field">
            <span>모델</span>
            <select value={model} disabled={busy || !models} onChange={(e) => setModel(e.target.value)}>
              <option value="">기본</option>
              {models?.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </label>
          <label className="add-agent-field">
            <span>권한</span>
            <select value={perm} disabled={busy} onChange={(e) => setWanted(e.target.value)}>
              {permissionsFor(agent).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </label>
          <label className="add-agent-field">
            <span>이름</span>
            <input
              ref={nameRef}
              value={name}
              maxLength={60}
              placeholder={agentLabel(agent)}
              // (not disabled while adding: a disabled field drops the focus, and a refused add goes on here)
              readOnly={busy}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || isImeComposing(e)) return;
                e.preventDefault();
                void submit();
              }}
            />
          </label>
          <button type="button" className="primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "추가하는 중…" : "추가"}
          </button>
        </>
      )}
    </div>
  );
}
