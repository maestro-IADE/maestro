import { useEffect, useRef, type RefObject } from "react";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useStore } from "../store";
import { useVoice } from "./voiceSettings";
import { applyVocab, type VoicePrefs } from "./voiceModel";
import { useSettings } from "../settings";

// Dictation (docs/features/ui/voice-input.md): the backend (src-tauri/src/voice) listens and reads; here each phrase
// goes into the place being typed in: a chat composer or a terminal that registered itself as a target. Nothing is
// ever sent: Enter / 보내기 while dictating first waits for the last words (`finishAndWait`).

export type VoiceModelRow = { id: string; label: string; langs: string[]; kind: string; archive: string; mb: number; files: string[]; installed: boolean; downloading: boolean };
export type VoiceTest = { audio: string; text: string; fallback: boolean; error: string | null };

const opts = (p: VoicePrefs) => ({ model: p.model, device: p.device, lang: p.lang, silenceSec: p.silence, cloudUrl: p.cloudUrl, cloudModel: p.cloudModel, vocab: p.vocab });

export const voiceIpc = {
  devices: () => invoke<{ name: string; default: boolean }[]>("voice_devices"),
  models: () => invoke<{ dir: string; models: VoiceModelRow[] }>("voice_models"),
  suggested: (lang: string) => invoke<string>("voice_suggested", { lang }),
  download: (id: string) => invoke<void>("voice_model_download", { id }),
  cancelDownload: (id: string) => invoke<void>("voice_model_cancel", { id }),
  remove: (id: string) => invoke<void>("voice_model_remove", { id }),
  setCloudKey: (key: string) => invoke<void>("voice_cloud_key_set", { key }),
  hasCloudKey: () => invoke<boolean>("voice_cloud_key_has"),
  /** `seconds` of recording, then what the model read; `withModel` false: the recording only (켜기's mic check) */
  test: (p: VoicePrefs, seconds: number, withModel = true) => invoke<VoiceTest>("voice_test", { opts: { ...opts(p), model: withModel ? p.model : "" }, seconds }),
};

/** A place dictated words can go: `el` holds it (focus inside it makes it the target), `insert` puts a phrase in. */
type Target = { el: HTMLElement; insert: (text: string) => void };
const targets = new Set<Target>();
let last: Target | null = null;

if (typeof document !== "undefined") {
  document.addEventListener(
    "focusin",
    (e) => {
      const t = [...targets].find((t) => t.el.contains(e.target as Node));
      if (t) last = t;
    },
    true,
  );
}

/** Registers `ref`'s element as a dictation target for as long as it is mounted. */
export function useDictationTarget(ref: RefObject<HTMLElement | null>, insert: (text: string) => void) {
  const fn = useInsertRef(insert);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const t: Target = { el, insert: (s) => fn.current(s) };
    targets.add(t);
    return () => {
      targets.delete(t);
      if (last === t) last = null;
    };
  }, [ref]);
}

// (a ref that always holds the latest insert, without registering the target again each render)
function useInsertRef<T>(v: T) {
  const r = useRef(v);
  r.current = v;
  return r;
}

/** The target the focus is in now (or was in last), if it is still on screen. */
function current(): Target | null {
  const a = document.activeElement;
  const t = [...targets].find((t) => a && t.el.contains(a)) ?? (last && targets.has(last) && last.el.isConnected ? last : null);
  return t;
}

type State = "idle" | "loading" | "listening" | "finishing";

export const useDictation = create<{
  state: State;
  /** a phrase is being spoken or read */
  pending: boolean;
  /** the phrases put in so far, this time */
  said: string[];
  /** the element dictation started for (its mic button shows on) */
  for: HTMLElement | null;
  /** how loud it is now, 0–1 (the composer's wave) */
  level: number;
  /** when listening began (the composer's clock); 0 before */
  since: number;
}>(() => ({ state: "idle", pending: false, said: [], for: null, level: 0, since: 0 }));

let target: Target | null = null;
let waiters: (() => void)[] = [];
let wired = false;
/** this window's dictation now (its events carry it); null: none, and any late event is dropped */
let session: string | null = null;
let seq = 0;
/** phrases being put in, in order (AI 정리 may take a moment each) */
let queue: Promise<void> = Promise.resolve();
/** 취소 count: a phrase still queued when it is pressed is dropped */
let cancels = 0;
/** the longest AI 정리 may take before the raw phrase goes in */
const CLEANUP_MS = 10_000;

