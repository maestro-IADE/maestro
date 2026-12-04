//! The right panel's file tree, 파일 찾기 (Ctrl+P) and 검색 (text in files), over a worktree or project folder.
//! `.gitignore` (with `.git/info/exclude` and the global excludes) is read as git reads it, by the `ignore` crate
//! (ripgrep's). `.git` itself is never listed. Docs: docs/features/editor/file-explorer.md "파일 찾기", "검색".

use ignore::WalkBuilder;
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, Instant, UNIX_EPOCH};

/// One entry of a folder: `ignored` when `.gitignore` leaves it out, `mtime` in ms (0 when unknown).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
    pub ignored: bool,
    pub mtime: u64,
}

/// A walk over `root` as git sees it: hidden entries kept unless `hidden` is false, ignored ones only if `ignored`.
fn walker(root: &Path, hidden: bool, ignored: bool) -> WalkBuilder {
    let mut w = WalkBuilder::new(root);
    w.hidden(!hidden)
        .ignore(false) // ripgrep's own `.ignore` files: not git's, not ours
        .git_ignore(!ignored)
        .git_exclude(!ignored)
        .git_global(!ignored)
        .parents(true)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git");
    w
}

/// Every entry of `dir` (all of them, dotfiles included), each marked whether git ignores it. The order is the
/// frontend's (it sorts as the user chose).
pub fn list_dir(dir: &Path) -> Result<Vec<DirEntry>, String> {
    // what git keeps: the names a one-level walk with the ignore rules still yields
    let kept: HashSet<_> = walker(dir, true, false).max_depth(Some(1)).build().flatten().filter(|e| e.depth() == 1).map(|e| e.file_name().to_owned()).collect();
    let out = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.file_name() != ".git")
        .map(|e| {
            let meta = e.metadata().ok();
            DirEntry {
                ignored: !kept.contains(&e.file_name()),
                name: e.file_name().to_string_lossy().into_owned(),
                is_dir: e.file_type().map(|t| t.is_dir()).unwrap_or(false),
                mtime: meta.and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64),
            }
        })
        .collect();
    Ok(out)
}

/// The files under `root` (paths from it, `/` between parts), at most `limit`; `truncated` when there were more.
#[derive(Serialize, Debug)]
pub struct FileList {
    pub files: Vec<String>,
    pub truncated: bool,
}

fn rel_of(root: &Path, p: &Path) -> Option<String> {
    Some(p.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/"))
}

pub fn list_files(root: &Path, hidden: bool, ignored: bool, limit: usize) -> FileList {
    let mut files = vec![];
    let mut truncated = false;
    for e in walker(root, hidden, ignored).build().flatten() {
        if !e.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        if files.len() >= limit {
            truncated = true;
            break;
        }
        if let Some(r) = rel_of(root, e.path()) {
            files.push(r);
        }
    }
    FileList { files, truncated }
}

/// One line with the text: its number (from 1), where the text starts and ends in it (UTF-16 columns from 1, as
/// Monaco counts), and the line itself (cut around the text when long).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub line: u32,
    pub col: u32,
    pub end: u32,
    /// the shown text: the line, or a cut of it with `…` at the cut ends
    pub text: String,
    /// where the found text is in `text` (chars)
    pub from: u32,
    pub to: u32,
}

#[derive(Serialize, Debug)]
pub struct FileHits {
    pub path: String,
    pub hits: Vec<Hit>,
}

#[derive(Serialize, Debug)]
pub struct SearchResult {
    pub files: Vec<FileHits>,
    /// stopped early: too many hits, or it ran too long
    pub truncated: bool,
}

/// files larger than this aren't searched (logs, bundles)
const MAX_FILE: u64 = 1 << 20;
/// at most this many hits in all, and per file
const MAX_HITS: usize = 2000;
const MAX_PER_FILE: usize = 100;
/// a search stops after this long, with what it found
const MAX_TIME: Duration = Duration::from_secs(5);
/// the shown part of a long line: this many chars before the found text
const LEAD: usize = 40;
const SHOWN: usize = 200;

fn fold(c: char) -> char {
    // one char for one char, so a position in the folded line is the same in the line
    let mut l = c.to_lowercase();
    match (l.next(), l.next()) {
        (Some(x), None) => x,
        _ => c,
    }
}

/// Where `needle` is in `line`, as char positions (all of them, not overlapping).
fn find_all(line: &[char], needle: &[char], case: bool) -> Vec<usize> {
    let mut at = vec![];
    if needle.is_empty() || needle.len() > line.len() {
        return at;
    }
    let mut i = 0;
    while i + needle.len() <= line.len() {
        let same = line[i..i + needle.len()].iter().zip(needle).all(|(a, b)| if case { a == b } else { fold(*a) == fold(*b) });
        if same {
            at.push(i);
            i += needle.len();
        } else {
            i += 1;
        }
    }
    at
}

fn utf16(chars: &[char]) -> u32 {
    chars.iter().map(|c| c.len_utf16() as u32).sum()
}

fn hit(chars: &[char], at: usize, n: usize, line: u32) -> Hit {
    let start = at.saturating_sub(LEAD);
    let stop = (start + SHOWN).max(at + n).min(chars.len());
    let mut text: String = chars[start..stop].iter().collect::<String>();
    let mut from = (at - start) as u32;
    // leading indentation says nothing in a list of hits
    let trimmed = text.trim_start();
    let cut = text.chars().count() - trimmed.chars().count();
    if (cut as u32) <= from {
        text = trimmed.to_string();
        from -= cut as u32;
    }
    if start > 0 {
        text.insert(0, '…');
        from += 1;
    }
    if stop < chars.len() {
        text.push('…');
    }
    Hit { line, col: utf16(&chars[..at]) + 1, end: utf16(&chars[..at + n]) + 1, text, from, to: from + n as u32 }
}

