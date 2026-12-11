// The 작업 panel reads the task files again (src/taskFresh.ts). Run: `npm test`.
import { deepStrictEqual, equal } from "node:assert/strict";
import { isGone, rereadAll } from "../src/taskFresh.ts";

// "disk" another process writes to; the app's copy is what `put` received
const disk: Record<string, number[]> = { "C:/a": [1, 2] };
const copy: Record<string, number[]> = {};
const fetch = async (root: string) => {
  if (!(root in disk)) throw new Error("no file");
  return [...disk[root]];
};
const put = (root: string, files: number[]) => (copy[root] = files);

await rereadAll(["C:/a"], fetch, put);
deepStrictEqual(copy["C:/a"], [1, 2]);

// another process makes task 3: the old copy lacks it, but that is not "gone" until a fresh read says so
disk["C:/a"] = [1, 2, 3];
equal(copy["C:/a"].includes(3), false);
equal(isGone(false, false), false, "a stale copy never closes the panel");
await rereadAll(["C:/a"], fetch, put);
equal(isGone(true, copy["C:/a"].includes(3)), false, "made elsewhere: found after the re-read");

// another process removes task 1: gone only after the fresh read
disk["C:/a"] = [2, 3];
await rereadAll(["C:/a", "C:/a"], fetch, put);
equal(isGone(true, copy["C:/a"].includes(1)), true);

// a failed read keeps the old copy, and the others still read
disk["C:/b"] = [9];
await rereadAll(["C:/a", "C:/missing", "C:/b"], fetch, put);
deepStrictEqual(copy["C:/a"], [2, 3]);
deepStrictEqual(copy["C:/b"], [9]);
equal("C:/missing" in copy, false);

console.log("task-fresh-check ok");
