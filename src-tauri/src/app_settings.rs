//! The user settings a `maestro settings get|set` call may read and change (docs/features/ui/util-chat.md).
//! The settings themselves live in the window (src/settings.ts, `useSettings`): a `set` is checked here and sent to
//! the window as `maestro://settings-set`, which applies it at once; the window sends a copy of every change back
//! (`settings_mirror`), which is what `get` reads. Each key is the field's name in `Prefs`.
//!
//! One block per settings page; `all()` puts them together. Another feature adds its own block and one line in `all()`.

use serde_json::{json, Value};
use std::sync::Mutex;

#[derive(Debug, Clone, Copy)]
pub enum Kind {
    /// one of these words
    Choice(&'static [&'static str]),
    Bool,
    /// one of these numbers
    Number(&'static [i64]),
    /// any text (a device's name, a URL, words one per line); may be empty
    Text,
    /// "auto" or an agent id of the catalog (catalog.rs)
    Agent,
}

#[derive(Debug, Clone, Copy)]
pub struct Setting {
    pub key: &'static str,
    pub kind: Kind,
    pub help: &'static str,
}

const fn s(key: &'static str, kind: Kind, help: &'static str) -> Setting {
    Setting { key, kind, help }
}
use Kind::{Agent, Bool, Choice, Number, Text};

/// 설정 → 모양
const LOOK: &[Setting] = &[
    s("theme", Choice(&["graphite", "default", "dark", "mocha", "light", "ivory", "stone"]), "테마 (graphite 그래파이트, default 블랙, dark 다크 블루, mocha 모카, light 라이트, ivory 아이보리, stone 스톤; 내 팔레트는 custom:<id>)"),
    s("invert", Bool, "색상 반전"),
    s("panelStyle", Choice(&["cards", "lines", "full"]), "패널 배치 (cards 분리, lines 통합, full 와이드)"),
    s("motion", Bool, "움직임"),
    s("speed", Choice(&["fast", "normal", "slow"]), "움직임 속도"),
    s("easing", Choice(&["standard", "smooth", "bouncy", "linear"]), "움직임 느낌"),
    s("sidebarDensity", Choice(&["two", "one"]), "사이드바 줄 (two 두 줄, one 한 줄)"),
    s("showBareWorktrees", Bool, "에이전트 없는 워크트리도 사이드바에"),
];

/// 설정 → 캔버스
const CANVAS: &[Setting] = &[
    s("canvasBg", Choice(&["dots", "lines", "cross", "none"]), "캔버스 배경 무늬"),
    s("canvasGap", Number(&[12, 24, 48, 96]), "배경 무늬 간격 (px)"),
    s("edgeShape", Choice(&["step", "straight", "curve"]), "연결선 모양"),
    s("lineLabels", Choice(&["always", "selected"]), "연결선 이름 보이기"),
    s("canvasFollow", Bool, "에이전트가 그린 곳으로 화면이 따라가기"),
    s("guideMode", Choice(&["auto", "manual"]), "그림 넘기기 (auto 바로, manual 눌러서)"),
    s("guideSeconds", Number(&[2, 4, 6, 10]), "설명이 머무는 시간 (초)"),
];

/// 설정 → 채팅
const CHAT: &[Setting] = &[
    s("chatFont", Choice(&["default", "system", "serif", "mono"]), "채팅 글꼴"),
    s("chatSize", Choice(&["sm", "md", "lg"]), "채팅 글자 크기"),
    s("chatLeading", Choice(&["tight", "normal", "loose"]), "채팅 줄 간격"),
    s("chatWidth", Choice(&["narrow", "normal", "wide"]), "채팅 폭"),
    s("chatBubble", Choice(&["narrow", "normal", "wide"]), "내 말풍선 폭"),
];

