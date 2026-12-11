//! 웹 (docs/features/ui/web-panel.md): a real browser view per worktree, a child of the main window placed over the
//! 유틸 panel's page area (wry `build_as_child`). The app's own view stays the window's content as it always was —
//! Tauri's `unstable` multi-webview turned it into a child too and broke the app (docs/features/ui/browser-tab.md),
//! so it isn't used. Its own data folder (`~/.maestro/web`): its own browser process and sign-ins, apart from the
//! app's and from the user's own browser. A view is not `Send`: they live on the main thread (`VIEWS`), and every
//! command hops there. The page's address, loading and title come back as `web://page` / `web://title`; a new window it
//! asks for comes back as `web://open` (shown in the same view).
//!
//! A worktree has several pages (탭); each is its own view, keyed `<folder>#<tab>`. Only the one on screen is shown.
//! `web_snap` gives a picture of a view (WebView2's capture): drawn in its place while something of the app covers it,
//! and on 모두 보기's cards.
//!
//! 요소 고르기 (`web_pick`): a script put into the page outlines what the pointer is over; a click sends that element
//! back through the view's own message channel (`window.ipc.postMessage`) as `web://picked`. Any page can post on that
//! channel, so a message counts only while picking is on for that view and only with that round's secret.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Mutex;

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use wry::dpi::{LogicalPosition, LogicalSize};
use wry::{NewWindowResponse, PageLoadEvent, Rect, WebContext, WebView, WebViewBuilder};

thread_local! {
    pub(crate) static VIEWS: RefCell<HashMap<String, WebView>> = RefCell::new(HashMap::new());
    static CONTEXT: RefCell<Option<WebContext>> = const { RefCell::new(None) };
}

/// where the last view shown was (its size is an agent page's while parked: webagent.rs)
static LAST_AT: Mutex<Option<Place>> = Mutex::new(None);

/// each view's loads ended so far, and how the last one failed (`watch`): an agent waits on the count (webagent.rs)
static NAVS: Mutex<Vec<(String, u64, Option<String>)>> = Mutex::new(Vec::new());

pub(crate) fn nav_count(key: &str) -> u64 {
    NAVS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, ..)| k == key).map(|(_, n, _)| *n).unwrap_or(0)
}
pub(crate) fn nav_fail(key: &str) -> Option<String> {
    NAVS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(k, ..)| k == key).and_then(|(.., f)| f.clone())
}
// (told by WebView2's NavigationCompleted: Windows only)
#[cfg(windows)]
fn nav_done(key: &str, fail: Option<String>) {
    let mut n = NAVS.lock().unwrap_or_else(|e| e.into_inner());
    match n.iter_mut().find(|(k, ..)| k == key) {
        Some(e) => {
            e.1 += 1;
            e.2 = fail;
        }
        None => n.push((key.to_string(), 1, fail)),
    }
}

/// An agent's page (`<folder>#agent`, webagent.rs) is never hidden: off screen it is parked outside the window, still
/// shown, so it keeps drawing for the agent. Any other view is hidden.
fn conceal(key: &str, view: &WebView) {
    if key.ends_with("#agent") {
        let _ = view.set_bounds(rect(parked()));
        let _ = view.set_visible(true);
    } else {
        let _ = view.set_visible(false);
    }
}

fn parked() -> Place {
    let last = *LAST_AT.lock().unwrap_or_else(|e| e.into_inner());
    let (w, h) = last.map(|p| (p.w, p.h)).unwrap_or((1280.0, 800.0));
    Place { x: -30000.0, y: 0.0, w, h }
}

/// whether `key` has a view
pub(crate) fn has(key: &str) -> bool {
    VIEWS.with(|v| v.borrow().contains_key(key))
}

/// An agent's page made (parked, at `url`) when it isn't there yet (main thread); whether it was made now.
pub(crate) fn park_new(app: &AppHandle, key: &str, url: &str) -> Result<bool, String> {
    if has(key) {
        return Ok(false);
    }
    let view = make(app, key, url, parked())?;
    VIEWS.with(|v| v.borrow_mut().insert(key.to_string(), view));
    Ok(true)
}

/// the views picking now: (key, that round's secret)
static PICKING: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// `key` stops picking; whether it was
fn unpick(key: &str) -> bool {
    let mut p = PICKING.lock().unwrap_or_else(|e| e.into_inner());
    let had = p.iter().any(|(k, _)| k == key);
    p.retain(|(k, _)| k != key);
    had
}

