//! macOS's menu bar (docs/features/ui/macos.md "메뉴 막대"): the app, 편집, 보기, 윈도우 menus a Mac app has, so ⌘C /
//! ⌘V / ⌘X / ⌘A / ⌘Z, ⌘H, ⌘M and ⌘Q work as on any Mac. Only macOS gets it (main.rs); other OSes have no menu bar.
//!
//! Tauri's own default menu has the same items, but its 종료 ends the app at once (NSApp terminate), past the
//! "일하는 에이전트가 있어요" question closing the main window asks. Here 종료 is the app's own item: it closes the
//! main window, which goes through that question (main.rs `CloseRequested`).
//!
//! 윈도우 닫기 (⌘W) is the app's own item too: it closes a pop-out window (`ws-N`), and does nothing in the main
//! window, whose close ends the app (a habit of ⌘W for "close tab" must not quit Maestro).
//!
//! The menu is plain data first (`spec`), so its layout is tested on every OS; `build` turns it into Tauri's menu.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Runtime};

/// The id of the app's own 종료 item.
pub const QUIT_ID: &str = "maestro-quit";
/// The id of the app's own 윈도우 닫기 item.
pub const CLOSE_ID: &str = "maestro-close-window";

/// One entry of a menu.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Item {
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    /// the app's 종료 (`QUIT_ID`, ⌘Q), not the OS's
    Quit,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    Fullscreen,
    Minimize,
    Zoom,
    /// the app's 윈도우 닫기 (`CLOSE_ID`, ⌘W): pop-out windows only (`closes_on_cmd_w`)
    CloseWindow,
    Separator,
}

/// The menus, left to right: a title (the first one, the app's, shows as the app's name) and its items.
pub fn spec(app_name: &str) -> Vec<(String, Vec<Item>)> {
    use Item::*;
    vec![
        (app_name.to_string(), vec![About, Separator, Services, Separator, Hide, HideOthers, ShowAll, Separator, Quit]),
        ("편집".into(), vec![Undo, Redo, Separator, Cut, Copy, Paste, SelectAll]),
        ("보기".into(), vec![Fullscreen]),
        ("윈도우".into(), vec![Minimize, Zoom, Separator, CloseWindow]),
    ]
}

/// The item's text as macOS's Korean menus word it.
pub fn label(item: Item, app_name: &str) -> String {
    use Item::*;
    match item {
        About => format!("{app_name}에 관하여"),
        Services => "서비스".into(),
        Hide => format!("{app_name} 가리기"),
        HideOthers => "기타 가리기".into(),
        ShowAll => "모두 보기".into(),
        Quit => format!("{app_name} 종료"),
        Undo => "실행 취소".into(),
        Redo => "실행 복귀".into(),
        Cut => "오려두기".into(),
        Copy => "복사하기".into(),
        Paste => "붙여넣기".into(),
        SelectAll => "전체 선택".into(),
        Fullscreen => "전체 화면 시작".into(),
        Minimize => "최소화".into(),
        Zoom => "확대/축소".into(),
        CloseWindow => "윈도우 닫기".into(),
        Separator => String::new(),
    }
}

