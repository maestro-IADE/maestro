//! 웹 (docs/features/ui/web-panel.md): a real browser view per worktree, a child of the main window placed over the
//! 유틸 panel's page area (wry `build_as_child`). The app's own view stays the window's content as it always was —
//! Tauri's `unstable` multi-webview turned it into a child too and broke the app (docs/features/ui/browser-tab.md),
//! so it isn't used. Its own data folder (`~/.maestro/web`): its own browser process and sign-ins, apart from the
//! app's and from the user's own browser. A view is not `Send`: they live on the main thread (`VIEWS`), and every
//! command hops there. The page's address, loading and title come back as `web://page` / `web://title`; a new window it
//! asks for comes back as `web://open` (shown in the same view).

use std::cell::RefCell;
use std::collections::HashMap;

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use wry::dpi::{LogicalPosition, LogicalSize};
use wry::{NewWindowResponse, PageLoadEvent, Rect, WebContext, WebView, WebViewBuilder};

thread_local! {
    static VIEWS: RefCell<HashMap<String, WebView>> = RefCell::new(HashMap::new());
    static CONTEXT: RefCell<Option<WebContext>> = const { RefCell::new(None) };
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
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static) -> Result<T, String> {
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
        let (a1, a2, a3) = (app.clone(), app.clone(), app.clone());
        let (k1, k2, k3) = (key.to_string(), key.to_string(), key.to_string());
        WebViewBuilder::new_with_web_context(ctx)
            .with_url(url)
            .with_bounds(rect(at))
            .with_on_page_load_handler(move |e, url| {
                let _ = a1.emit("web://page", json!({ "key": k1, "url": url, "loading": matches!(e, PageLoadEvent::Started) }));
            })
            .with_document_title_changed_handler(move |title| {
                let _ = a2.emit("web://title", json!({ "key": k2, "title": title }));
            })
            .with_new_window_req_handler(move |url, _| {
                let _ = a3.emit("web://open", json!({ "key": k3, "url": url }));
                NewWindowResponse::Deny
            })
            .build_as_child(&window)
            .map_err(|e| format!("웹 화면을 만들지 못했어요: {e}"))
    })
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
            if visible {
                for (k, other) in v.iter() {
                    if *k != key {
                        let _ = other.set_visible(false);
                    }
                }
                view.set_bounds(rect(at)).map_err(|e| e.to_string())?;
            }
            view.set_visible(visible).map_err(|e| e.to_string())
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
