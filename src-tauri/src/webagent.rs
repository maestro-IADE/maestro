//! An agent drives 웹 (docs/features/ui/web-panel.md "에이전트가 쓰기"): `maestro web open|read|click|type|key|shot|eval`
//! (control.rs). Each worktree has one page for its agents, the tab `에이전트` (key `<folder>#agent`), the same view
//! the user sees in the 유틸 panel's 웹: they can watch it and take over at any time. While it isn't on screen it is
//! parked outside the window, still shown (webview.rs `conceal`), so the page keeps drawing (a hidden WebView2 stops
//! making frames, and a screenshot of it would never come).
//!
//! The page is read and driven through WebView2's own DevTools protocol (`CallDevToolsProtocolMethod`: no debugging
//! port is opened): `Runtime.evaluate` reads the page as lines with numbered elements (`[e3] button "로그인"`, the
//! elements kept in the page as `window.__maestroRefs` until the next read), `Input.*` clicks and types like a person
//! would (real events, at the element's place on screen), `Page.captureScreenshot` takes a picture into a file.

use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use crate::webview::{self, on_main, VIEWS};

/// the worktree's agent page (web.ts `vk(folder, "agent")`)
fn key_of(folder: &str) -> String {
    format!("{}#agent", folder.replace('\\', "/").trim_end_matches('/').to_lowercase())
}

