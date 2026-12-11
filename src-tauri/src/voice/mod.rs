//! 음성 입력 (docs/features/ui/voice-input.md): dictation. The microphone is read here through cpal (not the webview,
//! so no WebView2 / WKWebView permission quirks), cut into phrases by `vad`, and each phrase turned into words by
//! `engine` (sherpa-onnx on the device, or an OpenAI-compatible endpoint). The page gets events:
//! `voice://state` {state: loading | listening | stopped, reason?, error?}, `voice://pending` {on} while a phrase is
//! being spoken or read, `voice://phrase` {text} for each phrase, `voice://download` for a model being fetched.
//! Nothing here types or sends anything: the page puts the words where the focus is.

pub mod engine;
pub mod models;
pub mod vad;

use base64::Engine as _;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

struct Session {
    /// true: take the last words, then stop
    finish: Arc<AtomicBool>,
    /// true: stop now, drop what is pending
    cancel: Arc<AtomicBool>,
}

fn session() -> &'static Mutex<Option<Session>> {
    static S: OnceLock<Mutex<Option<Session>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(None))
}

fn downloads() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static D: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    D.get_or_init(Default::default)
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(models::root(&crate::home(app)?))
}

fn key_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::home(app)?.join(".maestro").join("voice").join("cloud-key"))
}

#[derive(Serialize)]
pub struct Device {
    name: String,
    default: bool,
}

