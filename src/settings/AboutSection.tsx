import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import { useEffect, useState } from "react";
import { IS_WINDOW } from "../store";
import { offerUpdate } from "../UpdateNotice";
import { keys, SHORTCUTS, type ShortcutId } from "../shortcuts";
import { Group, Row } from "./parts";
import { daemonLine, stopsWhat, type DaemonState } from "./daemonText";
import { VOICE_KEYS } from "../voice/voiceModel";

// where a shortcut works, when that isn't simply "anywhere outside a terminal" (shortcuts.ts `scope`)
const WHERE: Partial<Record<ShortcutId, string>> = { rename: "사이드바 목록에서" };

/**
 * 정보: the installed version and a manual update check (a found update opens the main window's top bar popover,
 * UpdateNotice.tsx, also when settings is open in a pop-out window).
 */
export function AboutSection() {
  const [version, setVersion] = useState("");
  const [state, setState] = useState<{ kind: "idle" | "checking" | "latest" } | { kind: "found"; version: string } | { kind: "failed"; message: string }>({ kind: "idle" });
  useEffect(() => void getVersion().then(setVersion).catch(() => {}), []);
  const run = () => {
    setState({ kind: "checking" });
    check()
      .then((u) => {
        if (!u) return setState({ kind: "latest" });
        setState({ kind: "found", version: u.version });
        offerUpdate(u, IS_WINDOW);
      })
      .catch((e) => setState({ kind: "failed", message: String(e) }));
  };
  const line =
    state.kind === "checking" ? "확인하는 중…"
    : state.kind === "latest" ? "최신 버전이에요"
    : state.kind === "found" ? `새 버전 v${state.version}이 있어요`
    : state.kind === "failed" ? `확인하지 못했어요: ${state.message}`
    : undefined;
  return (
    <>
      <Group title="버전">
        <Row label={`Maestro ${version ? `v${version}` : ""}`} desc={line}>
          <button className="primary" disabled={state.kind === "checking"} onClick={run}>업데이트 확인</button>
        </Row>
        <DaemonRow />
      </Group>
    </>
  );
}

/**
 * 데몬: its version and, when it's another than the app's, whether it waits to be swapped; "지금 다시 시작" swaps it
 * now, asking a second press first when something works in it.
 */
function DaemonRow() {
  const [d, setD] = useState<DaemonState | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = () => void invoke<DaemonState>("daemon_state").then(setD).catch((e) => setError(String(e)));
  useEffect(load, []);
  if (!d) return null;
  const stops = stopsWhat(d);
  const restart = () => {
    if (stops && !sure) return setSure(true);
    setBusy(true);
    setError("");
    invoke<DaemonState>("daemon_restart_now")
      .then(setD)
      .catch((e) => setError(String(e)))
      .finally(() => {
        setBusy(false);
        setSure(false);
      });
  };
  const desc = error ? `다시 시작하지 못했어요: ${error}` : sure ? `${stops}. 한 번 더 누르면 다시 시작해요` : daemonLine(d);
  return (
    <Row label={`데몬${d.version ? ` v${d.version}` : ""}`} desc={desc}>
      {d.running && d.version !== d.app && (
        <button className={sure ? "danger" : undefined} disabled={busy} onClick={restart}>
          {busy ? "다시 시작하는 중…" : "지금 다시 시작"}
        </button>
      )}
    </Row>
  );
}

/** 단축키: the app's shortcuts, read from the one table (shortcuts.ts). */
export function ShortcutsSection() {
  return (
    <Group>
      {SHORTCUTS.map((s) => (
        <Row key={s.id} label={s.label} desc={WHERE[s.id]}>
          <kbd className="keycap">{keys(s.keys)}</kbd>
        </Row>
      ))}
      {/* (the voice pill listens for it itself: hold and auto need the key's release, voice/DictationPill.tsx) */}
      <Row label="받아쓰기" desc="터미널 안에서도 · 설정 → 음성에서 켜면">
        <kbd className="keycap">{keys(VOICE_KEYS)}</kbd>
      </Row>
    </Group>
  );
}
