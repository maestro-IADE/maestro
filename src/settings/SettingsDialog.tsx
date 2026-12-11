import { useEffect, useRef, useState, type ReactNode } from "react";
import { isImeComposing } from "../ime";
import { useStore, type SettingsTarget } from "../store";
import { ArrowLeft, Bot, CodeXml, FolderGit2, Frame, Info, Keyboard, Maximize2, MessageSquare, Mic, Minimize2, Palette, RotateCcw, Settings2, X } from "../icons";
import { DEFAULT_PREFS, useSettings } from "../settings";
import { ask } from "../ui/Confirm";
import { dragWindow, WindowControls } from "../Workspace";
import { sectionOf, type SectionId } from "./agentState";
import { GeneralSection } from "./GeneralSection";
import { AgentsSection } from "./AgentsSection";
import { ProjectsSection } from "./ProjectsSection";
import { CanvasSection } from "./CanvasSection";
import { ChatSection } from "./ChatSection";
import { EditorSection } from "./EditorSection";
import { LookSection } from "./LookSection";
import { AboutSection, ShortcutsSection } from "./AboutSection";
import { StartRing, StartSection } from "./StartSection";
import { VoiceSection } from "./VoiceSection";

/** localStorage: "1" while the dialog is 확대'd (over the whole window) */
const FULL_KEY = "maestro.settingsFull";

const SECTIONS: Record<SectionId, { label: string; icon: ReactNode }> = {
  // (its nav mark is StartRing, drawn by the nav itself: it follows the checklist)
  start: { label: "시작하기", icon: null },
  general: { label: "일반", icon: <Settings2 /> },
  voice: { label: "음성", icon: <Mic /> },
  keys: { label: "단축키", icon: <Keyboard /> },
  about: { label: "정보", icon: <Info /> },
  agents: { label: "에이전트", icon: <Bot /> },
  projects: { label: "프로젝트", icon: <FolderGit2 /> },
  look: { label: "모양", icon: <Palette /> },
  canvas: { label: "캔버스", icon: <Frame /> },
  chat: { label: "채팅", icon: <MessageSquare /> },
  editor: { label: "편집기", icon: <CodeXml /> },
};

/** The nav's groups: a title that isn't a button, then its sections (`SECTION_IDS` keeps the same order). */
const NAV: { title: string; ids: SectionId[] }[] = [
  { title: "앱", ids: ["general", "voice", "keys", "about"] },
  { title: "작업", ids: ["agents", "projects"] },
  { title: "화면", ids: ["look", "canvas", "chat", "editor"] },
];

/** how long a deep link's row stays outlined */
const FLASH_MS = 1500;

/**
 * Settings popup: the sections on the left, 시작하기 (the checklist, StartSection.tsx) above three titled groups (앱:
 * 일반 / 단축키 / 정보, 작업: 에이전트 / 프로젝트, 화면: 모양 / 캔버스 / 채팅 / 편집기), the chosen one on the right.
 * Closing it after 시작하기 was shown sets `firstRunClosed` (no more opening by itself at launch); its 에이전트 만들기
 * steps aside through the store and doesn't count.
 * Opened from anywhere through the store (`openSettings`, the top bar, Ctrl+,). `target` is a deep link: its section,
 * and an agent's row (opened at 관리) or a project's card, scrolled to and outlined for 1.5s. A new link while it's
 * open goes there too. Esc closes it from anywhere in the window, except inside a setup terminal.
 */