/// 설정 → 에이전트, 터미널, 알림
const AGENTS: &[Setting] = &[
    s("agentView", Choice(&["chat", "cli"]), "에이전트 보기 (chat 채팅, cli 터미널)"),
    s("agentLayout", Choice(&["full", "canvas"]), "에이전트 탭이 여는 화면"),
    s("maestroLayout", Choice(&["full", "canvas"]), "Maestro 탭이 여는 화면"),
    s("defaultAgent", Agent, "새 에이전트의 기본 에이전트 (auto: 쓸 수 있는 첫 에이전트). 유틸 채팅 도우미도 이걸로 돌아요"),
    s("defaultPermission", Choice(&["default", "acceptEdits", "auto", "bypassPermissions", "plan"]), "새 에이전트의 권한 (default 매번 묻기, acceptEdits 파일 수정 자동 허용, auto 자동 판단, bypassPermissions 모두 허용, plan 계획만)"),
    s("defaultAuto", Bool, "새 에이전트의 auto"),
    s("awayMinutes", Number(&[0, 5, 15, 60]), "떠난 프로젝트의 쉬는 에이전트 끄기 (분, 0 끄지 않음)"),
    s("osNotify", Choice(&["all", "waiting", "off"]), "OS 알림"),
    s("termPlace", Choice(&["side", "center"]), "새 터미널 위치 (side 유틸 패널, center 탭)"),
    s("termOpen", Choice(&["util", "tab"]), "터미널 카드가 여는 곳"),
    s("termClose", Choice(&["tab", "end"]), "터미널 탭 닫기 (tab 탭만, end 터미널 종료)"),
    s("utilDock", Choice(&["right", "bottom"]), "유틸 패널 위치"),
];

/// 설정 → 편집기
const EDITOR: &[Setting] = &[
    s("autoSave", Bool, "자동 저장"),
    s("editorWrap", Bool, "줄 바꿈"),
    s("editorFontSize", Number(&[11, 12, 13, 14, 15, 16, 18]), "편집기 글자 크기 (px)"),
    s("editorLineNumbers", Bool, "줄 번호"),
    s("editorMinimap", Bool, "미니맵"),
    s("editorWhitespace", Choice(&["selection", "all", "none"]), "공백 표시"),
    s("fileIcons", Choice(&["material", "material-plain", "vscode", "vscode-plain", "off"]), "파일 아이콘"),
    s("fileSort", Choice(&["name", "type", "modified", "mixed"]), "파일 정렬"),
    s("showHidden", Bool, "숨김 파일 보이기"),
    s("showIgnored", Bool, ".gitignore 파일 보이기"),
];

/// 설정 → 음성 (docs/features/ui/voice-input.md): kept in the window's own `maestro.voice` store, which
/// settingsBridge.ts routes `voice.*` to. The cloud transcription key is not a setting: never read back, so never
/// in `get`.
const VOICE: &[Setting] = &[
    s("voice.enabled", Bool, "받아쓰기"),
    s("voice.device", Text, "마이크 이름 (--value \"\"로 비우면 기본 마이크)"),
    s("voice.silence", Number(&[30, 60, 120, 0]), "침묵 후 멈춤 (초, 0 끔)"),
    s("voice.mode", Choice(&["toggle", "hold", "auto"]), "단축키 모드 (toggle 토글, hold 누르고 있기, auto 자동)"),
    s("voice.lang", Choice(&["ko", "en", "ja", "zh", "auto"]), "받아쓰기 언어"),
    s("voice.model", Choice(&["sensevoice", "whisper-tiny", "parakeet", "cloud"]), "음성 모델 (받은 것만 쓸 수 있어요)"),
    s("voice.cleanup", Bool, "AI 정리 (받아쓴 말을 보조 모델에 보내 다듬어요)"),
    s("voice.vocab", Text, "어휘 (줄마다 하나, 클라우드 전사의 힌트)"),
    s("voice.cloudUrl", Text, "OpenAI 호환 전사 주소"),
    s("voice.cloudModel", Text, "전사 모델 (--value \"\"로 비우면 whisper-1)"),
];

/// Every key `maestro settings` knows, in the order `--help` lists them.
pub fn all() -> impl Iterator<Item = &'static Setting> {
    [LOOK, CANVAS, CHAT, AGENTS, EDITOR, VOICE].into_iter().flatten()
}

pub fn find(key: &str) -> Option<&'static Setting> {
    all().find(|s| s.key.eq_ignore_ascii_case(key))
}

