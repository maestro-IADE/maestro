// The chat reducer (src/chatFold.ts `reduceChat`, interface PRD I1) one event at a time: text deltas grow at their
// offset, tools are found by tool call id and updated, a newer epoch starts over, a seq seen before is skipped, what
// the app doesn't know is kept, an event of the latest turn leaves earlier turns as they were, a live item stays one
// item across a turnStarted, and earlier turns are opened by their marks. Run: `npm test`.
import { deepStrictEqual, equal, ok, strictEqual } from "node:assert/strict";
import { chatItems, emptyChat, hasDrawn, lastText, loadChat, reduceChat, type ChatInput, type ChatState } from "../src/chatFold.ts";

/** feeds events in order: durable ones take the next seq, deltas and approvals none */
const LIVE = new Set(["delta", "approvalRequested", "approvalResolved", "exited", "reset"]);
function feed(s: ChatState, evs: any[], epoch = 1, at?: number): ChatState {
  for (const event of evs) s = reduceChat(s, { epoch, seq: LIVE.has(event.type) ? null : s.seq + 1, event, at });
  return s;
}
const start = (turnId: string) => ({ type: "turnStarted", turnId, initiator: "user" });
const user = (turnId: string, text: string) => ({ type: "userMessage", turnId, itemId: `u-${turnId}`, kind: "prompt", text, files: [] });
const delta = (turnId: string, itemId: string, offset: number, text: string, channel = "text") => ({ type: "delta", turnId, itemId, channel, offset, text });
const kinds = (s: ChatState) => chatItems(s).map((it) => it.kind);

// --- deltas grow a live item at their offset; a delta sent again changes nothing
{
  let s = feed(emptyChat(1), [start("t1"), user("t1", "hi")]);
  s = feed(s, [delta("t1", "live:1:1", 0, "한글"), delta("t1", "live:1:1", 2, " 😀"), delta("t1", "live:1:1", 5, "!")]);
  deepStrictEqual(chatItems(s).at(-1), { kind: "text", key: "2", turnId: "t1", id: "live:1:1", text: "한글 😀!", live: true }, "deltas append at their UTF-16 offset");
  const again = reduceChat(s, { epoch: 1, seq: null, event: delta("t1", "live:1:1", 5, "!") });
  strictEqual(again, s, "the same delta twice: same state, nothing to redraw");
  const shorter = reduceChat(s, { epoch: 1, seq: null, event: delta("t1", "live:1:1", 3, "?") });
  equal((chatItems(shorter).at(-1) as any).text, "한글 ?", "a delta at an earlier offset replaces the rest");
  const thinking = feed(s, [delta("t1", "live:1:2", 0, "음", "thinking")]);
  deepStrictEqual(chatItems(thinking).at(-1), { kind: "thinking", key: "3", turnId: "t1", id: "live:1:2", text: "음", live: true }, "a thinking delta is a live thinking item");
  strictEqual(feed(s, [delta("t1", "x", 0, "out", "toolOutput")]), s, "tool output deltas aren't kept yet");
  const retired = feed(s, [delta("t1", "live:1:1", 0, "")]);
  deepStrictEqual(kinds(retired), ["turnStart", "user"], "the empty offset-0 delta retires the live item");
  strictEqual(feed(retired, [delta("t1", "live:1:1", 0, "")]), retired, "retiring again changes nothing");
  // ACP sends a text block empty when it opens, then whole: one item, in its first place
  const acp = feed(s, [
    { type: "agentText", turnId: "t1", itemId: "a1", messageId: null, text: "" },
    { type: "toolStarted", turnId: "t1", toolCallId: "c1", messageId: null, name: "Read", input: {} },
    { type: "agentText", turnId: "t1", itemId: "a1", messageId: null, text: "done" },
  ]);
  deepStrictEqual(chatItems(acp).slice(-2).map((it: any) => [it.kind, it.text ?? it.name]), [["text", "done"], ["tool", "Read"]], "agentText upserts by item id");
  console.log("ok deltas: appended at offsets, idempotent, retired; text upserted by item id");
}

