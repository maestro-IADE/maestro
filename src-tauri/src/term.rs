//! 터미널 탭 (docs/features/ui/terminal-tab.md): the user's own shell in a project's or an agent's folder, a tab of
//! that project's group. It runs like a setup terminal: a PTY in the agents map under `term:<id>`, so the pty_*
//! commands and the CLI view's XTerm work on it unchanged. No agent environment (`MAESTRO_*`) is given to it.

use std::collections::HashMap;
#[cfg(windows)]
use std::path::PathBuf;

/// What an agent's process is given to reach Maestro (agent.rs `maestro_env`): never a terminal's.
pub const AGENT_ENV: [&str; 4] = ["MAESTRO_URL", "MAESTRO_TOKEN", "MAESTRO_WORKTREE", "MAESTRO_AGENT"];

/// `path` without the agents' `maestro` command folder (`~/.maestro/bin`), when an agent's environment was inherited
/// (`MAESTRO_TOKEN` set); None when there is nothing to change.
pub fn path_without_cli(path: Option<std::ffi::OsString>) -> Option<std::ffi::OsString> {
    std::env::var_os("MAESTRO_TOKEN")?;
    let path = path?;
    let kept: Vec<_> = std::env::split_paths(&path).filter(|d| !is_cli_dir(d)).collect();
    std::env::join_paths(kept).ok()
}

fn is_cli_dir(d: &std::path::Path) -> bool {
    let s = d.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase();
    s.ends_with("/.maestro/bin")
}

/// The agents-map key of terminal `id`.
pub fn key(id: &str) -> String {
    format!("term:{}", id.to_lowercase())
}

/// A terminal id as the tabs make them (`newGroupId`): letters, digits and `-`, at most 32.
pub fn check_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 32 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(format!("터미널 id가 이상해요: {id}"));
    }
    Ok(())
}

/// The shell a terminal runs: on Windows PowerShell 7 (`pwsh`) when it's installed, else Windows PowerShell, else
/// `%COMSPEC%`; elsewhere the user's login shell (`$SHELL -l`).
pub fn shell_argv() -> Vec<String> {
    #[cfg(windows)]
    {
        let path = std::env::var_os("PATH").unwrap_or_default();
        let dirs: Vec<PathBuf> = std::env::split_paths(&path).filter(|d| !d.as_os_str().is_empty()).collect();
        for bin in ["pwsh", "powershell"] {
            if let Some(p) = crate::cli::find_in(bin, dirs.clone(), true) {
                return vec![p.to_string_lossy().into_owned(), "-NoLogo".into()];
            }
        }
        vec![std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into())]
    }
    #[cfg(not(windows))]
    {
        let fallback = if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/sh" };
        let sh = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| fallback.into());
        vec![sh, "-l".into()]
    }
}

/// The terminals (keys) running in `folder` or under it: they hold the folder open, so they stop before it goes.
pub fn under(terms: &HashMap<String, String>, folder: &str) -> Vec<String> {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let f = norm(folder);
    terms.iter().filter(|(_, cwd)| { let c = norm(cwd); c == f || c.starts_with(&format!("{f}/")) }).map(|(k, _)| k.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_ids_keys_and_folders() {
        assert_eq!(key("AbC1"), "term:abc1");
        assert!(check_id("k3j9x0q2").is_ok());
        assert!(check_id("").is_err());
        assert!(check_id("../x").is_err());
        assert!(check_id(&"a".repeat(33)).is_err());
        let terms = HashMap::from([
            ("term:a".to_string(), "C:\\work\\wt-1".to_string()),
            ("term:b".to_string(), "c:/work/wt-1/src".to_string()),
            ("term:c".to_string(), "C:/work/wt-10".to_string()),
        ]);
        let mut hit = under(&terms, "C:/Work/WT-1/");
        hit.sort();
        assert_eq!(hit, ["term:a", "term:b"]);
        assert!(!shell_argv().is_empty());
        assert!(is_cli_dir(std::path::Path::new("C:\\Users\\a\\.maestro\\bin\\")));
        assert!(!is_cli_dir(std::path::Path::new("/usr/bin")));
    }
}
