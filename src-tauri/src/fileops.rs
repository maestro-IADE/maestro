//! The file tree's own changes (docs/features/editor/file-explorer.md "만들기·이름 바꾸기·지우기"): a new file or
//! folder, a new name in the same folder, and a move to the OS trash (never a permanent delete). Everything stays
//! inside the folder the tree shows (`base`), and `.git` is never touched.

use std::path::{Component, Path, PathBuf};

/// Names Windows can't have as a file or folder, whatever the extension.
const DEVICES: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5",
    "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A new name as typed: one name (no folder in it), one that every OS can hold. The name trimmed.
pub fn check_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("이름을 적어 주세요".into());
    }
    if n == "." || n == ".." || n.contains(['/', '\\']) {
        return Err("폴더 없이 이름 하나만 적어 주세요".into());
    }
    if n.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || c.is_control()) {
        return Err("이름에 < > : \" | ? * 는 쓸 수 없어요".into());
    }
    if n.ends_with('.') || n.ends_with(' ') {
        return Err("이름 끝에 . 이나 빈칸은 쓸 수 없어요".into());
    }
    let stem = n.split('.').next().unwrap_or("").to_lowercase();
    if DEVICES.contains(&stem.as_str()) {
        return Err(format!("{n}: Windows가 쓰는 이름이라 만들 수 없어요"));
    }
    if is_git(n) {
        return Err(".git 은 만들 수 없어요".into());
    }
    Ok(n.to_string())
}

/// `.git`, also as Windows reads it: trailing dots and spaces dropped (`.git.` is `.git` there).
fn is_git(name: &str) -> bool {
    name.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".git")
}

/// `rel` (forward or back slashes) inside `base`: no absolute path, no `..`, no `.git` part.
fn check_rel(rel: &str) -> Result<(), String> {
    // read the same on every OS: a backslash is a separator (callers turn it into `/`) and `C:` is a drive
    let norm = rel.replace('\\', "/");
    let b = norm.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        return Err(format!("{rel}: 이 폴더 밖이에요"));
    }
    for c in Path::new(&norm).components() {
        match c {
            Component::Normal(s) if is_git(&s.to_string_lossy()) => return Err(".git 안은 바꿀 수 없어요".into()),
            Component::Normal(_) | Component::CurDir => {}
            _ => return Err(format!("{rel}: 이 폴더 밖이에요")),
        }
    }
    Ok(())
}

/// The folder `dir` (relative, "" = `base` itself) as a real path, checked to be inside `base`.
fn folder(base: &str, dir: &str) -> Result<PathBuf, String> {
    check_rel(dir)?;
    let root = std::fs::canonicalize(base).map_err(|e| format!("폴더를 찾을 수 없어요: {e}"))?;
    let real = std::fs::canonicalize(root.join(dir)).map_err(|_| format!("{dir}: 폴더를 찾을 수 없어요"))?;
    if !real.starts_with(&root) || !real.is_dir() {
        return Err(format!("{dir}: 이 폴더 밖이에요"));
    }
    Ok(real)
}

/// `rel` itself (not where a link points): its real folder joined with its own name, checked to be inside `base`.
fn entry(base: &str, rel: &str) -> Result<PathBuf, String> {
    check_rel(rel)?;
    let rel = rel.replace('\\', "/");
    let rel = rel.trim_matches('/');
    let (dir, name) = rel.rsplit_once('/').unwrap_or(("", rel));
    if name.is_empty() || name == "." {
        return Err("이 폴더 자체는 바꿀 수 없어요".into());
    }
    // Windows reads a name ending in a dot or space as the name without it: the entry checked would not be the one
    // changed (`foo.` is `foo` to the shell)
    if cfg!(windows) && (name.ends_with('.') || name.ends_with(' ')) {
        return Err(format!("{name}: 이름 끝의 . 이나 빈칸 때문에 Windows에서 바꿀 수 없어요"));
    }
    let p = folder(base, dir)?.join(name);
    if std::fs::symlink_metadata(&p).is_err() {
        return Err(format!("{rel}: 없어요 (이미 지워졌거나 이름이 바뀌었어요)"));
    }
    Ok(p)
}

/// A new empty file, or a new folder, named `name` in folder `dir` of `base`; its path relative to `base` (forward
/// slashes). Refused when the name is taken.
pub fn create(base: &str, dir: &str, name: &str, is_dir: bool) -> Result<String, String> {
    let name = check_name(name)?;
    let at = folder(base, dir)?.join(&name);
    if std::fs::symlink_metadata(&at).is_ok() {
        return Err(format!("{name}: 같은 이름이 이미 있어요"));
    }
    if is_dir {
        std::fs::create_dir(&at).map_err(|e| format!("폴더를 만들지 못했어요: {e}"))?;
    } else {
        std::fs::OpenOptions::new().write(true).create_new(true).open(&at).map_err(|e| format!("파일을 만들지 못했어요: {e}"))?;
    }
    let dir = dir.replace('\\', "/");
    let dir = dir.trim_matches('/');
    Ok(if dir.is_empty() { name } else { format!("{dir}/{name}") })
}

