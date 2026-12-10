import { useEffect, useState } from "react";
import { ipc } from "../ipc";
import { useStore } from "../store";

/** Agents whose provider and key are set here (`provider_key.rs`), and what they start with before any key. */
export const KEY_AGENTS: Record<string, { free?: string }> = {
  opencode: { free: "키 없이도 OpenCode의 무료 모델로 시작해요" },
  pi: {},
};

/** Same ids as provider_key.rs `PROVIDERS`. */
export const PROVIDERS: [string, string][] = [
  ["anthropic", "Anthropic"],
  ["openai", "OpenAI"],
  ["google", "Google Gemini"],
  ["openrouter", "OpenRouter"],
  ["xai", "xAI"],
  ["groq", "Groq"],
  ["mistral", "Mistral"],
  ["deepseek", "DeepSeek"],
];

/** 공급자와 API 키: one provider + key saved into the agent's own auth.json; the saved ones are listed by name. */
export function ProviderKeyRow({ id }: { id: string }) {
  const loadCli = useStore((s) => s.loadCli);
  const [saved, setSaved] = useState<{ keys: string[]; logins: string[] }>({ keys: [], logins: [] });
  const [provider, setProvider] = useState(PROVIDERS[0][0]);
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const refresh = () => ipc.providerKeys(id).then(setSaved).catch((e) => setErr(String(e)));
  useEffect(() => void refresh(), [id]);
  const save = (k: string) => {
    setErr("");
    ipc.setProviderKey(id, provider, k)
      .then(() => {
        setKey("");
        refresh();
        loadCli().catch(() => {});
      })
      .catch((e) => setErr(String(e)));
  };
  // the agent's own (OAuth) login for this provider: left alone here
  const loggedIn = saved.logins.includes(provider);
  const name = (p: string) => PROVIDERS.find(([i]) => i === p)?.[1] ?? p;
  return (
    <>
      <div className="set-desc">
        {[saved.keys.length && `저장됨: ${saved.keys.map(name).join(", ")}`, saved.logins.length && `로그인됨: ${saved.logins.map(name).join(", ")}`].filter(Boolean).join(" · ") ||
          (KEY_AGENTS[id]?.free ?? "저장된 키가 없어요")}
      </div>
      <div className="set-inline">
        <select aria-label="공급자" value={provider} onChange={(e) => setProvider(e.target.value)}>
          {PROVIDERS.map(([i, n]) => <option key={i} value={i}>{n}</option>)}
        </select>
        <input type="password" aria-label="API 키" placeholder="API 키" value={key} onChange={(e) => setKey(e.target.value)} />
        <button className="primary" disabled={!key.trim() || loggedIn} title={loggedIn ? "에이전트에서 로그인돼 있어요" : undefined} onClick={() => save(key)}>저장</button>
        {saved.keys.includes(provider) && <button onClick={() => save("")}>지우기</button>}
      </div>
      {err && <div className="err small wrap">{err}</div>}
    </>
  );
}
