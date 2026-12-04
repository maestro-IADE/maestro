// A project's image: a small rounded tile beside its name (the sidebar's project head, settings → 프로젝트). The image
// the user picked, else the GitHub profile image of the organization that owns it, else a colour: the one picked,
// else one of the project's own (from its folder, so it stays the same). Docs: docs/features/ui/side-panels.md "프로젝트 이미지".
import { useEffect, useState } from "react";
import { ipc } from "./ipc";
import { useSettings, type ProjectIconPick } from "./settings";

/** A project's own colour when nothing is picked: a hue from its folder, at one lightness and chroma for all. */
export function autoColor(root: string): string {
  let h = 0;
  for (const c of root.toLowerCase().replace(/\\/g, "/")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return hslHex(h % 360, 0.45, 0.48);
}

/** (#rrggbb, for the colour input) */
function hslHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return `#${[f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** An organization's profile image on GitHub; null for a person's account (or when GitHub can't be asked). */
const ORG_DAYS = 7;
async function orgAvatar(owner: string): Promise<string | null> {
  const key = `maestro.ghOwner.${owner.toLowerCase()}`;
  try {
    const kept = JSON.parse(localStorage.getItem(key) ?? "null") as { org: boolean; avatar: string | null; at: number } | null;
    if (kept && Date.now() - kept.at < ORG_DAYS * 864e5) return kept.org ? kept.avatar : null;
  } catch {}
  try {
    const r = await fetch(`https://api.github.com/users/${encodeURIComponent(owner)}`, { headers: { Accept: "application/vnd.github+json" } });
    if (!r.ok) return null; // (not remembered: a rate limit or no network is asked again next run)
    const u = (await r.json()) as { type?: string; avatar_url?: string };
    const avatar = u.type === "Organization" && u.avatar_url ? `${u.avatar_url}${u.avatar_url.includes("?") ? "&" : "?"}s=64` : null;
    try {
      localStorage.setItem(key, JSON.stringify({ org: !!avatar, avatar, at: Date.now() }));
    } catch {}
    return avatar;
  } catch {
    return null;
  }
}

// asked once per project and picked file in a run of the app (a new pick asks again): the picked file, else the
// owning organization's image
const urls = new Map<string, Promise<string | null>>();
const ask = (root: string, image?: string) => {
  const key = `${root}\n${image ?? ""}`;
  let p = urls.get(key);
  if (!p) {
    p = image
      ? ipc.projectIcon(image).catch(() => null)
      : ipc
          .projectOwner(root)
          .catch(() => null)
          .then((owner) => (owner ? orgAvatar(owner) : null));
    urls.set(key, p);
  }
  return p;
};
/** Forget what was read for `root` (its picked file may have changed on disk). */
export const forgetProjectIcon = (root: string) => {
  for (const k of urls.keys()) if (k.startsWith(`${root}\n`)) urls.delete(k);
};

/** What a project shows: an image (a data URL) or a colour, and where the image came from. */
export function useProjectIcon(root: string): { src: string | null; color: string; from: "file" | "auto" | "color" } {
  const pick: ProjectIconPick | undefined = useSettings((s) => s.projectIcons?.[root]);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (pick?.color) return;
    let live = true;
    void ask(root, pick?.image).then((u) => live && setSrc(u));
    return () => {
      live = false;
    };
  }, [root, pick?.image, pick?.color]);
  const color = pick?.color ?? autoColor(root);
  return { src, color, from: pick?.color ? "color" : pick?.image ? "file" : "auto" };
}

/** The tile: the image, or the colour with the name's first letter. */
export function ProjectIcon({ root, name, size = 16 }: { root: string; name: string; size?: number }) {
  const { src, color } = useProjectIcon(root);
  return (
    <span className="project-icon" style={{ width: size, height: size, fontSize: Math.round(size * 0.62), ...(src ? {} : { background: color }) }} aria-hidden>
      {src ? <img src={src} alt="" /> : [...name.trim()][0]?.toUpperCase() ?? ""}
    </span>
  );
}
