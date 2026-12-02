import type { ReactNode } from "react";
import { Columns2, Copy, ExternalLink, GitBranch, GitMerge, MessageSquare, Moon, Plus, Settings2, SquareTerminal, Trash2 } from "./icons";
import { openMenu, type MenuAt, type MenuItem } from "./ui/Menu";
import { useStore, type Worktree } from "./store";
import { useSettings } from "./settings";
import { useDiscard } from "./discard";
import { copyText, openInSplit, openInWindow, requestMerge, showAgentAs, turnOffAgent } from "./agentActions";
import { effectiveView, viewSwitch } from "./settingsMigrate";
import { keysOf } from "./shortcuts";
import { chatOnly } from "./agents";
import { openInItems } from "./openIn";

/**
 * An agent's menu (docs/features/ui/menus-and-dialogs.md "에이전트 메뉴"): the same items wherever the agent shows, the
 * sidebar row, a worker card and a map card (⋯ or a right click). `dialog` is the discard dialog to render beside
 * the caller (its events bubble through the React tree, so not inside a clickable block); `busy` while discarding.
 */
export function useAgentMenu(w: Worktree | undefined): { open: (at: MenuAt, owner?: Element) => void; dialog: ReactNode; busy: ReturnType<typeof useDiscard>["busy"] } {
  const { discard, busy, dialog } = useDiscard(w);
  const open = (at: MenuAt, owner?: Element) => {
    if (!w) return;
    const s = useStore.getState();
    // 터미널로 보기 / 채팅으로 돌아가기: this agent's view for now, from the one it shows (docs/features/agents/chat-view.md)
    const global = useSettings.getState().agentView;
    const flip = viewSwitch(effectiveView(w.path, s.viewOverride, global), global);
    const items: MenuItem[] = !w.adapterId
      ? [
          { label: "열기", onSelect: () => s.select(w.path) },
          // its tab shows how to attach an agent (AttachAgent)
          { label: "에이전트 연결…", icon: <Plus size={14} />, onSelect: () => s.select(w.path, true) },
          { label: "터미널 열기", icon: <SquareTerminal size={14} />, onSelect: () => s.openTerminal(w.folder) },
          ...openInItems(w.folder),
          { label: "폴더 경로 복사", icon: <Copy size={14} />, onSelect: () => copyText(w.folder) },
        ]
      : [
          { label: "열기", onSelect: () => s.select(w.path) },
          { label: "고정 탭으로 열기", onSelect: () => s.select(w.path, true) },
          { label: "분할로 열기", icon: <Columns2 size={14} />, onSelect: () => openInSplit(w) },
          { label: "새 창으로 열기", icon: <ExternalLink size={14} />, onSelect: () => openInWindow(w) },
          // the user's own shell in this agent's folder, a tab of its project (TermView.tsx)
          { label: "터미널 열기", icon: <SquareTerminal size={14} />, onSelect: () => s.openTerminal(w.folder) },
          ...openInItems(w.folder),
          "sep",
          { label: "에이전트 설정…", icon: <Settings2 size={14} />, shortcut: keysOf("rename"), onSelect: () => s.openAgentSettings({ path: w.path }) },
          { label: "워커 추가", icon: <Plus size={14} />, onSelect: () => s.openNewAgent({ root: w.root, mode: "worker", parentPath: w.path }) },
          ...(!chatOnly(w.adapterId) ? [{ label: flip.menu, icon: flip.to === "cli" ? <SquareTerminal size={14} /> : <MessageSquare size={14} />, onSelect: () => showAgentAs(w.path, flip.to) }] : []),
          // 슬립: its process goes, the conversation stays (docs/features/agents/away-stop.md "슬립")
          ...(w.status !== "TERMINATED" ? [{ label: "슬립", icon: <Moon size={14} />, onSelect: () => void turnOffAgent(w) }] : []),
          // a worker's work merged (or a PR made) without a Lead: the card comes up on its own screen
          ...(!w.isMaestro && !w.here ? [{ label: "병합·PR 요청", icon: <GitMerge size={14} />, onSelect: () => void requestMerge(w) }] : []),
          { label: w.unread ? "읽음으로 표시" : "안 읽음으로 표시", onSelect: () => s.markUnread(w.path, !w.unread) },
          ...(!w.here ? [{ label: "브랜치 이름 복사", icon: <GitBranch size={14} />, onSelect: () => copyText(w.branch) }] : []),
          { label: "폴더 경로 복사", icon: <Copy size={14} />, onSelect: () => copyText(w.folder) },
          "sep",
          { label: w.isMaestro ? "Lead 없애기…" : "폐기…", icon: <Trash2 size={14} />, danger: true, disabled: !!busy, onSelect: () => void discard() },
        ];
    openMenu(at, items, { owner, minWidth: 220 });
  };
  return { open, dialog, busy };
}
