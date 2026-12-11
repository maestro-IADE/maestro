//! 음성 모델: the on-device speech models dictation can use, where they live (`~/.maestro/voice/models/<id>`), and
//! fetching, checking and removing them. A model is "installed" when every file it needs is there and not empty.
//! Downloads land in `<id>.download`, are unpacked into `.part-<id>`, and only the needed files move into `<id>`, so a
//! broken download never looks installed. (docs/features/ui/voice-input.md)

use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const RELEASE: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models";

/// How sherpa-onnx loads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    SenseVoice,
    Whisper,
    NemoTransducer,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: &'static str,
    pub label: &'static str,
    /// languages it hears (ISO 639-1); empty = many
    pub langs: &'static [&'static str],
    pub kind: Kind,
    /// the archive's name in the sherpa-onnx `asr-models` release
    pub archive: &'static str,
    /// the download, roughly
    pub mb: u32,
    /// what is kept from the archive, in the order the loader wants them (see `engine.rs`)
    pub files: &'static [&'static str],
}

pub const MODELS: &[Model] = &[
    Model {
        id: "sensevoice",
        label: "SenseVoice",
        langs: &["ko", "zh", "en", "ja", "yue"],
        kind: Kind::SenseVoice,
        archive: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17.tar.bz2",
        mb: 1000,
        files: &["model.int8.onnx", "tokens.txt"],
    },
    Model {
        id: "whisper-tiny",
        label: "Whisper tiny",
        langs: &[],
        kind: Kind::Whisper,
        archive: "sherpa-onnx-whisper-tiny.tar.bz2",
        mb: 116,
        files: &["tiny-encoder.int8.onnx", "tiny-decoder.int8.onnx", "tiny-tokens.txt"],
    },
    Model {
        id: "parakeet",
        label: "Parakeet",
        langs: &["en"],
        kind: Kind::NemoTransducer,
        archive: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2",
        mb: 482,
        files: &["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"],
    },
];

pub fn find(id: &str) -> Option<&'static Model> {
    MODELS.iter().find(|m| m.id == id)
}

impl Model {
    pub fn url(&self) -> String {
        format!("{RELEASE}/{}", self.archive)
    }
}

/// The model suggested for a language: SenseVoice for the ones it hears (Korean first), Parakeet for English,
/// Whisper tiny for the rest.
pub fn suggested(lang: &str) -> &'static str {
    match lang {
        "en" => "parakeet",
        "ko" | "zh" | "ja" | "yue" | "auto" | "" => "sensevoice",
        _ => "whisper-tiny",
    }
}

pub fn root(home: &Path) -> PathBuf {
    home.join(".maestro").join("voice").join("models")
}

pub fn dir(root: &Path, m: &Model) -> PathBuf {
    root.join(m.id)
}

pub fn installed(root: &Path, m: &Model) -> bool {
    let d = dir(root, m);
    m.files.iter().all(|f| fs::metadata(d.join(f)).is_ok_and(|md| md.is_file() && md.len() > 0))
}

/// The model's folder, its download and anything half unpacked, gone.
pub fn remove(root: &Path, m: &Model) -> Result<(), String> {
    for p in [dir(root, m), root.join(format!(".part-{}", m.id))] {
        if p.exists() {
            fs::remove_dir_all(&p).map_err(|e| format!("{}: {e}", p.display()))?;
        }
    }
    let dl = root.join(format!("{}.download", m.id));
    if dl.exists() {
        fs::remove_file(&dl).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Unpack a downloaded `.tar.bz2` and keep only the model's files (wherever they sit in it) in its folder.
pub fn install_archive(root: &Path, m: &Model, archive: &Path) -> Result<(), String> {
    let part = root.join(format!(".part-{}", m.id));
    if part.exists() {
        fs::remove_dir_all(&part).map_err(|e| e.to_string())?;
    }
    fs::create_dir_all(&part).map_err(|e| e.to_string())?;
    let r = unpack_into(root, m, archive, &part);
    // (a failed unpack can leave gigabytes behind; a half-filled model folder is not kept either)
    let _ = fs::remove_dir_all(&part);
    if r.is_err() {
        let _ = fs::remove_dir_all(dir(root, m));
    }
    r
}

fn unpack_into(root: &Path, m: &Model, archive: &Path, part: &Path) -> Result<(), String> {
    let f = fs::File::open(archive).map_err(|e| e.to_string())?;
    tar::Archive::new(bzip2::read::BzDecoder::new(f)).unpack(part).map_err(|e| format!("압축을 풀지 못했어요: {e}"))?;
    let out = dir(root, m);
    let _ = fs::remove_dir_all(&out);
    fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    for name in m.files {
        let src = find_file(part, name).ok_or_else(|| format!("받은 파일에 {name}이 없어요"))?;
        if let Err(e) = fs::rename(&src, out.join(name)).or_else(|_| fs::copy(&src, out.join(name)).map(|_| ())) {
            let _ = fs::remove_dir_all(&out);
            return Err(e.to_string());
        }
    }
    if !installed(root, m) {
        let _ = fs::remove_dir_all(&out);
        return Err("받은 모델이 온전하지 않아요".into());
    }
    Ok(())
}

fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    for e in fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            if let Some(f) = find_file(&p, name) {
                return Some(f);
            }
        } else if p.file_name().is_some_and(|n| n == name) {
            return Some(p);
        }
    }
    None
}

