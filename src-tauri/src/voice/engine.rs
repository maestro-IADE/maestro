//! Turning a phrase (16 kHz mono) into words: an on-device model through sherpa-onnx, or the cloud option, an
//! OpenAI-compatible `/audio/transcriptions` endpoint.

use super::models::{self, Kind, Model};
use super::vad;
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

pub enum Engine {
    Local(Arc<OfflineRecognizer>),
    Cloud(Cloud),
}

#[derive(Clone)]
pub struct Cloud {
    pub url: String,
    pub key: String,
    pub model: String,
    pub lang: String,
    /// 어휘: the words it should expect, sent as the prompt
    pub prompt: String,
}

fn path(dir: &Path, f: &str) -> Option<String> {
    Some(dir.join(f).to_string_lossy().into_owned())
}

/// The last recognizer opened, by model and language: reading a model takes seconds (SenseVoice ~230MB), so the
/// next dictation with the same one starts at once.
fn cache() -> &'static Mutex<Option<(String, Arc<OfflineRecognizer>)>> {
    static C: OnceLock<Mutex<Option<(String, Arc<OfflineRecognizer>)>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// `local`, kept for next time (a removed model is dropped from the cache by `forget`).
pub fn local_cached(root: &Path, m: &Model, lang: &str) -> Result<Arc<OfflineRecognizer>, String> {
    let key = format!("{}|{lang}", m.id);
    let mut c = cache().lock().unwrap();
    if let Some((k, r)) = c.as_ref() {
        if *k == key && models::installed(root, m) {
            return Ok(r.clone());
        }
    }
    let r = Arc::new(local(root, m, lang)?);
    *c = Some((key, r.clone()));
    Ok(r)
}

pub fn forget(id: &str) {
    let mut c = cache().lock().unwrap();
    if c.as_ref().is_some_and(|(k, _)| k.split('|').next() == Some(id)) {
        *c = None;
    }
}

/// The recognizer for an installed model. `lang` is the dictation language ("auto" lets the model pick).
pub fn local(root: &Path, m: &Model, lang: &str) -> Result<OfflineRecognizer, String> {
    if !models::installed(root, m) {
        return Err(format!("{} 모델을 먼저 받아 주세요", m.label));
    }
    let d = models::dir(root, m);
    let mut c = OfflineRecognizerConfig::default();
    let threads = std::thread::available_parallelism().map(|n| n.get().min(4) as i32).unwrap_or(2);
    c.model_config.num_threads = threads;
    match m.kind {
        Kind::SenseVoice => {
            c.model_config.sense_voice.model = path(&d, m.files[0]);
            c.model_config.sense_voice.language = Some(if lang.is_empty() { "auto".into() } else { lang.into() });
            c.model_config.sense_voice.use_itn = true;
            c.model_config.tokens = path(&d, m.files[1]);
        }
        Kind::Whisper => {
            c.model_config.whisper.encoder = path(&d, m.files[0]);
            c.model_config.whisper.decoder = path(&d, m.files[1]);
            c.model_config.whisper.language = Some(if lang == "auto" { String::new() } else { lang.into() });
            c.model_config.whisper.task = Some("transcribe".into());
            c.model_config.tokens = path(&d, m.files[2]);
        }
        Kind::NemoTransducer => {
            c.model_config.transducer.encoder = path(&d, m.files[0]);
            c.model_config.transducer.decoder = path(&d, m.files[1]);
            c.model_config.transducer.joiner = path(&d, m.files[2]);
            c.model_config.tokens = path(&d, m.files[3]);
            c.model_config.model_type = Some("nemo_transducer".into());
        }
    }
    OfflineRecognizer::create(&c).ok_or_else(|| format!("{} 모델을 열지 못했어요", m.label))
}

impl Engine {
    pub fn transcribe(&self, samples: &[f32]) -> Result<String, String> {
        match self {
            Engine::Local(r) => {
                let s = r.create_stream();
                s.accept_waveform(vad::RATE as i32, samples);
                r.decode(&s);
                Ok(s.get_result().map(|r| r.text).unwrap_or_default().trim().to_string())
            }
            Engine::Cloud(c) => cloud(c, samples),
        }
    }
}

/// `…/v1` or the full `…/audio/transcriptions`.
pub fn endpoint(url: &str) -> String {
    let u = url.trim().trim_end_matches('/');
    if u.ends_with("/audio/transcriptions") {
        u.to_string()
    } else {
        format!("{u}/audio/transcriptions")
    }
}

/// A multipart body for the transcription request, with its boundary.
pub fn multipart(c: &Cloud, wav: &[u8]) -> (String, Vec<u8>) {
    let b = "maestro-voice-7f3a91";
    let mut v = Vec::new();
    let mut field = |name: &str, value: &str| {
        if !value.is_empty() {
            v.extend_from_slice(format!("--{b}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
        }
    };
    field("model", if c.model.is_empty() { "whisper-1" } else { &c.model });
    field("language", if c.lang == "auto" { "" } else { &c.lang });
    field("prompt", &c.prompt);
    field("response_format", "json");
    v.extend_from_slice(format!("--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n").as_bytes());
    v.extend_from_slice(wav);
    v.extend_from_slice(format!("\r\n--{b}--\r\n").as_bytes());
    (b.to_string(), v)
}

fn cloud(c: &Cloud, samples: &[f32]) -> Result<String, String> {
    if c.url.trim().is_empty() {
        return Err("전사 주소를 넣어 주세요".into());
    }
    let (b, body) = multipart(c, &vad::wav(samples));
    let mut req = ureq::post(&endpoint(&c.url)).set("Content-Type", &format!("multipart/form-data; boundary={b}"));
    if !c.key.is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", c.key));
    }
    let resp = req.send_bytes(&body).map_err(|e| format!("전사 서버가 거절했어요: {e}"))?;
    let v: serde_json::Value = serde_json::from_reader(resp.into_reader()).map_err(|e| e.to_string())?;
    Ok(v["text"].as_str().unwrap_or_default().trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_and_body() {
        assert_eq!(endpoint("https://api.openai.com/v1/"), "https://api.openai.com/v1/audio/transcriptions");
        assert_eq!(endpoint("http://x/audio/transcriptions"), "http://x/audio/transcriptions");
        let c = Cloud { url: "u".into(), key: "k".into(), model: String::new(), lang: "ko".into(), prompt: "useEffect".into() };
        let (b, body) = multipart(&c, b"RIFF");
        let s = String::from_utf8_lossy(&body);
        assert!(s.contains("whisper-1") && s.contains("name=\"language\"\r\n\r\nko") && s.contains("useEffect"));
        assert!(s.ends_with(&format!("--{b}--\r\n")));
    }

    #[test]
    fn not_installed_model_says_so() {
        let root = std::env::temp_dir().join("maestro-voice-none");
        let m = models::find("sensevoice").unwrap();
        assert!(local(&root, m, "ko").err().unwrap().contains("먼저 받아"));
    }
}
