// 설정 → 정보's daemon line, as text (docs/architecture/daemon-update.md "손으로"). Pure; `scripts/daemon-text-check.ts`
// checks it in `npm test`.

/** What daemon_info.rs `daemon_state` says. */
export type DaemonState = {
  app: string;
  off?: boolean;
  running?: boolean;
  version?: string;
  busy?: number | null;
  terminals?: number | null;
  approvals?: number | null;
  restartWhenIdle?: boolean;
};

/** One line for the daemon's state (docs/architecture/daemon-update.md "손으로"). */
export function daemonLine(d: DaemonState): string {
  if (d.off) return "꺼져 있어요";
  if (!d.running) return "돌고 있지 않아요";
  if (d.version === d.app) return "앱과 같은 버전이에요";
  const busy = d.busy ? ` · ${d.busy}개 진행 중` : "";
  if (d.restartWhenIdle) return `일이 끝나면 앱 버전(v${d.app})으로 바꿔요${busy}`;
  return `앱(v${d.app})과 다른 버전이에요${busy}`;
}

/** What "지금 다시 시작" would stop, or "" when nothing works. */
export function stopsWhat(d: DaemonState): string {
  const parts = [d.terminals ? `터미널 ${d.terminals}개` : "", d.approvals ? `승인 ${d.approvals}개` : ""].filter(Boolean);
  return parts.length ? `${parts.join(", ")}가 멈춰요` : "";
}
