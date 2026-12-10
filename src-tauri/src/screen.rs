//! An agent sees and uses desktop apps (docs/features/agents/computer-use.md): `maestro screen shot|click|type`
//! (control.rs). Windows only for now; other systems answer "지원 안 함".
//!
//! - shot: the whole desktop (every monitor) into a PNG file; its pixels are the coordinates click takes.
//! - click / type: ALWAYS through the approval card (`Approvals::request`), whatever the agent's permission mode
//!   (bypass, auto), whoever asks (child agents, `--here` helpers): the card is Maestro's own, not the agent's
//!   permission prompt, so no agent setting can answer it. Only the user's 허용 lets one input through; 거부,
//!   no answer in `ASK_MAX`, or anything else does nothing and answers an error. The card never offers "항상 허용".
//! - nothing is done into Maestro's own windows (an agent can't press its own card), and when the window the card
//!   showed is no longer the one there after the answer, nothing is done either.

use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::approval::{ApprovalReq, Approvals, Choice};
use crate::events::Resolution;

/// how long a click or type card waits for the user; then nothing is done
const ASK_MAX: Duration = Duration::from_secs(180);
/// the size of the picture of the click's place on the card
const PEEK: (i32, i32) = (360, 240);
/// one screen action at a time (a card each, never two inputs racing)
static ONE: Mutex<()> = Mutex::new(());

/// The desktop in physical pixels: every monitor (the virtual screen), its top-left may be negative.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Desk {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Button {
    Left,
    Right,
    Double,
}

/// One key event `type` sends: a UTF-16 unit typed as a character, or a virtual key (Enter).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Key {
    Char { unit: u16, up: bool },
    Vk { vk: u16, up: bool },
}

pub const VK_RETURN: u16 = 0x0D;

/// What `maestro screen …` does. `agent`: the calling agent (its card), `folder`: its folder (relative --file).
pub fn handle(app: &AppHandle, agent: &str, folder: &str, what: &str, input: &Value) -> Result<Value, String> {
    let arg = |k: &str| input[k].as_str().unwrap_or("").trim().to_string();
    match what {
        "shot" | "click" | "type" => {}
        _ => return Err(format!("모르는 명령: screen {what}. shot, click, type 가 있어요")),
    }
    if !cfg!(windows) {
        return Err("화면 사용(maestro screen)은 아직 Windows에서만 돼요".into());
    }
    // held while capturing and sending, never while a card waits (other agents' shots go on meanwhile)
    let one = || ONE.lock().unwrap_or_else(|e| e.into_inner());
    match what {
        "shot" => {
            let _one = one();
            let desk = sys::desk()?;
            let png = sys::capture(desk)?;
            let path = shot_path(app, folder, &arg("file"))?;
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            std::fs::write(&path, &png).map_err(|e| e.to_string())?;
            Ok(json!({
                "file": crate::worktree::norm(&path),
                "width": desk.width,
                "height": desk.height,
                "note": "화면을 PNG로 저장했어요. 그 파일을 읽어서 봐요. click의 --x --y 는 이 그림의 픽셀 자리예요",
            }))
        }
        "click" => {
            let (x, y) = point(&arg("x"), &arg("y"))?;
            let button = button(&arg("button"))?;
            let (desk, at, target, r, before, peek) = {
                let _one = one();
                let desk = sys::desk()?;
                let at = to_desk((x, y), desk)?;
                let target = sys::window_at(at)?;
                // the window at the point and every window it sits in (a console set inside an ordinary window)
                refuse_all(&sys::chain_at(at)?)?;
                let r = peek_rect(at, desk);
                let before = sys::grab(r)?;
                let peek = data_url(encode(r.width as u32, r.height as u32, &before)?);
                (desk, at, target, r, before, peek)
            };
            let card = json!({
                "action": "click",
                "x": x,
                "y": y,
                "button": button_name(button),
                "window": target.title,
                "app": target.exe,
                "warnings": warnings(&target.exe, &target.original, &trusted_roots(), false),
                "preview": peek,
                // where the point is in the picture: x, y, its width, height
                "mark": [at.0 - r.left, at.1 - r.top, r.width, r.height],
                "description": format!("화면 ({x}, {y})를 {} 해요 · {}", button_label(button), window_label(&target)),
            });
            ask(app, agent, "화면 클릭", card)?;
            let _one = one();
            // monitors added, removed or resized while the card waited: the point would land elsewhere
            if sys::desk()? != desk {
                return Err("승인하는 사이에 화면 구성이 바뀌었어요(모니터·해상도). 클릭하지 않았어요. 다시 shot 하고 시도해요".into());
            }
            // answering the card brought Maestro to the front: the window shown on the card goes back first, then
            // the place must still be that window (not another one over it), looking as the card showed it
            sys::focus(&target)?;
            if sys::window_at(at)?.id != target.id {
                return Err("승인하는 사이에 그 자리의 창이 바뀌어서 클릭하지 않았어요. 다시 shot 하고 시도해요".into());
            }
            refuse_all(&sys::chain_at(at)?)?;
            std::thread::sleep(Duration::from_millis(150));
            let c = near(at, r);
            if !same_look(&crop(&before, r, c), &crop(&sys::grab(r)?, r, c)) {
                return Err("승인하는 사이에 그 자리의 화면이 카드의 그림과 달라져서 클릭하지 않았어요. 다시 shot 하고 시도해요".into());
            }
            sys::send_mouse(normalize(at, desk), button)?;
            Ok(json!({ "x": x, "y": y, "note": "클릭했어요. 화면이 바뀌었을 수 있으니 다시 shot 해요" }))
        }
        _ => {
            let text = input["text"].as_str().unwrap_or("").to_string();
            let enter = matches!(arg("enter").as_str(), "true" | "1" | "yes");
            if text.is_empty() && !enter {
                return Err("--text 로 쓸 글을 주세요 (--enter true 면 다 쓰고 Enter)".into());
            }
            // what the card shows is what is typed: no control or invisible characters
            check_text(&text)?;
            let text = text.replace("\r\n", "\n");
            let (target, peek) = {
                let _one = one();
                let target = sys::foreground()?;
                // the focused window and every window it sits in, up to the one in front
                refuse_all(&sys::focus_chain(&target)?)?;
                // the window's top-left part (its title bar and what is under it), kept inside the desktop
                let peek = sys::window_rect(&target)
                    .and_then(|w| clip(w, sys::desk()?, WINDOW_PEEK).ok_or_else(|| "창이 화면 밖이에요".to_string()))
                    .and_then(sys::capture)
                    .ok()
                    .map(data_url);
                (target, peek)
            };
            let card = json!({
                "action": "type",
                "text": text,
                "enter": enter,
                "window": target.title,
                "app": target.exe,
                "warnings": warnings(&target.exe, &target.original, &trusted_roots(), enter || text.contains('\n')),
                // so blank lines and a long text can't hide a part of it
                "lines": text.split('\n').count(),
                "chars": text.chars().count(),
                "preview": peek,
                "description": format!("{}에 글을 써요{}", window_label(&target), if enter { " (끝에 Enter)" } else { "" }),
            });
            ask(app, agent, "화면 입력", card)?;
            let _one = one();
            // answering the card brought Maestro to the front: the window shown on the card goes back first
            sys::focus(&target)?;
            refuse_all(&sys::focus_chain(&target)?)?;
            sys::send_keys(&keys(&text, enter))?;
            Ok(json!({ "note": "썼어요" }))
        }
    }
}