// --- a live item whose turnStarted lands between its deltas (an ACP turn the agent starts itself: its live text goes
// out under the turn before, `p:<n>`, and the transcript's turnStarted comes after the first delta) stays one item
{
  const answered = [start("p1"), user("p1", "hi"), { type: "agentText", turnId: "p1", itemId: "a1", messageId: null, text: "hey" }, { type: "turnEnded", turnId: "p1", outcome: { kind: "done", stopReason: "end_turn" } }];
  let s = feed(emptyChat(1), answered);
  s = feed(s, [delta("p:0", "live:0:1", 0, "Hello "), { type: "turnStarted", turnId: "a:x", initiator: "agent" }, delta("a:x", "live:0:1", 6, "world")]);
  const lives = chatItems(s).filter((it: any) => it.id === "live:0:1").map((it: any) => it.text);
  deepStrictEqual(lives, ["Hello world"], "the delta after the turnStarted grows the item it started, in the turn before");
  equal(s.tail.length, 1, "the new turn holds only its start");
  const landed = feed(s, [delta("a:x", "live:0:1", 0, ""), { type: "agentText", turnId: "a:x", itemId: "a2", messageId: null, text: "Hello world" }]);
  deepStrictEqual(chatItems(landed).filter((it: any) => it.kind === "text").map((it: any) => it.text), ["hey", "Hello world"], "its retire leaves no fragment behind");
  const thought = feed(feed(emptyChat(1), answered), [delta("p:0", "live:0:2", 0, "음", "thinking"), start("a:y"), delta("a:y", "live:0:2", 1, "…", "thinking")]);
  deepStrictEqual(chatItems(thought).filter((it: any) => it.kind === "thinking").map((it: any) => it.text), ["음…"], "the same for live thinking");
  console.log("ok live items: one item across a turnStarted, retired whole");
}

// --- earlier turns are looked into by their marks: only a turn that holds the item is opened, and a stale mark
// (an item retired from a closed turn) only sends the search on
{
  let s = feed(emptyChat(1), [start("t1"), { type: "approvalRequested", turnId: null, toolCallId: null, approvalId: 3, toolName: "Bash", toolInput: {}, canAlways: false }, start("t2"), user("t2", "x"), start("t3")]);
  deepStrictEqual(s.marks.map((m) => [...m].sort()), [["approval 3", "turnStart t1"], ["turnStart t2", "user u-t2"]], "a closed turn's marks: kind and id of what it holds");
  const r = feed(s, [{ type: "approvalResolved", turnId: null, toolCallId: null, approvalId: 3, resolution: "allow" }]);
  equal((r.turns[0][1] as any).resolution, "allow", "an approval with no turn is found two turns back");
  strictEqual(r.turns[1], s.turns[1], "the turn between is left as it was");
  strictEqual(r.marks, s.marks, "an edit doesn't touch the marks");
  // a live item retired from a closed turn: its mark stays, the next live item with that id is new
  let l = feed(emptyChat(1), [start("t1"), delta("t1", "live:1:1", 0, "a"), start("t2"), delta("t2", "live:1:1", 0, "")]);
  equal(chatItems(l).filter((it) => it.kind === "text").length, 0, "retired from the turn before");
  l = feed(l, [delta("t2", "live:1:1", 0, "b")]);
  deepStrictEqual(chatItems(l).filter((it) => it.kind === "text").map((it: any) => it.text), ["b"], "a stale mark finds nothing and the item is made anew");
  console.log("ok marks: earlier turns opened only when they hold the item");
}

