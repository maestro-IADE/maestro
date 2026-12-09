//! The empty stage's "GitHub에서 별표 주기" (docs/features/ui/stage-home.md): whether the user's gh account has starred
//! Maestro's repository, and starring it when they press the button. Only the user's own gh, and only on github.com:
//! `gh auth status` to know there is an account, `gh api user/starred/…` to read, `gh api -X PUT` to star. Nothing is
//! starred without the press.

use crate::github::{auth_status, Auth, Tools};
use serde::Serialize;

pub const REPO: &str = "maestro-IADE/maestro";
pub const URL: &str = "https://github.com/maestro-IADE/maestro";

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Star {
    /// gh has a working github.com account (the button stars right here; otherwise it opens the repository page)
    pub signed_in: bool,
    pub starred: bool,
}

fn path() -> String {
    format!("user/starred/{REPO}")
}

/// `gh api user/starred/<repo>` answers 204 when starred and 404 when not; anything else is not known (None).
pub fn starred_from(ok: bool, stderr: &str) -> Option<bool> {
    if ok {
        Some(true)
    } else if stderr.contains("404") || stderr.to_lowercase().contains("not found") {
        Some(false)
    } else {
        None
    }
}

pub fn status(tools: &Tools) -> Star {
    if auth_status(tools, "github.com") != Auth::Ready {
        return Star { signed_in: false, starred: false };
    }
    let p = path();
    let out = tools.gh_read(&["api", &p, "--silent"], tools.t.gh_read);
    Star { signed_in: true, starred: starred_from(out.ok(), &out.stderr).unwrap_or(false) }
}

pub fn star(tools: &Tools) -> Result<(), String> {
    let p = path();
    let out = tools.gh_write(&["api", "-X", "PUT", &p, "--silent"], tools.t.edit);
    if out.ok() {
        Ok(())
    } else {
        Err(out.stderr.trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_starred_answer() {
        assert_eq!(starred_from(true, ""), Some(true));
        assert_eq!(starred_from(false, "gh: Not Found (HTTP 404)"), Some(false));
        assert_eq!(starred_from(false, "error connecting to api.github.com"), None);
    }
}
