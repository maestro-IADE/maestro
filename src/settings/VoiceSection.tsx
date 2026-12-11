import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { Group, Row, Seg, Switch } from "./parts";
import { voiceIpc, type VoiceModelRow, type VoiceTest } from "../voice/dictation";
import { useVoice } from "../voice/voiceSettings";
import { LANGS, MODES, SILENCE, VOICE_KEYS, progressText } from "../voice/voiceModel";
import { keys } from "../shortcuts";
import { useSettings } from "../settings";
import { ask } from "../ui/Confirm";

type Progress = Record<string, { done: number; total: number }>;

/**
 * 음성: dictation (docs/features/ui/voice-input.md). 받아쓰기 켜기 asks for the microphone and fetches the model
 * suggested for the language; then the microphone, a test, when it stops by itself, the shortcut's mode, the
 * language, the models (받기 · 고르기 · 내리기), the words to expect, and the cloud option.
 * Values are `useVoice` (`maestro.voice`); `maestro settings` offers them as `voice.*`.
 */
export function VoiceSection() {
  const v = useVoice();
  const setError = useStore((s) => s.setError);
  const [devices, setDevices] = useState<{ name: string; default: boolean }[]>([]);
  const [models, setModels] = useState<VoiceModelRow[]>([]);
  const [prog, setProg] = useState<Progress>({});
  const [setup, setSetup] = useState(false);
  const [test, setTest] = useState<VoiceTest | "recording" | null>(null);
  const [keySaved, setKeySaved] = useState(false);
  const [key, setKey] = useState("");

  const reload = () => voiceIpc.models().then((m) => setModels(m.models)).catch(setError);
  useEffect(() => {
    void voiceIpc.devices().then(setDevices).catch(setError);
    void reload();
    void voiceIpc.hasCloudKey().then(setKeySaved).catch(() => {});
    const un = listen<{ id: string; done?: number; total?: number; finished?: boolean; error?: string | null }>("voice://download", (e) => {
      const p = e.payload;
      if (p.finished) {
        setProg(({ [p.id]: _, ...rest }) => rest);
        if (p.error) setError(p.error);
        void reload();
      } else setProg((cur) => ({ ...cur, [p.id]: { done: p.done ?? 0, total: p.total ?? 0 } }));
    });
    return () => void un.then((f) => f());
  }, []);

  const missing = !!v.device && devices.length > 0 && !devices.some((d) => d.name === v.device);
  const row = (id: string) => models.find((m) => m.id === id);

  // 켜기: the OS asks for the microphone on the first recording; then the suggested model, fetched if needed
  const enable = async () => {
    setSetup(true);
    try {
      await voiceIpc.test(v, 1, false);
      const id = v.model && (v.model === "cloud" || row(v.model)?.installed) ? v.model : await voiceIpc.suggested(v.lang);
      if (id !== "cloud" && !row(id)?.installed) await voiceIpc.download(id);
      v.set({ enabled: true, model: id });
    } catch (e) {
      setError(e);
    }
    setSetup(false);
  };

  const runTest = async () => {
    setTest("recording");
    try {
      setTest(await voiceIpc.test(v, 4));
    } catch (e) {
      setTest(null);
      setError(e);
    }
  };

  // AI 정리 sends each phrase to the assistant model: asked once, when turned on
  const assistant = useSettings((s) => s.assistantAgent);
  const setCleanup = async (on: boolean) => {
    if (on && !(await ask({ title: "AI 정리를 켤까요?", body: "받아쓴 말을 구절마다 보조 모델(설정 → 에이전트)에 보내 다듬어요. 기기 안 모델을 써도 글은 이 컴퓨터 밖으로 나가요", confirm: "켜기" }))) return;
    v.set({ cleanup: on });
  };

  const picked = row(v.model);
  return (
    <>
      <Group>
        <Row label="받아쓰기" desc={`채팅 입력창이나 터미널에 말로 써요 · ${keys(VOICE_KEYS)} · 스스로 보내지 않아요`}>
          {v.enabled ? (
            <Switch on label="받아쓰기" onChange={() => v.set({ enabled: false })} />
          ) : (
            <button onClick={() => void enable()} disabled={setup}>{setup ? "준비 중…" : "켜기"}</button>
          )}
        </Row>
        {v.enabled && picked && !picked.installed && v.model !== "cloud" && (
          <Row label="모델을 받는 중이에요" desc={prog[v.model] ? progressText(prog[v.model].done, prog[v.model].total) : "곧 시작해요"} />
        )}
      </Group>

      <Group title="마이크">
        <Row label="마이크" desc={missing ? "고른 마이크가 없어서 기본 마이크를 써요" : undefined}>
          <select aria-label="마이크" value={missing ? "" : v.device} onChange={(e) => v.set({ device: e.target.value })}>
            <option value="">기본 마이크</option>
            {devices.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
          </select>
        </Row>
        <Row label="테스트" desc="4초 녹음해 들려주고 받아쓴 글을 보여 줘요">
          <button onClick={() => void runTest()} disabled={test === "recording"}>{test === "recording" ? "녹음 중…" : "테스트"}</button>
        </Row>
        {test && test !== "recording" && (
          <div className="voice-test">
            <audio controls src={test.audio} />
            <div className={test.error ? "err small" : "small"}>{test.error ?? (test.text || "들린 말이 없어요")}</div>
          </div>
        )}
      </Group>

      <Group title="듣기">
        <Row label="침묵 후 멈춤">
          <Seg value={v.silence} options={SILENCE} onChange={(s) => v.set({ silence: s })} />
        </Row>
        <Row label="모드" desc="자동: 길게 누르면 누르는 동안, 짧게 누르면 다시 누를 때까지">
          <Seg value={v.mode} options={MODES} onChange={(m) => v.set({ mode: m })} />
        </Row>
        <Row label="언어">
          <select aria-label="언어" value={v.lang} onChange={(e) => v.set({ lang: e.target.value })}>
            {LANGS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Row>
      </Group>

      <Group title="음성 모델">
        {models.map((m) => {
          const p = prog[m.id];
          return (
            <Row key={m.id} label={m.label} desc={`${m.langs.length ? m.langs.join(" · ").toUpperCase() : "여러 언어"} · 약 ${m.mb}MB${m.installed ? " · 받음" : ""}`}>
              <div className="voice-model-btns">
                {p || m.downloading ? (
                  <>
                    <span className="muted small">{p ? progressText(p.done, p.total) : "받는 중"}</span>
                    <button onClick={() => void voiceIpc.cancelDownload(m.id)}>취소</button>
                  </>
                ) : m.installed ? (
                  <>
                    <button aria-pressed={v.model === m.id} disabled={v.model === m.id} onClick={() => v.set({ model: m.id })}>{v.model === m.id ? "사용 중" : "고르기"}</button>
                    <button onClick={() => void voiceIpc.remove(m.id).then(() => (v.model === m.id && v.set({ model: "" }), reload())).catch(setError)}>내리기</button>
                  </>
                ) : (
                  <button onClick={() => void voiceIpc.download(m.id).then(reload).catch(setError)}>받기</button>
                )}
              </div>
            </Row>
          );
        })}
        <Row label="클라우드" desc="OpenAI 호환 전사 서버 · 소리가 이 컴퓨터 밖으로 나가요">
          <button aria-pressed={v.model === "cloud"} disabled={v.model === "cloud" || !v.cloudUrl} onClick={() => v.set({ model: "cloud" })}>{v.model === "cloud" ? "사용 중" : "고르기"}</button>
        </Row>
      </Group>

      <Group title="어휘">
        <Row label="자주 쓰는 말" desc="한 줄에 하나 · 들린 말을 이 철자로 고쳐요">
          <textarea aria-label="어휘" rows={3} value={v.vocab} placeholder={"useEffect\nPR"} onChange={(e) => v.set({ vocab: e.target.value })} />
        </Row>
      </Group>

      <Group title="AI 정리">
        <Row label="AI 정리" desc={assistant === "off" ? "보조 모델이 꺼져 있어요 · 설정 → 에이전트" : "군말을 빼고 띄어쓰기를 다듬어요 · 안 되면 원래 말을 넣어요"}>
          <Switch on={v.cleanup} label="AI 정리" disabled={!v.cleanup && assistant === "off"} onChange={(on) => void setCleanup(on)} />
        </Row>
      </Group>

      <Group title="클라우드 전사">
        <Row label="주소" desc={v.cloudUrl.trim() && !/^https:\/\//i.test(v.cloudUrl.trim()) ? "https가 아니면 키와 소리가 암호화 없이 가요" : "예: https://api.openai.com/v1"}>
          <input aria-label="전사 주소" value={v.cloudUrl} onChange={(e) => v.set({ cloudUrl: e.target.value })} />
        </Row>
        <Row label="모델" desc="비우면 whisper-1">
          <input aria-label="전사 모델" value={v.cloudModel} onChange={(e) => v.set({ cloudModel: e.target.value })} />
        </Row>
        <Row label="키" desc={keySaved ? "저장돼 있어요 · 비우고 저장하면 지워요" : "이 컴퓨터에만 저장해요"}>
          <span className="voice-key">
            <input type="password" aria-label="전사 키" value={key} onChange={(e) => setKey(e.target.value)} />
            <button onClick={() => void voiceIpc.setCloudKey(key).then(() => (setKeySaved(!!key.trim()), setKey(""))).catch(setError)}>저장</button>
          </span>
        </Row>
      </Group>
    </>
  );
}