/// a message from `key`'s page: a pick (or Esc) of this round, or nothing
fn heard(app: &AppHandle, key: &str, body: &str) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else { return };
    let ours = PICKING.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(k, n)| k == key && v["n"].as_str() == Some(n.as_str()));
    if !ours {
        return;
    }
    unpick(key);
    if v["kind"] == "picked" {
        let s = |f: &str, max: usize| v[f].as_str().unwrap_or("").chars().take(max).collect::<String>();
        let _ = app.emit(
            "web://picked",
            json!({
                "key": key,
                "url": s("url", 2000),
                "title": s("title", 200),
                "selector": s("selector", 500),
                "tag": s("tag", 200),
                "text": s("text", 500),
                "html": s("html", 1500),
                "rect": v["rect"].clone(),
            }),
        );
    }
    let _ = app.emit("web://pick", json!({ "key": key, "on": false }));
}

/// where the view goes, in the window's CSS pixels (the app's view fills the window, so they are its logical pixels)
#[derive(Deserialize, Clone, Copy)]
pub struct Place {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn rect(p: Place) -> Rect {
    Rect { position: LogicalPosition::new(p.x, p.y).into(), size: LogicalSize::new(p.w.max(1.0), p.h.max(1.0)).into() }
}

/// `f` on the main thread, its answer waited for (the commands are async, so this never waits on itself)
pub(crate) fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let a = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(f(&a));
    })
    .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

fn make(app: &AppHandle, key: &str, url: &str, at: Place) -> Result<WebView, String> {
    let window = app.get_webview_window("main").ok_or("메인 창이 없어요")?;
    let dir = crate::home(app)?.join(".maestro").join("web");
    CONTEXT.with(|c| {
        let mut c = c.borrow_mut();
        let ctx = c.get_or_insert_with(|| WebContext::new(Some(dir)));
        let (a1, a2, a3, a4) = (app.clone(), app.clone(), app.clone(), app.clone());
        let (k1, k2, k3, k4) = (key.to_string(), key.to_string(), key.to_string(), key.to_string());
        WebViewBuilder::new_with_web_context(ctx)
            .with_url(url)
            .with_bounds(rect(at))
            .with_on_page_load_handler(move |e, url| {
                // a new page has no picker in it any more
                if matches!(e, PageLoadEvent::Started) && unpick(&k1) {
                    let _ = a1.emit("web://pick", json!({ "key": k1, "on": false }));
                }
                let _ = a1.emit("web://page", json!({ "key": k1, "url": url, "loading": matches!(e, PageLoadEvent::Started) }));
            })
            .with_document_title_changed_handler(move |title| {
                let _ = a2.emit("web://title", json!({ "key": k2, "title": title }));
            })
            .with_new_window_req_handler(move |url, _| {
                let _ = a3.emit("web://open", json!({ "key": k3, "url": url }));
                NewWindowResponse::Deny
            })
            .with_ipc_handler(move |req| heard(&a4, &k4, req.body()))
            .build_as_child(&window)
            .map_err(|e| format!("웹 화면을 만들지 못했어요: {e}"))
            .inspect(|view| watch(app, key, view))
    })
}

/// A page that couldn't be opened (no server, unknown host, bad certificate, …): the browser's own error page is off,
/// and `web://done {key, ok, why}` says how each load ended so the app draws its own (WebView.tsx `WebFail`). A load
/// that gave way to another (`OPERATION_CANCELED`) says nothing.
#[cfg(windows)]
fn watch(app: &AppHandle, key: &str, view: &WebView) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::NavigationCompletedEventHandler;
    use wry::WebViewExtWindows;

    let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else { return };
    if let Ok(s) = unsafe { core.Settings() } {
        let _ = unsafe { s.SetIsBuiltInErrorPageEnabled(false) };
    }
    let (a, k) = (app.clone(), key.to_string());
    let handler = NavigationCompletedEventHandler::create(Box::new(move |sender: Option<ICoreWebView2>, args| {
        let Some(args) = args else { return Ok(()) };
        let mut ok = windows::core::BOOL::default();
        let mut st = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
        unsafe {
            args.IsSuccess(&mut ok)?;
            args.WebErrorStatus(&mut st)?;
        }
        let ok = ok.as_bool();
        if !ok && st == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
            return Ok(());
        }
        let why = match st {
            _ if ok => "",
            COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => "refused",
            COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => "dns",
            COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => "timeout",
            COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET
            | COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED
            | COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE => "lost",
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
            | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS
            | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
            | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID => "cert",
            // a refused connection comes as UNKNOWN: on this computer that's a server not up
            COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN if sender.as_ref().is_some_and(|s| local(&source(s))) => "refused",
            _ => "other",
        };
        nav_done(&k, (!ok).then(|| why.to_string()));
        let _ = a.emit("web://done", json!({ "key": k, "ok": ok, "why": why }));
        Ok(())
    }));
    let mut token = 0i64;
    let _ = unsafe { core.add_NavigationCompleted(&handler, &mut token) };
}