/// The approval card for one input; Ok only when the user pressed 허용.
fn ask(app: &AppHandle, agent: &str, tool: &str, card: Value) -> Result<(), String> {
    let req = ApprovalReq {
        tool_name: tool.into(),
        tool_input: card,
        // never "항상 허용": each input is its own card
        can_always: false,
        turn_id: None,
        tool_call_id: None,
        // no terminal prompt to hand it to: Maestro asks, not the agent
        cli_answer: false,
        wait_max: Some(ASK_MAX),
    };
    let (resolution, choice) = app.state::<Approvals>().request(app, agent, req, || true);
    gate(resolution, choice)
}

/// Only the user's 허용 lets an input through.
pub fn gate(resolution: Resolution, choice: Option<Choice>) -> Result<(), String> {
    match (resolution, choice) {
        (Resolution::Allow, Some(Choice::Allow)) => Ok(()),
        (Resolution::Deny, _) => Err("사용자가 거부해서 아무것도 하지 않았어요".into()),
        (Resolution::Timeout, _) => Err("승인을 기다리다 시간이 지나서 아무것도 하지 않았어요".into()),
        _ => Err("승인되지 않아서 아무것도 하지 않았어요".into()),
    }
}

fn shot_path(app: &AppHandle, folder: &str, file: &str) -> Result<std::path::PathBuf, String> {
    Ok(if file.is_empty() {
        crate::home(app)?.join(".maestro").join("shots").join(format!("screen-{}.png", crate::merge::now_ms()))
    } else {
        let p = std::path::PathBuf::from(file);
        if p.is_absolute() { p } else { std::path::Path::new(folder).join(p) }
    })
}

/// `--x --y`: pixels of the shot, from its top-left
pub fn point(x: &str, y: &str) -> Result<(i32, i32), String> {
    let n = |s: &str, k: &str| s.parse::<i32>().ok().filter(|v| *v >= 0).ok_or(format!("--{k} 에 shot 그림의 픽셀 자리(0 이상의 정수)를 주세요"));
    Ok((n(x, "x")?, n(y, "y")?))
}

pub fn button(s: &str) -> Result<Button, String> {
    match s {
        "" | "left" => Ok(Button::Left),
        "right" => Ok(Button::Right),
        "double" => Ok(Button::Double),
        _ => Err("--button 은 left, right, double 중 하나예요".into()),
    }
}

fn button_name(b: Button) -> &'static str {
    match b {
        Button::Left => "left",
        Button::Right => "right",
        Button::Double => "double",
    }
}

fn button_label(b: Button) -> &'static str {
    match b {
        Button::Left => "클릭",
        Button::Right => "오른쪽 클릭",
        Button::Double => "더블 클릭",
    }
}

/// the window as the card says it: its title (the window's own to choose) and its program's full path
fn window_label(w: &Win) -> String {
    if w.title.is_empty() { format!("제목 없는 창({})", w.exe) } else { format!("'{}' 창({})", w.title, w.exe) }
}

/// Shells and terminals: never driven (what is typed runs; a right click pastes in a console). Matched against the
/// file's name and the name it was built with (its version info's OriginalFilename: a copy of cmd.exe renamed
/// notepad.exe is still `Cmd.Exe` there). Only these: other windows that run what is typed (an IDE's terminal, a REPL,
/// the Run dialog) are left to the card the user reads, not to an ever longer list.
const SHELLS: &[&str] = &[
    "cmd.exe", "powershell.exe", "pwsh.exe", "pwsh.dll", "powershell_ise.exe", "windowsterminal.exe", "wt.exe",
    "openconsole.exe", "conhost.exe", "bash.exe", "sh.exe", "wsl.exe", "wslhost.exe", "mintty.exe", "alacritty.exe",
    "wezterm-gui.exe", "kitty.exe", "hyper.exe", "tabby.exe", "conemu.exe", "conemu64.exe", "putty.exe",
];

/// Window classes of consoles and terminals, whatever program made them
const CONSOLE_CLASSES: &[&str] =
    &["consolewindowclass", "cascadia_hosting_window_class", "pseudoconsolewindow", "mintty", "virtualconsoleclass", "org.wezfurlong.wezterm"];

fn base(path: &str) -> String {
    path.rsplit(['\\', '/']).next().unwrap_or("").trim().to_ascii_lowercase()
}

/// Why this window is never driven, or None. `exe`: the program's path ("" when unreadable: refused), `original`:
/// its OriginalFilename ("" when it has none), `class`: the window's class.
pub fn refusal(exe: &str, original: &str, class: &str) -> Option<String> {
    let class = class.to_ascii_lowercase();
    if exe.is_empty() {
        return Some("어떤 프로그램인지 알 수 없는 창".into());
    }
    if CONSOLE_CLASSES.contains(&class.as_str()) {
        return Some(format!("터미널 창({exe})"));
    }
    for name in [base(exe), base(original)] {
        if SHELLS.contains(&name.as_str()) {
            return Some(format!("터미널·셸 창({exe}, {name})"));
        }
    }
    None
}