fn item<R: Runtime>(app: &AppHandle<R>, it: Item, name: &str) -> tauri::Result<Box<dyn tauri::menu::IsMenuItem<R>>> {
    use Item::*;
    let text = label(it, name);
    let t = Some(text.as_str());
    Ok(match it {
        About => Box::new(PredefinedMenuItem::about(app, t, None)?),
        Services => Box::new(PredefinedMenuItem::services(app, t)?),
        Hide => Box::new(PredefinedMenuItem::hide(app, t)?),
        HideOthers => Box::new(PredefinedMenuItem::hide_others(app, t)?),
        ShowAll => Box::new(PredefinedMenuItem::show_all(app, t)?),
        Quit => Box::new(MenuItem::with_id(app, QUIT_ID, &text, true, Some("CmdOrCtrl+Q"))?),
        Undo => Box::new(PredefinedMenuItem::undo(app, t)?),
        Redo => Box::new(PredefinedMenuItem::redo(app, t)?),
        Cut => Box::new(PredefinedMenuItem::cut(app, t)?),
        Copy => Box::new(PredefinedMenuItem::copy(app, t)?),
        Paste => Box::new(PredefinedMenuItem::paste(app, t)?),
        SelectAll => Box::new(PredefinedMenuItem::select_all(app, t)?),
        Fullscreen => Box::new(PredefinedMenuItem::fullscreen(app, t)?),
        Minimize => Box::new(PredefinedMenuItem::minimize(app, t)?),
        Zoom => Box::new(PredefinedMenuItem::maximize(app, t)?),
        CloseWindow => Box::new(MenuItem::with_id(app, CLOSE_ID, &text, true, Some("CmdOrCtrl+W"))?),
        Separator => Box::new(PredefinedMenuItem::separator(app)?),
    })
}

/// The menu bar from `spec`.
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let menu = Menu::new(app)?;
    for (title, items) in spec(&name) {
        let boxed = items.into_iter().map(|it| item(app, it, &name)).collect::<tauri::Result<Vec<_>>>()?;
        let refs: Vec<&dyn tauri::menu::IsMenuItem<R>> = boxed.iter().map(|b| b.as_ref()).collect();
        menu.append(&Submenu::with_items(app, &title, true, &refs)?)?;
    }
    Ok(menu)
}

/// Whether ⌘W closes the window labelled `label`: a pop-out (`ws-N`) yes; the main window no (closing it ends the app).
pub fn closes_on_cmd_w(label: &str) -> bool {
    label.starts_with("ws-")
}

/// A menu item was chosen: 종료 closes the main window (which asks first while agents work, and ends the app);
/// 윈도우 닫기 closes the focused pop-out window.
pub fn on_event<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if id == CLOSE_ID {
        let focused = app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false));
        if let Some(w) = focused.filter(|w| closes_on_cmd_w(w.label())) {
            let _ = w.close();
        }
        return;
    }
    if id == QUIT_ID {
        match app.get_webview_window("main") {
            Some(w) => {
                let _ = w.close();
            }
            None => app.exit(0),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_menus_a_mac_app_has() {
        let s = spec("Maestro");
        let titles: Vec<&str> = s.iter().map(|(t, _)| t.as_str()).collect();
        assert_eq!(titles, ["Maestro", "편집", "보기", "윈도우"]);
        let all: Vec<Item> = s.iter().flat_map(|(_, i)| i.iter().copied()).collect();
        // the editing keys (⌘Z ⌘⇧Z ⌘X ⌘C ⌘V ⌘A), ⌘H, ⌘M, ⌘W and ⌘Q
        for it in [Item::Undo, Item::Redo, Item::Cut, Item::Copy, Item::Paste, Item::SelectAll, Item::Hide, Item::Minimize, Item::CloseWindow, Item::Quit] {
            assert_eq!(all.iter().filter(|x| **x == it).count(), 1, "{it:?}");
        }
        // 종료 is the last item of the app's menu
        assert_eq!(s[0].1.last(), Some(&Item::Quit));
    }

    #[test]
    fn cmd_w_closes_pop_outs_but_never_the_main_window() {
        assert!(!closes_on_cmd_w("main"));
        assert!(closes_on_cmd_w("ws-1"));
        assert!(closes_on_cmd_w("ws-12"));
        assert!(!closes_on_cmd_w(""));
    }

    #[test]
    fn every_item_has_words_but_the_line() {
        for (_, items) in spec("Maestro") {
            for it in items {
                assert_eq!(label(it, "Maestro").is_empty(), it == Item::Separator, "{it:?}");
            }
        }
        assert_eq!(label(Item::Quit, "Maestro"), "Maestro 종료");
    }
}
