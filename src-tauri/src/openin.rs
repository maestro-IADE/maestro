//! Opening a folder outside Maestro, as Orca's "Open in": the OS file manager, or a code editor whose launcher is on
//! PATH (the same built-in list Orca has: VS Code, Cursor, Windsurf, Zed). VS Code is also looked for in its usual
//! Windows install folders, as Orca does, and on macOS each editor in its app bundle: the shim on PATH is optional.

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

/// VS Code's bundled CLI folder where the Windows installer puts it (Orca vscode-cli-install-paths.ts).
fn install_dirs(bin: &str) -> Vec<PathBuf> {
    if bin != "code" || !cfg!(windows) {
        return vec![];
    }
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    [env("LOCALAPPDATA").map(|d| d.join("Programs")), env("ProgramFiles")].into_iter().flatten().map(|d| d.join("Microsoft VS Code").join("bin")).collect()
}

/// macOS: the launcher inside the editor's app bundle, from the bundle's folder (an app dragged to Applications
/// has none on PATH until the user installs its shell command). Zed's launcher there is named `cli`.
fn mac_bundle(bin: &str) -> Option<&'static str> {
    Some(match bin {
        "code" => "Visual Studio Code.app/Contents/Resources/app/bin/code",
        "cursor" => "Cursor.app/Contents/Resources/app/bin/cursor",
        "windsurf" => "Windsurf.app/Contents/Resources/app/bin/windsurf",
        "zed" => "Zed.app/Contents/MacOS/cli",
        _ => return None,
    })
}

/// The launcher files to try in the app folders `apps` (/Applications, ~/Applications), for `bin`.
fn bundle_candidates(bin: &str, apps: &[PathBuf]) -> Vec<PathBuf> {
    mac_bundle(bin).map(|rel| apps.iter().map(|a| a.join(rel)).collect()).unwrap_or_default()
}

fn app_dirs() -> Vec<PathBuf> {
    if !cfg!(target_os = "macos") {
        return vec![];
    }
    [Some(PathBuf::from("/Applications")), std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Applications"))].into_iter().flatten().collect()
}

fn launcher(bin: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    launcher_in(bin, dirs, &app_dirs())
}

fn launcher_in(bin: &str, dirs: &[PathBuf], apps: &[PathBuf]) -> Option<PathBuf> {
    crate::cli::find_in(bin, dirs.iter().cloned().chain(install_dirs(bin)), cfg!(windows)).or_else(|| bundle_candidates(bin, apps).into_iter().find(|p| p.is_file()))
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
    fn a_mac_app_bundle_counts_without_path() {
        let apps = std::env::temp_dir().join(format!("maestro-openin-apps-{}", std::process::id()));
        let cli = apps.join("Zed.app/Contents/MacOS/cli");
        std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
        std::fs::write(&cli, "").unwrap();
        assert_eq!(launcher_in("zed", &[], std::slice::from_ref(&apps)), Some(cli));
        assert_eq!(launcher_in("cursor", &[], std::slice::from_ref(&apps)), None);
        assert!(EDITORS.iter().all(|(_, _, bin)| mac_bundle(bin).is_some()));
        std::fs::remove_dir_all(&apps).unwrap();
    }

    #[test]
    fn a_missing_folder_or_unknown_app_is_refused() {
        assert_eq!(open_in("Z:/no/such/folder/here", "files"), Err("폴더가 없어요".into()));
        let tmp = std::env::temp_dir();
        assert_eq!(open_in(&tmp.to_string_lossy(), "notepad"), Err("모르는 편집기예요".into()));
    }
}
