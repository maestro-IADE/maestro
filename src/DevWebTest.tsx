import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { WebPage } from "./WebView";
import { AGENT_TAB, closeTab } from "./web";
import { Spinner } from "./LogoMotion";
import { Check, CircleAlert, Pause, Play, RotateCcw, StepForward, X } from "./icons";

/**
 * 웹 에이전트 시험 (docs/features/ui/dev-tools.md): what an agent does with `maestro web …` (webagent.rs), run one
 * step after another with no agent and no model (the development build's `dev_web`, the same work the CLI's route
 * does), each checked. On the right the agent's page itself, as the user would watch it in the 유틸 panel's 웹. The
 * page is a form of the test's own (a `data:` address); it works on a stand-in folder (`~/.maestro/dev/web`), whose
 * agent tab goes when the test ends.
 */

type Out = Record<string, unknown> & { url?: string; title?: string; page?: string; value?: unknown; failed?: string; file?: string };
/** what a step learned for the next ones: the elements' numbers by what they are */
type Ctx = { refs: Record<string, string> };
type Step = {
  title: string;
  what: string;
  input?: (c: Ctx) => Record<string, string>;
  /** null: as it should be; else why not. May look at the page itself (`ask`) */
  check?: (o: Out, ask: (js: string) => Promise<unknown>, c: Ctx) => Promise<string | null> | string | null;
  /** the command should be refused */
  fails?: boolean;
  see: string;
};
type Result = { ok: boolean; out: string; why: string | null; ms: number };

const FORM = `<!doctype html><html><head><meta charset="utf-8"><title>웹 시험 폼</title>
<style>body{font:15px system-ui;margin:32px;max-width:560px}label,input,select,button{display:block;margin:8px 0}</style></head><body>
<h1>로그인</h1><p>계정으로 들어가요.</p>
<label>이메일 <input id="em" type="email" placeholder="you@example.com"></label>
<input type="password" aria-label="비밀번호">
<label>요금제 <select id="sel"><option>무료</option><option>팀</option></select></label>
<label><input type="checkbox" id="cb" style="display:inline"> 기억하기</label>
<button id="go" onclick="document.getElementById('out').textContent='눌림:'+document.getElementById('em').value+':'+document.getElementById('cb').checked">들어가기</button>
<div id="out"></div>
<a href="#next" onclick="document.getElementById('out3').textContent='다음'">다음 페이지</a><div id="out3"></div>
<div style="display:none"><button>숨은 버튼</button></div>
<form onsubmit="event.preventDefault();document.getElementById('out2').textContent='제출:'+this.q.value"><input name="q" placeholder="검색"></form>
<div id="out2"></div></body></html>`;
const PAGE = `data:text/html;charset=utf-8,${encodeURIComponent(FORM)}`;

const ref = (c: Ctx, k: string) => c.refs[k] ?? "e?";
const expect = (got: unknown, want: unknown, what: string) => (got === want ? null : `${what}: ${JSON.stringify(got)} (기대 ${JSON.stringify(want)})`);