/// A window and every window it sits in (child first, top-level last): refused when any of them is. A console set
/// inside an ordinary window (SetParent) is caught by its own class and program, not its host's.
pub fn refuse_all(chain: &[Win]) -> Result<(), String> {
    if chain.is_empty() {
        return Err("그 자리에 창이 없어요".into());
    }
    for w in chain {
        if let Some(what) = refusal(&w.exe, &w.original, &w.class) {
            return Err(format!("{what}에는 클릭하거나 쓸 수 없어요. 명령은 에이전트의 셸로 돌려요"));
        }
    }
    Ok(())
}

/// `--text` typed as the card shows it: no control characters but the newline and the tab (a backspace would erase
/// what the card shows, Esc closes a dialog), no invisible format characters (bidi reordering shows the
/// text reversed, zero-width ones hide; the format characters (Cf) of Unicode 15 are all here), and no more than
/// `MAX_MARKS` combining marks on one letter (a pile of them draws over the lines around), so the card's text is
/// exactly what goes in.
pub fn check_text(text: &str) -> Result<(), String> {
    let mut marks = 0;
    for c in text.replace("\r\n", "\n").chars() {
        let u = c as u32;
        let hidden = (u < 0x20 && c != '\n' && c != '\t')
            || (0x7F..=0x9F).contains(&u)
            || matches!(u,
                0xAD | 0x034F | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x0890..=0x0891 | 0x08E2 | 0x115F | 0x1160
                | 0x17B4 | 0x17B5 | 0x180B..=0x180F | 0x200B..=0x200F | 0x2028..=0x202E | 0x2060..=0x206F | 0x3164
                | 0xFE00..=0xFE0F | 0xFEFF | 0xFFA0 | 0xFFF0..=0xFFFB | 0x110BD | 0x110CD | 0x13430..=0x1343F
                | 0x1BCA0..=0x1BCA3 | 0x1D173..=0x1D17A | 0xE0000..=0xE0FFF);
        if hidden {
            return Err(format!("--text 에 제어하거나 보이지 않는 글자(U+{u:04X})가 있어서 쓰지 않았어요. 줄바꿈·탭 말고는 보이는 글자만 써요"));
        }
        marks = if is_mark(u) { marks + 1 } else { 0 };
        if marks > MAX_MARKS {
            return Err(format!("--text 에 한 글자에 붙은 결합 문자가 {MAX_MARKS}개보다 많아서 쓰지 않았어요 (다른 줄을 덮어 가릴 수 있어서)"));
        }
    }
    Ok(())
}

/// combining marks allowed on one letter (Thai, Vietnamese, Hebrew pointing need at most three)
const MAX_MARKS: usize = 4;

/// A combining mark (the common blocks of general categories Mn and Me)
fn is_mark(u: u32) -> bool {
    matches!(u,
        0x0300..=0x036F | 0x0483..=0x0489 | 0x0591..=0x05BD | 0x05BF | 0x05C1..=0x05C2 | 0x05C4..=0x05C5 | 0x05C7
        | 0x0610..=0x061A | 0x064B..=0x065F | 0x0670 | 0x06D6..=0x06DC | 0x06DF..=0x06E4 | 0x06E7..=0x06E8
        | 0x06EA..=0x06ED | 0x0711 | 0x0730..=0x074A | 0x0898..=0x089F | 0x08CA..=0x08E1 | 0x08E3..=0x0903
        | 0x093A..=0x094F | 0x0951..=0x0957 | 0x0E31 | 0x0E34..=0x0E3A | 0x0E47..=0x0E4E | 0x0EB1 | 0x0EB4..=0x0EBC
        | 0x0EC8..=0x0ECE | 0x0F18..=0x0F19 | 0x0F35 | 0x0F37 | 0x0F39 | 0x0F71..=0x0F84 | 0x1AB0..=0x1AFF
        | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0x2CEF..=0x2CF1 | 0x2DE0..=0x2DFF | 0x302A..=0x302F | 0x3099..=0x309A
        | 0xA66F..=0xA672 | 0xA674..=0xA67D | 0xA69E..=0xA69F | 0xA8E0..=0xA8F1 | 0xFE20..=0xFE2F | 0x1D165..=0x1D169
        | 0x1D16D..=0x1D172 | 0x1D17B..=0x1D182 | 0x1D185..=0x1D18B | 0x1D1AA..=0x1D1AD)
}

/// Folders inside the trusted ones that users can write to (well known for slipping past AppLocker)
const WRITABLE: &[&str] = &[
    "\\system32\\spool\\", "\\system32\\tasks\\", "\\system32\\tasks_migrated\\", "\\system32\\com\\dmp\\", "\\system32\\fxstmp\\",
    "\\system32\\microsoft\\crypto\\", "\\system32\\catroot2\\", "\\system32\\logfiles\\", "\\syswow64\\spool\\", "\\syswow64\\tasks\\",
    "\\syswow64\\com\\dmp\\", "\\syswow64\\fxstmp\\", "\\syswow64\\catroot2\\", "\\syswow64\\logfiles\\",
];

/// The program is one of the system's own: under one of `roots` (System32, SysWOW64, Program Files; not the whole
/// Windows folder: its Temp, Tasks and such are writable by users), and not in a `WRITABLE` folder of them
pub fn trusted(exe: &str, roots: &[String]) -> bool {
    let key = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase();
    let path = key(exe);
    if path.is_empty() || path.contains("\\..\\") || WRITABLE.iter().any(|w| path.contains(w)) {
        return false;
    }
    roots.iter().map(|t| key(t)).filter(|t| !t.is_empty()).any(|t| path.starts_with(&format!("{t}\\")))
}

/// What the card warns about: a program outside the system's own folders (a copy in %TEMP%, C:\Windows\Temp or a
/// worktree is where a disguise would be), a name it wasn't built with, and Enter (it may send or run).
pub fn warnings(exe: &str, original: &str, roots: &[String], enter: bool) -> Vec<String> {
    let mut out = Vec::new();
    if !trusted(exe, roots) {
        out.push("Windows·Program Files 밖의 프로그램이에요".to_string());
    }
    let (now, built) = (base(exe), base(original));
    if !built.is_empty() && built != now {
        out.push(format!("원래 이름이 {built}인 프로그램이에요"));
    }
    if enter {
        out.push("Enter가 들어가요: 보내면 실행될 수 있어요".to_string());
    }
    out
}

