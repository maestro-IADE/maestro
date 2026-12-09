import { useEffect, useState, type KeyboardEvent } from "react";
import { agentLabel, permissionOf } from "../agents";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { ChevronRight, Eye, EyeOff, Trash2 } from "../icons";
import { forgetProjectIcon, ProjectIcon, useProjectIcon } from "../ProjectIcon";
import { useSettings } from "../settings";
import { samePath } from "../attention";
import { ipc } from "../ipc";
import { MergeModeRow } from "../MergeModeRow";
import { removeFromList, setProjectHidden } from "../Sidebar";
import { useStore, type SettingsTarget } from "../store";
import type { ProjectPrep, Repo } from "../types";
import { Group, Row } from "./parts";
import { copyFilesChanged, copyFilesText, parseCopyFiles } from "./prepText";

/**
 * 프로젝트: one card per project in the list, in the sidebar's order, folded to its name: opened, its merge mode (R6),
 * 워크트리 준비 and its Maestro (the project folder's agent: a summary and 설정…, or 만들기). On the head's right, folded or not: an eye
 * (shown in the sidebar and the rail; struck through = hidden, and the card fades) and 목록에서 제거… (a trash icon).
 * `target.root` marks that
 * project's card for the deep link, and opens it.
 */
export function ProjectsSection({ target }: { target: SettingsTarget }) {
  const repos = useStore((s) => s.repos);
  if (!repos.length) return <p className="muted small">프로젝트가 없어요. 사이드바의 프로젝트 추가로 폴더를 더해요</p>;
  return (
    <>
      {/* a card per project, 8 apart: its row (name and folder); an opened project's settings under it */}
      <div className="set-projects">
        {repos.map((r) => <ProjectCard key={r.root} repo={r} target={!!target.root && samePath(target.root, r.root)} />)}
      </div>
      <p className="set-note">
        PR 모드는 GitHub 원격과 로그인된 gh(2.40 이상)가 있어야 써요. 앱은 로그인 정보를 보관하지 않고, 강제 푸시나 원격 브랜치 삭제는 하지 않아요. squash는 PR 모드에서만 골라요
      </p>
    </>
  );
}

/**
 * One project's card. The dialogs it opens (agent settings, the new agent dialog) are drawn under the settings
 * dialog (Workspace.tsx `WindowLayers`), so settings closes first and the dialog takes over.
 */
