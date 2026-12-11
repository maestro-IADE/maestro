// 설정 → 정보's daemon line (src/settings/daemonText.ts). Run: `npm test`.
import { equal } from "node:assert/strict";
import { daemonLine, stopsWhat } from "../src/settings/daemonText.ts";

const app = "0.6.0";
equal(daemonLine({ app, off: true }), "꺼져 있어요");
equal(daemonLine({ app, running: false }), "돌고 있지 않아요");
equal(daemonLine({ app, running: true, version: app, busy: 2 }), "앱과 같은 버전이에요");
equal(daemonLine({ app, running: true, version: "0.5.9", busy: 0 }), "앱(v0.6.0)과 다른 버전이에요");
equal(daemonLine({ app, running: true, version: "0.5.9", busy: 2, restartWhenIdle: true }), "일이 끝나면 앱 버전(v0.6.0)으로 바꿔요 · 2개 진행 중");
// terminals left in another version's daemon
equal(daemonLine({ app, running: true, version: "0.5.9", busy: 3, terminals: 2, restartWhenIdle: true }), "이전 버전 데몬에서 터미널 2개가 돌아요 · 끝나면 바뀌어요");
equal(daemonLine({ app, running: true, version: "0.5.10", busy: 1, terminals: 1 }), "이전 버전 데몬에서 터미널 1개가 돌아요");
equal(daemonLine({ app, running: true, version: "0.10.0", busy: 1, terminals: 1 }), "다른 버전 데몬에서 터미널 1개가 돌아요");
// a daemon from before step 7 says nothing of its work
equal(daemonLine({ app, running: true, version: "0.5.9", busy: null }), "앱(v0.6.0)과 다른 버전이에요");

equal(stopsWhat({ app, terminals: 2, approvals: 1 }), "터미널 2개, 승인 1개가 멈춰요");
equal(stopsWhat({ app, terminals: 1, approvals: 0 }), "터미널 1개가 멈춰요");
equal(stopsWhat({ app, terminals: 0, approvals: null }), "");
console.log("daemon-text-check ok");