/// What `maestro web …` does. `folder`: the calling agent's folder.
pub fn handle(app: &AppHandle, folder: &str, what: &str, input: &Value) -> Result<Value, String> {
    let arg = |k: &str| input[k].as_str().unwrap_or("").to_string();
    let flag = |k: &str| matches!(arg(k).trim(), "true" | "1" | "yes");
    let key = key_of(folder);
    match what {
        "open" => {
            let url = address(&arg("url"))?;
            let before = webview::nav_count(&key);
            // a new page is made at the address; one already there goes to it
            if !ensure(app, &key, &url)? {
                let (k, u) = (key.clone(), url.clone());
                on_main(app, move |_| VIEWS.with(|v| v.borrow().get(&k).ok_or("웹 화면이 없어요".to_string())?.load_url(&u).map_err(|e| e.to_string())))?;
            }
            // its load ended (or 30 s), then the page settled
            let t = Instant::now();
            while webview::nav_count(&key) == before && t.elapsed() < Duration::from_secs(30) {
                std::thread::sleep(Duration::from_millis(100));
            }
            settle(app, &key);
            let mut out = here(app, &key, "페이지를 열었어요. `maestro web read`로 읽고 [e번호]로 누르거나 써요")?;
            // a failed page is the browser's error document: the address asked for instead
            if out.get("failed").is_some() {
                out["url"] = json!(url);
            }
            Ok(out)
        }
        "read" => {
            need(app, &key)?;
            let got = js(app, &key, READ)?;
            let mut out = here(app, &key, "")?;
            out["page"] = got["text"].clone();
            out["elements"] = got["n"].clone();
            if got["cut"].as_bool() == Some(true) {
                out["note"] = json!("페이지가 길어서 앞부분만 읽었어요. 더 아래가 필요하면 `maestro web eval`로 찾거나 스크롤한 뒤 다시 읽어요");
            }
            Ok(out)
        }
        "click" => {
            need(app, &key)?;
            let at = point(app, &key, &arg("ref"))?;
            mouse(app, &key, at)?;
            after(app, &key);
            here(app, &key, "눌렀어요. 화면이 바뀌었을 수 있으니 `maestro web read`로 다시 읽어요")
        }
        "type" => {
            need(app, &key)?;
            let text = arg("text");
            let r = arg("ref");
            // a select: the option of that text (or value) chosen, as the user's pick would (its dropdown is the
            // system's, out of the page's reach)
            let chosen = if r.is_empty() { Value::Null } else { js(app, &key, &format!("(() => {{ const el = window.__maestroRefs?.get({r}); if (!el || el.tagName !== 'SELECT') return null; const t = {t}.trim(); const o = [...el.options].find((o) => o.text.trim() === t) || [...el.options].find((o) => o.value === t) || [...el.options].find((o) => o.text.includes(t)); if (!o) return {{ missing: [...el.options].map((o) => o.text.trim()) }}; el.value = o.value; el.dispatchEvent(new Event('input', {{ bubbles: true }})); el.dispatchEvent(new Event('change', {{ bubbles: true }})); return {{ chose: o.text.trim() }}; }})()", r = json!(r.trim().trim_start_matches('[').trim_end_matches(']')), t = json!(text)))? };
            if let Some(m) = chosen["missing"].as_array() {
                return Err(format!("'{text}' 보기가 없어요 (보기: {})", m.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>().join(" | ")));
            }
            if let Some(c) = chosen["chose"].as_str() {
                after(app, &key);
                return here(app, &key, &format!("'{c}'을(를) 골랐어요"));
            }
            if !r.is_empty() {
                // its place clicked (a real focus, as a person would), then what was there selected when replacing
                let at = point(app, &key, &r)?;
                mouse(app, &key, at)?;
                if flag("clear") {
                    js(app, &key, &format!("(() => {{ const el = window.__maestroRefs?.get({}); if (el?.select) el.select(); else document.execCommand('selectAll'); return null; }})()", json!(r)))?;
                }
            }
            if !text.is_empty() {
                cdp(app, &key, "Input.insertText", json!({ "text": text }))?;
            }
            if flag("enter") {
                press(app, &key, "Enter")?;
                after(app, &key);
            }
            here(app, &key, "썼어요")
        }
        "key" => {
            need(app, &key)?;
            let k = arg("key");
            if k.is_empty() {
                return Err("--key 로 누를 키를 주세요 (Enter, Tab, Escape, Backspace, ArrowDown, PageDown, …)".into());
            }
            press(app, &key, &k)?;
            after(app, &key);
            here(app, &key, "눌렀어요")
        }
        "shot" => {
            need(app, &key)?;
            let got = cdp(app, &key, "Page.captureScreenshot", json!({ "format": "png" }))?;
            use base64::Engine;
            let png = base64::engine::general_purpose::STANDARD.decode(got["data"].as_str().unwrap_or("")).map_err(|e| e.to_string())?;
            let file = arg("file");
            let path = if file.is_empty() {
                crate::home(app)?.join(".maestro").join("shots").join(format!("web-{}.png", crate::merge::now_ms()))
            } else {
                let p = std::path::PathBuf::from(&file);
                if p.is_absolute() { p } else { std::path::Path::new(folder).join(p) }
            };
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            std::fs::write(&path, &png).map_err(|e| e.to_string())?;
            let mut out = here(app, &key, "화면을 PNG로 저장했어요. 그 파일을 읽어서 봐요")?;
            out["file"] = json!(crate::worktree::norm(&path));
            Ok(out)
        }
        "eval" => {
            need(app, &key)?;
            let code = arg("js");
            if code.trim().is_empty() {
                return Err("--js 로 페이지에서 돌릴 JavaScript 식을 주세요".into());
            }
            let value = js(app, &key, &code)?;
            let mut out = here(app, &key, "")?;
            out["value"] = value;
            Ok(out)
        }
        _ => Err(format!("모르는 명령: web {what}. `maestro --help`를 보세요.")),
    }
}

/// The same from the app, without an agent: a development build only (the dev tools' checks of `maestro web`, run
/// through the app's own page). `folder` stands for the agent's.
#[tauri::command]
pub async fn dev_web(app: AppHandle, folder: String, what: String, input: Value) -> Result<Value, String> {
    if !cfg!(debug_assertions) {
        return Err("개발 빌드에서만 돼요".into());
    }
    tauri::async_runtime::spawn_blocking(move || handle(&app, &folder, &what, &input)).await.map_err(|e| e.to_string())?
}

/// what was given as an address: a scheme kept, a host given one (http for this computer, https elsewhere)
fn address(typed: &str) -> Result<String, String> {
    let t = typed.trim();
    if t.is_empty() {
        return Err("--url 로 열 주소를 주세요".into());
    }
    if t.contains("://") || t.starts_with("about:") || t.starts_with("data:") {
        return Ok(t.to_string());
    }
    let local = ["localhost", "127.", "0.0.0.0", "[::1]"].iter().any(|p| t.starts_with(p));
    Ok(format!("{}://{t}", if local { "http" } else { "https" }))
}