/// the address a view is at (or was going to)
#[cfg(windows)]
fn source(core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) -> String {
    let mut p = windows::core::PWSTR::null();
    if unsafe { core.Source(&mut p) }.is_err() {
        return String::new();
    }
    webview2_com::CoTaskMemPWSTR::from(p).to_string()
}

/// an address on this computer (localhost, 127.x, 0.0.0.0, [::1])
#[cfg(any(windows, test))]
fn local(url: &str) -> bool {
    let host = url.split("://").nth(1).unwrap_or(url).split(['/', '?', '#']).next().unwrap_or("");
    let host = if host.starts_with('[') { host.split(']').next().map(|h| format!("{h}]")).unwrap_or_default() } else { host.split(':').next().unwrap_or("").to_string() };
    host.eq_ignore_ascii_case("localhost") || host.starts_with("127.") || host == "0.0.0.0" || host == "[::1]"
}

#[cfg(not(windows))]
fn watch(_app: &AppHandle, _key: &str, _view: &WebView) {}

/// One DevTools protocol method on the view (WebView2's own channel, no debugging port), its JSON answer sent to `done`
/// (main thread).
#[cfg(windows)]
pub(crate) fn devtools(view: &WebView, method: &str, params: &str, done: std::sync::mpsc::Sender<Result<serde_json::Value, String>>) -> Result<(), String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;
    use wry::WebViewExtWindows;

    let core = unsafe { view.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |res, json| {
        let out = match res {
            Ok(()) => serde_json::from_str(&json).map_err(|e| e.to_string()),
            Err(e) => Err(if json.is_empty() { e.to_string() } else { json }),
        };
        let _ = done.send(out);
        Ok(())
    }));
    unsafe { core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &handler) }.map_err(|e| e.to_string())
}

#[cfg(not(windows))]
pub(crate) fn devtools(_view: &WebView, _method: &str, _params: &str, _done: std::sync::mpsc::Sender<Result<serde_json::Value, String>>) -> Result<(), String> {
    Err("이 OS에서는 아직 에이전트가 웹을 쓰지 못해요".into())
}

/// The worktree's view (`key`) at `at`, shown or hidden; made (at `url`) the first time it is shown.
#[tauri::command]
pub async fn web_place(app: AppHandle, key: String, url: Option<String>, at: Place, visible: bool) -> Result<(), String> {
    on_main(&app, move |app| {
        let have = VIEWS.with(|v| v.borrow().contains_key(&key));
        if !have {
            if !visible {
                return Ok(());
            }
            let view = make(app, &key, url.as_deref().unwrap_or("about:blank"), at)?;
            VIEWS.with(|v| v.borrow_mut().insert(key.clone(), view));
        }
        VIEWS.with(|v| {
            let v = v.borrow();
            let view = v.get(&key).ok_or("웹 화면이 없어요")?;
            // only one shows at a time: the others step aside
            if !visible {
                conceal(&key, view);
                return Ok(());
            }
            for (k, other) in v.iter() {
                if *k != key {
                    conceal(k, other);
                }
            }
            *LAST_AT.lock().unwrap_or_else(|e| e.into_inner()) = Some(at);
            view.set_bounds(rect(at)).map_err(|e| e.to_string())?;
            view.set_visible(true).map_err(|e| e.to_string())
        })
    })
}

/// the worktree's view opens `url` (none yet: nothing; the window makes it at that address, web.ts `go`)
#[tauri::command]
pub async fn web_go(app: AppHandle, key: String, url: String) -> Result<(), String> {
    on_main(&app, move |_| VIEWS.with(|v| v.borrow().get(&key).map(|w| w.load_url(&url).map_err(|e| e.to_string())).unwrap_or(Ok(()))))
}