/// Copy `src` into `dst`, calling `progress(done, total)` now and then; `cancel()` true stops it.
pub fn copy_with_progress(mut src: impl Read, mut dst: impl Write, total: u64, progress: &mut dyn FnMut(u64, u64), cancel: &dyn Fn() -> bool) -> Result<u64, String> {
    let mut buf = vec![0u8; 256 * 1024];
    let mut done = 0u64;
    let mut last = 0u64;
    loop {
        if cancel() {
            return Err("취소했어요".into());
        }
        let n = src.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        dst.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if done - last >= 1 << 20 {
            last = done;
            progress(done, total);
        }
    }
    progress(done, total);
    Ok(done)
}

/// Fetch the model's archive and install it. Blocking: call from a thread.
pub fn download(root: &Path, m: &Model, progress: &mut dyn FnMut(u64, u64), cancel: &dyn Fn() -> bool) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let dl = root.join(format!("{}.download", m.id));
    let resp = ureq::get(&m.url()).call().map_err(|e| format!("받지 못했어요: {e}"))?;
    let total = resp.header("content-length").and_then(|v| v.parse().ok()).unwrap_or(m.mb as u64 * 1_000_000);
    let file = fs::File::create(&dl).map_err(|e| e.to_string())?;
    let r = copy_with_progress(resp.into_reader(), std::io::BufWriter::new(file), total, progress, cancel);
    if let Err(e) = r {
        let _ = fs::remove_file(&dl);
        return Err(e);
    }
    let r = install_archive(root, m, &dl);
    let _ = fs::remove_file(&dl);
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    const FAKE: Model = Model { id: "fake", label: "Fake", langs: &["ko"], kind: Kind::SenseVoice, archive: "fake.tar.bz2", mb: 1, files: &["model.int8.onnx", "tokens.txt"] };

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("maestro-voice-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// a small .tar.bz2 with `entries` (path, bytes) under a top folder, as the real archives have
    fn archive(at: &Path, entries: &[(&str, &[u8])]) -> PathBuf {
        let p = at.join("a.tar.bz2");
        let enc = bzip2::write::BzEncoder::new(fs::File::create(&p).unwrap(), bzip2::Compression::fast());
        let mut b = tar::Builder::new(enc);
        for (name, data) in entries {
            let mut h = tar::Header::new_gnu();
            h.set_size(data.len() as u64);
            h.set_mode(0o644);
            h.set_cksum();
            b.append_data(&mut h, format!("sherpa-fake/{name}"), *data).unwrap();
        }
        b.into_inner().unwrap().finish().unwrap();
        p
    }

    #[test]
    fn installs_only_needed_files_and_removes() {
        let d = tmp("install");
        let root = d.join("models");
        fs::create_dir_all(&root).unwrap();
        let a = archive(&d, &[("model.int8.onnx", b"onnx"), ("model.onnx", b"big"), ("tokens.txt", b"a 0")]);
        assert!(!installed(&root, &FAKE));
        install_archive(&root, &FAKE, &a).unwrap();
        assert!(installed(&root, &FAKE));
        assert!(!dir(&root, &FAKE).join("model.onnx").exists());
        assert!(!root.join(".part-fake").exists());
        remove(&root, &FAKE).unwrap();
        assert!(!installed(&root, &FAKE));
        assert!(!dir(&root, &FAKE).exists());
    }

    #[test]
    fn missing_or_empty_file_is_not_installed() {
        let d = tmp("missing");
        let root = d.join("models");
        fs::create_dir_all(&root).unwrap();
        let a = archive(&d, &[("model.int8.onnx", b"onnx")]);
        assert!(install_archive(&root, &FAKE, &a).is_err());
        assert!(!installed(&root, &FAKE));
        assert!(!root.join(".part-fake").exists());
        assert!(!dir(&root, &FAKE).exists());
        // not an archive at all
        let junk = d.join("junk.tar.bz2");
        fs::write(&junk, b"not bzip2").unwrap();
        assert!(install_archive(&root, &FAKE, &junk).is_err());
        assert!(!root.join(".part-fake").exists());
        let a = archive(&d, &[("model.int8.onnx", b"onnx"), ("tokens.txt", b"")]);
        assert!(install_archive(&root, &FAKE, &a).is_err());
        assert!(!dir(&root, &FAKE).exists());
    }

    #[test]
    fn copy_reports_progress_and_cancels() {
        let data = vec![7u8; 3 << 20];
        let mut out = Vec::new();
        let mut seen = vec![];
        let n = copy_with_progress(&data[..], &mut out, data.len() as u64, &mut |d, t| seen.push((d, t)), &|| false).unwrap();
        assert_eq!(n, data.len() as u64);
        assert_eq!(out.len(), data.len());
        assert_eq!(seen.last(), Some(&(data.len() as u64, data.len() as u64)));
        assert!(copy_with_progress(&data[..], Vec::new(), 0, &mut |_, _| {}, &|| true).is_err());
    }

    #[test]
    fn suggests_by_language() {
        assert_eq!(suggested("ko"), "sensevoice");
        assert_eq!(suggested("en"), "parakeet");
        assert_eq!(suggested("de"), "whisper-tiny");
        for m in MODELS {
            assert!(m.url().ends_with(".tar.bz2"));
        }
    }
}