/// the agent page made (parked, at `url`) when it isn't yet, and the app adds its tab; whether it was made now
fn ensure(app: &AppHandle, key: &str, url: &str) -> Result<bool, String> {
    let (k, u) = (key.to_string(), url.to_string());
    let made = on_main(app, move |app| webview::park_new(app, &k, &u))?;
    if made {
        let _ = app.emit("web://agent", json!({ "key": key }));
    }
    Ok(made)
}

fn need(app: &AppHandle, key: &str) -> Result<(), String> {
    // the views live on the main thread
    let k = key.to_string();
    if on_main(app, move |_| Ok(webview::has(&k)))? {
        Ok(())
    } else {
        Err("에이전트 웹 페이지가 아직 없어요. 먼저 `maestro web open --url 주소`로 여세요".into())
    }
}

/// where the page is now: address, title, how its last load ended
fn here(app: &AppHandle, key: &str, note: &str) -> Result<Value, String> {
    let page = js(app, key, "({ url: location.href, title: document.title })").unwrap_or(Value::Null);
    let mut out = json!({ "url": page["url"], "title": page["title"] });
    if !note.is_empty() {
        out["note"] = json!(note);
    }
    if let Some(why) = webview::nav_fail(key) {
        out["failed"] = json!(why);
        out["note"] = json!(match why.as_str() {
            "refused" => "서버에 연결할 수 없어요 (서버가 꺼져 있어요). dev 서버라면 `maestro run start`로 켜고 다시 열어요",
            "dns" => "주소를 찾을 수 없어요",
            "timeout" => "응답이 없어요",
            "cert" => "인증서가 올바르지 않아요",
            _ => "페이지를 열 수 없어요",
        });
    }
    Ok(out)
}

/// a click or a key may start a load: a moment for it to begin, then the page settled
fn after(app: &AppHandle, key: &str) {
    std::thread::sleep(Duration::from_millis(300));
    settle(app, key);
}