/// 마이크: the input devices, the system default marked.
#[tauri::command]
pub fn voice_devices() -> Vec<Device> {
    let host = cpal::default_host();
    let def = host.default_input_device().and_then(|d| d.description().ok()).map(|d| d.name().to_string());
    let mut out: Vec<Device> = vec![];
    if let Ok(devs) = host.input_devices() {
        for d in devs {
            if let Ok(desc) = d.description() {
                let name = desc.name().to_string();
                if !out.iter().any(|o| o.name == name) {
                    out.push(Device { default: def.as_deref() == Some(&name), name });
                }
            }
        }
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRow {
    #[serde(flatten)]
    model: models::Model,
    installed: bool,
    downloading: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelList {
    dir: String,
    models: Vec<ModelRow>,
}

#[tauri::command]
pub fn voice_models(app: AppHandle) -> Result<ModelList, String> {
    let r = root(&app)?;
    let dl = downloads().lock().unwrap();
    Ok(ModelList {
        dir: r.to_string_lossy().into_owned(),
        models: models::MODELS.iter().map(|m| ModelRow { model: *m, installed: models::installed(&r, m), downloading: dl.contains_key(m.id) }).collect(),
    })
}

#[tauri::command]
pub fn voice_suggested(lang: String) -> String {
    models::suggested(&lang).to_string()
}

/// 받기: fetch in the background; progress, the end and any error come as `voice://download` {id, done, total,
/// finished?, error?}.
#[tauri::command]
pub fn voice_model_download(app: AppHandle, id: String) -> Result<(), String> {
    let m = models::find(&id).ok_or("모르는 모델이에요")?;
    let r = root(&app)?;
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut dl = downloads().lock().unwrap();
        if dl.contains_key(&id) {
            return Ok(());
        }
        dl.insert(id.clone(), stop.clone());
    }
    std::thread::spawn(move || {
        let mut last = Instant::now() - Duration::from_secs(1);
        let res = models::download(
            &r,
            m,
            &mut |done, total| {
                if last.elapsed() >= Duration::from_millis(250) || done >= total {
                    last = Instant::now();
                    let _ = app.emit("voice://download", json!({ "id": m.id, "done": done, "total": total }));
                }
            },
            &|| stop.load(Ordering::Relaxed),
        );
        downloads().lock().unwrap().remove(m.id);
        let _ = app.emit("voice://download", json!({ "id": m.id, "finished": true, "error": res.err() }));
    });
    Ok(())
}

#[tauri::command]
pub fn voice_model_cancel(id: String) {
    if let Some(s) = downloads().lock().unwrap().get(&id) {
        s.store(true, Ordering::Relaxed);
    }
}

/// 내리기: the model's files gone.
#[tauri::command]
pub fn voice_model_remove(app: AppHandle, id: String) -> Result<(), String> {
    let m = models::find(&id).ok_or("모르는 모델이에요")?;
    models::remove(&root(&app)?, m)
}

/// The cloud key is kept in `~/.maestro/voice/cloud-key` and never read back to the page; empty removes it.
#[tauri::command]
pub fn voice_cloud_key_set(app: AppHandle, key: String) -> Result<(), String> {
    let f = key_file(&app)?;
    if key.trim().is_empty() {
        let _ = std::fs::remove_file(&f);
        return Ok(());
    }
    std::fs::create_dir_all(f.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(&f, key.trim()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn voice_cloud_key_has(app: AppHandle) -> bool {
    key_file(&app).is_ok_and(|f| f.exists())
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Opts {
    /// a model id, or "cloud"
    model: String,
    /// the device's name; empty = the system default
    #[serde(default)]
    device: String,
    #[serde(default)]
    lang: String,
    /// 침묵 후 멈춤 in seconds; 0 = off
    #[serde(default)]
    silence_sec: u32,
    #[serde(default)]
    cloud_url: String,
    #[serde(default)]
    cloud_model: String,
    /// 어휘, one per line
    #[serde(default)]
    vocab: String,
}

fn engine(app: &AppHandle, o: &Opts) -> Result<engine::Engine, String> {
    if o.model == "cloud" {
        let key = key_file(app).ok().and_then(|f| std::fs::read_to_string(f).ok()).unwrap_or_default();
        let prompt = o.vocab.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(", ");
        return Ok(engine::Engine::Cloud(engine::Cloud { url: o.cloud_url.clone(), key, model: o.cloud_model.clone(), lang: o.lang.clone(), prompt }));
    }
    let m = models::find(&o.model).ok_or("음성 모델을 골라 주세요")?;
    Ok(engine::Engine::Local(engine::local(&root(app)?, m, &o.lang)?))
}

/// The microphone, opened on its own thread (a cpal stream may not move between threads), sending 16 kHz mono
/// chunks until `stop`. Answers whether the asked device was missing and the default was used instead.
fn capture(device: &str, tx: mpsc::Sender<Vec<f32>>, stop: Arc<AtomicBool>) -> Result<bool, String> {
    let (ready_tx, ready_rx) = mpsc::channel::<Result<bool, String>>();
    let device = device.to_string();
    std::thread::spawn(move || {
        let host = cpal::default_host();
        let named = (!device.is_empty())
            .then(|| host.input_devices().ok()?.find(|d| d.description().is_ok_and(|x| x.name() == device)))
            .flatten();
        let fallback = !device.is_empty() && named.is_none();
        let Some(dev) = named.or_else(|| host.default_input_device()) else {
            let _ = ready_tx.send(Err("마이크가 없어요".into()));
            return;
        };
        let open = || -> Result<cpal::Stream, String> {
            let cfg = dev.default_input_config().map_err(|e| format!("마이크를 열지 못했어요: {e}"))?;
            let ch = cfg.channels() as usize;
            let mut rs = vad::Resampler::new(cfg.sample_rate());
            let err = |e| eprintln!("[voice] {e}");
            let sc: cpal::StreamConfig = cfg.config();
            let s = match cfg.sample_format() {
                cpal::SampleFormat::F32 => dev.build_input_stream(sc, move |d: &[f32], _: &_| { let _ = tx.send(rs.run(&vad::mono(d, ch))); }, err, None),
                cpal::SampleFormat::I16 => dev.build_input_stream(sc, move |d: &[i16], _: &_| {
                    let f: Vec<f32> = d.iter().map(|x| *x as f32 / 32768.0).collect();
                    let _ = tx.send(rs.run(&vad::mono(&f, ch)));
                }, err, None),
                f => return Err(format!("이 마이크의 형식({f:?})은 아직 못 읽어요")),
            }
            .map_err(|e| format!("마이크를 열지 못했어요: {e}"))?;
            s.play().map_err(|e| format!("마이크를 열지 못했어요: {e}"))?;
            Ok(s)
        };
        match open() {
            Ok(stream) => {
                let _ = ready_tx.send(Ok(fallback));
                while !stop.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(50));
                }
                drop(stream);
            }
            Err(e) => {
                let _ = ready_tx.send(Err(e));
            }
        }
    });
    ready_rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "마이크가 답하지 않아요".to_string())?
}

/// Start dictating (stopping any dictation already going). Answers whether the default microphone was used
/// because the chosen one is gone.
#[tauri::command]
pub fn voice_start(app: AppHandle, opts: Opts) -> Result<bool, String> {
    voice_cancel();
    let finish = Arc::new(AtomicBool::new(false));
    let cancel = Arc::new(AtomicBool::new(false));
    *session().lock().unwrap() = Some(Session { finish: finish.clone(), cancel: cancel.clone() });
    let _ = app.emit("voice://state", json!({ "state": "loading" }));
    let eng = match engine(&app, &opts) {
        Ok(e) => e,
        Err(e) => {
            *session().lock().unwrap() = None;
            return Err(e);
        }
    };
    let (tx, rx) = mpsc::channel();
    let mic_stop = Arc::new(AtomicBool::new(false));
    let fallback = match capture(&opts.device, tx, mic_stop.clone()) {
        Ok(f) => f,
        Err(e) => {
            *session().lock().unwrap() = None;
            return Err(e);
        }
    };
    let _ = app.emit("voice://state", json!({ "state": "listening" }));
    std::thread::spawn(move || {
        let mut seg = vad::Segmenter::default();
        let mut buf: Vec<f32> = vec![];
        let say = |samples: Vec<f32>| {
            let _ = app.emit("voice://pending", json!({ "on": true }));
            match eng.transcribe(&samples) {
                Ok(t) if !t.is_empty() => {
                    let _ = app.emit("voice://phrase", json!({ "text": t }));
                }
                Ok(_) => {}
                Err(e) => {
                    let _ = app.emit("voice://error", json!({ "error": e }));
                }
            }
            let _ = app.emit("voice://pending", json!({ "on": false }));
        };
        let reason = loop {
            if cancel.load(Ordering::Relaxed) {
                break "cancel";
            }
            if finish.load(Ordering::Relaxed) {
                if let Some(p) = seg.flush() {
                    say(p);
                }
                break "done";
            }
            if opts.silence_sec > 0 && seg.idle_ms() >= opts.silence_sec * 1000 {
                break "silence";
            }
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(chunk) => buf.extend(chunk),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break "error",
            }
            while buf.len() >= vad::FRAME {
                let f: Vec<f32> = buf.drain(..vad::FRAME).collect();
                match seg.push(&f) {
                    Some(vad::Ev::Start) => {
                        let _ = app.emit("voice://pending", json!({ "on": true }));
                    }
                    Some(vad::Ev::Phrase(p)) => say(p),
                    None => {}
                }
            }
        };
        mic_stop.store(true, Ordering::Relaxed);
        let mut s = session().lock().unwrap();
        if s.as_ref().is_some_and(|s| Arc::ptr_eq(&s.cancel, &cancel)) {
            *s = None;
        }
        drop(s);
        let _ = app.emit("voice://pending", json!({ "on": false }));
        let _ = app.emit("voice://state", json!({ "state": "stopped", "reason": reason }));
    });
    Ok(fallback)
}

/// 끝내기: the last words are read and sent, then it stops.
#[tauri::command]
pub fn voice_stop() {
    if let Some(s) = session().lock().unwrap().as_ref() {
        s.finish.store(true, Ordering::Relaxed);
    }
}

/// 취소: stop now; what wasn't read yet is dropped.
#[tauri::command]
pub fn voice_cancel() {
    if let Some(s) = session().lock().unwrap().take() {
        s.cancel.store(true, Ordering::Relaxed);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    /// a WAV data URL to play back
    audio: String,
    text: String,
    fallback: bool,
    error: Option<String>,
}

/// 테스트: record `seconds`, then give back the recording and what the model read in it. Also what 켜기 uses to
/// make the OS ask for the microphone.
#[tauri::command]
pub async fn voice_test(app: AppHandle, opts: Opts, seconds: u32) -> Result<TestResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (tx, rx) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let fallback = capture(&opts.device, tx, stop.clone())?;
        let end = Instant::now() + Duration::from_secs(seconds.clamp(1, 15) as u64);
        let mut all = vec![];
        while Instant::now() < end {
            if let Ok(c) = rx.recv_timeout(Duration::from_millis(100)) {
                all.extend(c);
            }
        }
        stop.store(true, Ordering::Relaxed);
        let audio = format!("data:audio/wav;base64,{}", base64::engine::general_purpose::STANDARD.encode(vad::wav(&all)));
        if seconds == 0 || opts.model.is_empty() {
            return Ok(TestResult { audio, text: String::new(), fallback, error: None });
        }
        let (text, error) = match engine(&app, &opts).and_then(|e| e.transcribe(&all)) {
            Ok(t) => (t, None),
            Err(e) => (String::new(), Some(e)),
        };
        Ok(TestResult { audio, text, fallback, error })
    })
    .await
    .map_err(|e| e.to_string())?
}
