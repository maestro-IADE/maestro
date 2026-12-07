import { useEffect, useRef, useState } from "react";
import { ipc } from "./ipc";
import { isLightTheme, useSettings } from "./settings";
import { useStore, type TermTab } from "./store";
import { useTermState, type TermRunning } from "./termState";

/**
 * A terminal's name where it shows (its card, its tab). While it is being renamed (`useTermState.renaming`) it is a
 * field: Enter or leaving it keeps the name, Esc or an empty one keeps the old. `dblclick`: a double click renames.
 */
export function TermName({ tab, className, dblclick }: { tab: TermTab; className?: string; dblclick?: boolean }) {
  const editing = useTermState((s) => s.renaming === tab.id);
  const [text, setText] = useState(tab.name);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) return;
    setText(tab.name);
    requestAnimationFrame(() => field.current?.select());
  }, [editing, tab.name]);
  if (!editing)
    return (
      <span
        className={className}
        onDoubleClick={
          dblclick
            ? (e) => {
                e.stopPropagation();
                useTermState.getState().setRenaming(tab.id);
              }
            : undefined
        }
      >
        {tab.name}
      </span>
    );
  const done = (keep: boolean) => {
    if (useTermState.getState().renaming !== tab.id) return;
    if (keep) useStore.getState().renameTerm(tab.id, text);
    useTermState.getState().setRenaming(null);
  };
  return (
    <input
      ref={field}
      className="term-name-edit"
      value={text}
      aria-label="터미널 이름"
      spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") done(true);
        if (e.key === "Escape") done(false);
      }}
      onBlur={() => done(true)}
    />
  );
}

// a program's icon in Material Icon Theme (served at /file-icons/material/, vite.config.ts), by the name main.rs
// `term_running` gives it; others get the console's
const PROGRAM_ICON: Record<string, string> = {
  npm: "npm",
  npx: "npm",
  pnpm: "pnpm",
  yarn: "yarn",
  bun: "bun",
  deno: "deno",
  node: "nodejs",
  python: "python",
  python3: "python",
  py: "python",
  pip: "python",
  uv: "python",
  cargo: "rust",
  rustc: "rust",
  go: "go",
  docker: "docker",
  git: "git",
  pwsh: "powershell",
  powershell: "powershell",
};
const LIGHT = new Set(["pnpm", "bun", "deno"]);

/** A terminal's icon: the program running in it, else its shell's; the console's until it is known. */
export function TermIcon({ running, size = 16 }: { running: TermRunning | undefined; size?: number }) {
  const light = useSettings((s) => isLightTheme(s.theme));
  const by = running?.program ?? running?.shell ?? "";
  const icon = PROGRAM_ICON[by] ?? "console";
  const src = `/file-icons/material/${icon}${light && LIGHT.has(icon) ? "_light" : ""}.svg`;
  return <img className="term-icon" src={src} width={size} height={size} alt="" aria-hidden draggable={false} />;
}

/** Reads what terminals `ids` run every 2 s while mounted (main.rs `term_running`), into `useTermState.running`. */
export function useTermRunning(ids: string[]) {
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    let stop = false;
    let timer: number | undefined;
    const tick = () =>
      ipc
        .termRunning(key.split(","))
        .then((got) => !stop && useTermState.getState().setRunning(got))
        .catch(() => {})
        .finally(() => {
          if (!stop) timer = window.setTimeout(tick, 2000);
        });
    void tick();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [key]);
}