// --- tools: found by tool call id, updated, finished; a finish with no start is dropped
{
  let s = feed(emptyChat(1), [start("t1"), { type: "toolStarted", turnId: "t1", toolCallId: "c1", messageId: null, name: "Bash", input: { command: "ls" } }]);
  s = feed(s, [{ type: "toolUpdated", turnId: "t1", toolCallId: "c1", status: "running", title: "ls -la", input: { command: "ls -la" }, output: null }]);
  deepStrictEqual(chatItems(s).at(-1), { kind: "tool", key: "1", turnId: "t1", id: "c1", name: "Bash", input: { command: "ls -la" }, title: "ls -la", status: "running" }, "an update changes only what it carries");
  const failed = feed(s, [{ type: "toolUpdated", turnId: "t1", toolCallId: "c1", status: "failed", title: null, input: null, output: "boom" }]);
  deepStrictEqual([(chatItems(failed).at(-1) as any).isError, (chatItems(failed).at(-1) as any).result], [true, "boom"], "a failed update marks the error");
  const finished = feed(s, [{ type: "toolFinished", turnId: "t1", toolCallId: "c1", output: "a\nb", isError: false }]);
  deepStrictEqual([(chatItems(finished).at(-1) as any).result, (chatItems(finished).at(-1) as any).isError], ["a\nb", false], "the finish sets the result");
  const orphan = feed(s, [{ type: "toolFinished", turnId: "t1", toolCallId: "nope", output: "", isError: false }]);
  deepStrictEqual(chatItems(orphan), chatItems(s), "a finish with no start draws nothing");
  equal(orphan.seq, s.seq + 1, "but its seq is taken");
  strictEqual(feed(s, [{ type: "toolUpdated", turnId: "t1", toolCallId: "nope", status: "running", title: null, input: null, output: null }]).tail, s.tail, "an update with no tool leaves the items");
  // a straggler: the earlier turn's tool finishing after the next turn began is still found
  const late = feed(s, [start("t2"), { type: "toolFinished", turnId: "t1", toolCallId: "c1", output: "late", isError: true }]);
  deepStrictEqual([(late.turns[0][1] as any).result, late.tail.length], ["late", 1], "an earlier turn's tool is found by its id");
  console.log("ok tools: started, updated, finished by tool call id");
}

// --- epochs and seqs
{
  const s = feed(emptyChat(1), [start("t1"), user("t1", "one")]);
  strictEqual(reduceChat(s, { epoch: 0, seq: 99, event: user("t1", "old") }), s, "an older epoch is ignored");
  strictEqual(reduceChat(s, { epoch: 1, seq: s.seq, event: user("t1", "dup") }), s, "the same seq again is ignored");
  strictEqual(reduceChat(s, { epoch: 1, seq: 1, event: user("t1", "dup") }), s, "an older seq is ignored");
  const live = reduceChat(s, { epoch: 1, seq: null, event: delta("t1", "live:1:1", 0, "x") });
  deepStrictEqual([live.seq, live.durable], [s.seq, s.durable], "a live event moves neither seq nor the durable count");
  const fresh = reduceChat(s, { epoch: 2, seq: 1, event: start("t9") });
  deepStrictEqual([fresh.epoch, fresh.seq, fresh.durable, kinds(fresh), fresh.turns.length], [2, 1, 1, ["turnStart"], 0], "a newer epoch starts from empty");
  const quiet = reduceChat(s, { epoch: 3, seq: null, event: { type: "reset", reason: "restart" } });
  deepStrictEqual([quiet.epoch, chatItems(quiet).length], [3, 0], "a newer epoch empties even on an event that draws nothing");
  strictEqual(reduceChat(s, { epoch: 1, seq: null, event: { type: "exited", turnId: "t1" } }), s, "exit draws nothing");
  const loaded = loadChat({ epoch: 4, seq: 7, events: [start("t1"), user("t1", "a")] });
  deepStrictEqual([loaded.epoch, loaded.seq, loaded.durable], [4, 7, 2], "the history sets the epoch and seq it was read at");
  strictEqual(reduceChat(loaded, { epoch: 4, seq: 7, event: user("t1", "again") }), loaded, "a live event the history already had is skipped");
  console.log("ok epochs and seqs: older epoch and seen seq skipped, newer epoch starts over");
}

