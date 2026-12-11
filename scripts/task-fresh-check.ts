// The 작업 panel reads the task files again (src/taskFresh.ts). Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { dueOnFocus, isGone, mergeRead, rereadAll, type Listed } from "../src/taskFresh.ts";

type F = Listed & { ids: number[] };
const has = (fs: readonly F[] | undefined, agent: string, id: number) => !!fs?.find((f) => f.agent === agent)?.ids.includes(id);

// "disk" another process writes to; the app's copy is what `put` received
const disk: Record<string, F[] | "fail"> = { "C:/a": [{ agent: "w1", ids: [1, 2] }] };
const copy: Record<string, F[]> = {};
const fetch = async (root: string) => {
  const d = disk[root];
  if (!d || d === "fail") throw new Error("no read");
  return structuredClone(d);
};
const read = (roots: string[]) => rereadAll(roots, fetch, (r) => copy[r], (r, f) => (copy[r] = f));

equal((await read(["C:/a"])).get("C:/a"), true);

// another process makes task 3: the old copy lacks it, but that is not "gone" until a whole fresh read says so
disk["C:/a"] = [{ agent: "w1", ids: [1, 2, 3] }];
equal(isGone(false, has(copy["C:/a"], "w1", 3)), false, "a stale copy never closes the panel");
const w = (await read(["C:/a"])).get("C:/a")!;
equal(isGone(w, has(copy["C:/a"], "w1", 3)), false, "made elsewhere: found after the re-read");

// another process removes task 1: gone only after the whole fresh read
disk["C:/a"] = [{ agent: "w1", ids: [2, 3] }];
equal(isGone((await read(["C:/a", "C:/a"])).get("C:/a")!, has(copy["C:/a"], "w1", 1)), true);

// a hand edit breaks w1's file: the list has an unreadable entry; w1 keeps its copy and nothing is "gone"
disk["C:/a"] = [{ agent: "", unreadable: true, ids: [] }, { agent: "w2", ids: [7] }];
const broke = (await read(["C:/a"])).get("C:/a")!;
equal(broke, false);
equal(has(copy["C:/a"], "w1", 3), true, "the unreadable agent keeps its last copy");
equal(has(copy["C:/a"], "w2", 7), true);
equal(isGone(broke, has(copy["C:/a"], "w1", 9)), false, "a task not in the old copy isn't closed either");

// the whole read fails: old copy kept, not whole
disk["C:/a"] = "fail";
equal((await read(["C:/a"])).get("C:/a"), false);
equal(has(copy["C:/a"], "w2", 7), true);

// mergeRead: a whole read replaces the copy (a removed agent leaves)
deepStrictEqual(mergeRead<F>([{ agent: "x", ids: [1] }], [{ agent: "y", ids: [2] }]), { files: [{ agent: "y", ids: [2] }], whole: true });

// dueOnFocus: each root at most once per gap
const last = new Map<string, number>();
deepStrictEqual(dueOnFocus(["a", "b"], last, 1000), ["a", "b"]);
deepStrictEqual(dueOnFocus(["a", "b", "c"], last, 5000), ["c"]);
deepStrictEqual(dueOnFocus(["a", "b", "c"], last, 31_000), ["a", "b"]);

console.log("task-fresh-check ok");

// makeOnScreen: only projects a mounted view holds are read on focus
{
  const { makeOnScreen } = await import("../src/taskFresh.ts");
  const on = makeOnScreen();
  const a1 = on.hold("a");
  const a2 = on.hold("a");
  const b = on.hold("b");
  deepStrictEqual(on.roots().sort(), ["a", "b"]);
  b();
  b();
  a1();
  deepStrictEqual(on.roots(), ["a"], "a is still held by the other view; a release twice counts once");
  a2();
  deepStrictEqual(on.roots(), []);
  console.log("task-fresh-check on-screen ok");
}
