//! 웹 (docs/features/ui/web-panel.md): one headless Chromium for the app — Edge or Chrome as installed on this
//! computer, never downloaded — with its own profile under `~/.maestro/browser` (sign-ins kept there, apart from the
//! user's own browser). The window drives it over the DevTools protocol (src/web/cdp.ts): its pages, their pictures
//! (a screencast drawn in the 유틸 panel) and the clicks and keys sent back. No native view sits over the app's own
//! (docs/features/ui/browser-tab.md says why). Only the app's own pages may open its DevTools socket
//! (`--remote-allow-origins`), and it listens on 127.0.0.1 alone.

use std::io::Read;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, State};

/// the browser this app started (killed when the app exits)
#[derive(Default)]
pub struct Browser {
    child: Mutex<Option<Child>>,
}

/// where its DevTools socket is: `ws://127.0.0.1:{port}{path}`; `scale`: the pixel density it was started at (None:
/// unknown, one from before that wrote none)
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Endpoint {
    pub port: u16,
    pub path: String,
    pub scale: Option<f64>,
}

/// the app's own origins: the dev server, and the built app's on Windows and macOS / Linux
const ORIGINS: &str = "http://localhost:1420,http://tauri.localhost,https://tauri.localhost,tauri://localhost";

fn candidates() -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        for base in [std::env::var("ProgramFiles(x86)").ok(), std::env::var("ProgramFiles").ok(), std::env::var("LOCALAPPDATA").ok()].into_iter().flatten() {
            out.push(Path::new(&base).join("Microsoft/Edge/Application/msedge.exe"));
            out.push(Path::new(&base).join("Google/Chrome/Application/chrome.exe"));
        }
    } else if cfg!(target_os = "macos") {
        for app in ["Google Chrome.app/Contents/MacOS/Google Chrome", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Chromium.app/Contents/MacOS/Chromium", "Brave Browser.app/Contents/MacOS/Brave Browser"] {
            out.push(Path::new("/Applications").join(app));
        }
    } else {
        let path = std::env::var("PATH").unwrap_or_default();
        for name in ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "microsoft-edge-stable"] {
            for dir in path.split(':') {
                out.push(Path::new(dir).join(name));
            }
        }
    }
    out
}

fn find() -> Option<PathBuf> {
    candidates().into_iter().find(|p| p.is_file())
}

/// `DevToolsActivePort` as the browser writes it in its profile: the port, then the browser's socket path
fn read_port(dir: &Path) -> Option<Endpoint> {
    let mut s = String::new();
    std::fs::File::open(dir.join("DevToolsActivePort")).ok()?.read_to_string(&mut s).ok()?;
    parse_port(&s)
}

fn parse_port(s: &str) -> Option<Endpoint> {
    let mut lines = s.lines();
    let port = lines.next()?.trim().parse().ok()?;
    let path = lines.next()?.trim().to_string();
    path.starts_with("/devtools/browser/").then_some(Endpoint { port, path, scale: None })
}

fn alive(e: &Endpoint) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], e.port)), Duration::from_millis(300)).is_ok()
}

/// the density a browser of this profile was started at (`SCALE_FILE`, written when it starts)
const SCALE_FILE: &str = "maestro-scale";
fn read_scale(dir: &Path) -> Option<f64> {
    std::fs::read_to_string(dir.join(SCALE_FILE)).ok()?.trim().parse().ok()
}

/// The browser's socket, started first if it isn't running: one left from before this app restarted (a dev reload,
/// a crash) is used again rather than a second one on the same profile. `scale`: the screen's pixel density, which
/// a new one draws at (`--force-device-scale-factor`: a page's picture in device pixels, not stretched and blurred);
/// one running at another density says so (`Endpoint.scale`) and the window closes it and asks again (cdp.ts).
#[tauri::command]
pub async fn browser_start(app: AppHandle, state: State<'_, Browser>, scale: f64) -> Result<Endpoint, String> {
    let scale = if scale.is_finite() && (0.5..=4.0).contains(&scale) { scale } else { 1.0 };
    let dir = crate::home(&app)?.join(".maestro").join("browser");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut child = state.child.lock().unwrap();
    if let Some(c) = child.as_mut() {
        if !matches!(c.try_wait(), Ok(None)) {
            *child = None;
        }
    }
    if let Some(e) = read_port(&dir).filter(alive) {
        return Ok(Endpoint { scale: read_scale(&dir), ..e });
    }
    let _ = std::fs::remove_file(dir.join("DevToolsActivePort"));
    let exe = find().ok_or("Edge나 Chrome이 없어요. 웹을 쓰려면 둘 중 하나를 설치하세요")?;
    let mut cmd = Command::new(&exe);
    cmd.args([
        "--headless=new",
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0",
        &format!("--remote-allow-origins={ORIGINS}"),
        &format!("--user-data-dir={}", dir.display()),
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=Translate,MediaRouter",
        "--window-size=1280,800",
        &format!("--force-device-scale-factor={scale}"),
        "about:blank",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut c = cmd.spawn().map_err(|e| format!("{}을(를) 시작하지 못했어요: {e}", exe.display()))?;
    let _ = std::fs::write(dir.join(SCALE_FILE), scale.to_string());
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_secs(15) {
        if let Some(e) = read_port(&dir).filter(alive) {
            *child = Some(c);
            return Ok(Endpoint { scale: Some(scale), ..e });
        }
        if let Ok(Some(st)) = c.try_wait() {
            return Err(format!("브라우저가 바로 끝났어요 ({st})"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = c.kill();
    Err("브라우저가 15초 안에 준비되지 않았어요".into())
}

/// the app exits: the browser it started goes too
pub fn stop(state: &Browser) {
    if let Some(mut c) = state.child.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_file() {
        assert_eq!(parse_port("51960\n/devtools/browser/abc-1\n"), Some(Endpoint { port: 51960, path: "/devtools/browser/abc-1".into(), scale: None }));
        assert_eq!(parse_port("51960\n"), None);
        assert_eq!(parse_port("x\n/devtools/browser/a"), None);
        assert_eq!(parse_port("1\n/elsewhere"), None);
    }
}