// --- what the app doesn't know is kept, raw
{
  const raw = { type: "system", subtype: "compact_boundary" };
  const s = feed(emptyChat(1), [start("t1"), { type: "unknown", turnId: "t1", source: "claude", raw }, { type: "futureThing", turnId: "t1", extra: [1, 2] }]);
  deepStrictEqual(chatItems(s).slice(1), [
    { kind: "unknown", key: "1", turnId: "t1", source: "claude", raw },
    { kind: "unknown", key: "2", turnId: "t1", source: "event:futureThing", raw: { type: "futureThing", turnId: "t1", extra: [1, 2] } },
  ], "unknown events and unknown event types are kept whole");
  const err = feed(s, [{ type: "error", turnId: "t1", kind: "api_retry", message: "다시 시도 중" }]);
  deepStrictEqual(chatItems(err).at(-1), { kind: "error", key: "3", turnId: "t1", errorKind: "api_retry", message: "다시 시도 중" }, "an error is an item");
  ok(!hasDrawn(err), "none of these draw before I2");
  console.log("ok unknown kept: the unknown event's raw, a new event type whole");
}

// --- turns: edges with a duration when seen live, earlier turns untouched by the latest one's events
{
  let s = feed(emptyChat(1), [start("t1"), user("t1", "one")], 1, 1_000);
  s = feed(s, [{ type: "turnEnded", turnId: "t1", outcome: { kind: "done", stopReason: "end_turn" } }], 1, 4_500);
  deepStrictEqual(chatItems(s).at(-1), { kind: "turnEnd", key: "2", turnId: "t1", id: "t1", outcome: { kind: "done", stopReason: "end_turn" }, ms: 3_500 }, "a live turn's end has its duration");
  const hist = loadChat({ epoch: 1, seq: 3, events: [start("t1"), user("t1", "one"), { type: "turnEnded", turnId: "t1", outcome: { kind: "cancelled" } }] });
  ok(!("ms" in chatItems(hist)[2]) && !("at" in chatItems(hist)[0]), "the history has no times, so no duration");
  s = feed(s, [start("t2"), user("t2", "two")], 1, 5_000);
  const first = s.turns[0];
  deepStrictEqual([s.turns.length, kinds(s)], [1, ["turnStart", "user", "turnEnd", "turnStart", "user"]], "a turn start closes the turn before it");
  const after = feed(s, [{ type: "toolStarted", turnId: "t2", toolCallId: "c", messageId: null, name: "Read", input: {} }, delta("t2", "live:2:1", 0, "읽는 중"), delta("t2", "live:2:1", 4, "…")]);
  strictEqual(after.turns, s.turns, "the latest turn's events don't copy the list of earlier turns");
  strictEqual(after.turns[0], first, "nor any earlier turn");
  equal(lastText(after), "읽는 중…", "lastText reads from the end");
  equal(lastText(feed(after, [delta("t2", "live:2:1", 0, "")])), "two", "a retired text isn't the last thing said");
  console.log("ok turns: edges, duration when live, earlier turns shared");
}

// --- approvals: seen live, resolved by id
{
  const s = feed(emptyChat(1), [start("t1"), { type: "approvalRequested", turnId: "t1", toolCallId: "c1", approvalId: 7, toolName: "Bash", toolInput: { command: "rm" }, canAlways: true }]);
  deepStrictEqual(chatItems(s).at(-1), { kind: "approval", key: "1", turnId: "t1", id: 7, toolCallId: "c1", toolName: "Bash", toolInput: { command: "rm" }, canAlways: true }, "an approval request is an item");
  const r = feed(s, [{ type: "approvalResolved", turnId: "t1", toolCallId: "c1", approvalId: 7, resolution: "deny" }]);
  equal((chatItems(r).at(-1) as any).resolution, "deny", "its answer is kept on it");
  strictEqual(feed(s, [{ type: "approvalResolved", turnId: "t1", toolCallId: null, approvalId: 8, resolution: "allow" }]), s, "an answer to an approval not seen changes nothing");
  console.log("ok approvals: requested and resolved by id");
}