const STEPS: Step[] = [
  { title: "페이지 열기", what: "open", input: () => ({ url: "(시험 폼, data: 주소)" }), check: (o) => expect(o.title, "웹 시험 폼", "제목"), see: "오른쪽에 로그인 폼이 떠요. 처음 열면 목록에 에이전트 탭(로봇)이 생겨요" },
  {
    title: "읽기",
    what: "read",
    check: (o) => {
      const p = String(o.page ?? "");
      const miss = ['input[email] "이메일"', 'input[password] "비밀번호"', 'select "요금제"', 'checkbox "기억하기"', 'button "들어가기"', 'link "다음 페이지"', "# 로그인"].filter((s) => !p.includes(s));
      if (p.includes("숨은 버튼")) return "숨은 버튼이 읽혔어요";
      return miss.length ? `없음: ${miss.join(", ")}` : null;
    },
    see: "답의 page: 제목, 글, 번호 붙은 입력·select·체크박스·버튼·링크. 숨은 버튼은 없어야 해요",
  },
  { title: "이메일 쓰기", what: "type", input: (c) => ({ ref: ref(c, "email"), text: "a@b.com" }), check: async (_, ask) => expect(await ask("document.getElementById('em').value"), "a@b.com", "이메일 칸"), see: "이메일 칸에 a@b.com" },
  { title: "체크박스 누르기", what: "click", input: (c) => ({ ref: ref(c, "check") }), check: async (_, ask) => expect(await ask("document.getElementById('cb').checked"), true, "체크"), see: "'기억하기'가 체크돼요" },
  { title: "버튼 누르기", what: "click", input: (c) => ({ ref: ref(c, "go") }), check: async (_, ask) => expect(await ask("document.getElementById('out').textContent"), "눌림:a@b.com:true", "버튼 아래 글"), see: "버튼 아래에 '눌림:a@b.com:true'" },
  { title: "지우고 다시 쓰기", what: "type", input: (c) => ({ ref: ref(c, "email"), text: "c@d.com", clear: "true" }), check: async (_, ask) => expect(await ask("document.getElementById('em').value"), "c@d.com", "이메일 칸"), see: "이메일 칸이 c@d.com으로 바뀌어요" },
  { title: "보기 고르기", what: "type", input: (c) => ({ ref: ref(c, "select"), text: "팀" }), check: async (_, ask) => expect(await ask("document.getElementById('sel').value"), "팀", "요금제"), see: "요금제가 '팀'" },
  { title: "검색하고 Enter", what: "type", input: (c) => ({ ref: ref(c, "search"), text: "고양이", enter: "true" }), check: async (_, ask) => expect(await ask("document.getElementById('out2').textContent"), "제출:고양이", "제출 결과"), see: "맨 아래에 '제출:고양이'" },
  { title: "키 누르기", what: "key", input: () => ({ key: "Tab" }), see: "검색 칸에서 다음으로 커서가 넘어가요" },
  { title: "링크 누르기", what: "click", input: (c) => ({ ref: ref(c, "link") }), check: async (_, ask) => expect(await ask("document.getElementById('out3').textContent"), "다음", "링크 아래 글"), see: "링크 아래에 '다음'" },
  { title: "화면 찍기", what: "shot", input: () => ({ file: "web-shot.png" }), check: (o) => (o.file ? null : "file 없음"), see: "답의 file에 PNG 경로(~/.maestro/dev/web/web-shot.png)" },
  { title: "JS 돌리기", what: "eval", input: () => ({ js: "document.querySelectorAll('input').length" }), check: (o) => expect(o.value, 4, "입력 칸 수"), see: "답의 value가 4 (이메일, 비밀번호, 체크박스, 검색)" },
  { title: "없는 번호", what: "click", input: () => ({ ref: "e999" }), fails: true, see: "'e999 요소가 없어요' 오류" },
  { title: "모르는 키", what: "key", input: () => ({ key: "F13x" }), fails: true, see: "누를 수 있는 키 목록과 함께 오류" },
  { title: "페이지 오류", what: "eval", input: () => ({ js: "nope.x" }), fails: true, see: "ReferenceError가 오류로 와요" },
  { title: "꺼진 로컬 서버", what: "open", input: () => ({ url: "localhost:1" }), check: (o) => expect(o.failed, "refused", "failed"), see: "답의 failed가 refused, note에 서버를 켜라는 말. 오른쪽은 '서버에 연결할 수 없어요' 화면" },
  { title: "인터넷 사이트", what: "open", input: () => ({ url: "https://example.com" }), check: (o) => expect(o.title, "Example Domain", "제목"), see: "example.com이 떠요 (인터넷이 있어야 해요)" },
];

