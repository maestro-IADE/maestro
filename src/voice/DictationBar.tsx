import { useEffect, useState } from "react";
import { Check, X } from "../icons";
import { cancelDictation, finishDictation, useDictation } from "./dictation";

const BARS = 28;

/**
 * 받아쓰기 in a chat composer (docs/features/ui/voice-input.md): while it listens, the composer's tool row becomes
 * this: a dot, a wave of how loud it is, the time, then 취소 and 끝내기 next to 보내기. In the theme's
 * --mae-status-recording.
 */
export function DictationBar() {
  const { state, pending, level, since } = useDictation();
  const [wave, setWave] = useState<number[]>(() => Array(BARS).fill(0));
  const [now, setNow] = useState(Date.now());
  useEffect(() => setWave((w) => [...w.slice(1), state === "listening" ? level : 0]), [level, state]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const sec = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  const note = state === "loading" ? "준비 중…" : state === "finishing" ? "마무리 중…" : pending ? "…" : "";
  return (
    <>
      <span className="dict-bar" role="status" aria-live="polite" data-state={state}>
        <span className="dict-dot" aria-hidden />
        {state === "loading" ? null : (
          <span className="dict-wave" aria-hidden>
            {wave.map((v, i) => (
              <i key={i} style={{ height: `${3 + Math.round(v * 13)}px` }} />
            ))}
          </span>
        )}
        <span className="dict-time">{`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`}</span>
        {note && <span className="dict-note">{note}</span>}
      </span>
      <span className="spacer" />
      <button className="composer-btn plain" title="취소 (Esc)" aria-label="받아쓰기 취소" onClick={cancelDictation}>
        <X size={16} />
      </button>
      <button className="composer-btn dict-done" title="끝내기" aria-label="받아쓰기 끝내기" onClick={finishDictation} disabled={state === "finishing"}>
        <Check size={16} />
      </button>
    </>
  );
}