function ProjectCard({ repo, target }: { repo: Repo; target: boolean }) {
  const maestro = useStore((s) => s.worktrees.find((w) => w.isMaestro && w.root === repo.root));
  const hidden = useSettings((s) => s.hiddenProjects.some((h) => samePath(h, repo.root)));
  const s = useStore.getState;
  // folded by default; the project a deep link points at opens
  const [open, setOpen] = useState(target);
  useEffect(() => {
    if (target) setOpen(true);
  }, [target]);
  const summary = maestro
    ? [
        agentLabel(maestro.adapterId),
        maestro.permissionMode ? permissionOf(maestro.permissionMode).label : "",
        maestro.model ?? "",
        `기준 ${maestro.baseBranch ?? repo.defaultBranch}`,
      ].filter(Boolean).join(" · ")
    : "프로젝트 폴더에서 일하며 에이전트에게 일을 나눠 맡기는 에이전트예요";
  return (
    <div className="set-project" data-open={open || undefined} data-target={target || undefined} data-hidden={hidden || undefined}>
      <div className="set-project-bar">
        <button type="button" className="set-project-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} className="set-project-caret" />
          <ProjectIcon root={repo.root} name={repo.name} size={18} />
          <b>{repo.name}</b>
          <code title={repo.root}>{repo.root}</code>
        </button>
        {/* what a project needs most often, without opening it */}
        <span className="set-project-acts">
          <button className="icon set-project-act" aria-pressed={!hidden} title={hidden ? "숨김 · 누르면 보이기" : "보임 · 누르면 숨기기"} aria-label={hidden ? "보이기" : "숨기기"} onClick={() => setProjectHidden(repo.root, !hidden)}>
            {hidden ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
          <button className="icon set-project-act set-project-del" title="목록에서 제거…" aria-label="목록에서 제거" onClick={() => void removeFromList(repo)}>
            <Trash2 size={14} />
          </button>
        </span>
      </div>
      {open && (
        <>
          <Row label="이미지">
            <IconPick root={repo.root} />
          </Row>
          <MergeModeRow repo={repo} label="병합 방식" />
          <PrepRows root={repo.root} />
          <Row label="프로젝트 폴더 에이전트" desc={summary}>
            {maestro ? (
              <button
                onClick={() => {
                  s().closeSettings();
                  s().openAgentSettings({ path: maestro.path });
                }}
              >
                설정…
              </button>
            ) : (
              <button
                onClick={() => {
                  s().closeSettings();
                  s().openNewAgent({ root: repo.root, mode: "maestro" });
                }}
              >
                만들기
              </button>
            )}
          </Row>
        </>
      )}
    </div>
  );
}

/**
 * A project's image (ProjectIcon.tsx): 자동 (its organization's GitHub image, else its own colour), an image file, or a colour. The
 * one in use is pressed; the colour input shows the colour the tile has now.
 */
function IconPick({ root }: { root: string }) {
  const s = useSettings();
  const { color, from } = useProjectIcon(root);
  const put = (pick: { image?: string; color?: string } | null) => {
    const next = { ...(s.projectIcons ?? {}) };
    if (pick) next[root] = pick;
    else delete next[root];
    forgetProjectIcon(root);
    s.set({ projectIcons: next });
  };
  const pickFile = async () => {
    const path = await openFile({ multiple: false, directory: false, defaultPath: root, filters: [{ name: "이미지", extensions: ["png", "svg", "ico", "jpg", "jpeg", "webp", "gif"] }] }).catch(() => null);
    if (typeof path === "string") put({ image: path });
  };
  return (
    <span className="theme-color">
      <button type="button" aria-pressed={from === "auto"} onClick={() => put(null)}>자동</button>
      <button type="button" aria-pressed={from === "file"} onClick={() => void pickFile()}>파일…</button>
      <input type="color" aria-label="프로젝트 색" title="색" value={color} onChange={(e) => put({ color: e.target.value.toLowerCase() })} />
    </span>
  );
}

/**
 * 워크트리 준비 (prep.rs): what each new worktree of the project gets, the local files copied in ("복사할 파일",
 * comma separated) and the command run there ("준비 명령"). Each field saves on blur or Enter; the backend answers
 * the cleaned value, or why it refused (shown under the rows, the field keeps what was typed).
 */
function PrepRows({ root }: { root: string }) {
  const [saved, setSaved] = useState<ProjectPrep | null>(null);
  const [files, setFiles] = useState("");
  const [cmd, setCmd] = useState("");
  const [err, setErr] = useState("");

  const show = (p: ProjectPrep) => {
    setSaved(p);
    setFiles(copyFilesText(p.copyFiles));
    setCmd(p.setupCommand);
  };

  useEffect(() => {
    let live = true;
    ipc.projectPrep(root).then((p) => live && show(p)).catch((e) => live && setErr(String(e)));
    return () => {
      live = false;
    };
  }, [root]);

  const save = (change: { copyFiles?: string[]; setupCommand?: string }) =>
    ipc.setProjectPrep(root, change).then((p) => { show(p); setErr(""); }, (e) => setErr(String(e)));
  const enter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
  };

  return (
    <div className="set-prep">
      <div className="set-prep-title">워크트리 준비</div>
      <Row label="복사할 파일">
        <input
          type="text"
          aria-label="복사할 파일"
          spellCheck={false}
          placeholder=".env*"
          disabled={!saved}
          value={files}
          onChange={(e) => setFiles(e.target.value)}
          onKeyDown={enter}
          onBlur={() => saved && copyFilesChanged(files, saved.copyFiles) && void save({ copyFiles: parseCopyFiles(files) })}
        />
      </Row>
      <Row label="준비 명령">
        <input
          type="text"
          aria-label="준비 명령"
          spellCheck={false}
          placeholder="npm install"
          disabled={!saved}
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={enter}
          onBlur={() => saved && cmd.trim() !== saved.setupCommand && void save({ setupCommand: cmd })}
        />
      </Row>
      {err && <div className="err small wrap">{err}</div>}
    </div>
  );
}