/// back, forward, reload, stop: run in the page
#[tauri::command]
pub async fn web_step(app: AppHandle, key: String, what: String) -> Result<(), String> {
    let js = match what.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => "location.reload()",
        "stop" => "window.stop()",
        _ => return Err(format!("모르는 동작: {what}")),
    };
    on_main(&app, move |_| VIEWS.with(|v| v.borrow().get(&key).ok_or("웹 화면이 없어요".to_string())?.evaluate_script(js).map_err(|e| e.to_string())))
}

/// keyboard focus back to the app (a click on the app's own view does this by itself)
#[tauri::command]
pub async fn web_blur(app: AppHandle, key: String) -> Result<(), String> {
    on_main(&app, move |_| VIEWS.with(|v| v.borrow().get(&key).map(|w| w.focus_parent().map_err(|e| e.to_string())).unwrap_or(Ok(()))))
}

/// The page's picker: an outline and a label (`button.primary 120×32`) on what the pointer is over, a click sends it,
/// Esc gives up. Clicks and keys don't reach the page meanwhile. `__N__` is the round's secret.
const PICKER: &str = r##"(() => {
  if (window.__maestroPickStop) window.__maestroPickStop();
  const N = "__N__";
  const send = (m) => window.ipc.postMessage(JSON.stringify(Object.assign({ n: N }, m)));
  const box = document.createElement("div");
  const label = document.createElement("div");
  const look = document.createElement("style");
  box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;border:1px solid rgba(47,111,235,.85);background:rgba(47,111,235,.05);border-radius:2px;display:none";
  label.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;font:11px/16px ui-monospace,Consolas,monospace;color:#fff;background:rgba(47,111,235,.85);padding:0 5px;border-radius:3px;white-space:nowrap;display:none";
  look.textContent = "*{cursor:crosshair!important}";
  document.documentElement.append(box, label, look);
  let cur = null;
  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    const cls = [...el.classList].slice(0, 2);
    if (cls.length) s += "." + cls.join(".");
    return s;
  };
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s);
  const selector = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      if (e.id) { parts.unshift("#" + esc(e.id)); break; }
      let s = e.tagName.toLowerCase();
      const p = e.parentElement;
      if (p) {
        const same = [...p.children].filter((c) => c.tagName === e.tagName);
        if (same.length > 1) s += ":nth-of-type(" + (same.indexOf(e) + 1) + ")";
      }
      parts.unshift(s);
      if (e === document.body) break;
    }
    return parts.join(" > ");
  };
  const show = () => {
    if (!cur) return;
    const r = cur.getBoundingClientRect();
    Object.assign(box.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    label.textContent = name(cur) + " " + Math.round(r.width) + "×" + Math.round(r.height);
    const top = r.top >= 19 ? r.top - 19 : Math.min(r.bottom + 3, innerHeight - 16);
    Object.assign(label.style, { display: "block", left: Math.max(0, Math.min(r.left, innerWidth - label.offsetWidth)) + "px", top: top + "px" });
  };
  const over = (e) => {
    const el = e.target;
    if (!(el instanceof Element) || el === box || el === label) return;
    cur = el;
    show();
  };
  const block = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  const click = (e) => {
    block(e);
    const el = cur;
    if (!el) return;
    const r = el.getBoundingClientRect();
    stop();
    send({
      kind: "picked",
      url: location.href,
      title: document.title,
      selector: selector(el),
      tag: name(el),
      text: (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 500),
      html: el.outerHTML.slice(0, 1500),
      rect: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
    });
  };
  const key = (e) => {
    if (e.key !== "Escape") return;
    block(e);
    stop();
    send({ kind: "cancel" });
  };
  const on = [["mouseover", over], ["click", click], ["mousedown", block], ["mouseup", block], ["pointerdown", block], ["pointerup", block], ["auxclick", block], ["keydown", key]];
  const moved = () => show();
  const stop = () => {
    for (const [t, f] of on) removeEventListener(t, f, true);
    removeEventListener("scroll", moved, true);
    removeEventListener("resize", moved, true);
    box.remove();
    label.remove();
    look.remove();
    delete window.__maestroPickStop;
  };
  for (const [t, f] of on) addEventListener(t, f, true);
  addEventListener("scroll", moved, true);
  addEventListener("resize", moved, true);
  window.__maestroPickStop = stop;
})();"##;