/// What `--help` shows for a key: its values and what it is.
pub fn usage(s: &Setting) -> String {
    let values = match s.kind {
        Choice(v) => v.join("|"),
        Bool => "true|false".into(),
        Number(v) => v.iter().map(|n| n.to_string()).collect::<Vec<_>>().join("|"),
        Text => "<글>".into(),
        Agent => std::iter::once("auto").chain(agent_ids()).collect::<Vec<_>>().join("|"),
    };
    format!("{values}  {}", s.help)
}

/// `value` as the setting takes it (a word, true/false, a number), or why it isn't one of its values.
pub fn check(key: &str, value: &str) -> Result<(&'static str, Value), String> {
    let s = find(key).ok_or_else(|| format!("모르는 설정이에요: {key} (`maestro settings --help`)"))?;
    let value = value.trim();
    let bad = || format!("{}: '{value}'는 쓸 수 없어요. 가능한 값: {}", s.key, usage(s));
    let v = match s.kind {
        // a custom palette of the user's is named custom:<id>; the window falls back to the default if it is gone
        Choice(_) if s.key == "theme" && value.starts_with("custom:") && value.len() > 7 => json!(value),
        Choice(vs) => json!(vs.iter().find(|v| v.eq_ignore_ascii_case(value)).ok_or_else(bad)?),
        Bool => json!(match value.to_ascii_lowercase().as_str() {
            "true" | "on" | "1" | "yes" => true,
            "false" | "off" | "0" | "no" => false,
            _ => return Err(bad()),
        }),
        Number(ns) => json!(value.parse::<i64>().ok().filter(|n| ns.contains(n)).ok_or_else(bad)?),
        Text => json!(value),
        Agent => json!(std::iter::once("auto").chain(agent_ids()).find(|v| v.eq_ignore_ascii_case(value)).ok_or_else(bad)?),
    };
    Ok((s.key, v))
}

/// Keys that decide what new agents may do (their kind, their permission, auto answering for the user): set only by the 유틸 채팅's assistant,
/// which the user drives, never by a project agent (it could raise the permission of the agents made after it).
/// Also the voice keys that send the user's words or voice off this computer (AI 정리 to the assistant model, the
/// model — "cloud" sends the voice and the cloud key —, the cloud transcription server and its model): a project agent could otherwise turn them on, or point them at its
/// own server, without the user knowing (docs/features/ui/voice-input.md).
pub fn only_assistant(key: &str) -> bool {
    matches!(key, "defaultAgent" | "defaultPermission" | "defaultAuto" | "voice.cleanup" | "voice.model" | "voice.cloudUrl" | "voice.cloudModel")
}

/// The agents that can run as one (catalog.rs), by id.
pub fn agent_ids() -> impl Iterator<Item = &'static str> {
    crate::catalog::AGENTS.iter().filter(|d| d.launchable()).map(|d| d.id)
}

/// The window's settings as it last sent them (`settings_mirror`): what `get` reads.
static MIRROR: Mutex<Option<Value>> = Mutex::new(None);

pub fn mirror(prefs: Value) {
    *MIRROR.lock().unwrap_or_else(|e| e.into_inner()) = Some(prefs);
}

/// The known keys' values now (only `key`'s when given); Err before the window sent any.
pub fn get(key: Option<&str>) -> Result<Value, String> {
    let m = MIRROR.lock().unwrap_or_else(|e| e.into_inner());
    let prefs = m.as_ref().ok_or("앱 창이 아직 설정을 보내지 않았어요. 잠시 뒤 다시 해 보세요")?;
    match key {
        Some(k) => {
            let s = find(k).ok_or_else(|| format!("모르는 설정이에요: {k} (`maestro settings --help`)"))?;
            Ok(json!({ s.key: prefs[s.key] }))
        }
        None => Ok(Value::Object(all().map(|s| (s.key.to_string(), prefs[s.key].clone())).collect())),
    }
}

