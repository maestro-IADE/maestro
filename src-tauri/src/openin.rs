//! Opening a folder outside Maestro, as Orca's "Open in": the OS file manager, or a code editor whose launcher is on
//! PATH (the same built-in list Orca has: VS Code, Cursor, Windsurf, Zed). VS Code is also looked for in its usual
//! install folders, as Orca does: its `code` shim on PATH is optional.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;

/// id, the name shown, the launcher a terminal would run.
const EDITORS: &[(&str, &str, &str)] = &[("vscode", "VS Code", "code"), ("cursor", "Cursor", "cursor"), ("windsurf", "Windsurf", "windsurf"), ("zed", "Zed", "zed")];

/// An editor found on this machine (`editors`).
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Editor {
    pub id: String,
    pub label: String,
}

fn path_dirs() -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()).collect()
}

/// VS Code's bundled CLI folder where the installer puts it (Orca vscode-cli-install-paths.ts).
fn install_dirs(bin: &str) -> Vec<PathBuf> {
    if bin != "code" {
        return vec![];
    }
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    if cfg!(windows) {
        [env("LOCALAPPDATA").map(|d| d.join("Programs")), env("ProgramFiles")].into_iter().flatten().map(|d| d.join("Microsoft VS Code").join("bin")).collect()
    } else if cfg!(target_os = "macos") {
        let app = Path::new("Visual Studio Code.app/Contents/Resources/app/bin");
        [Some(PathBuf::from("/Applications")), env("HOME").map(|h| h.join("Applications"))].into_iter().flatten().map(|d| d.join(app)).collect()
    } else {
        vec![]
    }
}

fn launcher(bin: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    crate::cli::find_in(bin, dirs.iter().cloned().chain(install_dirs(bin)), cfg!(windows))
}

/// The editors whose launcher is on PATH (or, VS Code, in its install folder), in the list's order.
pub fn editors() -> Vec<Editor> {
    let dirs = path_dirs();
    found(&dirs)
}

fn found(dirs: &[PathBuf]) -> Vec<Editor> {
    EDITORS.iter().filter(|(_, _, bin)| launcher(bin, dirs).is_some()).map(|(id, label, _)| Editor { id: (*id).into(), label: (*label).into() }).collect()
}

/// Opens `dir` in `app`: "files" for the OS file manager, or an editor's id from `editors`.
pub fn open_in(dir: &str, app: &str) -> Result<(), String> {
    let folder = Path::new(dir);
    if !folder.is_dir() {
        return Err("폴더가 없어요".into());
    }
    if app == "files" {
        return reveal(folder);
    }
    let Some((_, label, bin)) = EDITORS.iter().find(|(id, _, _)| *id == app) else { return Err("모르는 편집기예요".into()) };
    let exe = launcher(bin, &path_dirs()).ok_or_else(|| format!("{label}를 찾지 못했어요"))?;
    // a `.cmd` launcher (VS Code's `code.cmd`) runs through cmd.exe, which Rust quotes for; no console flashes up
    crate::cli::quiet(Command::new(&exe).arg(folder)).spawn().map(|_| ()).map_err(|e| format!("{label}를 열지 못했어요: {e}"))
}

fn reveal(folder: &Path) -> Result<(), String> {
    let (cmd, arg) = if cfg!(windows) {
        // explorer wants backslashes
        ("explorer", folder.to_string_lossy().replace('/', "\\"))
    } else if cfg!(target_os = "macos") {
        ("open", folder.to_string_lossy().into_owned())
    } else {
        ("xdg-open", folder.to_string_lossy().into_owned())
    };
    Command::new(cmd).arg(arg).spawn().map(|_| ()).map_err(|e| format!("폴더를 열지 못했어요: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_editors_with_a_launcher_are_listed() {
        let dir = std::env::temp_dir().join(format!("maestro-openin-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let shim = dir.join(if cfg!(windows) { "cursor.cmd" } else { "cursor" });
        std::fs::write(&shim, "").unwrap();
        // VS Code may come from its install folder on this machine; the others only from the given folders
        let ids: Vec<String> = found(&[dir.clone()]).into_iter().map(|e| e.id).filter(|id| id != "vscode").collect();
        assert_eq!(ids, vec!["cursor".to_string()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_missing_folder_or_unknown_app_is_refused() {
        assert_eq!(open_in("Z:/no/such/folder/here", "files"), Err("폴더가 없어요".into()));
        let tmp = std::env::temp_dir();
        assert_eq!(open_in(&tmp.to_string_lossy(), "notepad"), Err("모르는 편집기예요".into()));
    }
}