/// picking on (the picker put into the page, the view given the keyboard for Esc) or off
#[tauri::command]
pub async fn web_pick(app: AppHandle, key: String, on: bool) -> Result<(), String> {
    on_main(&app, move |app| {
        let res = VIEWS.with(|v| {
            let v = v.borrow();
            let view = v.get(&key).ok_or("웹 화면이 없어요".to_string())?;
            unpick(&key);
            if on {
                let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
                let secret = format!("{:x}{:x}", nanos, std::process::id() as u128 * 2654435761);
                PICKING.lock().unwrap_or_else(|e| e.into_inner()).push((key.clone(), secret.clone()));
                view.evaluate_script(&PICKER.replace("__N__", &secret)).map_err(|e| e.to_string())?;
                let _ = view.focus();
            } else {
                let _ = view.evaluate_script("window.__maestroPickStop && window.__maestroPickStop()");
            }
            Ok::<(), String>(())
        });
        let _ = app.emit("web://pick", json!({ "key": key, "on": on && res.is_ok() }));
        res
    })
}

/// The app's own page in one of its windows, set up once the window is made:
/// - it doesn't take the browser's keys (F5 / Ctrl+R reload, Ctrl+P print, Ctrl+F find, …): a reload would start the
///   app's page over while the 웹 views stay as they were. The keys still reach the page (the app's own shortcuts, the
///   terminal's Ctrl+R). 웹's views keep theirs (F5 there reloads that page).
/// - it keeps the window's size: wry follows the window with a subclass of it, and a 웹 view dropped (its tab closed)
///   takes that subclass away too (wry 0.57 `Drop for InnerWebView` detaches the parent's subclass for child views as
///   well), after which the page stayed at its old size while the window was resized. `keep_size` is ours, under our
///   own id, so it stays.
pub fn own_page(w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    let _ = w.with_webview(|pv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows::core::Interface;
        let controller = pv.controller();
        if let Ok(settings) = controller.CoreWebView2().and_then(|c| c.Settings()) {
            if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
                let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
            }
        }
        keep_size::attach(&controller);
    });
    #[cfg(target_os = "macos")]
    let _ = w.with_webview(|pv| unsafe { round_corners(pv.ns_window()) });
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = w;
}

/// macOS draws the window with round corners, but the page's view stays square over them (tauri#14165), so the
/// window's square ground showed at each corner: the window's content view (the page inside it) is clipped to a
/// round rectangle of the window's corner radius
#[cfg(target_os = "macos")]
unsafe fn round_corners(ns_window: *mut std::ffi::c_void) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    /// macOS 26's corner for a window with a title bar and no toolbar
    const RADIUS: f64 = 16.0;
    unsafe {
        let window = ns_window as *mut AnyObject;
        if window.is_null() {
            return;
        }
        let content: *mut AnyObject = msg_send![window, contentView];
        if content.is_null() {
            return;
        }
        let _: () = msg_send![content, setWantsLayer: true];
        let layer: *mut AnyObject = msg_send![content, layer];
        if layer.is_null() {
            return;
        }
        let _: () = msg_send![layer, setCornerRadius: RADIUS];
        let _: () = msg_send![layer, setMasksToBounds: true];
    }
}

/// the app's page follows its window (what wry's parent subclass does, see `own_page`)
#[cfg(windows)]
mod keep_size {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller, COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetParent, SetWindowPos, SIZE_MINIMIZED, SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOZORDER,
        WM_ENTERSIZEMOVE, WM_MOVE, WM_MOVING, WM_NCDESTROY, WM_SETFOCUS, WM_SIZE,
    };

    /// not wry's (WM_USER + 0x64)
    const ID: usize = 0x4d61_6573;

    /// on the window holding the page's container (the controller's parent window)
    pub unsafe fn attach(controller: &ICoreWebView2Controller) {
        unsafe {
            let mut container = windows::Win32::Foundation::HWND::default();
            if controller.ParentWindow(&mut container).is_err() {
                return;
            }
            let window = GetParent(container.0 as HWND);
            if window.is_null() {
                return;
            }
            let data = Box::into_raw(Box::new(controller.clone())) as usize;
            if SetWindowSubclass(window, Some(follow), ID, data) == 0 {
                drop(Box::from_raw(data as *mut ICoreWebView2Controller));
            }
        }
    }

    unsafe extern "system" fn follow(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _id: usize, data: usize) -> LRESULT {
        unsafe {
            let c = &*(data as *const ICoreWebView2Controller);
            match msg {
                WM_SIZE if wp != SIZE_MINIMIZED as usize => {
                    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
                    if GetClientRect(hwnd, &mut r) != 0 {
                        let (w, h) = (r.right - r.left, r.bottom - r.top);
                        let _ = c.SetBounds(windows::Win32::Foundation::RECT { left: 0, top: 0, right: w, bottom: h });
                        let mut container = windows::Win32::Foundation::HWND::default();
                        if c.ParentWindow(&mut container).is_ok() {
                            SetWindowPos(
                                container.0 as HWND,
                                std::ptr::null_mut(),
                                0,
                                0,
                                w,
                                h,
                                SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOZORDER,
                            );
                        }
                    }
                }
                WM_SETFOCUS | WM_ENTERSIZEMOVE => {
                    let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
                }
                WM_MOVE | WM_MOVING => {
                    let _ = c.NotifyParentWindowPositionChanged();
                }
                WM_NCDESTROY => {
                    RemoveWindowSubclass(hwnd, Some(follow), ID);
                    drop(Box::from_raw(data as *mut ICoreWebView2Controller));
                }
                _ => {}
            }
            DefSubclassProc(hwnd, msg, wp, lp)
        }
    }
}