// --- pure: the state given in is never changed
{
  const s = feed(emptyChat(1), [start("t1"), user("t1", "one"), start("t2"), { type: "toolStarted", turnId: "t2", toolCallId: "c", messageId: null, name: "Read", input: {} }]);
  const before = JSON.stringify(s);
  const inputs: ChatInput[] = [
    { epoch: 1, seq: 9, event: { type: "toolFinished", turnId: "t2", toolCallId: "c", output: "x", isError: false } },
    { epoch: 1, seq: null, event: { type: "delta", turnId: "t2", itemId: "live:1", channel: "text", offset: 0, text: "y" } },
    { epoch: 1, seq: 10, event: { type: "toolFinished", turnId: "t1", toolCallId: "nope", output: "", isError: false } },
    { epoch: 1, seq: 11, event: { type: "turnStarted", turnId: "t3", initiator: "agent" } },
    { epoch: 2, seq: 1, event: { type: "turnStarted", turnId: "t1", initiator: "user" } },
  ];
  for (const i of inputs) reduceChat(s, i);
  equal(JSON.stringify(s), before, "reduceChat leaves its input state as it was");
  console.log("ok pure: the old state is unchanged");
}

// when a message was said: from the history its transcript line's own time (a `stamp` ahead of it), seen live its
// arrival; none when neither is known
{
  const user = (id: string, turnId = "t1") => ({ type: "userMessage", turnId, itemId: id, kind: "prompt", text: id, files: [] });
  const text = (id: string, turnId = "t1") => ({ type: "agentText", turnId, itemId: id, messageId: null, text: id });
  const hist = loadChat({ epoch: 1, seq: 7, events: [
    { type: "turnStarted", turnId: "t1", initiator: "user" },
    user("u0"),
    { type: "stamp", at: 1000 },
    user("u1"),
    text("a1"),
    { type: "stamp", at: 2000 },
    text("a2"),
  ] as any[] });
  const said = (st: ChatState) => chatItems(st).filter((i) => i.kind === "user" || i.kind === "text").map((i: any) => [i.id, i.at]);
  deepStrictEqual(said(hist), [["u0", undefined], ["u1", 1000], ["a1", 1000], ["a2", 2000]]);
  equal(hist.stamp, 2000);
  // a stamp draws nothing and makes no item
  equal(chatItems(hist).some((i) => i.kind === "unknown"), false);
  // seen live: its arrival, whatever the last stamp says
  const live = reduceChat(hist, { epoch: 1, seq: 8, event: user("u2") as any, at: 9000 });
  deepStrictEqual(said(live).at(-1), ["u2", 9000]);
  // a block that comes empty and then whole (the chat runtime) keeps the time it came at
  let two = reduceChat(live, { epoch: 1, seq: 9, event: { ...text("a3"), text: "" } as any, at: 9100 });
  two = reduceChat(two, { epoch: 1, seq: 10, event: { ...text("a3"), text: "끝" } as any, at: 9900 });
  deepStrictEqual(said(two).at(-1), ["a3", 9100]);
  console.log("ok times: a message knows when it was said");
}

// the chat's PR card (src/chatPrs.ts): PRs a turn's own `gh pr create` printed
{
  const { prsOpened, runsPrCreate } = await import("../src/chatPrs.ts");
  const bash = (command: string, result?: string) => ({ kind: "tool", key: command, turnId: "t", id: command, name: "Bash", input: { command }, result }) as any;
  ok(runsPrCreate("gh pr create --title x --body-file b.md"));
  ok(runsPrCreate("git push -u origin x && gh pr create --fill"));
  ok(runsPrCreate("GH_HOST=github.com gh pr create"));
  ok(!runsPrCreate('echo "gh pr create"'), "quoted text is carried, not run");
  ok(!runsPrCreate("# gh pr create later\ngit status"), "a comment");
  ok(!runsPrCreate("cat <<'EOF' > notes.md\ngh pr create\nEOF\ngit status"), "a heredoc's body");
  ok(!runsPrCreate("gh pr view 5"), "another gh pr command");
  const url = "https://github.com/o/r/pull/50";
  deepStrictEqual(prsOpened([bash("gh pr create --fill", `Creating pull request for x into main\n\n${url}\n`)]), [{ url, number: 50 }]);
  // a URL in a list or a view isn't one this turn opened; nor is one inside a sentence; a still-running call has no result
  deepStrictEqual(prsOpened([bash("gh pr list", `${url}\n`), bash("gh pr create", `see ${url} for it`), bash("gh pr create")]), []);
  // the same PR twice (create, then a retry that says it exists) is one card
  deepStrictEqual(prsOpened([bash("gh pr create", `${url}\n`), bash("gh pr create", `a pull request already exists:\n${url}\n`)]).length, 1);
  console.log("ok chat PRs: a turn's own gh pr create, by the URL it printed");
}