/// the system's own program folders, from the environment
fn trusted_roots() -> Vec<String> {
    let env = |k: &str| std::env::var(k).ok();
    let mut roots: Vec<String> = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"].iter().filter_map(|k| env(k)).collect();
    if let Some(s) = env("SystemRoot") {
        roots.extend([format!("{s}\\System32"), format!("{s}\\SysWOW64")]);
    }
    roots
}

/// the type card's picture of the window: at most this much of its top-left
const WINDOW_PEEK: (i32, i32) = (640, 400);

/// `r`'s top-left `max` part inside the desktop; None when nothing of it is on the desktop
pub fn clip(r: Desk, d: Desk, max: (i32, i32)) -> Option<Desk> {
    let left = r.left.max(d.left);
    let top = r.top.max(d.top);
    let right = (r.left + r.width).min(d.left + d.width).min(left + max.0);
    let bottom = (r.top + r.height).min(d.top + d.height).min(top + max.1);
    (right > left && bottom > top).then_some(Desk { left, top, width: right - left, height: bottom - top })
}

/// the part of the card's picture compared again after 허용: the point's surroundings, inside the picture
const NEAR: (i32, i32) = (120, 80);

pub fn near(at: (i32, i32), r: Desk) -> Desk {
    let (w, h) = (NEAR.0.min(r.width), NEAR.1.min(r.height));
    Desk { left: (at.0 - w / 2).clamp(r.left, r.left + r.width - w), top: (at.1 - h / 2).clamp(r.top, r.top + r.height - h), width: w, height: h }
}

/// `c`'s pixels out of the RGBA picture of `r` (both in desktop points, `c` inside `r`)
pub fn crop(px: &[u8], r: Desk, c: Desk) -> Vec<u8> {
    let mut out = Vec::with_capacity((c.width * c.height * 4) as usize);
    for y in c.top - r.top..c.top - r.top + c.height {
        let i = ((y * r.width + (c.left - r.left)) * 4) as usize;
        out.extend_from_slice(&px[i..i + (c.width * 4) as usize]);
    }
    out
}

/// Two RGBA pictures of one place look the same: at most 3% of pixels differ noticeably (a caret, a hover tint).
pub fn same_look(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() || a.is_empty() {
        return false;
    }
    let differ = a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0).filter(|(p, q)| (0..3).any(|i| p[i].abs_diff(q[i]) > 24)).count();
    differ * 100 <= (a.len() / 4) * 3
}

/// A shot pixel to a desktop point; outside the shot is an error.
pub fn to_desk((x, y): (i32, i32), d: Desk) -> Result<(i32, i32), String> {
    if x >= d.width || y >= d.height {
        return Err(format!("({x}, {y})는 화면 밖이에요 (화면 {}×{})", d.width, d.height));
    }
    Ok((d.left + x, d.top + y))
}

/// A desktop point to SendInput's absolute coordinates over the virtual desktop (0..=65535 each way). Windows turns
/// them back as `dx * size / 65536` rounded down, so this rounds up: the same pixel comes back, never the one before.
pub fn normalize((x, y): (i32, i32), d: Desk) -> (i32, i32) {
    let n = |v: i32, origin: i32, size: i32| {
        let size = size.max(1) as i64;
        (((v - origin) as i64 * 65536 + size - 1) / size) as i32
    };
    (n(x, d.left, d.width), n(y, d.top, d.height))
}

/// The card's picture: `PEEK` around the point, kept inside the desktop.
pub fn peek_rect((x, y): (i32, i32), d: Desk) -> Desk {
    let (w, h) = (PEEK.0.min(d.width), PEEK.1.min(d.height));
    let left = (x - w / 2).clamp(d.left, d.left + d.width - w);
    let top = (y - h / 2).clamp(d.top, d.top + d.height - h);
    Desk { left, top, width: w, height: h }
}

/// The key events of `type`: each UTF-16 unit down and up as a character (any language, no layout), then Enter.
pub fn keys(text: &str, enter: bool) -> Vec<Key> {
    let mut out: Vec<Key> = Vec::new();
    // a newline in the text is Enter, as typing it would be
    for unit in text.replace("\r\n", "\n").encode_utf16() {
        if unit == '\n' as u16 {
            out.extend([Key::Vk { vk: VK_RETURN, up: false }, Key::Vk { vk: VK_RETURN, up: true }]);
        } else {
            out.extend([Key::Char { unit, up: false }, Key::Char { unit, up: true }]);
        }
    }
    if enter {
        out.extend([Key::Vk { vk: VK_RETURN, up: false }, Key::Vk { vk: VK_RETURN, up: true }]);
    }
    out
}

fn data_url(png: Vec<u8>) -> String {
    use base64::Engine;
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png))
}

/// RGBA pixels to PNG
pub fn encode(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, width, height);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut w = enc.write_header().map_err(|e| e.to_string())?;
    w.write_image_data(rgba).map_err(|e| e.to_string())?;
    w.finish().map_err(|e| e.to_string())?;
    Ok(out)
}

/// A window: its handle, title, program and class.
#[derive(Clone, Debug)]
pub struct Win {
    pub id: isize,
    pub title: String,
    /// the program's file (full path); empty when it can't be read
    pub exe: String,
    /// the name the program was built with (version info's OriginalFilename); empty when it has none
    pub original: String,
    /// the window's class
    pub class: String,
}

#[cfg(windows)]
mod sys {
    use super::{encode, Button, Desk, Key, Win};
    use windows_sys::Win32::Foundation::{HWND, POINT};
    use windows_sys::Win32::Graphics::Gdi::*;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::*;

    pub fn desk() -> Result<Desk, String> {
        let d = unsafe {
            Desk {
                left: GetSystemMetrics(SM_XVIRTUALSCREEN),
                top: GetSystemMetrics(SM_YVIRTUALSCREEN),
                width: GetSystemMetrics(SM_CXVIRTUALSCREEN),
                height: GetSystemMetrics(SM_CYVIRTUALSCREEN),
            }
        };
        if d.width <= 0 || d.height <= 0 {
            return Err("화면 크기를 알 수 없어요".into());
        }
        Ok(d)
    }

    /// That part of the desktop as PNG
    pub fn capture(r: Desk) -> Result<Vec<u8>, String> {
        encode(r.width as u32, r.height as u32, &grab(r)?)
    }

