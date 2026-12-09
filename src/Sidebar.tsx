import { Fragment, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { ipc } from "./ipc";
import { Bot, BookOpen, EyeOff, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Columns2, Copy, Ellipsis, ExternalLink, FileText, Folder, FolderOpen, FolderPlus, GitBranch, ListTodo, Home, Link, MessageSquare, Plus, RefreshIcon, Settings, Settings2, SquareTerminal, Trash2, X } from "./icons";
import { AgentLogo, agentLabel } from "./agents";
import { StatusGlyph } from "./status";
import { ask } from "./ui/Confirm";
import { pickImport, type AttachAgent, type ImportAs } from "./ui/ImportDialog";
import { openProjectForm } from "./ui/ProjectForm";
import { branchPrefix, maestroBaseArg, nextAgentBranch } from "./agentForm";
import { keysOf, tip } from "./shortcuts";
import { openMenu, pointOf, type MenuAt, type MenuItem } from "./ui/Menu";
import { activeTab, groupView, IS_WINDOW, selectAttention, SYSTEM_ROOT, usePr, useStore, type NewAgentTarget, type SystemView, type Worktree } from "./store";
import { knownFolders, spaceOf } from "./tabModel";
import { sidebarDrag } from "./Workspace";
import { useSettings } from "./settings";
import { UsageButton } from "./UsageButton";
import { ProjectIcon } from "./ProjectIcon";
import { AttentionButton } from "./nodes/Attention";
import { MemoryNotice } from "./MemoryNotice";
import { UpdateNotice } from "./UpdateNotice";
import { useAgentMenu } from "./agentMenu";
import { openInItems } from "./openIn";
import { copyText, folderTarget, openInSplit, openInWindow, showAgentAs } from "./agentActions";
import { effectiveView, viewSwitch } from "./settingsMigrate";
import { agentKey, blockRepos, cardRows, cardStatus, childCount, flatAgentOrder, isListed, MAX_DEPTH, reasonText, rowMeta, rowsAbove, sidebarBlocks, stepPath, subtree, visibleRows, type CardRow } from "./sidebarModel";
import { folderKey } from "./worktreeModel";
import { busyNote } from "./discardText";
import { ciOf, countByRoot, isBlocking, samePath, waitsAt } from "./attention";
import type { PullRequest, Repo, RepoGroup } from "./types";
import { ciLabel } from "./nodes/PrCard";

// which projects are folded (their roots, kept across restarts); the old switch folded the whole list at once
const FOLD_KEY = "maestro.foldedProjects";
const OLD_SHUT_KEY = "maestro.projectsShut";

/** The folded projects' roots, as last saved (also read by Ctrl+Shift+↑/↓, which skips them). */
export function readFolded(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// which groups are folded (their folders, kept across restarts)
const GROUP_FOLD_KEY = "maestro.foldedGroups";

/** The folded groups' folders, as last saved (also read by Ctrl+Shift+↑/↓, which skips their projects). */
export function readFoldedGroups(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(GROUP_FOLD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** The folded groups and a setter that saves them (only groups still listed). */
function useFoldedGroups(groups: RepoGroup[]) {
  const [folded, setState] = useState(readFoldedGroups);
  const save = (next: string[]) => {
    const kept = next.filter((root) => groups.some((g) => g.root === root));
    setState(kept);
    try {
      localStorage.setItem(GROUP_FOLD_KEY, JSON.stringify(kept));
    } catch {}
  };
  return [folded, save] as const;
}

// which worktrees have the worktrees under them folded away (their folders as keys, kept across restarts; the name
// is from when a row was an agent: a folder's key is its first agent's `agentKey`, so what was saved then still reads)
const AGENT_FOLD_KEY = "maestro.foldedAgents";

/** The worktrees folded, as last saved (also read by Ctrl+Shift+↑/↓, which skips what is under them). */
export function readFoldedAgents(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(AGENT_FOLD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const useAgentFold = create<{ folded: string[] }>(() => ({ folded: readFoldedAgents() }));

/** Folds or unfolds the worktrees under worktree `folder`, and saves the list (folders no longer listed drop out). */
function toggleAgentFold(folder: string) {
  const k = folderKey(folder);
  const listed = new Set(useStore.getState().worktrees.map((w) => folderKey(w.path)));
  const cur = useAgentFold.getState().folded.filter((x) => listed.has(x));
  const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
  useAgentFold.setState({ folded: next });
  try {
    localStorage.setItem(AGENT_FOLD_KEY, JSON.stringify(next));
  } catch {}
}

/** Unfolds the worktrees in `keys` (folder keys), so what hangs under them shows; saved like a toggle. */
function unfoldAgents(keys: string[]) {
  const cur = useAgentFold.getState().folded;
  const next = cur.filter((x) => !keys.includes(x));
  if (next.length === cur.length) return;
  useAgentFold.setState({ folded: next });
  try {
    localStorage.setItem(AGENT_FOLD_KEY, JSON.stringify(next));
  } catch {}
}

// A worktree card's agents folded to one row of logos (by folder key), kept across restarts.
const CARD_FOLD_KEY = "maestro.foldedCards";
const readCardFold = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(CARD_FOLD_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
const useCardFold = create<{ folded: string[] }>(() => ({ folded: readCardFold() }));
/** Opens a card folded to logos (by folder key). */
function unfoldCard(key: string) {
  const cur = useCardFold.getState().folded;
  if (!cur.includes(key)) return;
  const next = cur.filter((x) => x !== key);
  useCardFold.setState({ folded: next });
  try {
    localStorage.setItem(CARD_FOLD_KEY, JSON.stringify(next));
  } catch {}
}
function toggleCardFold(folder: string) {
  const k = folderKey(folder);
  const cur = useCardFold.getState().folded;
  const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
  useCardFold.setState({ folded: next });
  try {
    localStorage.setItem(CARD_FOLD_KEY, JSON.stringify(next));
  } catch {}
}

/**
 * What the focused group shows, for the sidebar's one highlight: the project (its space), a worktree (its space) or an
 * agent (its chat on screen).
 */
function useScreen() {
  return useStore(
    useShallow((s) => {
      const g = s.focus ? s.groups[s.focus] : undefined;
      if (!g) return { root: null as string | null, space: null as string | null, chat: null as string | null };
      const a = activeTab(groupView(g));
      return { root: g.root, space: spaceOf(g, knownFolders(s.worktrees, g.root)), chat: a && a.kind === "wt" && !a.zone ? a.path : null };
    }),
  );
}

/** The folded projects and a setter that saves them (only roots still in the list). */
function useFolded(repos: Repo[], ready: boolean) {
  const [folded, setFoldedState] = useState(readFolded);
  const save = (next: string[]) => {
    const kept = next.filter((root) => repos.some((r) => r.root === root));
    setFoldedState(kept);
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify(kept));
    } catch {}
  };
  // once the list is read: the old "projects folded" switch becomes every project folded, then it's gone
  useEffect(() => {
    if (!ready) return;
    try {
      const old = localStorage.getItem(OLD_SHUT_KEY);
      if (old === null) return;
      localStorage.removeItem(OLD_SHUT_KEY);
      if (old === "1" && localStorage.getItem(FOLD_KEY) === null) save(repos.map((r) => r.root));
    } catch {}
  }, [ready]);
  return [folded, save] as const;
}

/**
 * 목록에서 제거: asks first (the app's confirmation), then takes the project off the list; the files and worktrees on
 * disk stay. True once it's gone (a failure shows as a toast). The project menu and settings → 프로젝트 use it.
 */
export async function removeFromList(r: Repo): Promise<boolean> {
  const ok = await ask({ title: `'${r.name}'을 목록에서 제거할까요?`, body: "디스크의 파일과 워크트리는 지우지 않아요", confirm: "목록에서 제거", danger: true });
  if (!ok) return false;
  const s = useStore.getState();
  try {
    await s.removeRepo(r.root);
    return true;
  } catch (e) {
    s.setError(e);
    return false;
  }
}

/**
 * The repos right inside `folder` in the 가져오기 dialog, and taking the picked ones in: each on its own or as one
 * group. `ways`: a folder just picked offers both, a group's 새 저장소 찾기 only the group. False when cancelled.
 */
async function importFrom(folder: string, name: string, ways: ImportAs[]): Promise<boolean> {
  const s = useStore.getState();
  const found = await ipc.scanFolder(folder);
  const listed = new Set(s.repos.map((r) => agentKey(r.root)));
  const r = await pickImport({ name, ways, repos: found.map((f) => ({ ...f, listed: listed.has(agentKey(f.root)) })) });
  if (!r) return false;
  if (r.as === "group") await s.addRepoGroup(folder, r.picks);
  else for (const root of r.picks) await s.addRepo(root);
  if (r.attach) await attachAgents(r.picks, r.attach);
  return true;
}

/**
 * 에이전트 붙이기 after 가져오기: every project in `roots` gets the same agent, as its Lead (`createMaestro`, working
 * in the project folder) or as an agent on a new `<agent>-N` worktree ("codex-2") off its default branch. One after another; the
 * ones that fail are named in one toast and the rest go on. Each starts like one made in the new agent dialog.
 */
async function attachAgents(roots: string[], a: AttachAgent) {
  const failed: string[] = [];
  for (const root of roots) {
    const s = useStore.getState();
    const repo = s.repos.find((r) => samePath(r.root, root));
    if (!repo) continue;
    try {
      const info =
        a.role === "maestro"
          ? await ipc.createMaestro({ projectRoot: repo.root, adapterId: a.adapterId, permissionMode: a.permissionMode, model: a.model, baseBranch: maestroBaseArg(repo.defaultBranch, repo.defaultBranch) })
          : await ipc.createAgent({
              projectRoot: repo.root,
              adapterId: a.adapterId,
              permissionMode: a.permissionMode,
              branchName: nextAgentBranch(await ipc.listBranches(repo.root).catch(() => null), branchPrefix(agentLabel(a.adapterId))),
              baseBranch: repo.defaultBranch || "HEAD",
              existingBranch: false,
              name: "",
              description: "",
              model: a.model,
            });
      s.upsert(repo.root, info);
    } catch (e) {
      failed.push(`${repo.name}: ${e}`);
    }
  }
  if (failed.length) useStore.getState().setError(`에이전트를 붙이지 못한 프로젝트가 있어요\n${failed.join("\n")}`);
}

/** A group's 새 저장소 찾기: the repos in its folder, the listed ones checked and fixed, the new ones to pick. */
const findNewRepos = (g: RepoGroup) => importFrom(g.root, g.name, ["group"]).catch(useStore.getState().setError);

/**
 * 프로젝트 추가 (the sidebar head's `FolderPlus`, the empty list's and the empty stage's button): a menu of the three
 * ways in, under `at`. `owner` stays lit while it's open.
 */
export function addProjectMenu(at: MenuAt, owner?: Element) {
  openMenu(
    at,
    [
      { label: "폴더 열기…", icon: <FolderOpen size={14} />, onSelect: () => void addProject() },
      { label: "저장소 클론…", icon: <Link size={14} />, onSelect: () => void cloneProject() },
      { label: "새 프로젝트…", icon: <FolderPlus size={14} />, onSelect: () => void newProject() },
    ],
    { owner },
  );
}

/** 폴더 열기: a folder picked in the OS dialog, added (`addFolder`). */
export async function addProject() {
  try {
    const dir = await open({ directory: true, title: "프로젝트 폴더 선택" });
    if (typeof dir === "string") await addFolder(dir);
  } catch (e) {
    useStore.getState().setError(e);
  }
}

/** 저장소 클론: the form clones into a new folder, which is then added like a picked one (an empty repo still asks for its first commit). */
export async function cloneProject() {
  try {
    const dir = await openProjectForm("clone");
    if (dir) await addFolder(dir);
  } catch (e) {
    useStore.getState().setError(e);
  }
}

/** 새 프로젝트: the form makes a new folder with its own repo and first commit, which is then added. */
export async function newProject() {
  try {
    const dir = await openProjectForm("new");
    if (dir) await addFolder(dir);
  } catch (e) {
    useStore.getState().setError(e);
  }
}

/**
 * Adds a folder as a project and opens it. A folder that isn't a git repo but holds some opens 가져오기 (pick them,
 * then each on its own or as a group); any other folder without a git repo with a commit yet is set up first, if the
 * user agrees. Rejects with what went wrong.
 */
async function addFolder(dir: string) {
  // worktrees need a git repo with at least one commit: offer to set that up rather than refuse the folder
  const state = await ipc.repoState(dir);
  // a folder of repos (maestro-IADE/{maestro, maestro-web, …}): offered for import, not a git init
  if (state === "none" && (await ipc.scanFolder(dir)).length) {
    await importFrom(dir, dir.split(/[\\/]/).filter(Boolean).pop() ?? dir, ["separate", "group"]);
    return;
  }
  if (state !== "ready") {
    const ok = await ask(
      state === "none"
        ? { title: "Git 저장소가 아니에요", body: "git init을 하고 지금 있는 파일로 첫 커밋을 만들어 프로젝트로 추가해요", list: [dir], confirm: "Git 저장소로 만들고 추가" }
        : { title: "아직 커밋이 없어요", body: "에이전트가 갈라져 나올 첫 커밋이 필요해요. 지금 있는 파일로 첫 커밋을 만들어 프로젝트로 추가해요.", list: [dir], confirm: "첫 커밋 만들고 추가" },
    );
    if (!ok) return;
    await ipc.initRepo(dir);
  }
  await useStore.getState().addRepo(dir);
}

/** The new agent dialog for a project (its map comes up behind it, where the new agent appears). */
function newAgent(root: string, mode: NewAgentTarget["mode"] = "agent") {
  const s = useStore.getState();
  s.setActive(root);
  s.openNewAgent({ root, mode });
}

/**
 * Ctrl+Shift+↑/↓ (shortcuts.ts): opens the agent before or after the one on screen, in sidebar order (a worktree's
 * agents one after another), skipping folded projects and the agents the list doesn't show; it stops at either end.
 */
export function stepAgent(dir: -1 | 1) {
  const s = useStore.getState();
  const blocks = sidebarBlocks(shownRepos(s.repos, useSettings.getState().hiddenProjects), s.repoGroups);
  // a folded group hides its projects like a folded project does
  const shutGroups = readFoldedGroups();
  const hidden = blocks.flatMap((b) => (b.kind === "group" && shutGroups.includes(b.group.root) ? b.repos.map((r) => r.root) : []));
  // the list's own rule (`isListed`), so a step never lands on a row that isn't there (a helper that closed)
  const showBare = useSettings.getState().showBareWorktrees;
  const next = stepPath(flatAgentOrder(blockRepos(blocks), s.worktrees, [...readFolded(), ...hidden], useAgentFold.getState().folded, (w) => isListed(w, showBare, s.selectedPath)), s.selectedPath, dir);
  if (next) s.select(next);
}

/** The worktree heads, agent rows and project heads of the list, in screen order: ↑/↓ move the focus between them. */
const LIST_ITEMS = ".rgroup-head, .repo-head, .sess-row, .sess-agent";
function onListKey(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const t = e.target;
  if (!(t instanceof HTMLElement) || !t.matches(LIST_ITEMS)) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(LIST_ITEMS)];
  const next = items[items.indexOf(t) + (e.key === "ArrowDown" ? 1 : -1)];
  e.preventDefault();
  next?.focus();
}

/** Shift+F10 and the menu key: the item's menu, under it (no pointer to open it at). */
const isMenuKey = (e: React.KeyboardEvent) => (e.shiftKey && e.key === "F10") || e.key === "ContextMenu";

/**
 * The left sidebar: a 32px head (프로젝트, fold all, add a project), the projects with their agents (scrolls), and a
 * foot with the shared 문서 and 런북 (docs/features/ui/side-panels.md).
 */
/** The projects the sidebar and the rail list: every one but those hidden (설정 → 프로젝트 shows them again). */
export function shownRepos(repos: Repo[], hidden: string[]): Repo[] {
  return hidden.length ? repos.filter((r) => !hidden.some((h) => samePath(h, r.root))) : repos;
}

/** Hides a project from the sidebar and the rail; it stays in the list (설정 → 프로젝트 → 사이드바 brings it back). */
export function setProjectHidden(root: string, hide: boolean) {
  const s = useSettings.getState();
  const rest = s.hiddenProjects.filter((h) => !samePath(h, root));
  s.set({ hiddenProjects: hide ? [...rest, root] : rest });
}

export function Sidebar() {
  const ready = useStore((s) => s.ready);
  const allRepos = useStore((s) => s.repos);
  const hiddenProjects = useSettings((s) => s.hiddenProjects);
  const repos = shownRepos(allRepos, hiddenProjects);
  const groups = useStore((s) => s.repoGroups);
  const [folded, setFolded] = useFolded(repos, ready);
  const [shutGroups, setShutGroups] = useFoldedGroups(groups);
  const blocks = sidebarBlocks(repos, groups);
  // the board the focused group shows, while it's on the system project (its row is lit)
  const sys = useStore((s) => (s.activeRoot === SYSTEM_ROOT ? s.systemView : undefined));
  const allFolded = repos.length > 0 && repos.every((r) => folded.includes(r.root));
  const toggle = (root: string) => setFolded(folded.includes(root) ? folded.filter((x) => x !== root) : [...folded, root]);

  // the agent whose chat comes on screen (made, started from 작업, a tab, a link) shows on the list: its group, its
  // project, the worktrees it hangs under and its card unfold, and its row scrolls into view. Only when it comes on
  // screen: what the user folds afterwards stays folded
  const chat = useScreen().chat;
  const showBare = useSettings((s) => s.showBareWorktrees);
  const known = useStore((s) => !!chat && s.worktrees.some((w) => samePath(w.path, chat)));
  useEffect(() => {
    if (!chat || !known) return;
    const all = useStore.getState().worktrees;
    const w = all.find((x) => samePath(x.path, chat))!;
    if (folded.includes(w.root)) setFolded(folded.filter((x) => x !== w.root));
    const g = blocks.find((b) => b.kind === "group" && b.repos.some((r) => r.root === w.root));
    if (g?.kind === "group" && shutGroups.includes(g.group.root)) setShutGroups(shutGroups.filter((x) => x !== g.group.root));
    const rows = cardRows(all.filter((x) => x.root === w.root), (x) => isListed(x, showBare, chat));
    unfoldAgents(rowsAbove(rows, chat).map((r) => r.key));
    const card = rows.find((r) => r.agents.some((a) => samePath(a.path, chat)));
    if (card && card.agents.length > 1) unfoldCard(card.key);
  }, [chat, known]);

  const removeProject = async (r: Repo) => {
    if (await removeFromList(r)) setFolded(folded.filter((x) => x !== r.root));
  };

  // the project menu (⋯ and right click): making things first, the removal last and red
  const projectMenu = (r: Repo, at: MenuAt, owner: Element) => {
    const s = useStore.getState();
    const maestro = s.worktrees.find((w) => w.root === r.root && w.isMaestro);
    openMenu(
      at,
      [
        { label: "새 워크트리", icon: <Plus size={14} />, onSelect: () => newAgent(r.root) },
        maestro
          ? { label: "프로젝트 폴더 에이전트 열기", onSelect: () => useStore.getState().select(maestro.path, true) }
          : { label: "프로젝트 폴더 에이전트 만들기", onSelect: () => newAgent(r.root, "maestro") },
        { label: "분할로 열기", icon: <Columns2 size={14} />, onSelect: () => useStore.getState().openProject(r.root) },
        { label: "터미널 열기", icon: <SquareTerminal size={14} />, onSelect: () => useStore.getState().openTerminal(r.root) },
        ...openInItems(r.root),
        { label: "프로젝트 설정…", icon: <Settings size={14} />, onSelect: () => useStore.getState().openSettings({ section: "projects", root: r.root }) },
        { label: "폴더 경로 복사", icon: <Copy size={14} />, onSelect: () => copyText(r.root) },
        "sep",
        { label: "숨기기", icon: <EyeOff size={14} />, onSelect: () => setProjectHidden(r.root, true) },
        { label: "목록에서 제거…", icon: <X size={14} />, danger: true, onSelect: () => void removeProject(r) },
      ],
      { owner },
    );
  };

  // the group menu (⋯ and right click): look for new repos first, ungroup, and taking it all off the list last and red
  const groupMenu = (g: RepoGroup, members: Repo[], at: MenuAt, owner: Element) => {
    const s = useStore.getState();
    openMenu(
      at,
      [
        { label: "새 저장소 찾기", icon: <RefreshIcon />, onSelect: () => void findNewRepos(g) },
        { label: "폴더 경로 복사", icon: <Copy size={14} />, onSelect: () => copyText(g.root) },
        "sep",
        { label: "그룹 풀기", onSelect: () => void s.ungroup(g.root).catch(s.setError) },
        { label: "목록에서 제거…", icon: <X size={14} />, danger: true, onSelect: () => void removeGroupFromList(g, members) },
      ],
      { owner },
    );
  };

  const project = (r: Repo) => (
    <ProjectGroup key={r.root} repo={r} folded={folded.includes(r.root)} onFold={() => toggle(r.root)} onMenu={(at, owner) => projectMenu(r, at, owner)} />
  );

  const navRow = (view: SystemView, label: string, icon: React.ReactNode, hint: string) => (
    <button className="sb-nav" data-on={sys === view || undefined} title={hint} onClick={() => useStore.getState().openSystem(view)} {...sidebarDrag({ open: "system", view })}>
      {icon}
      {label}
    </button>
  );

  return (
    <aside className="sidebar">
      {/* what every project shares, above the projects (as Linear keeps Inbox and My issues above its teams) */}
      <nav className="sb-top">
        {navRow("tasks", "작업", <ListTodo />, "프로젝트들의 GitHub 이슈와 PR")}
        {navRow("docs", "문서", <FileText />, "모든 프로젝트가 같이 쓰는 문서 (페르소나, 지침, PRD, 디자인, RAG)")}
        {navRow("playbooks", "런북", <BookOpen />, "에이전트에게 일을 나누는 절차")}
      </nav>
      <div className="sb-head">
        <span className="sb-title">프로젝트</span>
        <button
          className="icon sb-head-btn"
          title={allFolded ? "모두 펴기" : "모두 접기"}
          aria-label={allFolded ? "모두 펴기" : "모두 접기"}
          disabled={!repos.length}
          onClick={() => setFolded(allFolded ? [] : repos.map((r) => r.root))}
        >
          {allFolded ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
        </button>
        <button className="icon sb-head-btn" title="프로젝트 추가" aria-label="프로젝트 추가" aria-haspopup="menu" onClick={(e) => addProjectMenu(e.currentTarget)}>
          <FolderPlus size={14} />
        </button>
      </div>
      <div className="sb-body" onKeyDown={onListKey}>
        {blocks.map((b) =>
          b.kind === "repo" ? (
            project(b.repo)
          ) : (
            <RepoGroupBlock
              key={b.group.root}
              group={b.group}
              repos={b.repos}
              folded={shutGroups.includes(b.group.root)}
              onFold={() => setShutGroups(shutGroups.includes(b.group.root) ? shutGroups.filter((x) => x !== b.group.root) : [...shutGroups, b.group.root])}
              onMenu={(at, owner) => groupMenu(b.group, b.repos, at, owner)}
            >
              {b.repos.map(project)}
            </RepoGroupBlock>
          ),
        )}
        {/* every project hidden: say so, and where they come back */}
        {ready && !repos.length && allRepos.length > 0 && (
          <div className="sb-empty">
            <p className="muted small">숨긴 프로젝트 {allRepos.length}개</p>
            <button className="sb-empty-btn" onClick={() => useStore.getState().openSettings({ section: "projects" })}>
              <Settings size={14} />
              설정에서 보이기
            </button>
          </div>
        )}
        {ready && !allRepos.length && (
          <div className="sb-empty">
            <p className="muted small">프로젝트 폴더를 추가하면 에이전트마다 따로 된 작업 폴더에서 일해요</p>
            <button className="sb-empty-btn" aria-haspopup="menu" onClick={(e) => addProjectMenu(e.currentTarget)}>
              <FolderPlus size={14} />
              프로젝트 추가
            </button>
          </div>
        )}
      </div>
      <nav className="sb-foot">
        {/* settings sit at the sidebar's foot, a gear on its right end; the top bar has its gear only while this
            sidebar is hidden (App.tsx). 사용량 sits across from it, at the left end (UsageButton.tsx), with 확인할 일
            the memory warning and a new version's button (at the rail's foot while the sidebar is hidden) */}
        <span className="sb-foot-left">
          <UsageButton />
          <AttentionButton />
          <MemoryNotice />
          <UpdateNotice />
        </span>
        <button className="icon sb-gear" title={tip("settings")} aria-label="설정" onClick={() => useStore.getState().openSettings()}>
          <Settings />
        </button>
      </nav>
    </aside>
  );
}

/** 목록에서 제거 for a group: asks first, then takes each of its projects off the list and forgets the group. Files stay. */
async function removeGroupFromList(g: RepoGroup, members: Repo[]) {
  const ok = await ask({
    title: `'${g.name}' 그룹을 목록에서 제거할까요?`,
    body: members.length ? `프로젝트 ${members.length}개도 목록에서 빠져요. 디스크의 파일과 워크트리는 지우지 않아요` : "디스크의 파일은 지우지 않아요",
    list: members.map((r) => r.name),
    confirm: "목록에서 제거",
    danger: true,
  });
  if (!ok) return;
  const s = useStore.getState();
  try {
    for (const r of members) await s.removeRepo(r.root);
    await s.ungroup(g.root);
  } catch (e) {
    s.setError(e);
  }
}

/**
 * A group (docs/features/ui/side-panels.md "그룹"): a 28px head (anywhere folds it; ⋯ and a right click open its
 * menu) and, unfolded, its projects stepped in 12px. Folded, it keeps what waits in its projects, like a project.
 */
function RepoGroupBlock({ group, repos, folded, onFold, onMenu, children }: { group: RepoGroup; repos: Repo[]; folded: boolean; onFold: () => void; onMenu: (at: MenuAt, owner: Element) => void; children: React.ReactNode }) {
  const waiting = useStore((s) => {
    const by = countByRoot(selectAttention(s).filter(isBlocking));
    return repos.reduce((n, r) => n + (by[r.root] ?? 0), 0);
  });
  return (
    <section className="rgroup">
      <div
        className="rgroup-head"
        role="button"
        tabIndex={0}
        aria-expanded={!folded}
        title={group.root}
        onClick={onFold}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (isMenuKey(e)) {
            e.preventDefault();
            return onMenu(e.currentTarget, e.currentTarget);
          }
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          onFold();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onMenu(e.clientX || e.clientY ? pointOf(e) : e.currentTarget, e.currentTarget);
        }}
      >
        <span className="repo-caret" data-open={!folded || undefined} aria-hidden>
          <ChevronRight size={12} />
        </span>
        <Folder size={14} className="rgroup-icon" />
        <span className="rgroup-name ellipsis">{group.name}</span>
        {folded && waiting > 0 ? <span className="repo-sum" data-warn>승인 대기 {waiting}</span> : <span className="rgroup-count">{repos.length}</span>}
        <span className="repo-actions">
          <button
            type="button"
            className="icon"
            title="그룹 메뉴"
            aria-label="그룹 메뉴"
            aria-haspopup="menu"
            onClick={(e) => {
              e.stopPropagation();
              onMenu(e.currentTarget, e.currentTarget.closest(".rgroup-head")!);
            }}
          >
            <Ellipsis size={14} />
          </button>
        </span>
      </div>
      {!folded && (
        <div className="rgroup-body" role="group" aria-label={`${group.name} 프로젝트`}>
          {children}
        </div>
      )}
    </section>
  );
}

/**
 * What keeps a project's agents waiting for the user (확인할 일 that block: tool approvals, terminal questions, merge
 * requests; not PRs), and how many agents work.
 */
function useProjectSummary(root: string) {
  const waiting = useStore((s) => countByRoot(selectAttention(s).filter(isBlocking))[root] ?? 0);
  const running = useStore((s) => s.worktrees.filter((w) => w.root === root && w.status === "RUNNING").length);
  return { waiting, running };
}

/**
 * One project: its 28px head (the chevron folds it, anywhere else opens its map at once; on hover `+` and ⋯ cover
 * the folded summary) and, unfolded, its agents.
 */
function ProjectGroup({ repo: r, folded, onFold, onMenu }: { repo: Repo; folded: boolean; onFold: () => void; onMenu: (at: MenuAt, owner: Element) => void }) {
  const active = useStore((s) => s.activeRoot === r.root);
  const selectedPath = useStore((s) => s.selectedPath);
  const screen = useScreen();
  const projectOn = screen.root === r.root && screen.space === null;
  const allWts = useStore((s) => s.worktrees);
  // worktrees made outside the app with no agent attached stay off the list unless the setting shows them, and so
  // does a helper that reported and closed, unless it is the one on screen (`isListed`). Who leads whom is still
  // read from every agent of the project, so the filter goes in as a rule, not as a shorter list
  const showBare = useSettings((s) => s.showBareWorktrees);
  const mine = allWts.filter((w) => w.root === r.root);
  const { waiting, running } = useProjectSummary(r.root);
  const foldedAgents = useAgentFold((s) => s.folded);
  // one card per folder; a card with several listed agents also draws a row for each of them
  const rows = cardRows(mine, (w) => isListed(w, showBare, selectedPath));
  const shown = visibleRows(rows, foldedAgents);
  const { setActive } = useStore.getState();
  const summary = !folded ? null : waiting > 0 ? (
    <span className="repo-sum" data-warn>승인 대기 {waiting}</span>
  ) : running > 0 ? (
    <span className="repo-sum">작업 중 {running}</span>
  ) : null;

  return (
    <section className="repo" data-active={active || undefined}>
      <div
        className="repo-head"
        role="button"
        tabIndex={0}
        aria-expanded={!folded}
        data-on={projectOn || undefined}
        title={`${r.name} · ${r.defaultBranch} · ${r.root}`}
        // the project's space: its map, and the worktrees' canvases as its tabs
        onClick={() => useStore.getState().openProjectSpace(r.root)}
        // dragged onto the stage: opens where it lands (an edge splits that way)
        {...sidebarDrag({ open: "project", root: r.root })}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (isMenuKey(e)) {
            e.preventDefault();
            return onMenu(e.currentTarget, e.currentTarget);
          }
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          setActive(r.root);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          // the menu key and Shift+F10 come with no pointer: under the head then
          onMenu(e.clientX || e.clientY ? pointOf(e) : e.currentTarget, e.currentTarget);
        }}
      >
        <button
          type="button"
          className="repo-caret"
          data-open={!folded || undefined}
          title={folded ? "펴기" : "접기"}
          aria-label={folded ? "펴기" : "접기"}
          onClick={(e) => {
            e.stopPropagation();
            onFold();
          }}
        >
          <ChevronRight size={12} />
        </button>
        <ProjectIcon root={r.root} name={r.name} size={16} />
        <span className="repo-name ellipsis">{r.name}</span>
        {summary}
        {/* only a new worktree here; a worktree's terminal, its agents and its menu are on its card (the project's menu:
            a right click) */}
        <span className="repo-actions">
          <button
            type="button"
            className="icon"
            title="새 워크트리"
            aria-label="새 워크트리"
            onClick={(e) => {
              e.stopPropagation();
              newAgent(r.root);
            }}
          >
            <Plus size={14} />
          </button>
        </span>
      </div>
      {!folded && (
        <div className="sess-list" role="group" aria-label={`${r.name} 에이전트`}>
          {/* one card per worktree: its head (a click opens the worktree's tab, its canvas), then its agents (a click
              opens that agent's chat), or folded, one row of their logos */}
          {shown.map((card) => (
            <WorktreeCard key={card.key} card={card} rows={rows} root={r.root} />
          ))}
          {!rows.length && (
            <button type="button" className="wt-empty" onClick={() => newAgent(r.root)}>
              <Plus size={14} />
              새 워크트리
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * One worktree's card: its head (a click opens the worktree's tab, its canvas), then its agents (a click opens that
 * agent's chat), or folded, one row of their logos. `rows`: its project's cards, for the cards hanging under it.
 * `flat`: drawn alone (the rail's pop-out), with no indent or tree lines.
 */
function WorktreeCard({ card, rows, root, flat }: { card: CardRow; rows: CardRow[]; root: string; flat?: boolean }) {
  const selectedPath = useStore((s) => s.selectedPath);
  const screen = useScreen();
  const compact = useSettings((s) => s.sidebarDensity === "one");
  const foldedAgents = useAgentFold((s) => s.folded);
  const foldedCards = useCardFold((s) => s.folded);
  // the agents waiting for the user: a folded worktree's count chip turns amber when one of them is under it
  const waitingKeys = useStore(useShallow((s) => selectAttention(s).filter(isBlocking).map((i) => agentKey(i.path))));
  const at = rows.indexOf(card);
  const folded = foldedAgents.includes(card.key);
  const below = folded ? subtree(rows, at) : [];
  const kids = childCount(rows, at);
  const shut = foldedCards.includes(card.key);
  const hang = !flat && kids > 0 && !folded && card.depth < MAX_DEPTH;
  const shown = flat ? 0 : card.shown;
  // lit while its space is on screen, its canvas or one of its agents' chats (that agent's row lit too); the face
  // only for the canvas, so the agent's row stands out on it
  const lit = screen.root === root && screen.space === card.key;
  const chosen = (a: Worktree) => !!screen.chat && samePath(a.path, screen.chat);
  return (
    <div className="wt-card" style={{ marginLeft: shown * INDENT }} data-lead={!!card.primary?.isMaestro || undefined} data-on={lit || undefined} data-canvas={(lit && !screen.chat) || undefined}>
      {/* the tree between worktrees: one line per level, left of the card, coming out of the bottom of the card
          it hangs from (its `CARD_GUIDE`) */}
      {Array.from({ length: shown }, (_, k) => (
        <span key={k} className="wt-guide" style={{ left: CARD_GUIDE + (k - shown) * INDENT }} aria-hidden />
      ))}
      <SessionRow
        row={card}
        compact={compact}
        selectedPath={selectedPath}
        kids={kids}
        folded={folded}
        hiddenWaiting={below.reduce((n, b) => n + b.agents.filter((a) => waitingKeys.includes(agentKey(a.path))).length, 0)}
      />
      {card.agents.length === 1 ? (
        // one agent: its row as it is, no list to fold
        <div className="wt-agents" data-single data-chosen={chosen(card.agents[0]) || undefined}>
          <AgentRow w={card.agents[0]} shown={0} selected={chosen(card.agents[0])} hang={hang} />
        </div>
      ) : card.agents.length > 1 &&
        (shut ? (
          <button type="button" className="wt-agents-shut" title={`에이전트 ${card.agents.length}개`} onClick={() => toggleCardFold(card.folder)}>
            <span className="wt-agents-logos">
              <StatusGlyph {...cardStatus(card.agents)} />
              {card.agents.map((a) => (
                <AgentLogo key={a.path} id={a.adapterId} size={14} />
              ))}
            </span>
            <ChevronRight size={14} />
          </button>
        ) : (
          // opened: the toggle and its agents on one lit face, the agent whose chat is on screen in the
          // strongest text and the others quieter
          <div className="wt-agents" data-chosen={card.agents.some(chosen) || undefined}>
            <button type="button" className="wt-agents-head" aria-expanded onClick={() => toggleCardFold(card.folder)}>
              <span>에이전트 {card.agents.length}개</span>
              <ChevronDown size={14} />
            </button>
            {card.agents.map((a) => (
              <AgentRow key={a.path} w={a} shown={0} selected={chosen(a)} hang={hang} />
            ))}
          </div>
        ))}
    </div>
  );
}

/**
 * The sidebar folded to a rail (App.tsx, while the sidebar is hidden): 문서 and 런북, then the worktree on screen (the
 * focused tab's) as a branch icon with its state. A click opens its card beside the rail, the same card as the
 * sidebar's, where its head and agents open as they do there; the row over it ("‹ 프로젝트") goes up to that
 * project's worktrees (a row each, no agents), and from there to every project. With no worktree on screen the icon
 * starts at the projects.
 * At the foot, the memory warning (while memory is low), 확인할 일 and the settings gear (the
 * sidebar's foot keeps them while it shows). Docs: docs/features/ui/side-panels.md "레일".
 */
export function SideRail() {
  const allRepos = useStore((s) => s.repos);
  const hiddenProjects = useSettings((s) => s.hiddenProjects);
  // the card on screen shows whatever project it is in; the picker lists the shown ones
  const repos = allRepos;
  const shown = shownRepos(allRepos, hiddenProjects);
  const worktrees = useStore((s) => s.worktrees);
  const selectedPath = useStore((s) => s.selectedPath);
  const showBare = useSettings((s) => s.showBareWorktrees);
  const sys = useStore((s) => (s.activeRoot === SYSTEM_ROOT ? s.systemView : undefined));
  const screen = useScreen();
  // the pop-out: the card on screen (`key`), or with nothing on screen the picker (`key` null): the projects, then
  // the worktrees of the one picked (`pick`). Hovering the icon shows it while the pointer stays on the icon or the
  // pop-out; a click (on the icon, or anywhere in the pop-out) pins it until a press outside or Esc
  const [open, setOpen] = useState<{ key: string | null; top: number; left: number; pinned: boolean } | null>(null);
  const leave = useRef<number | undefined>(undefined);
  const [pick, setPick] = useState<string | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const rowsOf = (root: string) => cardRows(worktrees.filter((w) => w.root === root), (w) => isListed(w, showBare, selectedPath));
  const cards = repos.flatMap((r) => {
    const rows = rowsOf(r.root);
    const lit = (c: CardRow) => screen.root === r.root && screen.space === c.key;
    return rows.filter(lit).map((card) => ({ r, rows, card }));
  });
  const current = open?.key ? cards.find((c) => c.card.key === open.key) : undefined;
  const picked = pick ? repos.find((r) => r.root === pick) : undefined;
  const close = () => {
    window.clearTimeout(leave.current);
    setOpen(null);
    setPick(null);
  };
  // the pointer left the icon or the pop-out: an unpinned pop-out goes after a moment (time to cross the gap)
  const away = () => {
    window.clearTimeout(leave.current);
    leave.current = window.setTimeout(() => setOpen((o) => (o && !o.pinned ? (setPick(null), null) : o)), 220);
  };
  const stay = () => window.clearTimeout(leave.current);
  useEffect(() => () => window.clearTimeout(leave.current), []);

  // the pop-out closes on a press outside it and the rail, on Escape, and once something in it opened
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Element;
      if (!pop.current?.contains(t) && !t.closest?.(".side-rail")) close();
    };
    const key = (e: KeyboardEvent) => void (e.key === "Escape" && close());
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", down);
      window.removeEventListener("keydown", key);
    };
  }, [!!open]);
  // another tab came on screen: the card open is not its card
  useEffect(() => void (open?.key && !current && close()), [open, current]);

  const at = (el: Element) => {
    const b = el.getBoundingClientRect();
    return { top: b.top, left: b.right + 8 };
  };
  // a click pins it (or, pinned already, closes it)
  const toggle = (key: string | null, el: Element) => {
    stay();
    if (open && open.key === key && open.pinned) return close();
    if (!open || open.key !== key) setPick(null);
    setOpen({ key, ...at(el), pinned: true });
  };
  // hovering shows it unpinned (a pinned one stays as it is)
  const peek = (key: string | null, el: Element) => {
    stay();
    if (open?.pinned) return;
    if (!open || open.key !== key) setPick(null);
    setOpen({ key, ...at(el), pinned: false });
  };

  const navButton = (view: SystemView, label: string, icon: React.ReactNode) => (
    <button className="icon rail-btn" data-on={sys === view || undefined} title={label} aria-label={label} onClick={() => useStore.getState().openSystem(view)}>
      {icon}
    </button>
  );

  return (
    <nav className="side-rail" aria-label="워크트리">
      {navButton("tasks", "작업", <ListTodo />)}
      {navButton("docs", "문서", <FileText />)}
      {navButton("playbooks", "런북", <BookOpen />)}
      <span className="rail-sep" aria-hidden />
      {cards.map(({ r, card }) => {
        const w = card.primary ?? card.agents[0];
        const st = cardStatus(card.agents);
        return (
          <button
            key={card.key}
            className="rail-wt"
            aria-expanded={open?.key === card.key}
            aria-label={`${r.name} · ${w.name}`}
            onMouseEnter={(e) => peek(card.key, e.currentTarget)}
            onMouseLeave={away}
            onClick={(e) => toggle(card.key, e.currentTarget)}
          >
            <GitBranch size={18} />
            <span className="rail-state">
              <StatusGlyph status={st.status} unread={st.unread} noAgent={st.noAgent} size={10} />
            </span>
          </button>
        );
      })}
      {/* no worktree on screen: the same icon, quieter, picks one (project, then worktree) */}
      {!cards.length && repos.length > 0 && (
        <button
          className="rail-wt"
          data-empty
          aria-expanded={!!open && open.key === null}
          aria-label="워크트리 열기"
          onMouseEnter={(e) => peek(null, e.currentTarget)}
          onMouseLeave={away}
          onClick={(e) => toggle(null, e.currentTarget)}
        >
          <GitBranch size={18} />
        </button>
      )}
      <div className="rail-foot">
        <UpdateNotice />
        <MemoryNotice />
        <AttentionButton />
        <button className="icon rail-btn" title={tip("settings")} aria-label="설정" onClick={() => useStore.getState().openSettings()}>
          <Settings />
        </button>
      </div>
      {open &&
        (current || open.key === null) &&
        createPortal(
          <div
            ref={pop}
            className="rail-flyout"
            style={{ top: Math.max(8, Math.min(open.top, window.innerHeight - 320)), left: open.left }}
            onMouseEnter={stay}
            onMouseLeave={away}
            // a row or an agent opened: done here; any other click (back, a project, folding) pins it
            onClickCapture={(e) => {
              if ((e.target as Element).closest(".sess-row, .sess-agent")) setTimeout(close);
              else setOpen((o) => (o ? { ...o, pinned: true } : o));
            }}
          >
            {current ? (
              <>
                {/* up one level: this project's worktrees (and from there, every project) */}
                <button type="button" className="rail-pick-back" onClick={() => (setPick(current.r.root), setOpen({ ...open, key: null, pinned: true }))}>
                  <ChevronRight size={14} className="rail-back-icon" />
                  <ProjectIcon root={current.r.root} name={current.r.name} size={16} />
                  <span className="ellipsis">{current.r.name}</span>
                </button>
                <WorktreeCard card={current.card} rows={current.rows} root={current.r.root} flat />
              </>
            ) : picked ? (
              <>
                {/* up to the list of every project; the project shown under it */}
                <button type="button" className="rail-pick-back" onClick={() => setPick(null)}>
                  <ChevronRight size={14} className="rail-back-icon" />
                  <span className="ellipsis">프로젝트</span>
                </button>
                <div className="rail-pick-title">
                  <ProjectIcon root={picked.root} name={picked.name} size={16} />
                  <span className="ellipsis">{picked.name}</span>
                </div>
                {/* its worktrees, one row each with no agents: a click opens the worktree's tab (its card is then the
                    rail's icon) */}
                <div className="rail-tree-list">
                {rowsOf(picked.root).map((card, i, rows) => {
                  const w = card.primary ?? card.agents[0];
                  return (
                    <button
                      key={card.key}
                      type="button"
                      className="rail-pick"
                      style={{ paddingLeft: TREE_PAD + card.shown * TREE_STEP }}
                      title={w.name !== w.branch ? `${w.name}\n브랜치 ${w.branch}` : w.name}
                      onClick={() => {
                        close();
                        useStore.getState().openFolder(folderKey(card.folder));
                      }}
                    >
                      {treeLines(rows, i).map((l, k) => (
                        <span key={k} className="rail-tree" style={{ left: l.x }} aria-hidden />
                      ))}
                      <GitBranch size={14} />
                      <span className="ellipsis">{w.name}</span>
                      <StatusGlyph {...cardStatus(card.agents)} size={10} />
                    </button>
                  );
                })}
                </div>
                {!rowsOf(picked.root).length && (
                  <button type="button" className="wt-empty" onClick={() => (close(), newAgent(picked.root))}>
                    <Plus size={14} />
                    새 워크트리
                  </button>
                )}
              </>
            ) : (
              shown.map((r) => (
                <button key={r.root} type="button" className="rail-pick" onClick={() => setPick(r.root)}>
                  <ProjectIcon root={r.root} name={r.name} size={16} />
                  <span className="ellipsis">{r.name}</span>
                  <ChevronRight size={14} />
                </button>
              ))
            )}
          </div>,
          document.body,
        )}
    </nav>
  );
}

/** The rail's worktree list: a row's left padding, and how far each level steps in. */
const TREE_PAD = 8;
const TREE_STEP = 16;

/**
 * The guide lines of row `i` of a worktree list (the rail's picker), as the sidebar draws them between cards: one plain
 * vertical line per level it is stepped in, through the centre of that level's icon. No elbows or stubs.
 */
function treeLines(rows: CardRow[], i: number): Array<{ x: number }> {
  return Array.from({ length: rows[i].shown }, (_, k) => ({ x: TREE_PAD + k * TREE_STEP + 7 }));
}

/** What a card knows of the cards under it: the worktrees right under it on the list, whether they are folded away,
 * and how many agents of the folded ones wait for the user. */
type RowKids = { kids: number; folded: boolean; hiddenWaiting: number };

type PrBadge = { text: string; num: string; tone?: "err" | "muted"; title: string };

/** A PR in a row's second line: "#41", "#41 CI 실패" (red) or "#41 병합됨" (muted); a closed one shows nothing. */
function prBadge(p: PullRequest | undefined): PrBadge | null {
  if (!p || p.state === "CLOSED") return null;
  const num = `#${p.number}`;
  const title = `PR ${num} · ${p.state === "MERGED" ? "병합됨" : `CI ${ciLabel(p)}`}${p.error ? ` · 오류: ${p.error}` : ""}`;
  if (p.state === "MERGED") return { text: `${num} 병합됨`, num, tone: "muted", title };
  return ciOf(p) === "failure" ? { text: `${num} CI 실패`, num, tone: "err", title } : { text: num, num, title };
}

/**
 * One worktree in the sidebar, its card's head (docs/features/ui/side-panels.md "워크트리 카드"): 44px, two lines (or
 * 28px, one line, in the compact density).
 *
 * With one listed agent (`multi` false) it is that agent's row, as before cards: the status lane (a click marks it
 * read / unread), the name (the Lead's in the full text colour: no badge, it leads by place, first in its project
 * with its workers hanging under it) and, with worktrees under it, their count chip, which folds them (←/→ on the row
 * too); then the agent logo · branch · PR, or what waits for the user in their place. A click previews it, a double
 * click keeps its tab; ⋯ (on hover) and a right click open its menu. Deeper than three levels it stays at the third
 * indent.
 *
 * With several (`multi`) it stands for the folder and an `AgentRow` per agent follows it: the lane shows the most
 * urgent of them (`cardStatus`) and marks nothing read, the second line is the branch and PR (each agent row says
 * what it waits for), it is never the selected row (lit while one of its agents is on screen), and a click goes to
 * its worktree's tab (store `openFolder`: the inner tab it showed last, else its first agent's).
 *
 * A card keeps its React key while it flips between one and several agents (every time a helper starts or closes), so
 * every hook below runs on every render, whatever `multi` is: nothing may sit behind `if (multi)`.
 */
/** One depth step of a session row's box (px), and where a row's status lane centre sits from its box's left edge
 * (8 padding + half the 16px lane): a child's box starts 4px right of its parent's lane, where the guide runs. */
const INDENT = 20;
const LANE_CENTER = 16;
/** Where a card's line to the worktrees under it runs, from the card's left (inside its border): clear of its rows. */
const CARD_GUIDE = 8;

function SessionRow({ row, compact, selectedPath, kids, folded, hiddenWaiting }: { row: CardRow; compact: boolean; selectedPath: string | null } & RowKids) {
  // the folder's first agent (its name is the worktree's); while that one is off the list, the first that is on it
  const w = row.primary ?? row.agents[0];
  // the head stands for the worktree, whatever number of agents it holds (each has its own row under it)
  const multi = true;
  const selected = false;
  // (the card around it is what is lit while its worktree is on screen: Sidebar `useScreen`)
  const active = false;
  // the second line's reason comes from 확인할 일 (attention.ts), like the top bar and the window title
  const meta = useStore(useShallow((s) => rowMeta(w, selectAttention(s))));
  // read only when `multi` (a boolean: a one-agent card redraws no more often for it)
  const anyWaiting = useStore((s) => {
    const items = selectAttention(s);
    return row.agents.some((a) => waitsAt(items, a.path));
  });
  // (PR records are keyed by the folder)
  const pr = prBadge(usePr(w.path));
  // a several-agent head stands for the folder: the worktree's menu (with one agent, either scope gives the one
  // menu it always had). `busy`: while it, or its whole folder, is being discarded
  const { open: openAgentMenu, busy } = useAgentMenu(w, multi ? "worktree" : "agent");
  const ref = useRef<HTMLDivElement>(null);
  const agg = cardStatus(row.agents);
  const noAgent = meta.line2 === "noAgent";
  const waiting = meta.line2 === "approval" || meta.line2 === "tui" || meta.line2 === "trust" || meta.line2 === "merge";
  const busyText = busyNote(busy);
  // a several-agent head says no waiting reason: each agent row shows its own
  const reason = busyText ?? (multi ? null : reasonText(meta));
  // a same-folder worker shows that instead of its folder's branch
  const where = !multi && w.here ? "같은 폴더" : w.branch;
  const line2Text = reason ?? [where, pr?.text].filter(Boolean).join(" · ");
  const fold = () => toggleAgentFold(row.folder);
  const unread = multi ? agg.unread : w.unread && !noAgent;
  const chipTitle = [`워크트리 ${kids}`, hiddenWaiting > 0 ? `승인 대기 ${hiddenWaiting}` : null, folded ? "펴기" : "접기"].filter(Boolean).join(" · ");
  const deep = row.depth > row.shown ? `${row.depth}단계 아래 워크트리` : null;
  const head = compact ? `${w.name}\n${line2Text}` : w.here ? `${w.name}\n같은 폴더 · 브랜치 ${w.branch}` : w.name !== w.branch ? `${w.name}\n브랜치 ${w.branch}` : w.name;
  const title = [head, deep, w.folder].filter(Boolean).join("\n");

  // brought into view when it becomes the agent on screen (Ctrl+Shift+↑/↓, a tab, the last place on start)
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const { select, markUnread, openFolder } = useStore.getState();
  // the lane: read ↔ unread; while it waits or works there is nothing to mark, so it opens the agent like the row
  const onLane = noAgent ? undefined : () => (waiting || w.status === "RUNNING" ? select(w.path) : markUnread(w.path, !w.unread));
  // what a click opens: the agent itself; a several-agent head goes to its worktree's tab (the inner tab it showed
  // last, else its first agent's)
  const open = (pin?: boolean) => (multi ? openFolder(folderKey(row.folder), pin) : select(w.path, pin));
  // what a drag carries: the agent itself, or for a several-agent head the folder's agent on screen, else its first
  // (read when the drag starts, not at render: the agent on screen may have changed since)
  const target = () => (multi ? folderTarget(w).path : w.path);

  const menu = (at: MenuAt, owner: Element) => openAgentMenu(at, owner);
  const menuLabel = multi ? "워크트리 메뉴" : "에이전트 메뉴";

  return (
    <div
      ref={ref}
      className="sess-row"
      role="button"
      // F2 (shortcuts.ts "rename") opens this agent's settings at its name (a several-agent head: its first agent's)
      data-agent-path={noAgent ? undefined : w.path}
      tabIndex={selected ? 0 : -1}
      data-compact={compact || undefined}
      data-selected={selected || undefined}
      // a several-agent head is never the selected row (one of its agent rows is); it is lit instead
      data-active={active || undefined}
      data-lead={w.isMaestro || undefined}
      data-unread={unread || undefined}
      aria-current={selected || undefined}
      aria-busy={!!busy || undefined}
      // the row's own box steps in with its depth, so its hover and selection start just right of the guide it
      // hangs from and every guide runs on unbroken beside the boxes (not under them)
      title={title}
      // a click previews the agent in the reusable tab, a double click keeps its tab (VS Code); it opens in the
      // split showing its project (select finds or switches one)
      onClick={() => open()}
      onDoubleClick={() => open(true)}
      // dragged onto the stage: an agent's tab opens where it lands
      draggable
      onDragStart={(e) => sidebarDrag({ open: "agent", path: target(), root: w.root }).onDragStart(e)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (isMenuKey(e)) {
          e.preventDefault();
          return menu(e.currentTarget, e.currentTarget);
        }
        // ← folds the workers under it, → brings them back (a tree's keys)
        if (kids > 0 && ((e.key === "ArrowLeft" && !folded) || (e.key === "ArrowRight" && folded))) {
          e.preventDefault();
          return fold();
        }
        if (e.key !== "Enter") return;
        e.preventDefault();
        open();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        menu(e.clientX || e.clientY ? pointOf(e) : e.currentTarget, e.currentTarget);
      }}
    >
      {/* one guide per level, under the lane of the agent it hangs from: left of this row's box, outside it */}
      {Array.from({ length: row.shown }, (_, k) => (
        <span key={k} className="sess-guide" style={{ left: LANE_CENTER + (k - row.shown) * INDENT }} aria-hidden />
      ))}
      <span className="sess-lane" title={anyWaiting ? "기다리는 에이전트가 있어요" : undefined} data-warn={anyWaiting || undefined}>
        <GitBranch size={16} />
      </span>
      <span className="sess-text">
        <span className="sess-line1">
          <span className="sess-name ellipsis">{w.name}</span>
          {w.isMaestro && <Home size={14} className="sess-home" aria-label="프로젝트 폴더" />}
          {kids > 0 && (
            <button
              type="button"
              className="sess-kids"
              data-folded={folded || undefined}
              data-warn={hiddenWaiting > 0 || undefined}
              title={chipTitle}
              aria-label={chipTitle}
              aria-expanded={!folded}
              onClick={(e) => {
                e.stopPropagation();
                fold();
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <ChevronRight size={12} />
              {kids}
            </button>
          )}
          {compact && !reason && pr && <span className="sess-pr-num" data-tone={pr.tone} title={pr.title}>{pr.num}</span>}
        </span>
        {!compact && (busyText || (w.name !== w.branch && where) || pr) && (
          <span className="sess-line2">
            {busyText ? (
              <span className="sess-reason ellipsis">{busyText}</span>
            ) : (
              <>
                <span className="sess-branch ellipsis">{w.name !== w.branch ? where : ""}</span>
                {pr && <span className="sess-meta sess-pr" data-tone={pr.tone} title={pr.title}>{w.name !== w.branch ? "· " : ""}{pr.text}</span>}
              </>
            )}
          </span>
        )}
      </span>
      <span className="sess-more">
        {/* a new terminal in this worktree (its card lands in 기본), opened where cards open: the 유틸 panel, or a tab (UtilPanel.tsx) */}
        <button
          type="button"
          className="icon"
          title="새 터미널"
          aria-label="새 터미널"
          onClick={(e) => {
            e.stopPropagation();
            const s = useStore.getState();
            const tab = s.addTerminal(w.folder);
            if (IS_WINDOW || useSettings.getState().termOpen === "tab") s.openTerminalTab(tab, true);
            else s.showTermSide(tab);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <SquareTerminal size={14} />
        </button>
        {/* +: a worktree under this one (the new agent dialog), or one more agent in this one (AddAgentPopup.tsx) */}
        {!noAgent && (
          <button
            type="button"
            className="icon"
            title="추가"
            aria-label="추가"
            aria-haspopup="menu"
            onClick={(e) => {
              e.stopPropagation();
              const el = e.currentTarget;
              const b = el.getBoundingClientRect();
              const s = useStore.getState();
              openMenu(el, [
                { label: "하위 워크트리…", icon: <GitBranch size={14} />, onSelect: () => s.openNewAgent({ root: w.root, mode: "worker", parentPath: w.path }) },
                { label: "하위 에이전트…", icon: <Bot size={14} />, onSelect: () => s.openAddAgent({ root: w.root, folder: w.folder, at: { x: b.left, y: b.bottom + 4 } }) },
              ]);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <Plus size={14} />
          </button>
        )}
        <button
          type="button"
          className="icon"
          title={menuLabel}
          aria-label={menuLabel}
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation();
            menu(e.currentTarget, e.currentTarget.closest(".sess-row")!);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Ellipsis size={14} />
        </button>
      </span>
    </div>
  );
}

/**
 * One agent of a worktree that holds several (docs/features/ui/side-panels.md "에이전트 줄"): a 24px row under the
 * card's head, at the head's indent. The status lane (a click marks it read / unread), the agent's logo, its name
 * (the name `@` and `--to` take; the kind is the logo and the tooltip), and what it waits for at the right end. A
 * click previews it, a double click keeps its tab; ⋯ (on hover) and a right click open its menu. `hang`: worktrees
 * show one step in under this card, so the guide down to them runs on through this row.
 */
function AgentRow({ w, shown, selected, hang }: { w: Worktree; shown: number; selected: boolean; hang: boolean }) {
  const meta = useStore(useShallow((s) => rowMeta(w, selectAttention(s))));
  const { open: openMenuFor, busy } = useAgentMenu(w, "agent");
  const ref = useRef<HTMLDivElement>(null);
  const waiting = meta.line2 === "approval" || meta.line2 === "tui" || meta.line2 === "trust" || meta.line2 === "merge";
  // (its folder's discard shows here too: while that only looks for work to lose, nothing is being removed yet)
  const note = busyNote(busy) ?? reasonText(meta);

  // brought into view when it becomes the agent on screen, like a one-agent card
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const { select, markUnread } = useStore.getState();

  return (
    <div
      ref={ref}
      className="sess-agent"
      role="button"
      // F2 (shortcuts.ts "rename") opens this agent's settings at its name
      data-agent-path={w.path}
      tabIndex={selected ? 0 : -1}
      data-selected={selected || undefined}
      data-unread={w.unread || undefined}
      aria-current={selected || undefined}
      aria-busy={!!busy || undefined}
      style={shown ? { marginLeft: shown * INDENT } : undefined}
      title={[w.name, agentLabel(w.adapterId), w.model].filter(Boolean).join("\n")}
      onClick={() => select(w.path)}
      onDoubleClick={() => select(w.path, true)}
      {...sidebarDrag({ open: "agent", path: w.path, root: w.root })}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (isMenuKey(e)) {
          e.preventDefault();
          return openMenuFor(e.currentTarget, e.currentTarget);
        }
        if (e.key !== "Enter") return;
        e.preventDefault();
        select(w.path);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenuFor(e.clientX || e.clientY ? pointOf(e) : e.currentTarget, e.currentTarget);
      }}
    >
      {/* the head's guides go on beside this row, and under the head's lane the one down to the worktrees below */}
      {Array.from({ length: shown }, (_, k) => (
        <span key={k} className="sess-guide" style={{ left: LANE_CENTER + (k - shown) * INDENT }} aria-hidden />
      ))}
      {hang && <span className="sess-guide" style={{ left: LANE_CENTER }} aria-hidden />}
      <span className="sess-lane">
        <StatusGlyph status={w.status} waiting={waiting} unread={w.unread} onToggleRead={() => (waiting || w.status === "RUNNING" ? select(w.path) : markUnread(w.path, !w.unread))} />
      </span>
      <AgentLogo id={w.adapterId} size={12} />
      {note ? (
        <>
          <span className="sess-name ellipsis">{w.name}</span>
          <span className="sess-reason ellipsis" data-warn={(waiting && !busy) || undefined}>{note}</span>
        </>
      ) : (
        // the model wraps out of sight (a second line, clipped) before the name has to shorten
        <span className="sess-line">
          <span className="sess-name ellipsis">{w.name}</span>
          {w.model && <span className="sess-model">{w.model}</span>}
        </span>
      )}
      <span className="sess-more">
        <button
          type="button"
          className="icon"
          title="에이전트 메뉴"
          aria-label="에이전트 메뉴"
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation();
            openMenuFor(e.currentTarget, e.currentTarget.closest(".sess-agent")!);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Ellipsis size={14} />
        </button>
      </span>
    </div>
  );
}