{
  const { editsFiles, taskOnly, taskPlan, taskVerb } = await import("../src/chatTasks.ts");
  const run = (command: string, result?: string, isError = false, name = "Bash") =>
    ({ kind: "tool", key: command, turnId: "t", id: command, name, input: { command }, result, isError }) as any;
  equal(taskVerb('maestro task open --title "버튼 고치기" --sub a --sub b'), "open");
  equal(taskVerb("cd x && maestro task start --id 2"), "start");
  equal(taskVerb('echo "maestro task open"'), null);
  equal(taskVerb("maestro task done --id 1.2"), null);
  // a line that only runs maestro task is the block; one that also does other work stays a tool row
  ok(taskOnly('maestro task open --title "a; b" --sub "c && d"'));
  ok(taskOnly("maestro task done --id 1.1 && maestro task done --id 1.2"));
  ok(!taskOnly("maestro task open --title x; git status --short"));
  ok(!taskOnly('echo "maestro task open"'));
  ok(editsFiles("Edit") && editsFiles("apply_patch") && !editsFiles("Bash") && !editsFiles("Read"));
  const open = run('maestro task open --title "a"', JSON.stringify({ id: 3, note: "…" }, null, 2));
  const mixed = run("maestro task reopen --id 1; git status", '{ "current": 1 }');
  const done = run("maestro task done --id 3.1", '{"done": "3.1"}');
  const failed = run("maestro task open --title x", '{"error":"제목이 비어 있어요"}', true);
  const again = run("maestro task start --id 3", '{"current": 3}');
  const write = run("x", "ok", false, "Edit");
  const plan = taskPlan([open, mixed, write, done, failed, again, run("ls", "a")]);
  deepStrictEqual([...plan.at.entries()], [[open.key, [3]], [mixed.key, [1]]]);
  // two tasks opened by one line both go there; a list's ids aren't opened ones
  const two = run("maestro task open --title a; maestro task open --later true --title b", '{\n  "id": 4,\n  "note": "n"\n}\n{\n  "id": 5,\n  "note": "n"\n}');
  deepStrictEqual([...taskPlan([two]).at.values()], [[4, 5]]);
  deepStrictEqual([...taskPlan([run("maestro task open --title c; maestro task list", '{"id": 6, "note": "n"} {"mains": [{"id": 1, "title": "x"}]}')]).at.values()], [[6]]);
  deepStrictEqual([...plan.hide], [open.key, done.key, again.key]);
  equal(plan.edit, write);
  // a still-running open hides its row but has no block yet
  const running = taskPlan([run("maestro task open --title y")]);
  equal(running.at.size, 0);
  equal(running.hide.size, 1);
  // agy: its command in CommandLine, JSON-encoded, its answer after agy's own lines
  const agy = { kind: "tool", key: "g", turnId: "t", id: "g", name: "run_command", input: { CommandLine: JSON.stringify('maestro task open --title "x"') }, result: 'Created At: … Command exited with code 0. Command output: { "id": 7, "note": "n" }', isError: false } as any;
  const ap = taskPlan([agy]);
  deepStrictEqual([...ap.at.values()], [[7]]);
  deepStrictEqual([...ap.hide], ["g"]);
  // Claude cutting the answer down with grep: still its block
  deepStrictEqual([...taskPlan([run(`maestro task open --title "c" | grep -m1 '"id"'`, '  "id": 3,\n')]).at.values()], [[3]]);
  // a task proposed, then started in a later turn: drawn once, at the start
  const { lastTaskPlaces } = await import("../src/chatTasks.ts");
  const prop = { ...run(`maestro task open --ask true --title "p"`, '{ "id": 2, "note": "n" }'), key: "p1" };
  const go = { ...run(`maestro task start --id 2`, '{ "current": 2 }'), key: "p2" };
  deepStrictEqual([...lastTaskPlaces([prop, go])].map(([id, p]) => [id, p.key]), [[2, "p2"]]);
  // opened by title (answer thrown away), later reopened by number: drawn once, at the reopen
  const { drawnHere } = await import("../src/chatTasks.ts");
  const byTitle = { ...run(`maestro task open --title "t" >/dev/null`, ""), key: "q1" };
  const byId = { ...run(`maestro task reopen --id 1 >/dev/null`, ""), key: "q2" };
  const last = lastTaskPlaces([byTitle, byId]);
  equal(drawnHere(last, 1, "t", "q1"), false);
  equal(drawnHere(last, 1, "t", "q2"), true);
  // the answer thrown away: the command's own --id, or the title it opened
  deepStrictEqual([...taskPlan([run(`maestro task open --ask true --title "README 정리" >/dev/null; cat R`, "3 lines")]).at.values()], [["README 정리"]]);
  deepStrictEqual([...taskPlan([run(`grep x a; maestro task reopen --id 1 >/dev/null`, "")]).at.values()], [[1]]);
  deepStrictEqual([...taskPlan([run(`maestro task start --id 2.1 >/dev/null`, "")]).at.values()], []);
  // a choice put in the chat: kept where it was asked, with its answer; the call and the answer note hidden
  const { chatAskPlaces, quietUser, mainCommand } = await import("../src/chatSteps.ts");
  const ask = { ...run(`maestro ask --in chat --title "구분 방식?" --choices "쉼표|공백"`, '{ "asked": "q_1", "in": "chat" }'), key: "a1" };
  const note = { kind: "user", key: "a2", turnId: "u", text: "[maestro] 질문 '구분 방식?'에 사용자가 답했어요.\n고른 것: 쉼표", via: "prompt", files: [] } as any;
  const places = chatAskPlaces([ask, note]);
  deepStrictEqual([...places.at], [["a1", { title: "구분 방식?", answer: "쉼표" }]]);
  deepStrictEqual([...places.hide].sort(), ["a1", "a2"]);
  deepStrictEqual([...chatAskPlaces([ask]).at.values()], [{ title: "구분 방식?", answer: null }]);
  // auto answered it in the call's own output: no note waited for
  const auto = { ...run(`maestro ask --in chat --title "구분 방식?" --choices "쉼표|공백"`, '{ "asked": "q_2", "in": "chat", "auto": true, "answer": "쉼표" }'), key: "a3" };
  deepStrictEqual([...chatAskPlaces([auto]).at.values()], [{ title: "구분 방식?", answer: "쉼표 · 자동" }]);
  // handed back at the turn's end (the output was thrown away): hidden, the question's line says it
  const back = { kind: "user", key: "a4", turnId: "u2", text: "[maestro] 질문 '구분 방식?'에 auto가 답했어요.\n고른 것: 쉼표\n\n사용자를 기다리지 말고 이대로 진행하세요.", via: "prompt", files: [] } as any;
  deepStrictEqual([...chatAskPlaces([auto, back]).hide].sort(), ["a3", "a4"]);
  // what the user didn't type: quiet lines
  deepStrictEqual(quietUser("[maestro] 질문 'DB?'에 사용자가 답했어요.\n고른 것: SQLite\n덧붙인 말: 빨리"), { word: "답", target: "DB? → SQLite · 빨리" });
  deepStrictEqual(quietUser("작업 2 시작해 주세요."), { word: "작업", target: "2 시작" });
  // with the task under it (the 시작 message, tasksModel.ts startPrompt)
  deepStrictEqual(quietUser("작업 2 시작해 주세요.\n\nREADME 다듬기\n세부:\n- 표 정리"), { word: "작업", target: "2 시작" });
  equal(quietUser("작업 2 시작해 주세요. 그리고 커밋도"), null);
  // a command's target: its work, not Maestro's bookkeeping
  equal(mainCommand("maestro task start --id 2 >/dev/null\ncat >> README.md <<'EOF'"), "cat >> README.md <<'EOF'");
  equal(mainCommand("npm test 2>&1 | tail -3"), "npm test | tail -3");
  console.log("ok chat tasks: blocks where maestro task open ran, task-only calls hidden, the first edit");
}