/** A phrase put in: 어휘 applied, then tidied by AI 정리 when it is on (the raw words if that fails). */
async function put(raw: string, to: Target | null, at: number) {
  const p = useVoice.getState();
  let text = applyVocab(raw, p.vocab);
  if (p.cleanup) {
    const { assistantAgent, assistantModel } = useSettings.getState();
    try {
      const tidy = invoke<string>("voice_cleanup", { text, vocab: p.vocab, agent: assistantAgent, model: assistantModel });
      text = await Promise.race([tidy, new Promise<string>((_, no) => setTimeout(() => no(new Error("timeout")), CLEANUP_MS))]);
    } catch {
      // (the raw words, as heard)
    }
  }
  if (at !== cancels) return;
  useDictation.setState((s) => ({ said: [...s.said, text] }));
  to?.insert(text);
}

function settle() {
  const w = waiters;
  waiters = [];
  w.forEach((f) => f());
}

function wire() {
  if (wired) return;
  wired = true;
  // this window's events only (the backend sends a dictation's events to the window that started it)
  const win = getCurrentWebviewWindow();
  const mine = (p: { id?: string }) => !!session && p.id === session;
  void win.listen<{ id: string; state: string }>("voice://state", (e) => {
    if (!mine(e.payload)) return;
    const s = e.payload.state;
    if (s === "stopped") {
      session = null;
      target = null;
      // the last phrases may still be on their way in (AI 정리): idle, and Enter goes, once they are
      void queue.then(() => {
        if (session === null) useDictation.setState({ state: "idle", pending: false, for: null });
        settle();
      });
    } else if (s === "listening" && useDictation.getState().state === "loading") useDictation.setState({ state: "listening", since: Date.now() });
  });
  void win.listen<{ id: string; level: number }>("voice://level", (e) => mine(e.payload) && useDictation.setState({ level: e.payload.level }));
  void win.listen<{ id: string; on: boolean }>("voice://pending", (e) => mine(e.payload) && useDictation.setState({ pending: e.payload.on }));
  void win.listen<{ id: string; text: string }>("voice://phrase", (e) => {
    if (!mine(e.payload)) return;
    const to = target && targets.has(target) ? target : current();
    const at = cancels;
    // one after another, so phrases keep their order however long each one's tidying takes
    queue = queue.then(() => put(e.payload.text, to, at));
  });
  void win.listen<{ id: string; error: string }>("voice://error", (e) => mine(e.payload) && useStore.getState().setError(e.payload.error));
}

/** Start dictating into `into` (or the focused target). */
export async function startDictation(into?: HTMLElement) {
  wire();
  const p = useVoice.getState();
  if (!p.enabled || !p.model) {
    useStore.getState().setError("받아쓰기를 먼저 켜 주세요 · 설정 → 음성");
    return;
  }
  const id = `${Date.now().toString(36)}-${++seq}`;
  session = id;
  target = (into && [...targets].find((t) => t.el.contains(into))) || current();
  useDictation.setState({ state: "loading", pending: false, said: [], for: target?.el ?? null, level: 0, since: 0 });
  try {
    const fallback = await invoke<boolean>("voice_start", { id, opts: opts(p) });
    if (session !== id) return;
    if (fallback) useStore.getState().setError("고른 마이크가 없어서 기본 마이크로 들어요");
    if (useDictation.getState().state === "loading") useDictation.setState({ state: "listening", since: Date.now() });
  } catch (e) {
    // (cancelled or started again meanwhile: nothing to say)
    if (session !== id) return;
    session = null;
    target = null;
    useDictation.setState({ state: "idle", for: null });
    settle();
    useStore.getState().setError(e);
  }
}

/** 끝내기: the last words go in, then it stops. */
export function finishDictation() {
  if (useDictation.getState().state === "idle") return;
  useDictation.setState({ state: "finishing" });
  void invoke("voice_stop");
}

/** 취소: stop now; the words not read yet, or being read, are dropped (what went in stays). */
export function cancelDictation() {
  void invoke("voice_cancel");
  cancels++;
  session = null;
  target = null;
  useDictation.setState({ state: "idle", pending: false, for: null });
  settle();
}

export const dictating = () => useDictation.getState().state !== "idle";

/** Finish and resolve once the last words are in (for Enter / 보내기 while dictating). */
export async function finishAndWait(): Promise<void> {
  if (!dictating()) return;
  const p = new Promise<void>((r) => waiters.push(r));
  finishDictation();
  // the backend's last words (a stuck backend never holds the send forever: given up on, it is cancelled and any
  // phrase it sends later is dropped, not put in the box after the send)
  const stopped = await Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 15000))]);
  if (!stopped && session) {
    void invoke("voice_cancel");
    session = null;
    target = null;
    void queue.then(() => {
      if (session === null) useDictation.setState({ state: "idle", pending: false, for: null });
      settle();
    });
  }
  // then every phrase still being put in (AI 정리: each gives up after CLEANUP_MS), however many there are: none of
  // them may land in the box after it was sent
  await queue;
  await new Promise((r) => setTimeout(r, 30));
}

export function toggleDictation(into?: HTMLElement) {
  if (dictating()) finishDictation();
  else void startDictation(into);
}
