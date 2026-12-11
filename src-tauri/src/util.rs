//! Small helpers several modules share.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

/// Write a temp file, flush it and rename it over, so a crash never leaves a half-written file (durable.rs).
pub use crate::durable::atomic_write;

/// One spelling of a path for comparisons: forward slashes, no trailing slash, lowercased.
pub fn path_key(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// Between a folder and a same-folder worker's name in its agent key (`<folder>|<slug>`): a character no Windows
/// path has (docs/features/orchestration/same-folder-workers.md).
pub const HERE_SEP: char = '|';

/// The folder an agent works in: its key itself, or the part before `|` for a same-folder worker.
pub fn folder_of(key: &str) -> &str {
    key.split_once(HERE_SEP).map_or(key, |(f, _)| f)
}

/// A same-folder worker's slug (the part after `|`); None for an agent with a folder of its own.
pub fn here_slug(key: &str) -> Option<&str> {
    key.split_once(HERE_SEP).map(|(_, s)| s).filter(|s| !s.is_empty())
}

/// A same-folder worker's key: `<folder>|<slug>`, the slug from its name (letters, digits and `-`, the rest `_`).
pub fn here_key(folder: &str, name: &str) -> String {
    let slug: String = name.trim().chars().map(|c| if c.is_alphanumeric() || c == '-' { c } else { '_' }).collect();
    format!("{}{HERE_SEP}{slug}", folder.replace('\\', "/").trim_end_matches('/'))
}

/// A temp folder name no other call in this process uses (the PR poller and a click can run at the same ms):
/// `<temp>/<prefix>-<pid>-<ms>-<n>`. The caller creates and removes it.
pub fn unique_temp_dir(prefix: &str) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    std::env::temp_dir().join(format!("{prefix}-{}-{ms}-{n}", std::process::id()))
}

/// The first 7 characters of a commit id.
pub fn sha7(s: &str) -> &str {
    &s[..s.len().min(7)]
}

/// The last `max` bytes of `s`, starting on a character boundary.
pub fn tail_bytes(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut i = s.len() - max;
    while !s.is_char_boundary(i) {
        i += 1;
    }
    &s[i..]
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_same_folder_key_keeps_its_folder() {
        let k = super::here_key(r"C:\p\wt\", "코드 리뷰");
        assert_eq!(k, "C:/p/wt|코드_리뷰");
        assert_eq!(super::folder_of(&k), "C:/p/wt");
        assert_eq!(super::here_slug(&k), Some("코드_리뷰"));
        assert_eq!(super::folder_of("C:/p/wt"), "C:/p/wt");
        assert_eq!(super::here_slug("C:/p/wt"), None);
    }

    #[test]
    fn a_slug_keys_back_to_itself() {
        // a listing rebuilds a key from the slug in a meta's file name: it must be the key the agent was made with
        assert_eq!(super::here_key("C:/p/wt", "코드_리뷰"), "C:/p/wt|코드_리뷰");
        assert_eq!(super::here_key("C:/p/wt/", "Claude_Code"), "C:/p/wt|Claude_Code");
        assert_eq!(super::here_key("C:/p/wt", super::here_slug(&super::here_key("C:/p/wt", "Claude Code 2")).unwrap()), "C:/p/wt|Claude_Code_2");
    }

    use super::*;

    #[test]
    fn cuts_on_char_boundaries() {
        assert_eq!(tail_bytes("가나다", 4), "다");
        assert_eq!(path_key("C:\\A\\b\\"), "c:/a/b");
        assert_eq!(sha7("abcdef123"), "abcdef1");
        assert_ne!(unique_temp_dir("maestro-t"), unique_temp_dir("maestro-t"));
    }
}

/// A `maestro` route as the CLI sent it, its `%XX` escapes (maestro-cli.rs `escape`) turned back into characters.
/// A `%` not followed by two hex digits stays as it is.
pub fn unescape_route(route: &str) -> String {
    let b = route.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| route.to_string())
}

#[cfg(test)]
mod route_tests {
    #[test]
    fn unescapes_what_the_cli_escaped() {
        assert_eq!(super::unescape_route("project/open/My%20App%25%3F"), "project/open/My App%?");
        assert_eq!(super::unescape_route("agent/open/%EB%A1%9C%EA%B7%B8%EC%9D%B8%20%ED%99%94%EB%A9%B4"), "agent/open/로그인 화면");
        assert_eq!(super::unescape_route("a/100%"), "a/100%");
        assert_eq!(super::unescape_route("a/%zz"), "a/%zz");
    }
}