{
  const { stepsSummary, stepKind, EDIT } = await import("../src/chatSteps.ts");
  const { editsFiles } = await import("../src/chatTasks.ts");
  for (const n of EDIT) equal(editsFiles(n), true);
  equal(editsFiles("bash"), false);
  const tool = (name: string, input: any, result: string | undefined = "ok", isError = false) =>
    ({ kind: "tool", key: name + JSON.stringify(input), turnId: "t", id: "x", name, input, result, isError }) as any;
  const think = (text = "", live?: true) => ({ kind: "thinking", key: "th" + text, turnId: "t", id: "th", text, live }) as any;
  equal(stepKind(tool("PowerShell", { command: "ls" })), "run");
  equal(stepKind(tool("Edit", { file_path: "a.ts" })), "edit");
  equal(stepKind(tool("mcp__x__y", { command: "go" })), "run");
  equal(stepKind(tool("mcp__x__y", {})), "other");
  // agy's names and JSON-encoded arguments; Codex's file change
  equal(stepKind(tool("run_command", { CommandLine: '"ls"' })), "run");
  const { stepTarget } = await import("../src/chatSteps.ts");
  equal(stepTarget(tool("run_command", { CommandLine: '"git status"', toolSummary: '"x"' })), "git status");
  equal(stepTarget(tool("read_file", { Path: '"C:/a/README.md"' })), "C:/a/README.md");
  equal(stepTarget(tool("Edit", { changes: { "C:/w/src/app.ts": { type: "update" } }, file_path: "" })), "C:/w/src/app.ts");
  // done: counted, a file edited twice once, thinking first; failures apart
  const s = stepsSummary([think(), tool("Bash", { command: "ls" }), tool("Edit", { file_path: "a.ts" }), tool("Edit", { file_path: "a.ts" }), tool("Read", { file_path: "b.ts" }), tool("Bash", { command: "x" }, "no", true)]);
  deepStrictEqual(s, { text: "생각 · 명령 2개 실행 · 파일 1개 수정 · 파일 1개 읽음", target: "", live: false, failed: 1 });
  // live: what it is doing now and on what
  deepStrictEqual(stepsSummary([think(), { ...tool("Bash", { command: "npm test" + String.fromCharCode(10) + "more" }), result: undefined }]), { text: "명령 실행 중", target: "npm test", live: true, failed: 0 });
  equal(stepsSummary([tool("Bash", { command: "ls" }), think("", true)]).text, "생각 중");
  deepStrictEqual(stepsSummary([think("a" + String.fromCharCode(10) + "b", true)]).target, "b");
  console.log("ok chat steps: a run of thinking and tool calls folds to one line");
}

