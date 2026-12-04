//! A project's image (the sidebar's and settings' small tile): the favicon or logo the project already has, found by
//! its usual places, or an image file the user picked. Read as a data URL so the page shows it without file access.
//! The colour tile (no image, or the user's choice) is drawn by the page. Docs: docs/features/ui/side-panels.md
//! "프로젝트 이미지".

use base64::Engine;
use std::path::{Path, PathBuf};

/// Where a project usually keeps its favicon or logo, relative to its folder, most likely first.
const PLACES: &[&str] = &[
    "favicon.svg",
    "favicon.png",
    "favicon.ico",
    "public/favicon.svg",
    "public/favicon.png",
    "public/favicon.ico",
    "public/icon.svg",
    "public/icon.png",
    "public/logo.svg",
    "public/logo.png",
    "static/favicon.svg",
    "static/favicon.png",
    "static/favicon.ico",
    "app/icon.svg",
    "app/icon.png",
    "app/favicon.ico",
    "src/app/icon.svg",
    "src/app/icon.png",
    "src/app/favicon.ico",
    "src/favicon.svg",
    "src/favicon.png",
    "src/favicon.ico",
    "src/assets/logo.svg",
    "src/assets/logo.png",
    "assets/icon.svg",
    "assets/icon.png",
    "assets/logo.svg",
    "assets/logo.png",
    "src-tauri/icons/128x128.png",
    "src-tauri/icons/icon.png",
    "web/favicon.ico",
    "docs/favicon.ico",
    "logo.svg",
    "logo.png",
    "icon.svg",
    "icon.png",
];

/// (an image bigger than this is no favicon, and would only weigh down the page)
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

/// The first of `PLACES` under `root` that is an image file of a usable size.
pub fn find(root: &Path) -> Option<PathBuf> {
    PLACES
        .iter()
        .map(|p| root.join(p))
        .find(|p| mime(p).is_some() && std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= MAX_BYTES))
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
    fn finds_the_projects_own_favicon_first_by_place() {
        let root = std::env::temp_dir().join(format!("proj-icon-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("public")).unwrap();
        std::fs::create_dir_all(root.join("src-tauri/icons")).unwrap();
        assert_eq!(find(&root), None);
        std::fs::write(root.join("src-tauri/icons/icon.png"), [1u8, 2, 3]).unwrap();
        assert_eq!(find(&root), Some(root.join("src-tauri/icons/icon.png")));
        // a web favicon comes before an app icon; an empty file is no image
        std::fs::write(root.join("public/favicon.ico"), [0u8; 4]).unwrap();
        std::fs::write(root.join("favicon.svg"), []).unwrap();
        assert_eq!(find(&root), Some(root.join("public/favicon.ico")));
        let url = data_url(&root.join("public/favicon.ico")).unwrap();
        assert!(url.starts_with("data:image/x-icon;base64,"));
        assert_eq!(data_url(&root.join("README.md")), None);
        let _ = std::fs::remove_dir_all(&root);
    }
}
