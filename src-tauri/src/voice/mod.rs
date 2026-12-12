//! 음성 입력 (docs/features/ui/voice-input.md): dictation. The microphone is read here through cpal (not the webview,
//! so no WebView2 / WKWebView permission quirks), cut into phrases by `vad`, and each phrase turned into words by
//! `engine` (sherpa-onnx on the device, or an OpenAI-compatible endpoint). The page gets events:
//! `voice://state` {id, state: loading | listening | stopped, reason?}, `voice://pending` {id, on} while a phrase is
//! being spoken or read, `voice://phrase` {id, text} for each phrase, `voice://error` {id, error}; `voice://download`
//! for a model being fetched. A dictation's events go only to the window that started it and carry the id that
//! window gave it, so a late event of an earlier dictation is told apart.
//! Nothing here types or sends anything: the page puts the words where the focus is.

pub mod cleanup;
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
    id: String,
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
    engine::forget(m.id);
    models::remove(&root(&app)?, m)
}

/// The cloud key is kept in `~/.maestro/voice/cloud-key` and never read back to the page; empty removes it.
#[tauri::command]
pub fn voice_cloud_key_set(app: AppHandle, key: String) -> Result<(), String> {
    save_key(&key_file(&app)?, &key)
}

/// As provider_key.rs `save` keeps keys: written to a temporary file that is the user's alone (0600 on macOS and
/// Linux, from its creation) and then renamed into place, so the key is never readable by others, not even for a
/// moment. "" removes it.
fn save_key(f: &std::path::Path, key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        let _ = std::fs::remove_file(f);
        return Ok(());
    }
    std::fs::create_dir_all(f.parent().ok_or("키 자리가 없어요")?).map_err(|e| e.to_string())?;
    let tmp = f.with_extension("maestro-tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut file = o.open(&tmp).map_err(|e| e.to_string())?;
    let written = std::io::Write::write_all(&mut file, key.as_bytes());
    drop(file);
    // (a failed write or rename, a full disk: no half-written key left behind)
    let r = written.map_err(|e| e.to_string()).and_then(|_| std::fs::rename(&tmp, f).map_err(|e| e.to_string()));
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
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
    Ok(engine::Engine::Local(engine::local_cached(&root(app)?, m, &o.lang)?))
}

/// How long the microphone may take to open (macOS's first permission prompt waits on the user).
const OPEN_WAIT: Duration = Duration::from_secs(30);
/// No sound at all for this long while listening: the microphone is gone.
const DEAD_AFTER: Duration = Duration::from_secs(3);

/// The microphone, opened on its own thread (a cpal stream may not move between threads), sending 16 kHz mono
/// chunks until `stop` (the stream and its sender go with it, so the receiver sees the end). A device error
/// (unplugged) sets `stop` too. Answers whether the asked device was missing and the default was used instead.
/// Given up on (too slow), `stop` is set, so a stream that opens late closes at once.
fn capture(device: &str, tx: mpsc::Sender<Vec<f32>>, stop: Arc<AtomicBool>) -> Result<bool, String> {
    let (ready_tx, ready_rx) = mpsc::channel::<Result<bool, String>>();
    let device = device.to_string();
    let stop_t = stop.clone();
    std::thread::spawn(move || {
        let stop = stop_t;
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
            let dead = stop.clone();
            // a skipped bit of sound (the capture thread ran late for a moment), refused
            // real-time priority or a reroute to another device leave the stream going: only the rest end it
            let err = move |e: cpal::Error| {
                use cpal::ErrorKind::{DeviceChanged, RealtimeDenied, Xrun};
                eprintln!("[voice] {e}");
                if !matches!(e.kind(), Xrun | RealtimeDenied | DeviceChanged) {
                    dead.store(true, Ordering::Relaxed);
                }
            };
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
                    std::thread::sleep(Duration::from_millis(30));
                }
                drop(stream);
            }
            Err(e) => {
                let _ = ready_tx.send(Err(e));
            }
        }
    });
    let r = ready_rx.recv_timeout(OPEN_WAIT).unwrap_or_else(|_| Err("마이크가 답하지 않아요".to_string()));
    if r.is_err() {
        stop.store(true, Ordering::Relaxed);
    }
    r
}

fn live(id: &str) -> bool {
    session().lock().unwrap().as_ref().is_some_and(|s| s.id == id)
}

/// Start dictating (stopping any dictation already going) for the calling window; `id` is the page's name for this
/// dictation, carried by every event. Answers whether the default microphone was used because the chosen one is
/// gone. Off the main thread: opening a model and the microphone take seconds.
#[tauri::command]
pub async fn voice_start(app: AppHandle, window: tauri::Window, id: String, opts: Opts) -> Result<bool, String> {
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || start(app, label, id, opts)).await.map_err(|e| e.to_string())?
}

