import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Mic, X } from "../icons";
import { cancelDictation, dictating, finishDictation, startDictation, useDictation } from "./dictation";
import { useVoice } from "./voiceSettings";
import { HOLD_MS, isVoiceKey, tail } from "./voiceModel";

/**
 * The dictation pill (docs/features/ui/voice-input.md): while dictating, just above the chat composer it types into
 * (centred on it), or inside the bottom of a terminal; bottom centre of the window when there's no target, the words put in so far and a
 * "…" for the phrase still being spoken or read, with 끝내기 and 취소. Also listens for the shortcut
 * (Ctrl+Shift+Space) by the 모드 set: 토글, 누르고 있기, 자동. Mounted once per window, in Workspace.
 */
export function DictationPill() {
  const { state, pending, said, for: el } = useDictation();
  const down = useRef(0);
  const place = usePlace(state === "idle" ? null : el);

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
    <div className="voice-pill" role="status" aria-live="polite" data-state={state} style={place}>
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

/** Where the pill sits for `el`, kept in step as it grows or moves: centred on it, 8px above a composer (it holds a
 * textarea) or 12px inside a terminal's bottom edge, kept inside the window. None: the stylesheet's bottom centre. */
function usePlace(el: HTMLElement | null): CSSProperties | undefined {
  const [place, setPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!el) return setPlace(undefined);
    const update = () => {
      if (!el.isConnected) return setPlace(undefined);
      const r = el.getBoundingClientRect();
      const above = !!el.querySelector("textarea");
      const bottom = above ? window.innerHeight - r.top + 8 : window.innerHeight - r.bottom + 12;
      const left = Math.min(Math.max(r.left + r.width / 2, 16), window.innerWidth - 16);
      setPlace({ left, bottom: Math.min(Math.max(bottom, 8), window.innerHeight - 48) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [el]);
  return place;
}