    /// That part of the desktop as RGBA pixels
    pub fn grab(r: Desk) -> Result<Vec<u8>, String> {
        unsafe {
            let screen = GetDC(std::ptr::null_mut());
            if screen.is_null() {
                return Err("화면을 읽을 수 없어요".into());
            }
            let mem = CreateCompatibleDC(screen);
            let bmp = CreateCompatibleBitmap(screen, r.width, r.height);
            let old = SelectObject(mem, bmp as _);
            let ok = BitBlt(mem, 0, 0, r.width, r.height, screen, r.left, r.top, SRCCOPY | CAPTUREBLT) != 0;
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = r.width;
            // negative: top-down rows
            info.bmiHeader.biHeight = -r.height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            let mut px = vec![0u8; (r.width * r.height * 4) as usize];
            let rows = if ok { GetDIBits(mem, bmp, 0, r.height as u32, px.as_mut_ptr() as _, &mut info, DIB_RGB_COLORS) } else { 0 };
            SelectObject(mem, old);
            DeleteObject(bmp as _);
            DeleteDC(mem);
            ReleaseDC(std::ptr::null_mut(), screen);
            if rows == 0 {
                return Err("화면을 캡처하지 못했어요".into());
            }
            // BGRA → RGBA, opaque
            for p in px.as_chunks_mut::<4>().0 {
                p.swap(0, 2);
                p[3] = 255;
            }
            Ok(px)
        }
    }

    fn win(h: HWND) -> Result<Win, String> {
        if h.is_null() {
            return Err("그 자리에 창이 없어요".into());
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(h, &mut pid) };
        if pid == std::process::id() {
            return Err("Maestro 창에는 클릭하거나 쓸 수 없어요".into());
        }
        let mut buf = [0u16; 256];
        let n = unsafe { GetWindowTextW(h, buf.as_mut_ptr(), buf.len() as i32) };
        let title = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        let n = unsafe { GetClassNameW(h, buf.as_mut_ptr(), buf.len() as i32) };
        let class = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        let exe = exe(pid);
        let original = if exe.is_empty() { String::new() } else { original_name(&exe) };
        Ok(Win { id: h as isize, title, exe, original, class })
    }

    /// the OriginalFilename in a program file's version info ("" when it has none)
    pub fn original_name(path: &str) -> String {
        use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
        let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let file = wide(path);
        unsafe {
            let mut handle = 0u32;
            let size = GetFileVersionInfoSizeW(file.as_ptr(), &mut handle);
            if size == 0 {
                return String::new();
            }
            let mut data = vec![0u8; size as usize];
            if GetFileVersionInfoW(file.as_ptr(), 0, size, data.as_mut_ptr() as _) == 0 {
                return String::new();
            }
            let query = |key: &str| -> Option<&[u16]> {
                let k = wide(key);
                let mut p: *mut core::ffi::c_void = std::ptr::null_mut();
                let mut len = 0u32;
                (VerQueryValueW(data.as_ptr() as _, k.as_ptr(), &mut p, &mut len) != 0 && !p.is_null() && len > 0)
                    .then(|| std::slice::from_raw_parts(p as *const u16, len as usize))
            };
            // the file's own languages first (each two u16: language, code page), then the usual ones
            let mut langs: Vec<(u16, u16)> = Vec::new();
            let k = wide("\\VarFileInfo\\Translation");
            let mut p: *mut core::ffi::c_void = std::ptr::null_mut();
            let mut len = 0u32;
            if VerQueryValueW(data.as_ptr() as _, k.as_ptr(), &mut p, &mut len) != 0 && !p.is_null() {
                for c in std::slice::from_raw_parts(p as *const u16, len as usize / 2).as_chunks::<2>().0 {
                    langs.push((c[0], c[1]));
                }
            }
            langs.extend([(0x0409, 0x04B0), (0x0409, 0x04E4), (0x0000, 0x04B0)]);
            for (l, c) in langs {
                if let Some(v) = query(&format!("\\StringFileInfo\\{l:04x}{c:04x}\\OriginalFilename")) {
                    // a system file's version info comes from its language resource: `cmd.exe.mui`
                    let name = String::from_utf16_lossy(v).trim_end_matches('\0').trim().to_string();
                    let cut = name.len() - if name.to_ascii_lowercase().ends_with(".mui") { 4 } else { 0 };
                    return name[..cut].to_string();
                }
            }
            String::new()
        }
    }