/// every view hidden: the app's page loaded again (a reload) knows of none of them being shown, and they would stay
/// over whatever it shows now; each shows again when its tab's place is set
#[tauri::command]
pub async fn web_hide_all(app: AppHandle) -> Result<(), String> {
    on_main(&app, |_| {
        VIEWS.with(|v| {
            for (k, view) in v.borrow().iter() {
                conceal(k, view);
            }
        });
        Ok(())
    })
}

/// a page (탭) closed: its view goes (and its browser process with the last one)
#[tauri::command]
pub async fn web_close(app: AppHandle, key: String) -> Result<(), String> {
    unpick(&key);
    on_main(&app, move |_| {
        let gone = VIEWS.with(|v| v.borrow_mut().remove(&key));
        drop(gone);
        Ok(())
    })
}

/// a picture of the view as it is on screen (a PNG `data:` address)
#[tauri::command]
pub async fn web_snap(app: AppHandle, key: String) -> Result<String, String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<String, String>>();
    on_main(&app, move |_| VIEWS.with(|v| capture(v.borrow().get(&key).ok_or("웹 화면이 없어요".to_string())?, tx)))?;
    rx.recv_timeout(std::time::Duration::from_secs(3)).map_err(|_| "그림을 받지 못했어요".to_string())?.map(|b64| format!("data:image/png;base64,{b64}"))
}

#[cfg(windows)]
fn capture(view: &WebView, done: std::sync::mpsc::Sender<Result<String, String>>) -> Result<(), String> {
    use base64::Engine;
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
    use windows::Win32::System::Com::IStream;
    use wry::WebViewExtWindows;

    let core = unsafe { view.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
    let stream: IStream = unsafe { CreateStreamOnHGlobal(HGLOBAL::default(), true) }.map_err(|e| e.to_string())?;
    let read = stream.clone();
    let handler = CapturePreviewCompletedHandler::create(Box::new(move |res| {
        let out = res.map_err(|e| e.to_string()).and_then(|_| read_all(&read)).map(|b| base64::engine::general_purpose::STANDARD.encode(b));
        let _ = done.send(out);
        Ok(())
    }));
    unsafe { core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler) }.map_err(|e| e.to_string())
}

#[cfg(windows)]
fn read_all(s: &windows::Win32::System::Com::IStream) -> Result<Vec<u8>, String> {
    use windows::Win32::System::Com::{STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
    unsafe {
        let mut st = STATSTG::default();
        s.Stat(&mut st, STATFLAG_NONAME).map_err(|e| e.to_string())?;
        s.Seek(0, STREAM_SEEK_SET, None).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; st.cbSize as usize];
        let mut got = 0u32;
        s.Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut got)).ok().map_err(|e| e.to_string())?;
        buf.truncate(got as usize);
        Ok(buf)
    }
}

#[cfg(not(windows))]
fn capture(_view: &WebView, _done: std::sync::mpsc::Sender<Result<String, String>>) -> Result<(), String> {
    Err("이 OS에서는 아직 그림을 받지 않아요".into())
}

#[cfg(test)]
mod tests {
    #[test]
    fn local_addresses() {
        assert!(super::local("http://localhost:5173/"));
        assert!(super::local("http://127.0.0.1:8080/x"));
        assert!(super::local("http://[::1]:3000/"));
        assert!(super::local("http://0.0.0.0:8000"));
        assert!(!super::local("https://example.com/"));
        assert!(!super::local("https://localhost.example.com/"));
    }
}