fn start(app: AppHandle, label: String, id: String, opts: Opts) -> Result<bool, String> {
    voice_cancel();
    let finish = Arc::new(AtomicBool::new(false));
    let cancel = Arc::new(AtomicBool::new(false));
    *session().lock().unwrap() = Some(Session { id: id.clone(), finish: finish.clone(), cancel: cancel.clone() });
    let emit = {
        let (app, label, id) = (app.clone(), label.clone(), id.clone());
        move |ev: &str, mut v: serde_json::Value| {
            v["id"] = json!(id);
            let _ = app.emit_to(label.as_str(), ev, v);
        }
    };
    let fail = |e: String| -> Result<bool, String> {
        let mut s = session().lock().unwrap();
        if s.as_ref().is_some_and(|s| s.id == id) {
            *s = None;
        }
        Err(e)
    };
    emit("voice://state", json!({ "state": "loading" }));
    let eng = match engine(&app, &opts) {
        Ok(e) => e,
        Err(e) => return fail(e),
    };
    // cancelled (or started again) while the model was opening
    if !live(&id) {
        return Err("취소했어요".into());
    }
    let (tx, rx) = mpsc::channel();
    let mic_stop = Arc::new(AtomicBool::new(false));
    let fallback = match capture(&opts.device, tx, mic_stop.clone()) {
        Ok(f) => f,
        Err(e) => return fail(e),
    };
    emit("voice://state", json!({ "state": "listening" }));
    std::thread::spawn(move || {
        let mut seg = vad::Segmenter::default();
        let mut buf: Vec<f32> = vec![];
        // a phrase read and put in, unless cancelled meanwhile (its words are then dropped)
        let say = |samples: Vec<f32>| {
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            emit("voice://pending", json!({ "on": true }));
            let r = eng.transcribe(&samples);
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            match r {
                Ok(t) if !t.is_empty() => emit("voice://phrase", json!({ "text": t })),
                Ok(_) => {}
                Err(e) => emit("voice://error", json!({ "error": e })),
            }
            emit("voice://pending", json!({ "on": false }));
        };
        // 침묵 후 멈춤 by the clock, so no frames coming in counts as quiet too
        let mut heard = Instant::now();
        let mut last_sound = Instant::now();
        // how loud it is, for the composer's wave: the loudest bit since the last one sent, about 16 a second
        let mut level = 0f32;
        let mut level_at = Instant::now();
        let reason = loop {
            if cancel.load(Ordering::Relaxed) {
                break "cancel";
            }
            if finish.load(Ordering::Relaxed) {
                // the microphone off, then everything it already gave: what queued up while a phrase was being
                // read, and the last bit short of a frame
                mic_stop.store(true, Ordering::Relaxed);
                let until = Instant::now() + Duration::from_secs(2);
                while Instant::now() < until {
                    match rx.recv_timeout(Duration::from_millis(100)) {
                        Ok(c) => buf.extend(c),
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
                }
                let (_, phrases) = vad::cut(&mut seg, &mut buf, true);
                for p in phrases {
                    say(p);
                }
                break if cancel.load(Ordering::Relaxed) { "cancel" } else { "done" };
            }
            if opts.silence_sec > 0 && !seg.speaking() && heard.elapsed() >= Duration::from_secs(opts.silence_sec as u64) {
                break "silence";
            }
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(chunk) => {
                    last_sound = Instant::now();
                    if !chunk.is_empty() {
                        let rms = (chunk.iter().map(|x| x * x).sum::<f32>() / chunk.len() as f32).sqrt();
                        level = level.max((rms * 12.0).min(1.0));
                    }
                    if level_at.elapsed() >= Duration::from_millis(60) {
                        emit("voice://level", json!({ "level": level }));
                        level = 0.0;
                        level_at = Instant::now();
                    }
                    buf.extend(chunk);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if last_sound.elapsed() >= DEAD_AFTER {
                        emit("voice://error", json!({ "error": "마이크에서 소리가 오지 않아요" }));
                        break "error";
                    }
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    emit("voice://error", json!({ "error": "마이크가 끊겼어요" }));
                    break "error";
                }
            }
            let (began, phrases) = vad::cut(&mut seg, &mut buf, false);
            if began || seg.speaking() {
                heard = Instant::now();
            }
            if began {
                emit("voice://pending", json!({ "on": true }));
            }
            for p in phrases {
                say(p);
            }
        };
        mic_stop.store(true, Ordering::Relaxed);
        let mut s = session().lock().unwrap();
        if s.as_ref().is_some_and(|s| Arc::ptr_eq(&s.cancel, &cancel)) {
            *s = None;
        }
        drop(s);
        emit("voice://pending", json!({ "on": false }));
        emit("voice://state", json!({ "state": "stopped", "reason": reason }));
    });
    Ok(fallback)
}

/// AI 정리: one phrase tidied by the assistant model; Err means the page puts the raw phrase in.
#[tauri::command]
pub async fn voice_cleanup(text: String, vocab: String, agent: String, model: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || cleanup::run(&text, &vocab, &agent, &model)).await.map_err(|e| e.to_string())?
}

/// 끝내기: the last words are read and sent, then it stops.
#[tauri::command]
pub fn voice_stop() {
    if let Some(s) = session().lock().unwrap().as_ref() {
        s.finish.store(true, Ordering::Relaxed);
    }
}

/// 취소: stop now; what wasn't read yet, or is being read, is dropped.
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

#[cfg(test)]
mod tests {
    use super::save_key;

    #[test]
    fn the_cloud_key_is_kept_private_and_removed_by_empty() {
        let d = std::env::temp_dir().join(format!("maestro-voice-key-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let f = d.join("voice").join("cloud-key");
        save_key(&f, "  sk-test \n").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "sk-test");
        save_key(&f, "sk-two").unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "sk-two");
        assert!(!f.with_extension("maestro-tmp").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
        }
        save_key(&f, " ").unwrap();
        assert!(!f.exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