/// The lines of the files under `root` with `query` in them (case ignored unless `case`), file by file in path
/// order. Binary files (a NUL in the first 8KB) and files over 1MB are skipped.
pub fn search(root: &Path, query: &str, case: bool, hidden: bool, ignored: bool) -> SearchResult {
    let needle: Vec<char> = query.chars().collect();
    let mut files = vec![];
    let mut total = 0;
    let mut truncated = false;
    if needle.is_empty() {
        return SearchResult { files, truncated };
    }
    let began = Instant::now();
    let mut walk = walker(root, hidden, ignored);
    walk.sort_by_file_path(|a, b| a.cmp(b));
    for e in walk.build().flatten() {
        if began.elapsed() > MAX_TIME || total >= MAX_HITS {
            truncated = true;
            break;
        }
        if !e.file_type().is_some_and(|t| t.is_file()) || e.metadata().map_or(true, |m| m.len() > MAX_FILE) {
            continue;
        }
        let Ok(bytes) = std::fs::read(e.path()) else { continue };
        if bytes[..bytes.len().min(8192)].contains(&0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let mut hits = vec![];
        'lines: for (i, line) in text.lines().enumerate() {
            let chars: Vec<char> = line.chars().collect();
            for at in find_all(&chars, &needle, case) {
                if hits.len() >= MAX_PER_FILE || total >= MAX_HITS {
                    truncated = true;
                    break 'lines;
                }
                hits.push(hit(&chars, at, needle.len(), i as u32 + 1));
                total += 1;
            }
        }
        if !hits.is_empty() {
            if let Some(path) = rel_of(root, e.path()) {
                files.push(FileHits { path, hits });
            }
        }
    }
    SearchResult { files, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree() -> std::path::PathBuf {
        let root = crate::util::unique_temp_dir("maestro-filefind");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        // a repo of its own, so .gitignore counts (as it does in a worktree)
        let ok = std::process::Command::new("git").arg("init").arg("-q").current_dir(&root).status().is_ok_and(|s| s.success());
        assert!(ok, "git init");
        std::fs::write(root.join(".gitignore"), "node_modules/\n*.log\n").unwrap();
        std::fs::write(root.join(".env"), "KEY=1\n").unwrap();
        std::fs::write(root.join("debug.log"), "Hello from a log\n").unwrap();
        std::fs::write(root.join("src/app.ts"), "const hello = 1;\n  // say Hello twice: hello\n").unwrap();
        std::fs::write(root.join("src/blob.bin"), b"hello\0binary").unwrap();
        std::fs::write(root.join("node_modules/pkg/index.js"), "hello\n").unwrap();
        root
    }

    #[test]
    fn lists_a_folder_with_what_git_ignores_marked() {
        let root = tree();
        let mut got = list_dir(&root).unwrap();
        got.sort_by(|a, b| a.name.cmp(&b.name));
        let names: Vec<_> = got.iter().map(|e| (e.name.as_str(), e.is_dir, e.ignored)).collect();
        assert_eq!(names, vec![(".env", false, false), (".gitignore", false, false), ("debug.log", false, true), ("node_modules", true, true), ("src", true, false)]);
        assert!(got.iter().all(|e| e.mtime > 0));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_files_as_git_sees_them_unless_asked_for_all() {
        let root = tree();
        let sorted = |mut v: Vec<String>| {
            v.sort();
            v
        };
        assert_eq!(sorted(list_files(&root, true, false, 100).files), vec![".env", ".gitignore", "src/app.ts", "src/blob.bin"]);
        assert_eq!(sorted(list_files(&root, false, false, 100).files), vec!["src/app.ts", "src/blob.bin"]);
        let all = list_files(&root, true, true, 100).files;
        assert!(all.contains(&"node_modules/pkg/index.js".to_string()) && all.contains(&"debug.log".to_string()));
        let few = list_files(&root, true, true, 2);
        assert!(few.truncated && few.files.len() == 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn searches_text_skipping_ignored_and_binary_files() {
        let root = tree();
        let r = search(&root, "hello", false, true, false);
        let paths: Vec<_> = r.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, vec!["src/app.ts"]);
        let hits = &r.files[0].hits;
        assert_eq!(hits.iter().map(|h| (h.line, h.col)).collect::<Vec<_>>(), vec![(1, 7), (2, 10), (2, 23)]);
        // indentation trimmed from the shown text; the found part marked in it
        assert_eq!(hits[1].text, "// say Hello twice: hello");
        assert_eq!(&hits[1].text[hits[1].from as usize..hits[1].to as usize], "Hello");
        // case kept: only the lowercase ones
        assert_eq!(search(&root, "Hello", true, true, false).files[0].hits.len(), 1);
        // with the ignored files: the log too (the binary never)
        let all: Vec<_> = search(&root, "hello", false, true, true).files.into_iter().map(|f| f.path).collect();
        assert_eq!(all, vec!["debug.log", "node_modules/pkg/index.js", "src/app.ts"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_hit_in_a_long_line_is_cut_around_it_in_utf16_columns() {
        let line: Vec<char> = format!("{}한글 target{}", "x".repeat(100), "y".repeat(300)).chars().collect();
        let at = find_all(&line, &"target".chars().collect::<Vec<_>>(), true)[0];
        let h = hit(&line, at, 6, 3);
        assert_eq!((h.col, h.end), (104, 110));
        assert!(h.text.starts_with('…') && h.text.ends_with('…'));
        let shown: String = h.text.chars().skip(h.from as usize).take((h.to - h.from) as usize).collect();
        assert_eq!(shown, "target");
    }
}