{
  const { modelSwitches } = await import("../src/chatSteps.ts");
  const cmd = (key: string, text: string) => ({ kind: "user", key, turnId: key, id: key, via: "command", text, files: [] }) as any;
  const out = (key: string, text: string) => ({ kind: "notice", key, turnId: key, id: key, noticeKind: "localCommand", text }) as any;
  const edge = (key: string) => ({ kind: "turnEnd", key, turnId: key, id: key, outcome: "command" }) as any;
  // a session's load: the adapter's settings.json model, then the agent's own — one quiet line, the last model
  const load = [cmd("a", "/model sonnet"), out("b", "Set model to `sonnet (claude-sonnet-5-5)`"), edge("c"), cmd("d", "/model opus"), out("e", "Set model to `opus (claude-opus-5-5)`")];
  const m = modelSwitches(load);
  deepStrictEqual([...m.quiet], [["d", "opus (claude-opus-5-5)"]]);
  deepStrictEqual([...m.hide].sort(), ["a", "b", "e"]);
  // something said between: two lines; another command isn't a switch
  const apart = modelSwitches([cmd("a", "/model sonnet"), { kind: "text", key: "t", turnId: "t", id: "t", text: "hi" } as any, cmd("d", "/model opus"), cmd("x", "/help")]);
  deepStrictEqual([...apart.quiet.keys()], ["a", "d"]);
  equal(apart.hide.size, 0);
  console.log("ok model switches: a run of /model is one quiet line");
}