/// `rel` renamed to `name` in the same folder; its new path relative to `base`. Refused when the name is taken
/// (a change of case alone is allowed).
pub fn rename(base: &str, rel: &str, name: &str) -> Result<String, String> {
    let name = check_name(name)?;
    let from = entry(base, rel)?;
    let to = from.with_file_name(&name);
    // a name that is taken, unless it is this very entry (a change of case on a case-insensitive disk): decided by
    // what the disk says the two paths are, not by comparing the names
    if std::fs::symlink_metadata(&to).is_ok() {
        let same = matches!((std::fs::canonicalize(&from), std::fs::canonicalize(&to)), (Ok(a), Ok(b)) if a == b);
        if !same {
            return Err(format!("{name}: 같은 이름이 이미 있어요"));
        }
    }
    std::fs::rename(&from, &to).map_err(|e| format!("이름을 바꾸지 못했어요: {e}"))?;
    let rel = rel.replace('\\', "/");
    let rel = rel.trim_matches('/');
    Ok(match rel.rsplit_once('/') {
        Some((dir, _)) => format!("{dir}/{name}"),
        None => name,
    })
}

/// `rel` (a file or a whole folder) moved to the OS trash, where it can be put back from.
pub fn trash(base: &str, rel: &str) -> Result<(), String> {
    let p = entry(base, rel)?;
    to_trash(&p)
}

/// Windows: the Recycle Bin (`SHFileOperationW` with undo). Shown nothing, except Windows' own warning when the item
/// is too big for the bin and would be gone for good (`FOF_WANTNUKEWARNING`), which the user can refuse.
#[cfg(windows)]
fn to_trash(p: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, FO_DELETE, SHFILEOPSTRUCTW};
    let mut from = shell_path(&p.as_os_str().encode_wide().collect::<Vec<u16>>()).ok_or("경로가 너무 길어서 휴지통으로 옮길 수 없어요 (260자 넘음)")?;
    from.extend([0, 0]);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOF_WANTNUKEWARNING) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 {
        return Err(format!("휴지통으로 옮기지 못했어요 (코드 {code}). 다른 프로그램이 쓰고 있지 않은지 확인해 주세요"));
    }
    if op.fAnyOperationsAborted != 0 {
        return Err("휴지통으로 옮기기를 취소했어요".into());
    }
    Ok(())
}

/// A path the shell takes (`canonicalize` gives `\\?\C:\…` or `\\?\UNC\server\share\…`): the plain form, `C:\…`
/// or `\\server\share\…`, as UTF-16 without the end NULs. None when it is too long for the shell (MAX_PATH).
#[cfg_attr(not(windows), allow(dead_code))]
fn shell_path(wide: &[u16]) -> Option<Vec<u16>> {
    let s: Vec<u16> = wide.to_vec();
    let starts = |p: &str| s.starts_with(&p.encode_utf16().collect::<Vec<u16>>());
    let plain: Vec<u16> = if starts(r"\\?\UNC\") {
        r"\\".encode_utf16().chain(s[8..].iter().copied()).collect()
    } else if starts(r"\\?\") {
        s[4..].to_vec()
    } else {
        s
    };
    (plain.len() < 260).then_some(plain)
}

/// macOS: Finder's 휴지통, so Finder's 되돌려 놓기 works too. Asking Finder needs the user's Automation permission
/// (Info.plist `NSAppleEventsUsageDescription`); when it is refused (-1743) or Finder can't, the item goes to the same
/// 휴지통 through `NSFileManager trashItemAtURL`, which needs none (only Finder's 되돌려 놓기 is missing then).
#[cfg(target_os = "macos")]
fn to_trash(p: &Path) -> Result<(), String> {
    let out = std::process::Command::new("osascript").args(["-e", &finder_delete_script(&p.to_string_lossy())]).output();
    match out {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => file_manager_trash(p).map_err(|e| format!("휴지통으로 옮기지 못했어요: {e} (Finder: {})", String::from_utf8_lossy(&o.stderr).trim())),
        Err(_) => file_manager_trash(p).map_err(|e| format!("휴지통으로 옮기지 못했어요: {e}")),
    }
}

/// The AppleScript that asks Finder to move `path` to its 휴지통, `path` quoted as an AppleScript string.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn finder_delete_script(path: &str) -> String {
    let quoted = path.replace('\\', "\\\\").replace('"', "\\\"");
    format!("tell application \"Finder\" to delete POSIX file \"{quoted}\"")
}

