import { create } from "zustand";
import { persist } from "zustand/middleware";
import { VOICE_DEFAULTS, type VoicePrefs } from "./voiceModel";

/**
 * 설정 → 음성's values, kept on this computer in their own localStorage entry (`maestro.voice`), apart from
 * `maestro.settings` so voice input adds keys without touching the shared settings record.
 */
export const useVoice = create<VoicePrefs & { set: (p: Partial<VoicePrefs>) => void }>()(
  persist((set) => ({ ...VOICE_DEFAULTS, set }), { name: "maestro.voice", version: 1 }),
);

// another window changed them (설정 → 음성 there, or `maestro settings set` through the main window): read them
// again, so this window's dictation uses them and its next change doesn't write its old values back
if (typeof window !== "undefined") window.addEventListener("storage", (e) => e.key === "maestro.voice" && void useVoice.persist.rehydrate());

/** For `maestro settings get`: the voice values as `voice.<name>` keys (the cloud key is never among them). */
export function voiceMirror(): Record<string, unknown> {
  const { set: _set, ...p } = useVoice.getState();
  return Object.fromEntries(Object.entries(p).map(([k, v]) => [`voice.${k}`, v]));
}

/** For `maestro settings set voice.<name> <value>`: true when the key was a voice one and was applied. */
export function applyVoiceSetting(key: string, value: unknown): boolean {
  if (!key.startsWith("voice.")) return false;
  const name = key.slice("voice.".length);
  if (!(name in VOICE_DEFAULTS)) return false;
  useVoice.getState().set({ [name]: value } as Partial<VoicePrefs>);
  return true;
}
