//! What the terminal view needs from the OS beyond the PTY (as Orca's terminal pane does): a pasted or dropped image
//! saved to a file whose path goes into the terminal (Claude reads an image path as an attached image), and a
//! clicked link opened in the default browser.

use base64::Engine;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Image kinds a paste or drop is saved as (the clipboard gives png; a dropped file keeps its own kind).
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp"];
/// The largest image saved (the clipboard rarely holds more; Claude's own limit is smaller still).
const IMAGE_MAX: usize = 30 * 1024 * 1024;
/// Saved images older than this are removed on the next save.
const KEEP: Duration = Duration::from_secs(24 * 60 * 60);

fn paste_dir() -> PathBuf {
    std::env::temp_dir().join("maestro-paste")
}

/// Saves an image (base64) to the temp folder and returns its full path. Images saved more than a day ago go.
pub fn save_image(data_b64: &str, ext: &str) -> Result<String, String> {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(format!("이미지만 넣을 수 있어요 ({ext})"));
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data_b64).map_err(|e| e.to_string())?;
    if bytes.is_empty() || bytes.len() > IMAGE_MAX {
        return Err("이미지가 비었거나 너무 커요".into());
    }
    let dir = paste_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("이미지를 저장하지 못했어요: {e}"))?;
    prune(&dir);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
    let mut path = dir.join(format!("paste-{now}.{ext}"));
    let mut n = 1;
    while path.exists() {
        path = dir.join(format!("paste-{now}-{n}.{ext}"));
        n += 1;
    }
    std::fs::write(&path, bytes).map_err(|e| format!("이미지를 저장하지 못했어요: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

fn prune(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > KEEP);
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Opens an http(s) link in the default browser. Anything else (file:, a program path) is refused.
pub fn open_link(url: &str) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) || url.chars().any(|c| c.is_control() || c == '"') {
        return Err("웹 주소만 열 수 있어요".into());
    }
    open_os(url)
}

#[cfg(windows)]
fn open_os(url: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain([0]).collect::<Vec<u16>>();
    let (verb, target) = (wide("open"), wide(url));
    // SW_SHOWNORMAL = 1; a result above 32 is success
    let code = unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), 1) } as isize;
    if code > 32 {
        Ok(())
    } else {
        Err(format!("링크를 열지 못했어요 (코드 {code})"))
    }
}

#[cfg(not(windows))]
fn open_os(url: &str) -> Result<(), String> {
    let cmd = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(cmd).arg(url).spawn().map(|_| ()).map_err(|e| format!("링크를 열지 못했어요: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_image_is_saved_and_other_kinds_are_refused() {
        let png = base64::engine::general_purpose::STANDARD.encode([0x89, b'P', b'N', b'G']);
        let path = save_image(&png, "PNG").unwrap();
        assert!(path.ends_with(".png"));
        assert_eq!(std::fs::read(&path).unwrap(), vec![0x89, b'P', b'N', b'G']);
        std::fs::remove_file(&path).unwrap();
        assert!(save_image(&png, "exe").is_err());
        assert!(save_image("", "png").is_err());
    }

    #[test]
    fn only_web_links_open() {
        assert!(open_link("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(open_link("C:\\Windows\\notepad.exe").is_err());
        assert!(open_link("https://a.b/\"x").is_err());
    }
}