export function SettingsDialog({ target, onClose }: { target: SettingsTarget; onClose: () => void }) {
  const [sec, setSec] = useState<SectionId>(sectionOf(target.section));
  const body = useRef<HTMLDivElement>(null);
  // 시작하기 was on screen this time: closing means it was seen and put away
  const sawStart = useRef(false);
  if (sec === "start") sawStart.current = true;
  const shut = () => {
    if (sawStart.current && !useSettings.getState().firstRunClosed) useSettings.getState().set({ firstRunClosed: true });
    onClose();
  };
  const close = useRef(shut);
  close.current = shut;
  // the link already shown: picking another section and coming back doesn't flash it again
  const shown = useRef<SettingsTarget | null>(null);

  // re-check on open: a CLI may have been installed from a terminal meanwhile
  useEffect(() => void useStore.getState().loadCli().catch(() => {}), []);

  // another link while open: its section
  useEffect(() => setSec(sectionOf(target.section)), [target]);

  // a new section starts at the top
  useEffect(() => void body.current?.scrollTo({ top: 0 }), [sec]);

  // the link's row: once its section is on screen (an opened agent row has grown by then: two frames)
  useEffect(() => {
    if (shown.current === target || sec !== sectionOf(target.section) || (!target.agent && !target.root)) return;
    shown.current = target;
    let timer = 0;
    let f2 = 0;
    let el: HTMLElement | null = null;
    const f1 = requestAnimationFrame(() => {
      f2 = requestAnimationFrame(() => {
        const box = body.current;
        el = box?.querySelector<HTMLElement>("[data-target]") ?? null;
        if (!box || !el) return;
        // taller than the view (an agent row opened with its terminal): its top, not its middle
        el.scrollIntoView({ block: el.offsetHeight > box.clientHeight ? "start" : "center" });
        el.dataset.flash = "";
        timer = window.setTimeout(() => el && delete el.dataset.flash, FLASH_MS);
      });
    });
    return () => {
      cancelAnimationFrame(f1);
      cancelAnimationFrame(f2);
      clearTimeout(timer);
      if (el) delete el.dataset.flash;
    };
  }, [target, sec]);

  // Esc anywhere in the window (not only with the focus inside); a setup terminal keeps its Esc. A confirmation or
  // a menu over it takes Esc first (they listen while capturing and stop it)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeComposing(e)) return;
      if (e.target instanceof Element && e.target.closest(".xterm")) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 확대: the dialog over the whole window, remembered on this computer (localStorage, may be unavailable)
  const [full, setFull] = useState(() => {
    try {
      return localStorage.getItem(FULL_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleFull = () => {
    const next = !full;
    setFull(next);
    try {
      localStorage.setItem(FULL_KEY, next ? "1" : "0");
    } catch {}
  };

  const resetAll = async () => {
    if (!(await ask({ title: "설정을 기본값으로 되돌릴까요?", body: "모든 설정이 처음 값으로 돌아가요. 내 팔레트와 프로젝트 이미지는 남아요", confirm: "되돌리기", danger: true }))) return;
    const s = useSettings.getState();
    // (시작하기's milestones seen stay: they happened)
    s.set({ ...DEFAULT_PREFS, customThemes: s.customThemes, projectIcons: s.projectIcons, firstRunSeen: s.firstRunSeen });
  };

  const cur = SECTIONS[sec];
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && shut()}>
      <div className="modal settings" data-full={full || undefined} role="dialog" aria-labelledby="settings-title">
        {/* 확대: the dialog is the whole window, so it carries the window's own bar, kept simple: back to the app on the
            left, the window buttons on the right (no tabs or panel buttons: there is nothing of the app here) */}
        {full && (
          <header className="topbar set-winbar" onMouseDown={dragWindow}>
            <button className="set-back" onClick={shut}>
              <ArrowLeft size={14} />
              앱으로 돌아가기
            </button>
            <span className="set-winbar-gap" />
            <WindowControls />
          </header>
        )}
        {/* a fixed top bar across the whole dialog: the title, and close on the right; the nav and the page scroll under it */}
        <header className="set-top">
          <h2 id="settings-title">설정</h2>
          <button className="icon set-close" title={full ? "축소" : "확대"} aria-label={full ? "축소" : "확대"} aria-pressed={full} onClick={toggleFull}>
            {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
          {!full && <button className="icon set-close" title="닫기 (Esc)" aria-label="닫기" autoFocus onClick={shut}><X /></button>}
        </header>
        <nav className="set-nav">
          <button className="set-nav-start" data-on={sec === "start" || undefined} aria-current={sec === "start" || undefined} onClick={() => setSec("start")}>
            <StartRing />
            {SECTIONS.start.label}
          </button>
          {NAV.map((g) => (
            <div key={g.title} className="set-nav-group" role="group" aria-label={g.title}>
              <div className="set-nav-title" aria-hidden>{g.title}</div>
              {g.ids.map((id) => (
                <button key={id} data-on={id === sec || undefined} aria-current={id === sec || undefined} onClick={() => setSec(id)}>
                  {SECTIONS[id].icon}
                  {SECTIONS[id].label}
                </button>
              ))}
            </div>
          ))}
          {/* every setting back to a fresh install's (내 팔레트 stays), after asking */}
          <button className="set-reset" onClick={() => void resetAll()}>
            <RotateCcw size={14} />
            기본값으로 되돌리기
          </button>
        </nav>

        <div className="set-body" ref={body}>
          <div className="set-content">
            <header className="set-head">
              <h3>{cur.label}</h3>
            </header>
            {sec === "start" ? <StartSection />
              : sec === "general" ? <GeneralSection />
              : sec === "agents" ? <AgentsSection target={target} />
              : sec === "projects" ? <ProjectsSection target={target} />
              : sec === "canvas" ? <CanvasSection />
              : sec === "chat" ? <ChatSection />
              : sec === "editor" ? <EditorSection />
              : sec === "look" ? <LookSection />
              : sec === "voice" ? <VoiceSection />
              : sec === "keys" ? <ShortcutsSection />
              : <AboutSection />}
          </div>
        </div>
      </div>
    </div>
  );
}
