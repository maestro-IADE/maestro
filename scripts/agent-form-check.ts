// The new agent and agent settings dialogs' pure parts (src/agentForm.ts). Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { agentPatch, fileTitle, formatFiles, isFormatsFolder, branchPrefix, branchTaken, maestroBaseArg, nameFromTask, nextAgentBranch, type AgentFields } from "../src/agentForm.ts";
import type { Branch } from "../src/types.ts";

const br = (name: string, remote = false): Branch => ({ name, remote, inUse: false });

// branchPrefix: the agent's name, its first word in lower case
equal(branchPrefix("Claude Code"), "claude");
equal(branchPrefix("Codex"), "codex");
equal(branchPrefix(""), "agent", "no name: agent");
// nextAgentBranch: the first <prefix>-N from 1 up that no branch has, local or remote
equal(nextAgentBranch(null, "codex"), "codex-1", "branches not read yet");
equal(nextAgentBranch([br("main"), br("codex-1"), br("codex-2", true), br("claude-3")], "codex"), "codex-3", "local and remote-only names are both taken");
equal(nextAgentBranch([br("claude-1"), br("claude-3")], "claude"), "claude-2", "a gap is used");

// branchTaken: a typed new branch name the repo has
equal(branchTaken([br("main"), br("feature", true)], "main"), true);
equal(branchTaken([br("main"), br("feature", true)], " feature "), true, "remote-only, and trimmed");
equal(branchTaken([br("main")], "agent-9"), false);
equal(branchTaken([br("main")], "  "), false, "an empty name is not taken (the button stays off for another reason)");
equal(branchTaken(null, "main"), false, "branches not read yet");

// nameFromTask: the first non-empty line, at most 40 characters
equal(nameFromTask(""), "");
equal(nameFromTask("\n\n  로그인 화면의 오류 문구를 고쳐 줘  \n자세한 건 이슈 12"), "로그인 화면의 오류 문구를 고쳐 줘");
equal(nameFromTask("a".repeat(40)), "a".repeat(40), "40 fits");
const long = nameFromTask("가".repeat(60));
equal(long.length, 40);
equal(long.endsWith("…"), true);

// agentPatch: only what changed; the Maestro's name is fixed and only it has a base branch
const was: AgentFields = { name: "api", description: "테스트", permissionMode: "acceptEdits", model: "", effort: "", suggest: "", infoLevel: "visual", baseBranch: "main" };
const same = agentPatch(was, { ...was, name: " api ", description: "테스트 " }, false);
deepStrictEqual(same, { patch: {}, changed: false, restart: false }, "trimmed values are the same");
deepStrictEqual(agentPatch(was, { ...was, name: "" }, false), { patch: { name: "" }, changed: true, restart: false }, "an emptied name clears it (falls back to the branch)");
deepStrictEqual(agentPatch(was, { ...was, name: "x", description: "y" }, false).restart, false, "name and description need no restart");
deepStrictEqual(agentPatch(was, { ...was, permissionMode: "default" }, false), { patch: { permissionMode: "default" }, changed: true, restart: true });
deepStrictEqual(agentPatch(was, { ...was, model: "opus" }, false), { patch: { model: "opus" }, changed: true, restart: true });
deepStrictEqual(agentPatch({ ...was, model: "opus" }, { ...was, model: "" }, false).patch, { model: "" }, "back to the CLI's default");
deepStrictEqual(agentPatch(was, { ...was, effort: "high" }, false), { patch: { effort: "high" }, changed: true, restart: true }, "the reasoning level is a launch setting too");
deepStrictEqual(agentPatch(was, { ...was, suggest: "auto" }, false), { patch: { suggest: "auto" }, changed: true, restart: true }, "auto is in the brief: a restart");
deepStrictEqual(agentPatch(was, { ...was, infoLevel: "max" }, false), { patch: { infoLevel: "max" }, changed: true, restart: true }, "the 정보량 is in the brief too: a restart");
deepStrictEqual(agentPatch(was, { ...was, permissionMode: "default", model: "opus", effort: "high" }, false, true).restart, false, "the chat runtime takes mode, model and effort as it runs");
deepStrictEqual(agentPatch(was, { ...was, model: "opus", infoLevel: "max" }, false, true).restart, true, "with the brief changed too: a restart");
deepStrictEqual(agentPatch(was, { ...was, baseBranch: "dev" }, false), { patch: {}, changed: false, restart: false }, "a plain agent has no base branch to change");
deepStrictEqual(agentPatch(was, { ...was, name: "다른 이름", baseBranch: "dev" }, true), { patch: { baseBranch: "dev" }, changed: true, restart: true }, "the Maestro: no name, a base branch that goes into its brief");

// maestroBaseArg: the default the dialog filled in goes as "" (not checked), a picked branch as itself
equal(maestroBaseArg("HEAD", "HEAD"), "", "a detached checkout with no origin: the repo default, not a refused \"HEAD\"");
equal(maestroBaseArg("main", "main"), "", "origin's default, maybe not checked out here");
equal(maestroBaseArg(" dev ", "main"), "dev", "a branch the user picked is checked");
equal(maestroBaseArg("", "main"), "");

console.log("ok agent form");

// 답변 형식: a changed file is in the patch and, being in the brief, needs a restart; "" clears it
deepStrictEqual(agentPatch(was, { ...was, answerFormat: "/l/답변 형식/short-report.md" }, false, true), { patch: { answerFormat: "/l/답변 형식/short-report.md" }, changed: true, restart: true });
deepStrictEqual(agentPatch({ ...was, answerFormat: "/a.md" }, { ...was, answerFormat: "" }, false).patch, { answerFormat: "" });
deepStrictEqual(agentPatch(was, { ...was, answerFormat: "" }, false).changed, false, "none before, none now");
// the 답변 형식 category among the library's folders, its files by title
equal(isFormatsFolder(["C:", "Users", "u", ".maestro", "library", "답변 형식"].join(String.fromCharCode(92))), true, "a Windows path");
equal(isFormatsFolder("/home/u/.maestro/library/지침/"), false);
const doc = (title: string) => ({ path: `/l/${title}.md`, title, summary: "" });
deepStrictEqual(
  formatFiles([
    { folder: "/l/답변 형식", persona: false, files: [doc("짧은 보고"), doc("질문 또는 지시")] },
    { folder: "/l/지침", persona: false, files: [doc("규칙")] },
  ]).map((f) => f.title),
  ["짧은 보고", "질문 또는 지시"].sort((a, b) => a.localeCompare(b)),
);
equal(fileTitle("/x/short-report.md"), "short-report");
