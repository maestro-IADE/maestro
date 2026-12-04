//! A project's image (the sidebar's and settings' small tile): an image file the user picked, read as a data URL so
//! the page shows it without file access, and the GitHub account owning the project (an organization's profile
//! image is shown, ProjectIcon.tsx). The colour tile is drawn by the page. Docs: docs/features/ui/side-panels.md
//! "프로젝트 이미지".

use base64::Engine;
use std::path::Path;

/// (an image bigger than this would only weigh down the page)
const MAX_BYTES: u64 = 1024 * 1024;

fn mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "ico" => Some("image/x-icon"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

/// The GitHub account that owns the project's `origin` (`owner` of github.com/owner/repo), whose profile image an
/// organization's project shows. None: no origin, or not on github.com.
pub fn github_owner(root: &Path) -> Option<String> {
    let url = crate::worktree::git(root, &["remote", "get-url", "origin"]).ok()?;
    match crate::github::parse_remote_url(url.trim()) {
        crate::github::RemoteUrl::Repo { host, owner, .. } if host.eq_ignore_ascii_case("github.com") && !owner.is_empty() => Some(owner),
        _ => None,
    }
}

/// `path` as a data URL, when it is an image file of a usable size.
pub fn data_url(path: &Path) -> Option<String> {
    let mime = mime(path)?;
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_image_file_as_a_data_url() {
        let dir = std::env::temp_dir().join(format!("proj-icon-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.ico"), [0u8; 4]).unwrap();
        std::fs::write(dir.join("empty.png"), []).unwrap();
        std::fs::write(dir.join("README.md"), "x").unwrap();
        assert!(data_url(&dir.join("a.ico")).unwrap().starts_with("data:image/x-icon;base64,"));
        assert_eq!(data_url(&dir.join("empty.png")), None);
        assert_eq!(data_url(&dir.join("README.md")), None);
        assert_eq!(data_url(&dir.join("none.png")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
