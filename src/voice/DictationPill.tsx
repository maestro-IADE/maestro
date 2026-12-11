import { useEffect, useRef } from "react";
import { Mic, X } from "../icons";
import { cancelDictation, dictating, finishDictation, startDictation, useDictation } from "./dictation";
import { useVoice } from "./voiceSettings";
import { HOLD_MS, isVoiceKey, tail } from "./voiceModel";

/**
 * The dictation pill (docs/features/ui/voice-input.md): bottom centre while dictating, the words put in so far and a
 * "…" for the phrase still being spoken or read, with 끝내기 and 취소. Also listens for the shortcut
 * (Ctrl+Shift+Space) by the 모드 set: 토글, 누르고 있기, 자동. Mounted once per window, in Workspace.
 */
export function DictationPill() {
  const { state, pending, said } = useDictation();
  const down = useRef(0);

  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (!isVoiceKey(e) || !useVoice.getState().enabled) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (dictating()) {
        down.current = 0;
        return finishDictation();
      }
      down.current = Date.now();
      void startDictation(document.activeElement as HTMLElement | undefined);
    };
    const onUp = (e: KeyboardEvent) => {
      if (!down.current || !(e.code === "Space" || e.key === " " || e.key === "Shift" || e.key === "Control" || e.key === "Meta")) return;
      const held = Date.now() - down.current;
      down.current = 0;
      const mode = useVoice.getState().mode;
      if (mode === "hold" || (mode === "auto" && held >= HOLD_MS)) finishDictation();
    };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
    };
  }, []);

  if (state === "idle") return null;
  const words = tail(said);
  return (
    <div className="voice-pill" role="status" aria-live="polite" data-state={state}>
      <span className="voice-dot" aria-hidden />
      <span className="voice-words">
        {state === "loading" ? <span className="muted">준비 중…</span> : words ? <span>{words}</span> : !pending && <span className="muted">말하세요</span>}
        {pending && <span className="voice-pending muted"> …</span>}
      </span>
      <button className="voice-done" title="끝내기" onClick={finishDictation} disabled={state === "finishing"}>
        <Mic size={13} />
        {state === "finishing" ? "마무리 중" : "끝내기"}
      </button>
      <button className="icon" title="취소" aria-label="취소" onClick={cancelDictation}>
        <X size={14} />
      </button>
    </div>
  );
}