/// `NSFileManager.defaultManager trashItemAtURL:resultingItemURL:error:`; the error's description when it fails.
#[cfg(target_os = "macos")]
fn file_manager_trash(p: &Path) -> Result<(), String> {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(|_| "경로에 NUL 문자가 있어요".to_string())?;
    objc2::rc::autoreleasepool(|_| unsafe {
        let s: *mut AnyObject = msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()];
        if s.is_null() {
            return Err("경로를 읽지 못했어요".to_string());
        }
        let url: *mut AnyObject = msg_send![class!(NSURL), fileURLWithPath: s];
        let fm: *mut AnyObject = msg_send![class!(NSFileManager), defaultManager];
        let mut err: *mut AnyObject = std::ptr::null_mut();
        let ok: Bool = msg_send![fm, trashItemAtURL: url, resultingItemURL: std::ptr::null_mut::<*mut AnyObject>(), error: &mut err as *mut *mut AnyObject];
        if ok.as_bool() {
            return Ok(());
        }
        if err.is_null() {
            return Err("알 수 없는 오류".to_string());
        }
        let desc: *mut AnyObject = msg_send![err, localizedDescription];
        let text: *const std::ffi::c_char = if desc.is_null() { std::ptr::null() } else { msg_send![desc, UTF8String] };
        Err(if text.is_null() { "알 수 없는 오류".to_string() } else { std::ffi::CStr::from_ptr(text).to_string_lossy().into_owned() })
    })
}

/// Linux and others: `gio trash` (GNOME, KDE and most desktops have it). Never a permanent delete in its place.
#[cfg(not(any(windows, target_os = "macos")))]
fn to_trash(p: &Path) -> Result<(), String> {
    let out = std::process::Command::new("gio").arg("trash").arg(p).output().map_err(|_| "휴지통을 쓸 수 없어요 (gio가 없어요)".to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("휴지통으로 옮기지 못했어요: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finder_script_quotes_the_path() {
        assert_eq!(finder_delete_script("/Users/me/a b.txt"), "tell application \"Finder\" to delete POSIX file \"/Users/me/a b.txt\"");
        // a quote or backslash in a name can't end the string early
        assert_eq!(finder_delete_script("/tmp/x\"y\\z"), "tell application \"Finder\" to delete POSIX file \"/tmp/x\\\"y\\\\z\"");
    }

    #[test]
    fn names_are_one_name_every_os_can_hold() {
        assert_eq!(check_name("  a.ts ").unwrap(), "a.ts");
        for bad in ["", " ", "a/b", "..\\x", "..", "a?", "x:y", "con", "NUL.txt", "a.", ".git", ".git.", ".GIT "] {
            assert!(check_name(bad).is_err(), "{bad}");
        }
        assert!(check_name(".gitignore").is_ok());
        assert!(check_rel("src/a.ts").is_ok());
        for bad in ["../x", "/etc", "C:\\x", "src/.git/config", ".git", ".git./x"] {
            assert!(check_rel(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_shell_gets_a_plain_path() {
        let w = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
        assert_eq!(shell_path(&w(r"\\?\C:\a\b.txt")).unwrap(), w(r"C:\a\b.txt"));
        assert_eq!(shell_path(&w(r"\\?\UNC\srv\share\x")).unwrap(), w(r"\\srv\share\x"));
        assert_eq!(shell_path(&w(r"C:\plain")).unwrap(), w(r"C:\plain"));
        assert!(shell_path(&w(&format!(r"\\?\C:\{}", "a".repeat(300)))).is_none());
    }

    #[test]
    fn the_tree_makes_and_renames_inside_its_folder() {
        let dir = std::env::temp_dir().join(format!("maestro-fileops-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        let base = dir.to_string_lossy().to_string();
        assert_eq!(create(&base, "src", "a.ts", false).unwrap(), "src/a.ts");
        assert!(dir.join("src/a.ts").is_file());
        assert!(create(&base, "src", "A.ts", false).is_err() || cfg!(not(windows)), "taken (case-insensitive on Windows)");
        assert_eq!(create(&base, "", "lib", true).unwrap(), "lib");
        assert!(dir.join("lib").is_dir());
        assert!(create(&base, "nope", "x", false).is_err(), "no such folder");
        assert!(create(&base, "..", "x", false).is_err(), "outside");
        assert_eq!(rename(&base, "src/a.ts", "b.ts").unwrap(), "src/b.ts");
        assert!(dir.join("src/b.ts").is_file() && !dir.join("src/a.ts").exists());
        assert!(rename(&base, "src/b.ts", "../b.ts").is_err());
        create(&base, "src", "c.ts", false).unwrap();
        assert!(rename(&base, "src/b.ts", "c.ts").unwrap_err().contains("같은 이름"));
        assert_eq!(rename(&base, "src/b.ts", "B.ts").unwrap(), "src/B.ts", "a change of case");
        assert!(rename(&base, "", "x").is_err() && trash(&base, "").is_err(), "the folder itself");
        assert!(trash(&base, "src/gone.ts").unwrap_err().contains("없어요"));
        let _ = std::fs::remove_dir_all(&dir);
    }
    /// Puts a real (empty) file in the OS trash: run by hand (`cargo test -- --ignored trash_moves`).
    #[test]
    #[ignore]
    fn trash_moves_a_file_to_the_os_trash() {
        let dir = std::env::temp_dir().join(format!("maestro-trash-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("한글 폴더")).unwrap();
        std::fs::write(dir.join("한글 폴더/maestro-trash-test.txt"), "").unwrap();
        let base = dir.to_string_lossy().to_string();
        trash(&base, "한글 폴더/maestro-trash-test.txt").unwrap();
        assert!(!dir.join("한글 폴더/maestro-trash-test.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