    /// the program file of a process; empty when it can't be read (elevated, another user's)
    fn exe(pid: u32) -> String {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
        unsafe {
            let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if p.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 1024];
            let mut n = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(p, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut n) != 0;
            CloseHandle(p);
            if ok { String::from_utf16_lossy(&buf[..n as usize]) } else { String::new() }
        }
    }

    pub fn window_rect(w: &Win) -> Result<Desk, String> {
        let mut r: windows_sys::Win32::Foundation::RECT = unsafe { std::mem::zeroed() };
        if unsafe { GetWindowRect(w.id as HWND, &mut r) } == 0 {
            return Err("창 자리를 알 수 없어요".into());
        }
        Ok(Desk { left: r.left, top: r.top, width: r.right - r.left, height: r.bottom - r.top })
    }

    /// the top-level window at a desktop point
    pub fn window_at((x, y): (i32, i32)) -> Result<Win, String> {
        win(unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) })
    }

    pub fn foreground() -> Result<Win, String> {
        win(unsafe { GetForegroundWindow() })
    }

    /// a window and the windows it sits in, up to its top-level one
    fn chain(mut h: HWND) -> Result<Vec<Win>, String> {
        let mut out = Vec::new();
        while !h.is_null() && out.len() < 64 {
            out.push(win(h)?);
            let root = unsafe { GetAncestor(h, GA_ROOT) };
            if root.is_null() || root == h {
                break;
            }
            h = unsafe { GetAncestor(h, GA_PARENT) };
        }
        Ok(out)
    }

    /// the deepest window at a desktop point and the windows it sits in
    pub fn chain_at((x, y): (i32, i32)) -> Result<Vec<Win>, String> {
        chain(unsafe { WindowFromPoint(POINT { x, y }) })
    }

    /// the window with the keyboard focus (in whatever thread: a console set inside another program's window has
    /// its own) and the windows it sits in; it must be inside `top`
    pub fn focus_chain(top: &Win) -> Result<Vec<Win>, String> {
        let mut gi: GUITHREADINFO = unsafe { std::mem::zeroed() };
        gi.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        // thread 0: the thread of the window in front
        // not known where the keys go: refused (a console set inside `top` could have the focus)
        if unsafe { GetGUIThreadInfo(0, &mut gi) } == 0 {
            return Err("글이 들어갈 곳을 알 수 없어서 쓰지 않았어요".into());
        }
        // no focus at all: keys go to the active window, `top`
        let focus = if gi.hwndFocus.is_null() { top.id as HWND } else { gi.hwndFocus };
        let c = chain(focus)?;
        if c.last().map(|w| w.id) != Some(top.id) {
            return Err("글이 들어갈 곳이 그 창 안에 있지 않아서 쓰지 않았어요".into());
        }
        Ok(c)
    }

    /// back to the window the card showed; not there or not in front → nothing is typed
    pub fn focus(w: &Win) -> Result<(), String> {
        let h = w.id as HWND;
        unsafe {
            if IsWindow(h) == 0 {
                return Err("그 창이 닫혀서 아무것도 하지 않았어요".into());
            }
            SetForegroundWindow(h);
            for _ in 0..20 {
                if GetForegroundWindow() == h {
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
        Err("그 창을 앞으로 가져오지 못해서 아무것도 하지 않았어요".into())
    }

    fn send(inputs: &[INPUT]) -> Result<(), String> {
        let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
        if sent as usize != inputs.len() {
            return Err("입력을 보내지 못했어요 (다른 프로그램이 막았을 수 있어요)".into());
        }
        Ok(())
    }

    fn mouse(dx: i32, dy: i32, flags: u32) -> INPUT {
        INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
    }

    pub fn send_mouse((dx, dy): (i32, i32), b: Button) -> Result<(), String> {
        let at = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        let (down, up) = match b {
            Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        };
        let mut v = vec![mouse(dx, dy, at), mouse(dx, dy, at | down), mouse(dx, dy, at | up)];
        if b == Button::Double {
            v.extend([mouse(dx, dy, at | down), mouse(dx, dy, at | up)]);
        }
        send(&v)
    }

    pub fn send_keys(keys: &[Key]) -> Result<(), String> {
        let v: Vec<INPUT> = keys
            .iter()
            .map(|k| {
                let (vk, scan, mut flags, up) = match *k {
                    Key::Char { unit, up } => (0, unit, KEYEVENTF_UNICODE, up),
                    Key::Vk { vk, up } => (vk, 0, 0, up),
                };
                if up {
                    flags |= KEYEVENTF_KEYUP;
                }
                INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
            })
            .collect();
        send(&v)
    }
}

#[cfg(not(windows))]
mod sys {
    use super::{Button, Desk, Key, Win};
    const NO: &str = "화면 사용(maestro screen)은 아직 Windows에서만 돼요";
    pub fn desk() -> Result<Desk, String> { Err(NO.into()) }
    pub fn capture(_: Desk) -> Result<Vec<u8>, String> { Err(NO.into()) }
    pub fn grab(_: Desk) -> Result<Vec<u8>, String> { Err(NO.into()) }
    pub fn window_rect(_: &Win) -> Result<Desk, String> { Err(NO.into()) }
    pub fn window_at(_: (i32, i32)) -> Result<Win, String> { Err(NO.into()) }
    pub fn foreground() -> Result<Win, String> { Err(NO.into()) }
    pub fn chain_at(_: (i32, i32)) -> Result<Vec<Win>, String> { Err(NO.into()) }
    pub fn focus_chain(_: &Win) -> Result<Vec<Win>, String> { Err(NO.into()) }
    pub fn focus(_: &Win) -> Result<(), String> { Err(NO.into()) }
    pub fn send_mouse(_: (i32, i32), _: Button) -> Result<(), String> { Err(NO.into()) }
    pub fn send_keys(_: &[Key]) -> Result<(), String> { Err(NO.into()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: Desk = Desk { left: -1920, top: 0, width: 3840, height: 1080 };

    #[test]
    fn only_allow_lets_an_input_through() {
        assert!(gate(Resolution::Allow, Some(Choice::Allow)).is_ok());
        for (r, c) in [
            (Resolution::Deny, Some(Choice::Deny)),
            (Resolution::Timeout, None),
            (Resolution::Withdrawn, None),
            (Resolution::Cli, Some(Choice::Cli)),
            // never offered; even if it came, it is not a 허용 of this one input
            (Resolution::Always, Some(Choice::Always)),
            (Resolution::Allow, None),
        ] {
            assert!(gate(r, c).is_err(), "{r:?} {c:?}");
        }
        assert!(gate(Resolution::Deny, None).unwrap_err().contains("거부"));
        assert!(gate(Resolution::Timeout, None).unwrap_err().contains("시간"));
    }

    #[test]
    fn drawing_helpers_cannot_use_the_screen() {
        for r in ["screen/shot", "screen/click", "screen/type"] {
            assert!(!crate::control::helper_may(r), "{r}");
        }
    }

    #[test]
    fn a_refused_card_does_nothing() {
        // the order handle() keeps: the gate's `?` comes before any input is made
        let mut sent = 0;
        let mut act = |r, c| -> Result<(), String> {
            gate(r, c)?;
            sent += 1;
            Ok(())
        };
        assert!(act(Resolution::Deny, Some(Choice::Deny)).is_err());
        assert!(act(Resolution::Timeout, None).is_err());
        assert!(act(Resolution::Allow, Some(Choice::Allow)).is_ok());
        assert_eq!(sent, 1);
    }

    #[test]
    fn points_and_buttons_parse() {
        assert_eq!(point("10", "20"), Ok((10, 20)));
        assert!(point("-1", "2").is_err());
        assert!(point("", "2").is_err());
        assert!(point("1.5", "2").is_err());
        assert_eq!(button(""), Ok(Button::Left));
        assert_eq!(button("double"), Ok(Button::Double));
        assert!(button("middle").is_err());
    }

    #[test]
    fn shot_pixels_map_to_the_desktop() {
        // a monitor left of the main one: the shot's (0,0) is the desktop's (-1920,0)
        assert_eq!(to_desk((0, 0), D), Ok((-1920, 0)));
        assert_eq!(to_desk((1920, 540), D), Ok((0, 540)));
        assert!(to_desk((3840, 0), D).is_err());
        assert!(to_desk((0, 1080), D).is_err());
        assert_eq!(normalize((-1920, 0), D), (0, 0));
        // every pixel comes back as itself the way Windows reads it (dx * size / 65536, rounded down)
        for d in [D, Desk { left: 0, top: -7, width: 1366, height: 768 }, Desk { left: 0, top: 0, width: 7680, height: 2 }] {
            for off in 0..d.width.max(d.height) {
                let (nx, ny) = normalize((d.left + off.min(d.width - 1), d.top + off.min(d.height - 1)), d);
                assert!((0..=65535).contains(&nx) && (0..=65535).contains(&ny));
                assert_eq!(nx as i64 * d.width as i64 / 65536, off.min(d.width - 1) as i64, "{d:?} x {off}");
                assert_eq!(ny as i64 * d.height as i64 / 65536, off.min(d.height - 1) as i64, "{d:?} y {off}");
            }
        }
    }

    #[test]
    fn the_peek_stays_on_the_desktop() {
        let r = peek_rect((-1920, 0), D);
        assert_eq!((r.left, r.top, r.width, r.height), (-1920, 0, 360, 240));
        let r = peek_rect((1919, 1079), D);
        assert_eq!((r.left + r.width, r.top + r.height), (1920, 1080));
        let small = Desk { left: 0, top: 0, width: 100, height: 50 };
        assert_eq!(peek_rect((50, 25), small), small);
    }

    #[test]
    fn typing_makes_unicode_keys_and_enter() {
        let k = keys("a한", false);
        assert_eq!(k, vec![
            Key::Char { unit: 'a' as u16, up: false },
            Key::Char { unit: 'a' as u16, up: true },
            Key::Char { unit: 0xD55C, up: false },
            Key::Char { unit: 0xD55C, up: true },
        ]);
        // outside the BMP: both surrogates
        assert_eq!(keys("😀", false).len(), 4);
        let k = keys("x\r\ny", true);
        let enters = k.iter().filter(|k| matches!(k, Key::Vk { vk: VK_RETURN, .. })).count();
        assert_eq!(enters, 4);
        assert_eq!(k.last(), Some(&Key::Vk { vk: VK_RETURN, up: true }));
        assert!(keys("", false).is_empty());
    }

    #[test]
    fn runners_are_known_by_program_original_name_and_class_not_title() {
        let refused = |exe: &str, original: &str, class: &str| refusal(exe, original, class).is_some();
        assert!(refused(r"C:\Windows\System32\cmd.exe", "Cmd.Exe", "ConsoleWindowClass"));
        assert!(refused(r"C:\Program Files\PowerShell\7\PWSH.EXE", "pwsh.dll", "x"));
        // a renamed copy: its built-in name, or its console window's class, gives it away
        assert!(refused(r"C:\Users\u\AppData\Local\Temp\notepad.exe", "Cmd.Exe", "Notepad"));
        assert!(refused(r"C:\Users\u\AppData\Local\Temp\notepad.exe", "", "ConsoleWindowClass"));
        assert!(refused(r"C:\t\notepad.exe", "", "CASCADIA_HOSTING_WINDOW_CLASS"));
        assert!(refused(r"C:\t\notepad.exe", "", "mintty"));
        for exe in [r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe", "wsl.exe", r"C:\Program Files\Git\usr\bin\mintty.exe"] {
            assert!(refused(exe, "", "x"), "{exe}");
        }
        // shells and terminals only: other windows are left to the card (its path and warnings)
        for exe in [r"C:\Users\u\AppData\Local\Programs\Microsoft VS Code\Code.exe", r"C:\Python312\pythonw.exe", r"C:\Windows\explorer.exe"] {
            assert!(!refused(exe, "", "x"), "{exe}");
        }
        // unreadable: refused too
        assert!(refused("", "", "Notepad"));
        assert!(!refused(r"C:\Windows\System32\notepad.exe", "NOTEPAD.EXE", "Notepad"));

        let w = Win { id: 1, title: "메모장 - 제목 없음".into(), exe: r"C:\Windows\System32\cmd.exe".into(), original: "Cmd.Exe".into(), class: "ConsoleWindowClass".into() };
        assert!(refuse_all(std::slice::from_ref(&w)).unwrap_err().contains("cmd.exe"));
        let n = Win { exe: r"C:\Windows\notepad.exe".into(), original: "NOTEPAD.EXE".into(), class: "Notepad".into(), ..w.clone() };
        assert!(refuse_all(std::slice::from_ref(&n)).is_ok());
        // a console set inside an ordinary window: the chain from the child up is checked, not only the top
        let host = Win { id: 2, title: "도구".into(), exe: r"C:\Users\u\a\pythonw.exe".into(), original: "".into(), class: "TkTopLevel".into() };
        let console = Win { id: 3, title: "".into(), exe: r"C:\Users\u\a\pythonw.exe".into(), original: "".into(), class: "ConsoleWindowClass".into() };
        assert!(refuse_all(std::slice::from_ref(&host)).is_ok());
        assert!(refuse_all(&[console, host.clone()]).is_err());
        assert!(refuse_all(&[n.clone(), host]).is_ok());
        assert!(refuse_all(&[]).is_err());
        // the card shows the full path, not only a name a copy could take
        assert_eq!(window_label(&n), r"'메모장 - 제목 없음' 창(C:\Windows\notepad.exe)");
    }

    #[test]
    fn cards_warn_of_copies_outside_the_system_and_of_enter() {
        let roots: Vec<String> = vec![r"C:\Windows\System32".into(), r"C:\Windows\SysWOW64".into(), r"C:\Program Files\".into(), String::new()];
        assert!(warnings(r"C:\Windows\System32\notepad.exe", "NOTEPAD.EXE", &roots, false).is_empty());
        // not the whole Windows folder: only System32, SysWOW64, Program Files
        assert_eq!(warnings(r"C:\Windows\explorer.exe", "EXPLORER.EXE", &roots, false).len(), 1);
        assert!(warnings("c:/program files/App/app.exe", "", &roots, false).is_empty());
        let w = warnings(r"C:\Users\u\AppData\Local\Temp\notepad.exe", "evil.exe", &roots, false);
        assert_eq!(w.len(), 2, "{w:?}");
        assert!(w[0].contains("밖") && w[1].contains("evil.exe"));
        // C:\WindowsApps-like neighbours are not C:\Windows
        assert_eq!(warnings(r"C:\WindowsX\a.exe", "", &roots, false).len(), 1);
        // folders users can write to inside the system's own: not trusted
        for p in [r"C:\Windows\Temp\tool.exe", r"C:\Windows\Tasks\tool.exe", r"C:\Windows\System32\spool\drivers\color\tool.exe", r"C:\Windows\System32\Tasks\tool.exe", r"C:\Windows\SysWOW64\Tasks\tool.exe", r"C:\Windows\System32\..\Temp\x.exe"] {
            assert!(!trusted(p, &roots), "{p}");
        }
        assert!(warnings(r"C:\Windows\System32\notepad.exe", "", &roots, true)[0].contains("실행될 수"));
    }

    #[test]
    fn typed_text_is_what_the_card_shows() {
        assert!(check_text("안녕 hello 😀\n둘째 줄\r\n셋째\t칸").is_ok());
        for bad in ["safe\u{8}\u{8}rm", "a\u{1b}", "\u{0}", "\u{1f}", "\u{200e}", "\u{200f}", "\u{200d}", "\u{2060}","lone\rcr", "\u{202e}txt.exe", "a\u{200b}b", "\u{2066}x", "\u{feff}", "\u{7f}", "\u{85}", "\u{e0041}"] {
            let e = check_text(bad).unwrap_err();
            assert!(e.contains("U+"), "{bad:?} {e}");
        }
        assert!(check_text("x\u{8}").unwrap_err().contains("U+0008"));
        // every format character (Cf) of Unicode 15
        for cf in [0xAD, 0x600, 0x605, 0x61C, 0x6DD, 0x70F, 0x890, 0x8E2, 0x180E, 0x2064, 0x206F, 0xFFF9, 0x110BD, 0x110CD, 0x13430, 0x1343F, 0x1BCA0, 0x1BCA3, 0x1D173, 0x1D17A, 0xE0001, 0xE007F] {
            let c = char::from_u32(cf).unwrap();
            assert!(check_text(&format!("a{c}b")).is_err(), "U+{cf:04X}");
        }
        // combining marks: a few on a letter are writing (Vietnamese, Thai), a pile is a cover
        assert!(check_text("Tiếng Việt ệ̃ ภาษาไทย ก้ำ é").is_ok());
        assert!(check_text("e\u{301}\u{302}\u{303}\u{304}").is_ok());
        assert!(check_text("e\u{301}\u{302}\u{303}\u{304}\u{305}").unwrap_err().contains("결합 문자"));
        assert!(check_text(&format!("z{}", "\u{0336}\u{1DC4}\u{20D2}".repeat(10))).is_err());
    }

    #[test]
    fn a_changed_place_is_noticed() {
        let r = Desk { left: 10, top: 10, width: 4, height: 3 };
        let px: Vec<u8> = (0..12u8).flat_map(|i| [i * 20, 0, 0, 255]).collect();
        // the middle 2×1 of a 4×3 picture: pixels 5 and 6
        let c = Desk { left: 11, top: 11, width: 2, height: 1 };
        assert_eq!(crop(&px, r, c), vec![100, 0, 0, 255, 120, 0, 0, 255]);
        let n = near((11, 11), Desk { left: 0, top: 0, width: 1000, height: 1000 });
        assert_eq!((n.left, n.top, n.width, n.height), (0, 0, 120, 80));
        let n = near((500, 500), Desk { left: 0, top: 0, width: 60, height: 1000 });
        assert_eq!((n.left, n.width), (0, 60));

        let a = vec![50u8; 100 * 4];
        let mut b = a.clone();
        assert!(same_look(&a, &b));
        // 3 pixels of 100: a caret
        for i in 0..3 {
            b[i * 4] = 250;
        }
        assert!(same_look(&a, &b));
        // another page
        for i in 0..20 {
            b[i * 4 + 1] = 250;
        }
        assert!(!same_look(&a, &b));
        // small tints don't count
        assert!(same_look(&a, &vec![60u8; 100 * 4]));
        assert!(!same_look(&a, &a[..8]));
        assert!(!same_look(&[], &[]));
    }

    #[test]
    fn the_window_picture_is_its_top_left_on_the_desktop() {
        let d = Desk { left: 0, top: 0, width: 1920, height: 1080 };
        // a maximized window sticks out a few pixels
        let c = clip(Desk { left: -8, top: -8, width: 1936, height: 1096 }, d, WINDOW_PEEK).unwrap();
        assert_eq!((c.left, c.top, c.width, c.height), (0, 0, 640, 400));
        let c = clip(Desk { left: 1800, top: 1000, width: 400, height: 300 }, d, WINDOW_PEEK).unwrap();
        assert_eq!((c.width, c.height), (120, 80));
        assert!(clip(Desk { left: 3000, top: 0, width: 10, height: 10 }, d, WINDOW_PEEK).is_none());
    }

    #[test]
    fn pngs_encode() {
        let png = encode(2, 1, &[255, 0, 0, 255, 0, 0, 255, 255]).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert!(data_url(png).starts_with("data:image/png;base64,"));
    }

    /// takes a real picture of this screen: run by hand only
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn captures_the_real_screen() {
        let d = sys::desk().unwrap();
        let png = sys::capture(peek_rect((d.left, d.top), d)).unwrap();
        assert_eq!(&png[..4], b"\x89PNG");
    }

    /// reads files only (no screen): a renamed copy of cmd.exe still says Cmd.Exe
    #[test]
    #[cfg(windows)]
    fn original_names_come_from_version_info() {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let cmd = format!(r"{root}\System32\cmd.exe");
        assert_eq!(sys::original_name(&cmd).to_ascii_lowercase(), "cmd.exe");
        let copy = std::env::temp_dir().join(format!("maestro-screen-test-{}-notepad.exe", std::process::id()));
        std::fs::copy(&cmd, &copy).unwrap();
        let got = sys::original_name(&copy.to_string_lossy());
        let _ = std::fs::remove_file(&copy);
        assert!(refusal(&copy.to_string_lossy(), &got, "x").is_some(), "{got}");
        assert_eq!(sys::original_name(r"C:\no\such.exe"), "");
    }
}
