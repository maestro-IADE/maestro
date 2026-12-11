// 음성 입력's settings and the pure parts of dictation (docs/features/ui/voice-input.md). No React, no Tauri, so
// scripts/voice-check.ts can test it. The store itself is voiceSettings.ts.

/** 침묵 후 멈춤, seconds (0 = 끔) */
export const SILENCE = [
  [30, "30초"],
  [60, "1분"],
  [120, "2분"],
  [0, "끔"],
] as const;
export type Silence = (typeof SILENCE)[number][0];

/** 모드: 토글 (press to start, again to finish), 누르고 있기 (talk while held), 자동 (held: hold; tapped: toggle) */
export const MODES = [
  ["toggle", "토글"],
  ["hold", "누르고 있기"],
  ["auto", "자동"],
] as const;
export type VoiceMode = (typeof MODES)[number][0];

export const LANGS = [
  ["ko", "한국어"],
  ["en", "English"],
  ["ja", "日本語"],
  ["zh", "中文"],
  ["auto", "자동 감지"],
] as const;

/** the dictation shortcut (free in shortcuts.ts and termKeys.ts) */
export const VOICE_KEYS = "Ctrl+Shift+Space";
export const isVoiceKey = (e: { code: string; key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }) =>
  (e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.code === "Space" || e.key === " ");
/** 자동: a press held this long is a hold (release finishes); shorter is a tap (toggle) */
export const HOLD_MS = 400;

export type VoicePrefs = {
  enabled: boolean;
  /** the microphone's name; "" = the system default */
  device: string;
  silence: Silence;
  mode: VoiceMode;
  lang: string;
  /** an on-device model id (voice/models.rs), or "cloud" */
  model: string;
  /** 어휘: words it should expect, one per line */
  vocab: string;
  /** AI 정리: each phrase tidied by the assistant model before it goes in (asked before turning on) */
  cleanup: boolean;
  cloudUrl: string;
  cloudModel: string;
};

export const VOICE_DEFAULTS: VoicePrefs = { enabled: false, device: "", silence: 60, mode: "toggle", lang: "ko", model: "", vocab: "", cleanup: false, cloudUrl: "", cloudModel: "" };

/**
 * The keys `maestro settings get|set` offers for 음성 (what a person sets in 설정 → 음성, an agent can set by
 * command). `values` lists what a key takes; a key without it takes any text. The cloud key isn't one: it is never
 * read back.
 */
export const VOICE_SETTING_KEYS: { key: `voice.${keyof VoicePrefs}`; label: string; values?: readonly (string | number | boolean)[] }[] = [
  { key: "voice.enabled", label: "받아쓰기", values: [true, false] },
  { key: "voice.device", label: "마이크" },
  { key: "voice.silence", label: "침묵 후 멈춤 (초)", values: SILENCE.map(([v]) => v) },
  { key: "voice.mode", label: "모드", values: MODES.map(([v]) => v) },
  { key: "voice.lang", label: "언어", values: LANGS.map(([v]) => v) },
  { key: "voice.model", label: "음성 모델", values: ["sensevoice", "whisper-tiny", "parakeet", "cloud"] },
  { key: "voice.cleanup", label: "AI 정리", values: [true, false] },
  { key: "voice.vocab", label: "어휘" },
  { key: "voice.cloudUrl", label: "전사 주소" },
  { key: "voice.cloudModel", label: "전사 모델" },
];

/**
 * A phrase put into a text box's value at the caret (replacing a selection), a space between it and words around it
 * (not before punctuation, not at a line's start). Answers the new value and where the caret goes.
 */
export function insertPhrase(value: string, start: number, end: number, phrase: string): { value: string; caret: number } {
  const p = phrase.trim();
  if (!p) return { value, caret: end };
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !/\s$/.test(before) && !/^[.,!?;:)\]}…。，、！？]/.test(p) ? " " : "";
  const trail = after && !/^\s/.test(after) && !/^[.,!?;:)\]}…。，、！？]/.test(after) ? " " : "";
  const ins = lead + p + trail;
  return { value: before + ins + after, caret: before.length + lead.length + p.length };
}

const fold = (s: string) => s.toLowerCase().replace(/[\s\-_.]/g, "");
const TRAIL = /[.,!?;:)\]}…。，、！？]+$/;
const HANGUL_TAIL = /^[가-힣]*$/;

/** An identifier: lower case and an upper case letter past the first (useEffect, TypeScript, GitHub, iOS). */
const isIdent = (w: string) => /[a-z]/.test(w) && /[A-Z]/.test(w.slice(1));

/**
 * 어휘 for every model: words heard apart or in another case, written as given. Careful with ordinary words, since
 * many terms are spelled like them (setup / set up, login / log in, Go / go, IT / it):
 * - several heard words become one (up to four, matched without case, spaces, - _ or .) only for an identifier in a
 *   Korean phrase: "use effect 고쳐" → "useEffect 고쳐"; "set up" stays, and so does English "we use state machines"
 *   (React's useX hooks read as plain English there; cloud transcription and AI 정리 get the words as hints).
 * - one heard word is respelled when it is an identifier ("useeffect"), carries a Korean particle ("pr을" →
 *   "PR을"), or sits in a Korean phrase ("pr 열어 줘" → "PR 열어 줘"); in an English phrase "go" and "it" stay.
 * A Korean particle right after it stays. Words of one letter are left alone.
 */
export function applyVocab(text: string, vocab: string): string {
  const words = vocab.split("\n").map((w) => w.trim()).filter((w) => fold(w).length >= 2);
  if (!words.length || !text.trim()) return text;
  const korean = /[가-힣]/.test(text);
  const toks = text.split(/(\s+)/); // words at even places, the spaces between at odd
  for (let i = 0; i < toks.length; i += 2) {
    let done = false;
    for (let n = 4; n >= 1 && !done; n--) {
      const end = i + (n - 1) * 2;
      if (end >= toks.length) continue;
      const last = toks[end];
      const trail = last.match(TRAIL)?.[0] ?? "";
      const heard = fold(toks.slice(i, end + 1).filter((_, k) => k % 2 === 0).join("").slice(0, trail ? -trail.length : undefined));
      // (the words before the last must all be part of it: a particle only ever follows in the last one)
      const before = fold(toks.slice(i, end).filter((_, k) => k % 2 === 0).join(""));
      for (const w of words) {
        const f = fold(w);
        if (before.length >= f.length || !heard.startsWith(f) || !HANGUL_TAIL.test(heard.slice(f.length))) continue;
        const tail = heard.slice(f.length);
        if (n > 1 ? !(isIdent(w) && korean) : !(isIdent(w) || tail || korean)) continue;
        toks.splice(i, end - i + 1, w + tail + trail);
        done = true;
        break;
      }
    }
  }
  return toks.join("");
}

/** A download's progress as the model row shows it ("42%"); unknown size: "MB" received. */
export function progressText(done: number, total: number): string {
  if (total > 0) return `${Math.min(100, Math.floor((done / total) * 100))}%`;
  return `${Math.round(done / 1e6)}MB`;
}

/** What the pill shows of the words so far: the last `max` characters, cut at a word. */
export function tail(said: string[], max = 60): string {
  const s = said.join(" ");
  if (s.length <= max) return s;
  const cut = s.slice(s.length - max);
  const sp = cut.indexOf(" ");
  return "…" + (sp > 0 && sp < 15 ? cut.slice(sp + 1) : cut);
}