/// Any field of the window's settings as it last sent them (also ones `maestro settings` has no key for:
/// `agentModels`, `customThemes`, `projectIcons`); Err before the window sent any.
pub fn raw(field: &str) -> Result<Value, String> {
    let m = MIRROR.lock().unwrap_or_else(|e| e.into_inner());
    Ok(m.as_ref().ok_or("앱 창이 아직 설정을 보내지 않았어요. 잠시 뒤 다시 해 보세요")?[field].clone())
}

/// `theme` by one of the user's palettes' names (`customThemes`): its `custom:<id>`. None: no palette by that name.
pub fn palette_by_name(themes: &Value, name: &str) -> Option<String> {
    themes.as_array()?.iter().find(|t| t["name"].as_str().is_some_and(|n| n.trim().eq_ignore_ascii_case(name.trim()))).and_then(|t| t["id"].as_str()).map(|id| format!("custom:{id}"))
}

/// A `#rrggbb` colour, lower-cased; Err otherwise.
pub fn hex(s: &str) -> Result<String, String> {
    let ok = s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit());
    if ok { Ok(s.to_ascii_lowercase()) } else { Err(format!("색은 #rrggbb 로 써요: {s}")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_values_by_kind() {
        assert_eq!(check("theme", "Light").unwrap(), ("theme", json!("light")));
        assert_eq!(check("theme", "custom:abc").unwrap().1, json!("custom:abc"));
        assert!(check("theme", "forest").is_err());
        assert_eq!(check("motion", "off").unwrap().1, json!(false));
        assert_eq!(check("canvasGap", "48").unwrap().1, json!(48));
        assert!(check("canvasGap", "50").is_err());
        assert!(check("nope", "1").is_err());
    }

    #[test]
    fn voice_keys_take_text_and_never_the_cloud_key() {
        assert_eq!(check("voice.vocab", " useEffect\nPR ").unwrap(), ("voice.vocab", json!("useEffect\nPR")));
        assert_eq!(check("VOICE.cloudUrl", "https://x/v1").unwrap().0, "voice.cloudUrl");
        assert_eq!(check("voice.silence", "0").unwrap().1, json!(0));
        assert!(check("voice.mode", "push").is_err());
        assert!(all().all(|s| !s.key.to_ascii_lowercase().contains("key")));
        mirror(json!({ "voice.lang": "ko", "voice.cloudKey": "sk-secret" }));
        assert!(!get(None).unwrap().to_string().contains("sk-secret"));
        assert!(get(Some("voice.cloudKey")).is_err());
        // what sends the user's words away is the assistant's to set, not a project agent's
        assert!(only_assistant("voice.cleanup") && only_assistant("voice.cloudUrl") && only_assistant("voice.cloudModel") && only_assistant("voice.model") && !only_assistant("voice.lang"));
    }

    #[test]
    fn agents_palettes_and_colours() {
        assert_eq!(check("defaultAgent", "Codex").unwrap().1, json!("codex"));
        assert_eq!(check("defaultAgent", "auto").unwrap().1, json!("auto"));
        assert!(only_assistant("defaultPermission") && only_assistant("defaultAgent") && only_assistant("defaultAuto") && !only_assistant("theme"));
        assert!(check("defaultAgent", "nope").is_err());
        let themes = json!([{ "id": "a1", "name": "바다" }, { "id": "b2", "name": "Forest" }]);
        assert_eq!(palette_by_name(&themes, "forest").as_deref(), Some("custom:b2"));
        assert_eq!(palette_by_name(&themes, "숲"), None);
        assert_eq!(hex("#A0b1C2").unwrap(), "#a0b1c2");
        assert!(hex("a0b1c2").is_err() && hex("#a0b1cz").is_err());
    }

    #[test]
    fn keys_are_unique() {
        let keys: Vec<_> = all().map(|s| s.key).collect();
        let mut d = keys.clone();
        d.sort();
        d.dedup();
        assert_eq!(keys.len(), d.len());
    }

    #[test]
    fn get_reads_the_mirror() {
        mirror(json!({ "theme": "light", "other": 1 }));
        assert_eq!(get(Some("theme")).unwrap(), json!({ "theme": "light" }));
        assert!(get(None).unwrap().get("other").is_none());
    }
}