/// until the document is loaded (10 s at most)
fn settle(app: &AppHandle, key: &str) {
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(10) {
        if js(app, key, "document.readyState").ok().and_then(|v| v.as_str().map(|s| s == "complete")) == Some(true) {
            return;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// the middle of element `r` on screen (scrolled into view first), in the page's pixels
fn point(app: &AppHandle, key: &str, r: &str) -> Result<(f64, f64), String> {
    let r = r.trim().trim_start_matches('[').trim_end_matches(']');
    if r.is_empty() {
        return Err("--ref 로 요소를 주세요 (`maestro web read`의 [e번호])".into());
    }
    let got = js(
        app,
        key,
        &format!(
            "(() => {{ const el = window.__maestroRefs?.get({r}); if (!el || !el.isConnected) return null; el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }}); const b = el.getBoundingClientRect(); return {{ x: b.left + b.width / 2, y: b.top + b.height / 2 }}; }})()",
            r = json!(r)
        ),
    )?;
    match (got["x"].as_f64(), got["y"].as_f64()) {
        (Some(x), Some(y)) => Ok((x, y)),
        _ => Err(format!("{r} 요소가 없어요. 페이지가 바뀌었을 수 있으니 `maestro web read`로 다시 읽어요")),
    }
}

fn mouse(app: &AppHandle, key: &str, (x, y): (f64, f64)) -> Result<(), String> {
    cdp(app, key, "Input.dispatchMouseEvent", json!({ "type": "mouseMoved", "x": x, "y": y }))?;
    cdp(app, key, "Input.dispatchMouseEvent", json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1 }))?;
    cdp(app, key, "Input.dispatchMouseEvent", json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": 1 }))?;
    Ok(())
}

/// a key pressed and let go: a named one (Enter, Tab, ArrowDown, …) or one character
fn press(app: &AppHandle, key: &str, name: &str) -> Result<(), String> {
    let named: Option<(&str, i64, &str)> = match name.to_lowercase().as_str() {
        "enter" | "return" => Some(("Enter", 13, "\r")),
        "tab" => Some(("Tab", 9, "")),
        "escape" | "esc" => Some(("Escape", 27, "")),
        "backspace" => Some(("Backspace", 8, "")),
        "delete" => Some(("Delete", 46, "")),
        "space" => Some((" ", 32, " ")),
        "arrowup" | "up" => Some(("ArrowUp", 38, "")),
        "arrowdown" | "down" => Some(("ArrowDown", 40, "")),
        "arrowleft" | "left" => Some(("ArrowLeft", 37, "")),
        "arrowright" | "right" => Some(("ArrowRight", 39, "")),
        "home" => Some(("Home", 36, "")),
        "end" => Some(("End", 35, "")),
        "pageup" => Some(("PageUp", 33, "")),
        "pagedown" => Some(("PageDown", 34, "")),
        _ => None,
    };
    let (k, code, text) = match named {
        Some((k, c, t)) => (k.to_string(), c, t.to_string()),
        None if name.chars().count() == 1 => {
            let c = name.chars().next().unwrap_or(' ');
            (name.to_string(), c.to_ascii_uppercase() as i64, name.to_string())
        }
        None => return Err(format!("모르는 키: {name} (Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, 또는 글자 하나)")),
    };
    let code_name = if k == " " { "Space".to_string() } else { k.clone() };
    let mut down = json!({ "type": if text.is_empty() { "rawKeyDown" } else { "keyDown" }, "key": k, "code": code_name, "windowsVirtualKeyCode": code });
    if !text.is_empty() {
        down["text"] = json!(text);
    }
    cdp(app, key, "Input.dispatchKeyEvent", down)?;
    cdp(app, key, "Input.dispatchKeyEvent", json!({ "type": "keyUp", "key": k, "code": code_name, "windowsVirtualKeyCode": code }))?;
    Ok(())
}

/// an expression's value in the page (awaited when it's a promise)
fn js(app: &AppHandle, key: &str, expr: &str) -> Result<Value, String> {
    let got = cdp(app, key, "Runtime.evaluate", json!({ "expression": expr, "returnByValue": true, "awaitPromise": true }))?;
    if let Some(ex) = got.get("exceptionDetails") {
        let msg = ex["exception"]["description"].as_str().or(ex["text"].as_str()).unwrap_or("오류");
        return Err(format!("페이지에서 오류가 났어요: {msg}"));
    }
    Ok(got["result"]["value"].clone())
}

/// one DevTools protocol method on the view, its answer waited for (20 s)
fn cdp(app: &AppHandle, key: &str, method: &str, params: Value) -> Result<Value, String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<Value, String>>();
    let (k, m, p) = (key.to_string(), method.to_string(), params.to_string());
    on_main(app, move |_| VIEWS.with(|v| webview::devtools(v.borrow().get(&k).ok_or("웹 화면이 없어요".to_string())?, &m, &p, tx)))?;
    rx.recv_timeout(Duration::from_secs(20)).map_err(|_| "페이지가 답하지 않아요".to_string())?
}

/// The page as lines: text as it reads, headings as `#`, and each thing to click or fill as `[e번호] 종류 "이름"`
/// (its value, state, where a link goes). The elements are kept as `window.__maestroRefs` for click / type.
const READ: &str = r###"(() => {
  const MAX = 24000;
  const refs = (window.__maestroRefs = new Map());
  let n = 0, size = 0, cut = false;
  const out = [];
  let buf = "";
  const push = (line) => {
    if (cut) return;
    if (size + line.length > MAX) { cut = true; return; }
    out.push(line); size += line.length + 1;
  };
  const clean = (s, max = 80) => {
    const t = (s || "").replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  };
  const flush = () => { const t = clean(buf, 2000); if (t) push(t); buf = ""; };
  const INTER = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[contenteditable=''],[contenteditable=true],[onclick]";
  const BLOCK = /^(P|DIV|LI|UL|OL|SECTION|ARTICLE|MAIN|HEADER|FOOTER|NAV|ASIDE|TABLE|THEAD|TBODY|TR|FORM|FIGURE|FIGCAPTION|BLOCKQUOTE|PRE|DL|DT|DD|FIELDSET|LEGEND|DETAILS|DIALOG)$/;
  const label = (el) => {
    const by = el.getAttribute("aria-labelledby");
    if (by) { const t = by.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" "); if (clean(t)) return clean(t); }
    if (el.getAttribute("aria-label")) return clean(el.getAttribute("aria-label"));
    // a label's own words (a control inside it, as <label>요금제 <select>…, isn't part of its name)
    if (el.labels && el.labels.length) return clean([...el.labels].map((l) => { const c = l.cloneNode(true); c.querySelectorAll("select,input,textarea,button").forEach((x) => x.remove()); return c.textContent; }).join(" "));
    const own = /^(SELECT|INPUT|TEXTAREA)$/.test(el.tagName) ? "" : clean(el.innerText);
    if (own) return own;
    return clean(el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || el.querySelector?.("img[alt]")?.alt || el.getAttribute("name") || "");
  };
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role");
    const name = label(el);
    const q = name ? ` "${name}"` : "";
    const off = el.disabled || el.getAttribute("aria-disabled") === "true" ? " (꺼짐)" : "";
    if (tag === "a") {
      const href = el.getAttribute("href") || "";
      return `link${q}${href && !href.startsWith("javascript:") ? " → " + clean(href, 100) : ""}${off}`;
    }
    if (tag === "input") {
      const type = (el.type || "text").toLowerCase();
      if (type === "checkbox" || type === "radio") return `${type}${q}${el.checked ? " (체크됨)" : ""}${off}`;
      if (type === "submit" || type === "button" || type === "reset") return `button "${clean(el.value) || name}"${off}`;
      const val = type === "password" ? (el.value ? " value=(가림)" : "") : el.value ? ` value="${clean(el.value, 120)}"` : "";
      const ph = el.placeholder && el.placeholder !== name ? ` placeholder="${clean(el.placeholder)}"` : "";
      return `input[${type}]${q}${val}${ph}${off}`;
    }
    if (tag === "textarea") return `textarea${q}${el.value ? ` value="${clean(el.value, 200)}"` : ""}${off}`;
    if (tag === "select") {
      const opts = [...el.options].slice(0, 12).map((o) => clean(o.text, 40)).join(" | ");
      return `select${q} = "${clean(el.selectedOptions[0]?.text || "")}" (보기: ${opts}${el.options.length > 12 ? " | …" : ""})${off}`;
    }
    if (el.isContentEditable && !role) return `editable${q}`;
    const state = el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true" ? " (선택됨)" : el.getAttribute("aria-expanded") === "true" ? " (펼쳐짐)" : "";
    return `${role || (tag === "summary" ? "summary" : tag === "button" ? "button" : "clickable")}${q}${state}${off}`;
  };
  const walk = (node) => {
    if (cut) return;
    if (node.nodeType === 3) { buf += node.textContent; return; }
    if (node.nodeType !== 1) return;
    const el = node, tag = el.tagName.toUpperCase();
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|HEAD|META|LINK|OPTION)$/.test(tag)) return;
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || el.getAttribute("aria-hidden") === "true" || el.hidden) return;
    if (el.matches(INTER)) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) return;
      flush();
      const id = "e" + ++n;
      refs.set(id, el);
      push(`[${id}] ${describe(el)}`);
      return;
    }
    if (/^H[1-6]$/.test(tag)) { flush(); const t = clean(el.innerText, 200); if (t) push("#".repeat(+tag[1]) + " " + t); return; }
    if (tag === "IFRAME") { flush(); push(`[iframe] ${clean(el.title || el.src, 100)} (안은 못 읽어요)`); return; }
    if (tag === "IMG") { if (el.alt) buf += ` [이미지: ${clean(el.alt)}] `; return; }
    if (tag === "BR") { flush(); return; }
    const block = BLOCK.test(tag) || s.display === "block" || s.display === "flex" || s.display === "grid" || s.display === "list-item" || s.display === "table";
    if (block) flush();
    if (tag === "TD" || tag === "TH") buf += " | ";
    for (const c of el.childNodes) walk(c);
    if (el.shadowRoot) for (const c of el.shadowRoot.childNodes) walk(c);
    if (block) flush();
  };
  walk(document.body || document.documentElement);
  flush();
  return { text: out.join("\n"), n, cut };
})()"###;