/** the numbers of the test form's elements, from a read */
function refsOf(page: string): Record<string, string> {
  const find = (s: string) => page.split("\n").find((l) => l.includes(s))?.match(/^\[(e\d+)\]/)?.[1];
  const pairs: [string, string | undefined][] = [
    ["email", find("input[email]")],
    ["check", find("checkbox")],
    ["go", find('button "들어가기"')],
    ["select", find("select")],
    ["search", find('"검색"')],
    ["link", find('link "다음 페이지"')],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

const typed = (s: Step, c: Ctx) =>
  `maestro web ${s.what}${Object.entries(s.input?.(c) ?? {})
    .map(([k, v]) => ` --${k} ${/[\s"|]/.test(v) ? JSON.stringify(v) : v}`)
    .join("")}`;

export function WebAgentTest({ onExit }: { onExit: () => void }) {
  const [folder, setFolder] = useState<string | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState<"all" | "one" | null>(null);
  const [halting, setHalting] = useState(false);
  const ctx = useRef<Ctx>({ refs: {} });
  const gen = useRef(0);
  const halt = useRef(false);
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    let f = "";
    void homeDir().then((h) => {
      f = `${h.replace(/\\/g, "/").replace(/\/$/, "")}/.maestro/dev/web`;
      setFolder(f);
    });
    // the stand-in's agent tab (and its page) goes with the test
    return () => void (f && closeTab(f, AGENT_TAB));
  }, []);

  const begin = () => {
    gen.current++;
    ctx.current = { refs: {} };
    setResults([]);
    setBusy(null);
    setHalting(false);
  };

  const call = (what: string, input: Record<string, string>) => invoke<Out>("dev_web", { folder, what, input });
  const ask = async (js: string) => (await call("eval", { js })).value;

  const go = async (all: boolean) => {
    if (busy || !folder) return;
    const mine = gen.current;
    halt.current = false;
    setBusy(all ? "all" : "one");
    for (let i = results.length; i < STEPS.length; i++) {
      const s = STEPS[i];
      const input = s.input?.(ctx.current) ?? {};
      if (s.what === "open" && input.url.startsWith("(")) input.url = PAGE;
      const t = performance.now();
      let r: Result;
      try {
        const o = await call(s.what, input);
        if (s.what === "read" && typeof o.page === "string") ctx.current.refs = refsOf(o.page);
        const why = s.fails ? "받아들여졌어요 (거절돼야 해요)" : ((await s.check?.(o, ask, ctx.current)) ?? null);
        r = { ok: !why, out: JSON.stringify(o, null, 2), why, ms: Math.round(performance.now() - t) };
      } catch (e) {
        r = { ok: !!s.fails, out: String(e), why: s.fails ? null : String(e), ms: Math.round(performance.now() - t) };
      }
      if (gen.current !== mine) return;
      setResults((rs) => [...rs.slice(0, i), r]);
      requestAnimationFrame(() => list.current?.children[i]?.scrollIntoView({ block: "nearest" }));
      // a moment to see it happen on the right
      await new Promise((res) => setTimeout(res, 600));
      if (gen.current !== mine) return;
      if (halt.current || !all) break;
    }
    setBusy(null);
    setHalting(false);
  };

  const done = results.length;
  const passed = results.filter((r) => r.ok).length;
  return (
    <div className="dev-screen">
      <aside className="dev-side">
        <header className="dev-head">
          <b>웹 에이전트 시험</b>
          <span className="spacer" />
          <button className="small" title="시험을 끝내요. 시험 폴더의 에이전트 탭은 닫혀요" onClick={onExit}>
            <X size={14} /> 종료
          </button>
        </header>
        <p className="dev-about">
          에이전트가 <code>maestro web</code>으로 하는 일(열기, 읽기, 쓰기, 누르기, 키, 화면 찍기, JS)을 차례대로 해요. AI는 쓰지 않아요. 오른쪽은 에이전트 탭 그대로예요. 직접 눌러 끼어들 수도 있어요.
        </p>
        <div className="dev-controls">
          {busy === "all" ? (
            <button
              className="primary"
              disabled={halting}
              title="지금 단계까지만 하고 멈춰요"
              onClick={() => {
                halt.current = true;
                setHalting(true);
              }}
            >
              <Pause size={14} /> {halting ? "멈추는 중…" : "멈춤"}
            </button>
          ) : (
            <button className="primary" disabled={!folder || !!busy || done >= STEPS.length} title="남은 단계를 끝까지 해요" onClick={() => void go(true)}>
              <Play size={14} /> 끝까지 실행
            </button>
          )}
          <button disabled={!folder || !!busy || done >= STEPS.length} title="다음 단계 하나만 해요" onClick={() => void go(false)}>
            <StepForward size={14} /> 한 단계
          </button>
          <button disabled={!done || !!busy} title="처음부터 다시 해요" onClick={begin}>
            <RotateCcw size={14} /> 처음부터
          </button>
          <span className="spacer" />
          <span className={done && passed < done ? "err" : "muted"}>{done ? `${done}개 중 ${passed}개 통과` : `${STEPS.length}단계`}</span>
        </div>
        <ol className="dev-steps" ref={list}>
          {STEPS.map((s, i) => {
            const r = results[i];
            const running = !!busy && i === done;
            return (
              <li key={i} data-state={r ? (r.ok ? "ok" : "bad") : running ? "run" : undefined}>
                <div className="dev-step-head">
                  <span className="dev-mark">{r ? r.ok ? <Check size={14} /> : <CircleAlert size={14} /> : running ? <Spinner /> : i + 1}</span>
                  <b>{s.title}</b>
                  {s.fails && <span className="muted">거절돼야 통과</span>}
                </div>
                <code className="dev-cmd">{typed(s, ctx.current)}</code>
                <p className="dev-see">{s.see}</p>
                {r?.why && <p className="err dev-see">{r.why}</p>}
                {r && (
                  <details open={!r.ok}>
                    <summary>{`답 · ${r.ms}ms`}</summary>
                    <pre className="dev-out">{r.out}</pre>
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      </aside>
      <div className="dev-web">{folder && <WebPage folder={folder} id={AGENT_TAB} />}</div>
    </div>
  );
}
