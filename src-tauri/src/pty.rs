//! The PTY runtime: a CLI's real TUI in a pseudo-terminal.
//! - CLI view: that terminal, as is ("pty://data", `Terminal`).
//! - Chat view: the CLI's transcript on disk read as common events (`LiveTail`); prompts are pasted into the TUI.
//! So both views share one process and one conversation. Setup terminals (settings → install / login) are the
//! same runtime without a transcript.
//! - Where the process runs is a `PtyHost` (issue #72, step 3): the daemon's (daemon_link.rs) while the app is
//!   connected to it, else this app's own (`LocalPty`). Either way the output comes here in 16 ms batches and is read
//!   the same way; only the process itself lives elsewhere.

use crate::agent::host_session_env;
use crate::catalog;
use crate::runtime::{LaunchFailure, Prompt, PtySnapshot, Readiness, Runtime, Sent, Terminal, ToolMatch};
use crate::stream;
use crate::transcript::LiveTail;
use crate::tui_wait::{Signal, Watch};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use crate::ptyproc::{contains, EnvOp, SpawnReq};
use crate::sink::{EmitExt as _, Sink};
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, Instant};

const SCROLLBACK_MAX: usize = 1024 * 1024;
const TAIL_EVERY: Duration = Duration::from_millis(250);
const STARTUP_LIMIT: Duration = Duration::from_secs(45);

/// Event "pty://data". `seq` = total bytes so far, so a freshly mounted terminal can drop live batches its
/// scrollback snapshot already holds. `epoch` = which PTY under this key: a new process starts over.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PtyData {
    worktree_path: String,
    data_b64: String,
    seq: u64,
    epoch: u64,
}

/// Event "pty://exit": the process under this key ended, with its exit code. Settings' setup terminals close
/// themselves on 0 (an install or login that finished) and stay open on anything else, so the error can be read.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PtyExit {
    worktree_path: String,
    code: u32,
}

#[derive(Default)]
pub struct Scrollback {
    pub buf: Vec<u8>,
    pub total: u64,
    last: Option<Instant>,
    /// Some(asks_trust) once the TUI has drawn and gone quiet; decided once, so later chat text
    /// that happens to say "trust" can't block sending. Failures aren't kept: a retry looks again.
    ready: Option<bool>,
    /// absolute byte offset; the trust-prompt and login checks only look at output after it
    mark: u64,
    /// a login screen was reported and `mark` moved past it: until new output comes, it's still showing
    login_shown: bool,
    /// the TUI turned on bracketed paste (`ESC[?2004h`), i.e. its input is up. Startup has multi-second
    /// silent gaps before that, so silence alone doesn't mean ready.
    input_on: bool,
    /// started on an existing session (`--resume`, `--conversation`): the TUI redraws the old conversation,
    /// which may itself mention logging in
    pub resumed: bool,
    /// absolute byte offset; the picker check (`picker_tail`) only looks at output after it: moved past a prompt
    /// just pasted, a picker already reported and answered, the startup screens
    picker_mark: u64,
    /// `accept_trust` answered the dialog: the redraw its keys cause (still naming the choices) is no new question
    trust_answered: bool,
    /// Claude's bypass-mode warning (`bypass_warning`) was reported and `mark` moved past it: it's still showing until
    /// the new output shows the TUI went on (its REPL prompt, or more text than a redraw of the warning leaves)
    bypass_shown: bool,
    /// Claude Code, in any permission mode: a startup dialog (the bypass warning, a project's MCP server to approve) may
    /// come after a pause with input already up, so it's ready only once its own REPL prompt (`repl_prompt`) is drawn
    /// after `mark`
    pub needs_prompt: bool,
    /// Codex's TUI (`PtyRuntime::codex_screens`): a screen it puts up before its composer (hooks to review, a
    /// folder to trust, a model to pick) is a startup dialog, never ready (`codex_dialog_up`)
    pub codex: bool,
    /// (`needs_prompt` only) the REPL's prompt was drawn since `mark` with no select dialog after it (`repl_prompt`) and
    /// no bypass warning up: kept by `push` after that prompt leaves the 8 KB looked at (an animating screen), reset
    /// when a dialog is drawn later and whenever `mark` moves (`move_mark`)
    prompt_seen: bool,
    /// (`needs_prompt` only) another startup dialog was up since `mark` (`dialog_state`) and no prompt drawn after it:
    /// kept by `push` the same way, so output that pushes the dialog out of the 8 KB doesn't hide it
    dialog_seen: bool,
    /// (`needs_prompt` only) Claude runs in its screen-reader mode: it printed "[Screen Reader Mode: on …]" before its
    /// welcome line ("Claude Code v…"), where a resumed conversation that quotes it can't be. Its prompt is then also a
    /// row with only "$" (`sr_prompt`)
    screen_reader: bool,
    /// (`needs_prompt` only) the start of the output was looked at for that line: once the welcome line is drawn (or
    /// 4 KB came), later output is no start-up line
    sr_checked: bool,
}

const PASTE_ON: &[u8] = b"\x1b[?2004h";
const PASTE_OFF: &[u8] = b"\x1b[?2004l";


/// The marks in front of a picker's highlighted choice. Claude's assistant messages start with `●` on Windows, so
/// for Claude only its own pointer counts. `>` never does: TUIs show past prompts as `> …`.
const PICKER_GLYPHS: &[char] = &['❯', '›', '●', '◉', '▸', '▶', '→'];
const CLAUDE_PICKER_GLYPHS: &[char] = &['❯'];
/// Box borders and padding around a line in a TUI dialog.
const LINE_FRAME: &[char] = &[' ', '\u{a0}', '│', '┃', '|', '╭', '╰', '─'];
const ANSWER_WORDS: [&str; 9] = ["yes", "no", "allow", "deny", "reject", "approve", "proceed", "don't ask", "cancel"];

/// The marks that count as a picker's pointer for this agent (`picker_shown`).
pub(crate) fn picker_glyphs(adapter_id: &str) -> &'static [char] {
    if adapter_id == "claude-code" {
        CLAUDE_PICKER_GLYPHS
    } else {
        PICKER_GLYPHS
    }
}

/// `[glyph] N. text` or `[glyph] N) text` with N in 1..=9: (N, has a glyph, text).
fn option_line<'a>(line: &'a str, glyphs: &[char]) -> Option<(u32, bool, &'a str)> {
    let (glyph, rest) = match line.chars().next() {
        Some(c) if glyphs.contains(&c) => (true, line[c.len_utf8()..].trim_start()),
        _ => (false, line),
    };
    let n = rest.chars().next()?.to_digit(10).filter(|n| (1..=9).contains(n))?;
    let after = &rest[1..];
    let after = after.strip_prefix('.').or_else(|| after.strip_prefix(')'))?;
    let text = after.trim();
    (after.starts_with(char::is_whitespace) && !text.is_empty()).then_some((n, glyph, text))
}

/// An option's text says what a permission answer says ("Yes, and don't ask again", "No, tell it what to do").
fn answer_worded(text: &str) -> bool {
    let t = text.to_lowercase();
    let words: Vec<&str> = t.split(|c: char| !c.is_alphanumeric() && c != '\'').filter(|w| !w.is_empty()).collect();
    ANSWER_WORDS.iter().any(|a| if a.contains(' ') { t.contains(a) } else { words.contains(a) })
}

/// The end of the TUI's output shows a numbered picker waiting for a choice: options 1 and 2 in a row, one of them
/// pointed at with `glyphs`, and either an answer word in an option or a question right above option 1.
/// shortcut: a text match on raw output, not a rendered screen (that needs a terminal emulator); a numbered list in
/// model text with a pointer in front can still match (the transcript progress after it clears that).
pub(crate) fn picker_shown(text: &str, glyphs: &[char]) -> bool {
    let lines: Vec<&str> = text.lines().map(|l| l.trim_matches(LINE_FRAME)).filter(|l| !l.is_empty()).collect();
    let tail = &lines[lines.len().saturating_sub(12)..];
    // the last option 1: a picker redrawn (arrow keys) is in the output more than once
    let Some(first) = tail.iter().rposition(|l| option_line(l, glyphs).is_some_and(|o| o.0 == 1)) else { return false };
    let mut opts = vec![];
    for l in &tail[first..] {
        match option_line(l, glyphs) {
            Some(o) if o.0 == opts.len() as u32 + 1 => opts.push(o),
            _ if opts.len() >= 2 => break,
            Some(_) => return false,
            // a long option wraps onto the next line
            None => {}
        }
    }
    let asks = first > 0 && tail[first - 1].ends_with('?');
    opts.len() >= 2 && opts.iter().any(|o| o.1) && (asks || opts.iter().any(|o| answer_worded(o.2)))
}

/// The trust dialog's choices as Claude Code draws them (older and newer wordings).
const TRUST_YES: [&str; 2] = ["Yes, I trust this folder", "Yes, proceed"];
const TRUST_NO: [&str; 2] = ["No, continue without these permissions", "No, exit"];
/// The pointer in front of the chosen line.
const POINTER: char = '\u{276F}';
/// What may follow the choices while the dialog is still the last thing drawn ("Enter to confirm · Esc to cancel",
/// a redraw's leftovers); more than this and the TUI has gone on (answered in the terminal).
const TRUST_TAIL: usize = 160;
/// A boxed dialog's frame: drawn around the choices, never the TUI going on.
const BOX: [char; 6] = ['\u{2500}', '\u{2502}', '\u{256D}', '\u{256E}', '\u{256F}', '\u{2570}'];
const KEY_DOWN: &[u8] = b"\x1b[B";
const KEY_UP: &[u8] = b"\x1b[A";
const UNKNOWN_TRUST: &str = "신뢰 창의 선택지를 알아보지 못했어요. 터미널 보기에서 직접 답해 주세요";

/// The keys that answer the trust dialog "yes", from the TUI's text since it opened (`plain`). Claude Code 2.1.3xx
/// lists "No, exit" first and points at it ("❯ No, exit / Yes, I trust this folder"), so Enter alone quits it; older
/// ones pointed at Yes. Ok(None): the dialog isn't the last thing drawn any more (answered in the terminal), so no
/// key goes in. A dialog with no choices this knows and no pointer (another agent's) gets Enter, as before. Err:
/// choices it can't tell apart: nothing is pressed.
pub(crate) fn trust_keys(screen: &str) -> Result<Option<Vec<&'static [u8]>>, String> {
    // ConPTY draws a space as a cursor move (`ESC[1C`) and each line by position, which `plain` drops: the choices
    // come through as "❯No,exitYes,Itrustthisfolder". So everything is compared without white space.
    let squash = |t: &str| t.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    let screen = &squash(screen);
    let (yes_labels, no_labels) = (TRUST_YES.map(squash), TRUST_NO.map(squash));
    let last = |labels: &[String]| labels.iter().filter_map(|l| screen.rfind(l.as_str()).map(|i| (i, i + l.len()))).max_by_key(|x| x.0);
    let (yes, no) = (last(&yes_labels), last(&no_labels));
    let Some((y, y_end)) = yes else {
        return if no.is_none() && !screen.contains(POINTER) { Ok(Some(vec![b"\r"])) } else { Err(UNKNOWN_TRUST.into()) };
    };
    let end = no.map_or(y_end, |(_, n_end)| n_end.max(y_end));
    let tail = screen[end..].replace("Entertoconfirm", "").replace("Esctocancel", "");
    if tail.chars().filter(|c| *c != '\u{b7}' && !BOX.contains(c)).count() > TRUST_TAIL {
        return Ok(None);
    }
    // the choice pointed at: the label right after the last pointer (a number "1." or "2)" in front is skipped)
    let Some(p) = screen[..end].rfind(POINTER) else { return Err(UNKNOWN_TRUST.into()) };
    let after = &screen[p + POINTER.len_utf8()..];
    let digits = after.trim_start_matches(|c: char| c.is_ascii_digit());
    let after = match digits.strip_prefix(['.', ')']) {
        Some(rest) if digits.len() < after.len() => rest,
        _ => after,
    };
    if yes_labels.iter().any(|l| after.starts_with(l.as_str())) {
        return Ok(Some(vec![b"\r"]));
    }
    match no {
        Some((n, _)) if no_labels.iter().any(|l| after.starts_with(l.as_str())) => Ok(Some(vec![if n < y { KEY_DOWN } else { KEY_UP }, b"\r"])),
        _ => Err(UNKNOWN_TRUST.into()),
    }
}

/// Claude Code's one-time warning the first time it runs in bypass mode (`--permission-mode bypassPermissions`): its
/// title and its two choices. It points at "No, exit", so a pasted prompt's Enter would quit Claude, and the yes is
/// the user's consent (Claude keeps it in its user settings): Maestro never answers it, not even "yes".
const BYPASS_TITLE: &str = "Bypass Permissions mode";
const BYPASS_NO: &str = "No, exit";
const BYPASS_YES: &str = "Yes, I accept";
/// What may follow "Yes, I accept" while the warning is the last thing drawn (its "Enter to confirm · Esc to cancel"
/// is dropped first, then box frame and `·`): a redraw's leftovers. The TUI going on (a resumed session's prompt
/// under its history, another dialog) draws more, or a pointer.
const BYPASS_TAIL: usize = 80;

/// Text lower case and without white space: ConPTY draws a space as a cursor move (`ESC[1C`), which `plain` drops.
fn squash(t: &str) -> String {
    t.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_lowercase()
}

/// The key hints Claude Code's select dialogs print under their choices ("Enter to confirm · Esc to cancel", "Esc to
/// exit"; the dialog for two or more of a project's MCP servers: "Space to select · Esc to reject all"), `squash`ed.
/// Its REPL draws none of them.
const DIALOG_HINTS: [&str; 5] = ["entertoconfirm", "esctocancel", "esctoexit", "spacetoselect", "esctorejectall"];

/// How many characters a TUI drew, not counting its hints ("Enter to confirm · Esc to cancel"), `·` and box frame:
/// what tells a redraw of a dialog from the TUI going on. `text` is `squash`ed.
fn drawn(text: &str) -> usize {
    let text = DIALOG_HINTS.iter().fold(text.to_string(), |t, h| t.replace(h, ""));
    text.chars().filter(|c| *c != '\u{b7}' && !BOX.contains(c)).count()
}

/// Claude Code's REPL draws its prompt as `❯` and a no-break space (U+00A0). Its dialogs' pointers have a cursor move
/// after them through ConPTY (`ESC[1C`, which `plain` drops) or a plain space, never U+00A0: real runs of 2.1.327
/// through ConPTY, the REPL in every permission mode, the trust dialog, the bypass warning, a project's MCP server
/// dialog, first draws and arrow keys' redraws alike. Orca reads Claude's input box the same way
/// (`draft-paste-ready-scanner.ts`).
const REPL_PROMPT: &str = "\u{276F}\u{a0}";

/// Claude's REPL drew its prompt (`REPL_PROMPT`) in `screen` (`plain` text, not `squash`ed: that drops U+00A0) and no
/// select dialog after it (`dialog_drawn`, without the lone index: a status line may put one after a `❯`). Whatever else
/// follows it is the REPL's: its input box and footer ("⏸ manual mode on", "⏵⏵ bypass permissions on"), a status line
/// (which may use `❯` too), a spinner. An arrow key's redraw of a dialog's choices ("❯ Use this and all future MCP
/// servers in this project" with no index and no hints) is no prompt.
/// Nor is a row after it that starts with a pointer in front of an answer (`pointer_rows`, `answer_worded`: "yes", "no",
/// …): a dialog drawn over the REPL without key hints, such as its opening offers ("Make auto mode your default
/// permission mode?" with "❯ Yes, set auto mode as my default permission mode" / "No, keep manual", "Switch your default
/// effort to medium?" with "Yes, use medium effort by default"), which hide the prompt while they're up. A status line
/// row that starts with `❯` ("❯ main · Opus 5.5", a two-line prompt's bare "❯") names no answer.
/// `screen` is `plain_rows` text (`plain` works too, without the pointer rows).
/// shortcut: a text match on raw output; a resumed session's history that shows past prompts the same way counts too.
pub(crate) fn repl_prompt(screen: &str) -> bool {
    screen.rfind(REPL_PROMPT).is_some_and(|p| {
        let rest = &screen[p + REPL_PROMPT.len()..];
        !dialog_drawn(&squash(rest), false) && !pointer_rows(rest).any(|after| answer_worded(&after))
    })
}

/// What follows the pointer of each row of `rows` (`plain_rows` text) that starts with `❯` (box frame and spaces
/// skipped) not followed by U+00A0, `squash`ed: a select dialog's pointer row. The REPL's prompt row has U+00A0 after
/// its `❯`; a status line's `❯` comes after other text.
fn pointer_rows(rows: &str) -> impl Iterator<Item = String> + '_ {
    rows.lines().filter_map(|l| {
        let l = l.trim_start_matches(LINE_FRAME);
        let after = l.strip_prefix(POINTER)?;
        (!after.starts_with('\u{a0}')).then(|| squash(after))
    })
}

/// Claude's screen-reader mode drew its prompt in `rows` (`plain_rows` text): a row with only "$" (real 2.1.327; no
/// `❯`, no U+00A0 kept), and no select after it (its flat lists' "Select with numbers [1-…]" or key hints).
fn sr_prompt(rows: &str) -> bool {
    let mut at = None;
    let mut pos = 0;
    for l in rows.split_inclusive('\n') {
        if l.trim() == "$" {
            at = Some(pos + l.len());
        }
        pos += l.len();
    }
    at.is_some_and(|p| {
        let rest = squash(&rows[p..]);
        !rest.contains("selectwithnumbers[") && !DIALOG_HINTS.iter().any(|h| rest.contains(h))
    })
}

/// A select dialog drawn in `text` (`squash`ed): its key hints (`DIALOG_HINTS`), or a pointer in front of one of the
/// trust dialog's or the bypass warning's choices (`known_choice`, even half drawn), or (`lone_index`) a pointer in front
/// of a numbered choice (`numbered`; older wordings and half-drawn dialogs, before any REPL prompt). Every select dialog
/// of Claude Code 2.1.327 draws its hints with its first frame; its REPL draws none of them.
fn dialog_drawn(text: &str, lone_index: bool) -> bool {
    DIALOG_HINTS.iter().any(|h| text.contains(h))
        || text.match_indices(POINTER).any(|(i, p)| {
            let after = &text[i + p.len()..];
            known_choice(after) || (lone_index && numbered(after))
        })
}

/// Another startup dialog is up in `screen` (`plain` text since the mark) (`dialog_state` is Some(true)).
fn other_dialog(screen: &str) -> bool {
    dialog_state(screen) == Some(true)
}

/// Whether another startup dialog is up in `screen` (`plain_rows` text since the mark): a select dialog after the REPL's
/// last prompt (or anywhere, with no prompt) whose own pointer isn't in front of the trust dialog's or the bypass
/// warning's choices (`known_choice`: those two have their own handling). Its own pointer is the last one before its key
/// hints: an arrow key's redraw of its choices puts another pointer after them, with no index and no hints. Without
/// hints: after the REPL's prompt the last row starting with a pointer (`pointer_rows`: an opening offer drawn over the
/// REPL); with no prompt the last pointer, in front of a numbered choice. None: this window can't tell, its start cut the
/// dialog's pointer off above its hints (redraws pushed the rest out). Claude Code 2.1.327 asks about a project's MCP
/// server ("New MCP server found in this project: …") pointing at "Continue without using this MCP server", "Enter to
/// confirm · Esc to cancel" under it; about two or more as "❯ [✔] github [✔] filesystem Enable selected" with "Space to
/// select · Esc to reject all".
fn dialog_state(screen: &str) -> Option<bool> {
    let prompt = screen.rfind(REPL_PROMPT);
    let rest_rows = prompt.map_or(screen, |p| &screen[p + REPL_PROMPT.len()..]);
    let rest = squash(rest_rows);
    if let Some(h) = DIALOG_HINTS.iter().filter_map(|h| rest.rfind(h)).max() {
        let upto = &rest[..h];
        return match upto.rfind(POINTER) {
            Some(p) => Some(!known_choice(&upto[p + POINTER.len_utf8()..])),
            None => prompt.map(|_| false),
        };
    }
    if prompt.is_some() {
        return Some(pointer_rows(rest_rows).filter(|after| answer_worded(after)).last().is_some_and(|after| !known_choice(&after)));
    }
    Some(rest.rfind(POINTER).is_some_and(|p| {
        let after = &rest[p + POINTER.len_utf8()..];
        numbered(after) && !known_choice(after)
    }))
}

/// `after` (what follows a pointer, `squash`ed) starts with a choice's index: one or two digits, then "." or ")", then
/// no digit ("1. Use this", "2) …"; not "12.5%" in a status line).
fn numbered(after: &str) -> bool {
    let digits = after.len() - after.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    (1..=2).contains(&digits) && after[digits..].starts_with(['.', ')']) && !after[digits + 1..].starts_with(|c: char| c.is_ascii_digit())
}

/// `after` (what follows a pointer, `squash`ed) starts with one of the trust dialog's or the bypass warning's choices,
/// a number in front ("1.", "2)") skipped.
fn known_choice(after: &str) -> bool {
    let digits = after.trim_start_matches(|c: char| c.is_ascii_digit());
    let after = match digits.strip_prefix(['.', ')']) {
        Some(rest) if digits.len() < after.len() => rest,
        _ => after,
    };
    TRUST_YES.iter().chain(TRUST_NO.iter()).chain([BYPASS_NO, BYPASS_YES].iter()).any(|l| after.starts_with(&squash(l)))
}

/// Any part of the bypass warning (its title is its first line, so even a half-drawn one has it, or its "Yes, I
/// accept") drawn after the trust dialog's last "Yes" choice: `accept_trust` presses nothing then.
fn warning_after_trust(screen: &str) -> bool {
    let screen = squash(screen);
    let from = TRUST_YES.iter().map(|l| squash(l)).filter_map(|l| screen.rfind(&l).map(|i| i + l.len())).max().unwrap_or(0);
    let rest = &screen[from..];
    rest.contains(&squash(BYPASS_TITLE)) || rest.contains(&squash(BYPASS_YES))
}

/// Claude closed the trust dialog in `raw` (output since the mark): it turned bracketed paste off (`ESC[?2004l`) after
/// the dialog's choices, and none of them is drawn after that. Claude 2.1.327 does that when a setup screen is answered
/// (real runs: the trust dialog, the bypass warning), never on an arrow key's redraw.
fn trust_left(raw: &[u8]) -> bool {
    let Some(i) = raw.windows(PASTE_OFF.len()).rposition(|w| w == PASTE_OFF) else { return false };
    let named = |b: &[u8]| {
        let t = squash(&plain(b));
        TRUST_YES.iter().chain(TRUST_NO.iter()).any(|l| t.contains(&squash(l)))
    };
    named(&raw[..i]) && !named(&raw[i..])
}

/// The bypass-mode warning is the last thing drawn in `screen` (`plain` text since the mark). Compared lower case and
/// without white space (`squash`, like `trust_keys`). Its "No, exit" is also the trust dialog's; "Yes, I accept" is
/// its own.
/// - First look (`redraw` false): its title, both choices, and after the last "Yes, I accept" at most `BYPASS_TAIL`
///   characters (`drawn`) and no pointer `❯` (a prompt or another dialog drawn under it means the TUI went on).
/// - `redraw`: it was reported and `mark` moved past it, so `screen` is only what came since. It counts as gone only on
///   evidence the TUI went on, never on output that just doesn't name it (an escape-only update like a window title or
///   cursor show/hide, a focus reaction, a short partial redraw): after the last "Yes, I accept" (an arrow key's redraw
///   of the choices) a pointer or more than `BYPASS_TAIL` characters; without it, only more than `BYPASS_TAIL`
///   characters (`drawn`). A pointer alone isn't enough there: an arrow key's redraw may rewrite just the pointer cells
///   ("❯" on one line, a space on the other), which reads like the REPL's bare prompt. Claude's REPL draws far more
///   (banner, input box, footer), and the ready check after it still asks for its prompt (`needs_prompt`).
pub(crate) fn bypass_warning(screen: &str, redraw: bool) -> bool {
    let screen = squash(screen);
    let yes = squash(BYPASS_YES);
    let Some(y) = screen.rfind(&yes) else {
        return redraw && drawn(&screen) <= BYPASS_TAIL;
    };
    if !redraw && !(screen.contains(&squash(BYPASS_TITLE)) && screen.contains(&squash(BYPASS_NO))) {
        return false;
    }
    let tail = &screen[y + yes.len()..];
    !tail.contains(POINTER) && drawn(tail) <= BYPASS_TAIL
}

/// The bypass-mode warning waits for the user (`bypass_warning`). Reported like a login screen (its first-run setup).
fn bypass_unaccepted() -> LaunchFailure {
    LaunchFailure::LoginRequired {
        message: "Claude가 '모두 허용' 모드를 처음 쓰기 전에 확인을 받아요. CLI 보기에서 'Yes, I accept'를 골라 수락하고 다시 시도하거나, 이 에이전트의 권한을 바꿔 주세요.".into(),
    }
}

/// Another startup dialog waits for the user (`other_dialog`): an answer is the user's, so it's reported like the bypass
/// warning, and nothing is pasted into it.
fn startup_dialog() -> LaunchFailure {
    LaunchFailure::LoginRequired { message: "Claude가 시작하면서 묻는 창이 떠 있어요. CLI 보기에서 답하고 다시 시도해 주세요.".into() }
}

/// Codex: how long after a paste its Enter goes, and when it goes again if Codex isn't working by then.
const CODEX_ENTER_AFTER: Duration = Duration::from_millis(400);
const CODEX_RESUBMIT_AFTER: Duration = Duration::from_millis(1500);

fn codex_dialog() -> LaunchFailure {
    LaunchFailure::LoginRequired { message: "Codex가 시작하면서 묻는 창이 떠 있어요(훅 검토, 폴더 신뢰 같은 것). 터미널 보기에서 답하고 다시 시도해 주세요.".into() }
}

/// The key hints under Codex's full-screen choices (hooks to review, trusting a folder, a new model), `squash`ed.
const CODEX_DIALOG_HINTS: [&str; 4] = ["enterconfirm·escskip", "entercontinue·escback", "pressentertocontinue", "entertoconfirm"];
/// What its composer's footer says once it takes input.
const CODEX_COMPOSER: [&str; 3] = ["forshortcuts", "contextleft", "ctxleft"];

/// Codex's TUI is past its loading frame (`squash`ed text since the mark): its last header ("OpenAI Codex (v…)",
/// letters ConPTY may drop aside) goes on with where it runs, not "loading". Its loading frame draws a composer and
/// its footer too, and a startup screen (hooks to review) may come after that, so neither counts.
fn codex_live(flat: &str) -> bool {
    let Some(at) = flat.rfind("codex(v") else { return false };
    let Some(close) = flat[at..].find(')') else { return false };
    let rest = &flat[at + close + 1..];
    !rest.is_empty() && !rest.starts_with("loading")
}

/// Codex's TUI shows one of its startup choices (`squash`ed text since the mark): a dialog's key hints drawn after
/// the composer's footer last was (or with none drawn yet).
fn codex_dialog_up(flat: &str) -> bool {
    let last = |words: &[&str]| words.iter().filter_map(|w| flat.rfind(w)).max();
    match (last(&CODEX_DIALOG_HINTS), last(&CODEX_COMPOSER)) {
        (Some(d), Some(c)) => d > c,
        (Some(_), None) => true,
        _ => false,
    }
}

fn login_required() -> LaunchFailure {
    LaunchFailure::LoginRequired { message: "로그인(또는 첫 실행 설정)이 필요해요. CLI 보기에서 마치고 다시 시도하거나, 설정 → 에이전트의 터미널에서 로그인해 주세요.".into() }
}

/// TUI output as text: escape sequences (CSI, OSC) and control characters dropped, lines kept.
pub(crate) fn plain(bytes: &[u8]) -> String {
    plain_text(bytes, false)
}

/// `plain`, with a line break wherever the cursor jumps to a position (`ESC[r;cH`, `ESC[r;cf`): ConPTY draws each row
/// by position rather than with line breaks, so this keeps rows apart (`pointer_rows`, the screen-reader prompt row).
pub(crate) fn plain_rows(bytes: &[u8]) -> String {
    plain_text(bytes, true)
}

fn plain_text(bytes: &[u8], rows: bool) -> String {
    let s = String::from_utf8_lossy(bytes);
    let mut out = String::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '\x1b' => match it.next() {
                Some('[') => {
                    let end = it.by_ref().find(|c| ('@'..='~').contains(c));
                    if rows && matches!(end, Some('H' | 'f')) {
                        out.push('\n');
                    }
                }
                Some(']') => {
                    while let Some(c) = it.next() {
                        if c == '\x07' || (c == '\x1b' && it.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\n' => out.push('\n'),
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Classifies a start that went wrong from what the TUI printed. `exited`: the process is gone; otherwise it's
/// still up and showing `text` (a login screen, or nothing usable before the time limit).
fn classify(text: &str, exited: bool, login_hints: &[&str]) -> Option<LaunchFailure> {
    let lower = text.to_lowercase();
    let last: String = text.lines().map(str::trim).filter(|l| !l.is_empty()).last().unwrap_or("").chars().take(200).collect();
    if login_hints.iter().any(|h| lower.contains(h)) {
        return Some(login_required());
    }
    if exited {
        let why = if last.is_empty() { String::new() } else { format!(" 마지막 출력: {last}") };
        return Some(LaunchFailure::Exited { message: format!("에이전트가 시작하다 종료됐어요.{why}") });
    }
    None
}

impl Scrollback {
    /// Output since `mark`, at most the last 8 KB.
    fn since_mark(&self) -> &[u8] {
        let since = (self.total - self.mark).min(self.buf.len() as u64).min(8192) as usize;
        &self.buf[self.buf.len() - since..]
    }

    /// Output since `picker_mark`, at most the last 4 KB, as text.
    fn picker_tail(&self) -> String {
        let since = (self.total - self.picker_mark.min(self.total)).min(self.buf.len() as u64).min(4096) as usize;
        plain(&self.buf[self.buf.len() - since..])
    }

    /// One look at a starting TUI that's still running: Some once decided, None to keep waiting. Ok(asks_trust)
    /// is kept (`ready`); a failure isn't, so a retry looks again.
    fn startup(&mut self, timed_out: bool, login_hints: &[&str]) -> Option<Result<bool, LaunchFailure>> {
        match self.ready {
            // the trust dialog answered in the CLI view's terminal and the bypass warning drawn after it: not ready,
            // look again below (`trust_gone` counts that dialog gone, and its "No, exit" is no trust choice)
            Some(true) if self.bypass_up() => self.ready = None,
            // the dialog answered in the CLI view's terminal: the TUI is ready now (Claude Code only once its prompt is
            // drawn, else look again below)
            Some(true) if self.trust_gone() => {
                if self.past_trust() {
                    return Some(Ok(false));
                }
            }
            Some(trust) => return Some(Ok(trust)),
            None => {}
        }
        let quiet = self.last.is_some_and(|t| t.elapsed() > Duration::from_millis(800));
        if !quiet && !timed_out {
            return None;
        }
        // the login screen (or the bypass warning) reported last time, nothing new since: still showing
        if self.login_shown && self.total == self.mark {
            return Some(Err(login_required()));
        }
        if self.bypass_shown && self.total == self.mark {
            return Some(Err(bypass_unaccepted()));
        }
        // the bypass warning, before or after input is up, and for a resumed session too: its history isn't let off
        // here (unlike the login check below), since a missed warning would get the first prompt and its Enter
        // ("No, exit"). Only a warning that is the last thing drawn counts, so history that quotes it doesn't.
        if self.bypass_up() {
            // later looks only read what comes after it: the user may accept right there in the CLI view (and a
            // prompt seen before it doesn't count: `move_mark` clears `prompt_seen`)
            self.move_mark();
            self.bypass_shown = true;
            // the warning's choices are no picker to report later
            self.picker_mark = self.total;
            return Some(Err(bypass_unaccepted()));
        }
        self.bypass_shown = false;
        // a login screen may never turn input on, so it's looked for whenever output pauses. Not once a resumed
        // session's input is up: its redrawn history can't be told from a login screen, and a lapsed login
        // shows up on the first turn anyway.
        let history = self.resumed && self.input_on;
        if let Some(f) = classify(&plain(self.since_mark()), false, login_hints).filter(|_| !history) {
            // later looks only read what comes after it: the user may log in right there in the CLI view
            self.move_mark();
            self.login_shown = true;
            return Some(Err(f));
        }
        // input up but never quiet (something animating) still counts once the time is up
        if self.input_on {
            // Claude Code: input may be up (the trust dialog answered) with a startup dialog still to come after this
            // pause (the bypass warning, an MCP server to approve), so it's ready only once its own prompt is drawn
            // since the mark (`prompt_shown`); until then it waits, up to the time limit (then the timeout below: a
            // screen it can't read, an unknown dialog or a prompt drawn some other way, is never pasted into). The trust
            // question has no paste to protect. With its prompt up there is no trust dialog, whatever says "trust" (a
            // folder name in its banner, a resumed conversation).
            // Codex: one of its startup screens is up, the paste would land in it (Enter picks its first choice)
            if self.codex && codex_dialog_up(&squash(&plain(self.since_mark()))) {
                return Some(Err(codex_dialog()));
            }
            // Codex: its loading frame has a composer too, and a screen (hooks to review) may still come after it; it
            // takes input once its header says what it runs on instead of "loading" (`codex_live`)
            let prompt = if self.codex { codex_live(&squash(&plain(self.since_mark()))) } else { !self.needs_prompt || self.prompt_shown() };
            let trust = !self.trust_answered && !(self.needs_prompt && prompt) && self.asks_trust();
            if trust || prompt {
                self.trust_answered = false;
                self.ready = Some(trust);
                // the startup screens (the trust dialog's own picker) are no picker to report later
                self.picker_mark = self.total;
                return Some(Ok(trust));
            }
            // another startup dialog is up: the paste would land in it and its Enter pick a choice (the user's answer).
            // Nothing is kept: the next look (a retry) sees the REPL's prompt once the user answered in the CLI view.
            if !self.codex && (self.dialog_seen || other_dialog(&plain_rows(self.since_mark()))) {
                return Some(Err(startup_dialog()));
            }
        }
        timed_out.then(|| {
            let message = if self.needs_prompt && self.input_on {
                format!("{}초 안에 Claude 입력창이 뜨지 않았어요. CLI 보기에서 묻는 창이 있으면 답하고 다시 시도해 주세요. 계속되면 Claude Code를 업데이트해 주세요.", STARTUP_LIMIT.as_secs())
            } else {
                format!("{}초 안에 입력창이 뜨지 않았어요. CLI 보기에서 화면을 확인해 주세요.", STARTUP_LIMIT.as_secs())
            };
            Err(LaunchFailure::Timeout { message })
        })
    }

    /// The trust dialog found at startup isn't up any more: answered in the CLI view's terminal. Either the TUI drew on
    /// past it (`trust_keys` Ok(None)), or so much came after it that its choices left the 8 KB looked at: the dialog
    /// itself never draws that much (a redraw of it names the choices again). The bypass warning drawn after it means
    /// it was answered too (and that warning's "No, exit" must not read as a trust choice). For Claude Code also: its
    /// prompt is up, another startup dialog is (an API key to approve: a stale trust card's Enter would answer it), or it
    /// turned bracketed paste off after the dialog's last choice (`trust_left`: what it does when a setup screen closes,
    /// never on an arrow key's redraw), which covers a next screen it can't read (a short one that leaves the choices
    /// in reach of `TRUST_TAIL`).
    fn trust_gone(&self) -> bool {
        if self.bypass_up() {
            return true;
        }
        if self.needs_prompt && (self.prompt_shown() || self.dialog_seen || other_dialog(&plain_rows(self.since_mark())) || trust_left(self.since_mark())) {
            return true;
        }
        let text = plain(self.since_mark());
        let flat: String = text.chars().filter(|c| !c.is_whitespace()).collect();
        let named = TRUST_YES.iter().chain(TRUST_NO.iter()).any(|l| flat.contains(&l.replace(' ', "")));
        matches!(trust_keys(&text), Ok(None)) || (!named && self.total - self.mark > 8192)
    }

    /// The trust dialog was answered in the CLI view's terminal (`trust_gone`): ready (true), unless this is Claude Code
    /// (`needs_prompt`) and its prompt isn't drawn yet: then not ready (false), and the next decision (`startup`) waits
    /// for that prompt without reading the answered dialog's "trust" as a new question.
    fn past_trust(&mut self) -> bool {
        if !self.needs_prompt || self.prompt_shown() {
            self.ready = Some(false);
            return true;
        }
        self.ready = None;
        self.trust_answered = true;
        false
    }

    /// Output since `mark` ends on Claude's bypass-mode warning (`bypass_warning`).
    fn bypass_up(&self) -> bool {
        bypass_warning(&plain(self.since_mark()), self.bypass_shown)
    }

    /// Claude's REPL prompt was drawn since `mark`: still in the 8 KB looked at (`prompt_in`), or seen there by `push`
    /// and no dialog drawn since (`prompt_seen`).
    fn prompt_shown(&self) -> bool {
        self.prompt_seen || self.prompt_in(&plain_rows(self.since_mark()))
    }

    /// The REPL's prompt with nothing in its way in `rows` (`plain_rows` text): `repl_prompt`, or in Claude's
    /// screen-reader mode (`screen_reader`) also its "$" row (`sr_prompt`).
    fn prompt_in(&self, rows: &str) -> bool {
        repl_prompt(rows) || (self.screen_reader && sr_prompt(rows))
    }

    /// Later looks read only what comes after now. A REPL prompt or a dialog seen before doesn't count after it.
    fn move_mark(&mut self) {
        self.mark = self.total;
        self.prompt_seen = false;
        self.dialog_seen = false;
    }

    /// Output since `mark` mentions trust → Claude's first-run "trust this folder?" dialog.
    /// shortcut: plain text match on raw TUI output; switch to a screen parser if the wording changes.
    /// Never for Codex: its folder is trusted on its command line (codex.rs `tui_argv`), and a trust screen it shows
    /// anyway is one of its startup dialogs (`codex_dialog_up`), while "trust" is in its other screens' choices (hooks
    /// to review: "Trust all and continue").
    fn asks_trust(&self) -> bool {
        !self.codex && String::from_utf8_lossy(self.since_mark()).to_lowercase().contains("trust")
    }

    fn push(&mut self, data: &[u8]) {
        self.buf.extend_from_slice(data);
        self.total += data.len() as u64;
        self.last = Some(Instant::now());
        self.input_on |= contains(data, PASTE_ON);
        if self.buf.len() > SCROLLBACK_MAX {
            // shortcut: may cut an escape sequence at the front; the TUI redraws on the next resize anyway
            let cut = self.buf.len() - SCROLLBACK_MAX;
            self.buf.drain(..cut);
        }
        // Claude Code still starting: note whether its REPL prompt or another dialog is what's up since the mark, so an
        // animating screen that pushes it out of the 8 KB before the next look doesn't hide it. Only a window that shows
        // one of them decides (the REPL's prompt, a dialog's hints or choices); one with neither (a spinner, a status
        // line, an arrow key's redraw of a dialog's choices) keeps what was seen.
        if self.needs_prompt && self.ready != Some(false) {
            // Claude prints its screen-reader line before its welcome line; a resumed conversation is drawn after that
            if !self.sr_checked {
                let head = squash(&plain(&self.buf[..self.buf.len().min(4096)]));
                let welcome = head.find("claudecodev");
                self.screen_reader |= head[..welcome.unwrap_or(head.len())].contains("[screenreadermode:on");
                self.sr_checked = welcome.is_some() || self.total >= 4096;
            }
            let text = plain_rows(self.since_mark());
            let flat = squash(&text);
            let sr = self.screen_reader && (flat.contains('$') || flat.contains("selectwithnumbers["));
            if sr || text.contains(REPL_PROMPT) || dialog_drawn(&flat, true) {
                self.prompt_seen = self.prompt_in(&text) && !bypass_warning(&text, self.bypass_shown);
                if let Some(up) = dialog_state(&text) {
                    self.dialog_seen = up;
                }
            }
        }
    }
}

/// A PTY process wherever it runs: in this app (`LocalPty`) or in the daemon (daemon_link.rs).
pub trait PtyProc: Send + Sync {
    fn write(&self, data: &[u8]) -> Result<(), String>;
    fn resize(&self, cols: u16, rows: u16) -> Result<(), String>;
    /// The whole process tree.
    fn kill(&self);
    fn pid(&self) -> Option<u32>;
    /// It runs in the daemon and outlives the app (`Runtime::kept`).
    fn kept(&self) -> bool {
        false
    }
}

/// Each output batch, in order.
pub type OnData = Box<dyn FnMut(Vec<u8>) + Send>;
/// The exit code, once.
pub type OnExit = Box<dyn FnOnce(u32) + Send>;

/// Where PTY processes are started.
pub trait PtyHost: Send + Sync {
    fn spawn(&self, key: &str, req: SpawnReq, on_data: OnData, on_exit: OnExit) -> Result<Arc<dyn PtyProc>, String>;
}

/// In this app's own process, as before the daemon (and whenever the app isn't connected to one).
pub struct LocalPty;

impl PtyHost for LocalPty {
    fn spawn(&self, _key: &str, req: SpawnReq, on_data: OnData, on_exit: OnExit) -> Result<Arc<dyn PtyProc>, String> {
        let p: Arc<dyn PtyProc> = crate::ptyproc::spawn(&req, on_data, on_exit)?;
        Ok(p)
    }
}

impl PtyProc for crate::ptyproc::Proc {
    fn write(&self, data: &[u8]) -> Result<(), String> {
        crate::ptyproc::Proc::write(self, data)
    }
    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        crate::ptyproc::Proc::resize(self, cols, rows)
    }
    fn kill(&self) {
        crate::ptyproc::Proc::kill(self)
    }
    fn pid(&self) -> Option<u32> {
        crate::ptyproc::Proc::pid(self)
    }
}

/// The host new terminals start on; None: `LocalPty`.
static HOST: RwLock<Option<Arc<dyn PtyHost>>> = RwLock::new(None);

/// Where terminals start from now on (daemon_link.rs, as the daemon connects and goes); running ones stay where
/// they are.
pub fn set_host(host: Option<Arc<dyn PtyHost>>) {
    *HOST.write().unwrap() = host;
}

fn host() -> Arc<dyn PtyHost> {
    HOST.read().unwrap().clone().unwrap_or_else(|| Arc::new(LocalPty))
}

/// What `start` asks a host for: `argv` in `cwd`, with the environment changed as Maestro does (in this order).
fn spawn_req(key: &str, argv: &[String], cwd: &Path, env: &[(String, String)]) -> SpawnReq {
    let mut ops = vec![EnvOp::Set("TERM".into(), "xterm-256color".into()), EnvOp::Set("COLORTERM".into(), "truecolor".into())];
    ops.extend(host_session_env(std::env::vars().map(|(k, _)| k)).into_iter().map(EnvOp::Remove));
    // after the host session's variables are gone: what Maestro sets on purpose stays, even a `CLAUDE_CODE_*` one
    // (the classic renderer) that a host Claude session also had
    ops.extend(env.iter().map(|(k, v)| EnvOp::Set(k.clone(), v.clone())));
    // a terminal tab's shell (term.rs) is the user's own: no agent's Maestro access, even when Maestro itself was
    // started by an agent (a dev build run from the installed app) and inherited it
    if key.starts_with("term:") {
        ops.extend(crate::term::AGENT_ENV.iter().map(|k| EnvOp::Remove(k.to_string())));
        if let Some(path) = crate::term::path_without_cli(std::env::var_os("PATH")) {
            ops.push(EnvOp::Set("PATH".into(), path.to_string_lossy().into_owned()));
        }
    }
    SpawnReq { argv: argv.to_vec(), cwd: cwd.to_string_lossy().into_owned(), ops, base: None, cols: 110, rows: 32 }
}

pub struct PtyRuntime {
    proc: Arc<dyn PtyProc>,
    scrollback: Arc<Mutex<Scrollback>>,
    exited: Arc<AtomicBool>,
    /// how the process ended (`Runtime::exit_code`), once it has
    code: Arc<Mutex<Option<u32>>>,
    /// this PTY's epoch under its key (`stream::bump_pty`)
    epoch: u64,
    /// the catalog's startup texts that mean "log in first"; none for setup terminals
    login_hints: &'static [&'static str],
    /// the transcript tail behind the chat view; None for setup terminals
    live: Option<Arc<Mutex<LiveTail>>>,
    /// `Runtime::started`
    started: u64,
}

impl PtyRuntime {
    /// A CLI in a PTY: output batched to `pty://data` under `key`, cursor queries answered, exit noticed (then
    /// `on_exit`). With `live`, its transcript is tailed into the chat stream until it exits, and with `tui` as well,
    /// each tick checks new output for a picker waiting for an answer (`picker_shown` with those glyphs).
    /// `needs_prompt`: Claude Code (any permission mode), ready only once its prompt is drawn.
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        events: Sink,
        key: &str,
        argv: &[String],
        cwd: &Path,
        env: &[(String, String)],
        live: Option<LiveTail>,
        login_hints: &'static [&'static str],
        resumed: bool,
        needs_prompt: bool,
        on_exit: Box<dyn FnOnce() + Send>,
        tui: Option<(Arc<Watch>, &'static [char])>,
    ) -> Result<PtyRuntime, String> {
        PtyRuntime::start_on(&*host(), events, key, argv, cwd, env, live, login_hints, resumed, needs_prompt, on_exit, tui)
    }

    /// `start` on a given host.
    #[allow(clippy::too_many_arguments)]
    pub fn start_on(
        host: &dyn PtyHost,
        events: Sink,
        key: &str,
        argv: &[String],
        cwd: &Path,
        env: &[(String, String)],
        live: Option<LiveTail>,
        login_hints: &'static [&'static str],
        resumed: bool,
        needs_prompt: bool,
        on_exit: Box<dyn FnOnce() + Send>,
        tui: Option<(Arc<Watch>, &'static [char])>,
    ) -> Result<PtyRuntime, String> {
        let req = spawn_req(key, argv, cwd, env);
        let started = crate::agent::now_ms();
        let scrollback = Arc::new(Mutex::new(Scrollback { resumed, needs_prompt, ..Default::default() }));
        let exited = Arc::new(AtomicBool::new(false));
        let code = Arc::new(Mutex::new(None));
        let path = key.to_string();
        let live = live.map(|l| Arc::new(Mutex::new(l)));
        // output and the exit wait for this until the terminal has been told a new process starts (below)
        let gate = Arc::new(Mutex::new(()));
        let held = gate.lock().unwrap();
        let epoch = Arc::new(std::sync::atomic::AtomicU64::new(0));

        let (g, sb, a, p, ep) = (gate.clone(), scrollback.clone(), events.clone(), path.clone(), epoch.clone());
        let on_data: OnData = Box::new(move |batch: Vec<u8>| {
            drop(g.lock().unwrap());
            let seq = {
                let mut s = sb.lock().unwrap();
                s.push(&batch);
                s.total
            };
            a.emit("pty://data", PtyData { worktree_path: p.clone(), data_b64: B64.encode(&batch), seq, epoch: ep.load(Ordering::SeqCst) });
        });
        let (g, ex, l, a, p, cd) = (gate.clone(), exited.clone(), live.clone(), events.clone(), path.clone(), code.clone());
        let on_exit: OnExit = Box::new(move |c: u32| {
            drop(g.lock().unwrap());
            // before `exited`, so whoever sees it gone reads the code
            *cd.lock().unwrap() = Some(c);
            ex.store(true, Ordering::SeqCst);
            // before `on_exit` (its "agent://state" TERMINATED), so a listener has the code when it hears the end
            a.emit("pty://exit", PtyExit { worktree_path: p, code: c });
            on_exit();
            if let Some(l) = l {
                l.lock().unwrap().exited();
            }
        });
        let proc = host.spawn(key, req, on_data, on_exit)?;
        // a terminal already showing this key (the previous process) starts over
        let e = stream::bump_pty(key);
        epoch.store(e, Ordering::SeqCst);
        events.emit("pty://data", PtyData { worktree_path: path.clone(), data_b64: String::new(), seq: 0, epoch: e });
        drop(held);

        // Transcript tail → chat events, until the process is gone.
        if let Some(l) = live.clone() {
            let (ex, sb) = (exited.clone(), scrollback.clone());
            thread::spawn(move || {
                let mut seen = 0;
                while !ex.load(Ordering::SeqCst) {
                    thread::sleep(TAIL_EVERY);
                    l.lock().unwrap().tick();
                    let Some((w, glyphs)) = &tui else { continue };
                    let shown = {
                        let mut s = sb.lock().unwrap();
                        if w.take_rearm() {
                            s.picker_mark = s.total;
                        }
                        let new = s.total != seen;
                        seen = s.total;
                        new && picker_shown(&s.picker_tail(), glyphs)
                    };
                    if shown {
                        w.apply(Signal::Screen);
                    }
                }
            });
        }

        Ok(PtyRuntime { proc, scrollback, exited, code, epoch: e, login_hints, live, started })
    }
}

impl PtyRuntime {
    /// This is Codex's TUI: its startup screens are dialogs (`Scrollback::codex`). Set right after `start`, before
    /// anyone waits on `ready`.
    pub fn codex_screens(&self) {
        self.scrollback.lock().unwrap().codex = true;
    }
}

impl Runtime for PtyRuntime {
    fn kind(&self) -> catalog::Runtime {
        catalog::Runtime::Pty
    }

    /// Blocks until the TUI's input is up and its first draw has settled, so pasted input lands in its prompt.
    fn ready(&self) -> Result<Readiness, LaunchFailure> {
        let start = Instant::now();
        while !self.exited.load(Ordering::SeqCst) {
            if let Some(r) = self.scrollback.lock().unwrap().startup(start.elapsed() > STARTUP_LIMIT, self.login_hints) {
                return r.map(|trust| if trust { Readiness::NeedsTrust } else { Readiness::Ready });
            }
            thread::sleep(Duration::from_millis(100));
        }
        let s = self.scrollback.lock().unwrap();
        if s.login_shown && s.total == s.mark {
            return Err(login_required());
        }
        // the warning reported and still the last thing drawn ("No, exit" picked there, or Esc): its reason again
        if s.bypass_shown && s.bypass_up() {
            return Err(bypass_unaccepted());
        }
        Err(classify(&plain(s.since_mark()), true, self.login_hints).expect("an exit is always classified"))
    }

    /// Answer the trust dialog "yes" (the keys from what it shows: `trust_keys`), then wait for the real prompt
    /// again. Claude itself then keeps the trust in its config, for the whole repository.
    fn accept_trust(&self) -> Result<(), String> {
        let keys = {
            let mut s = self.scrollback.lock().unwrap();
            // answered in the terminal, and the bypass warning up after it: no key goes in (Maestro never answers
            // that one); the next look (`startup`) reports it
            if s.ready == Some(true) && s.bypass_up() {
                s.ready = None;
                return Ok(());
            }
            // the warning only half drawn after the trust dialog's choices (the user answered trust in the terminal
            // and clicked the card at once): keys worked out from this screen would land on the warning
            if s.ready == Some(true) && warning_after_trust(&plain(s.since_mark())) {
                s.ready = None;
                return Ok(());
            }
            // answered in the terminal already, or not asking at all: nothing to press
            let keys = if s.ready != Some(true) || s.trust_gone() { None } else { trust_keys(&plain(s.since_mark()))? };
            let Some(keys) = keys else {
                if s.ready == Some(true) {
                    // ready, or (Claude Code) waiting for its prompt
                    s.past_trust();
                }
                return Ok(());
            };
            s.ready = None;
            s.move_mark();
            s.picker_mark = s.total;
            s.last = None; // wait for the redraw the keys cause
            s.trust_answered = true;
            keys
        };
        for (i, k) in keys.iter().enumerate() {
            if i > 0 {
                // one key per read: the TUI's input parser takes an arrow and Enter run together as one
                thread::sleep(Duration::from_millis(150));
            }
            self.write(k)?;
        }
        Ok(())
    }

    fn waits_trust(&self) -> bool {
        let s = self.scrollback.lock().unwrap();
        !self.exited.load(Ordering::SeqCst) && s.ready == Some(true) && !s.trust_gone()
    }

    /// Bracketed paste (keeps newlines as text), then Enter. Attachments become @mentions.
    /// A leading `!` is typed as a key first, since only a typed `!` switches the TUI into bash mode.
    fn prompt(&self, p: &Prompt) -> Result<Sent, String> {
        let mut body = p.text.clone();
        // A bare `/cmd` leaves the TUI's autocomplete open, and Enter then completes it again (`/model/model`).
        // A trailing space puts the TUI in argument mode, so Enter runs the command.
        if p.text.starts_with('/') && !p.text.contains(char::is_whitespace) {
            body.push(' ');
        }
        if let Some(rest) = p.text.strip_prefix('!') {
            self.write(b"!")?;
            thread::sleep(Duration::from_millis(80));
            body = rest.to_string();
        }
        for f in &p.files {
            body.push_str(&format!(" @{f}"));
        }
        let codex = self.scrollback.lock().unwrap().codex;
        self.write(format!("\x1b[200~{body}\x1b[201~").as_bytes())?;
        // let the TUI finish taking the paste before Enter. Codex on Windows gets a paste as fast key presses and takes
        // an Enter right after them as part of it (a new line): it waits longer, and gets Enter again below if needed
        thread::sleep(if codex { CODEX_ENTER_AFTER } else { Duration::from_millis(60) });
        let sent_at = self.scrollback.lock().unwrap().total;
        self.write(b"\r")?;
        if codex {
            // Enter again when its working line ("esc to interrupt") hasn't come up: the first one was taken as a new
            // line in the paste (as Orca's retry). On an empty composer, or once it is working, Enter does nothing
            let (sb, w, ex) = (self.scrollback.clone(), self.proc.clone(), self.exited.clone());
            thread::spawn(move || {
                thread::sleep(CODEX_RESUBMIT_AFTER);
                let working = {
                    let s = sb.lock().unwrap();
                    let from = s.buf.len().saturating_sub((s.total - sent_at) as usize);
                    squash(&plain(&s.buf[from..])).contains("esctointerrupt")
                };
                if !working && !ex.load(Ordering::SeqCst) {
                    let _ = w.write(b"\r");
                }
            });
        }
        // a picker still in the output from before this prompt isn't one now
        let mut s = self.scrollback.lock().unwrap();
        s.picker_mark = s.total;
        Ok(Sent::Turn)
    }

    /// Esc: interrupts the current turn in the TUI; the process stays up.
    fn cancel(&self) -> Result<(), String> {
        self.write(b"\x1b")
    }

    /// Kills the whole process tree (cmd.exe → node → tools on Windows).
    fn kill(&self) {
        self.proc.kill();
    }

    fn alive(&self) -> bool {
        !self.exited.load(Ordering::SeqCst)
    }

    fn exit_code(&self) -> Option<u32> {
        *self.code.lock().unwrap()
    }

    /// Time since the TUI last drew anything (zero while waiting for a redraw).
    fn quiet_for(&self) -> Duration {
        self.scrollback.lock().unwrap().last.map_or(Duration::ZERO, |t| t.elapsed())
    }

    fn pid(&self) -> Option<u32> {
        self.proc.pid()
    }

    fn started(&self) -> u64 {
        self.started
    }

    fn terminal(&self) -> Option<&dyn Terminal> {
        Some(self)
    }

    fn kept(&self) -> bool {
        self.proc.kept()
    }

    fn sync(&self) {
        if let Some(l) = &self.live {
            l.lock().unwrap().tick();
        }
    }

    fn locate_tool(&self, name: &str, input: &Value, tool_call_id: Option<&str>) -> ToolMatch {
        match &self.live {
            Some(l) => {
                let mut l = l.lock().unwrap();
                l.tick();
                l.locate(name, input, tool_call_id)
            }
            None => ToolMatch { tool_call_id: tool_call_id.map(String::from), ..Default::default() },
        }
    }

    fn follow(&self, conversation: &str, transcript: Option<&Path>) {
        if let Some(l) = &self.live {
            l.lock().unwrap().follow(conversation, transcript);
        }
    }

    fn retarget(&self, conversation: &str, transcript: &Path) {
        if let Some(l) = &self.live {
            l.lock().unwrap().retarget(conversation, transcript);
        }
    }
}

impl Terminal for PtyRuntime {
    fn write(&self, data: &[u8]) -> Result<(), String> {
        self.proc.write(data)
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.proc.resize(cols, rows)
    }

    fn snapshot(&self) -> PtySnapshot {
        let s = self.scrollback.lock().unwrap();
        PtySnapshot { data_b64: B64.encode(&s.buf), seq: s.total, epoch: self.epoch, terminal: true }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ptyproc::CURSOR_QUERY;
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use std::io::{Read, Write};
    use std::sync::mpsc;
    const CURSOR_REPLY: &[u8] = b"\x1b[1;1R";

    #[test]
    fn a_terminal_sends_its_output_and_exit_to_the_sink() {
        let rec = crate::sink::Recorder::new();
        let argv: Vec<String> = if cfg!(windows) { vec!["cmd".into(), "/c".into(), "echo sink-ok".into()] } else { vec!["sh".into(), "-c".into(), "echo sink-ok".into()] };
        let (tx, rx) = mpsc::channel();
        let rt = PtyRuntime::start(rec.clone(), "test://pty-sink", &argv, &std::env::temp_dir(), &[], None, &[], false, false, Box::new(move || { let _ = tx.send(()); }), None).unwrap();
        rx.recv_timeout(Duration::from_secs(20)).expect("exits");
        let deadline = Instant::now() + Duration::from_secs(5);
        while rec.named("pty://exit").is_empty() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        drop(rt);
        let data = rec.named("pty://data");
        // the first event clears the view (empty, seq 0), then the output follows
        assert_eq!(data[0]["dataB64"], "");
        assert_eq!(data[0]["seq"], 0);
        let out: Vec<u8> = data.iter().flat_map(|d| B64.decode(d["dataB64"].as_str().unwrap()).unwrap()).collect();
        assert!(String::from_utf8_lossy(&out).contains("sink-ok"));
        assert_eq!(rec.named("pty://exit")[0]["worktreePath"], "test://pty-sink");
    }

    #[test]
    fn codex_startup_screens_are_dialogs() {
        // the hooks review over its composer (captured from codex 0.167 in a PTY), then answered
        let hooks = squash("› Ask Codex to do anything\n  ? for shortcuts\nHooks need review\n› 1. Review hooks\n  2. Trust all and continue\n  3. Continue without trusting\nenter confirm · esc skip");
        assert!(codex_dialog_up(&hooks));
        assert!(!codex_dialog_up(&format!("{hooks}{}", squash("› Ask Codex to do anything\n ? for shortcuts"))));
        assert!(codex_dialog_up(&squash("Trust this folder?\n› 1. Trust and continue\nenter continue · esc back")));
        // its composer alone; "untrusted" (a mode's name) is no trust question either
        assert!(!codex_dialog_up(&squash("› Ask Codex to do anything\n 100% context left")));
        // the loading frame (a composer and its footer under ">_ OpenAI Codex (v…) loading") isn't ready; the live
        // header (where it runs, ConPTY's dropped letters and all) is
        let loading = squash(">_ OpenAI Codex (v0.167.0-alpha.3.2)\n     loading\n› Ask Codex to do anything\n  ? for shortcuts");
        assert!(!codex_live(&loading));
        assert!(codex_live(&format!("{loading}{}", squash(">_ OpeAI Codex (v0.167.0-alpha.3.2)   ~\\.maestro\\projects\\x\n› Ask Codex"))));
        assert!(!codex_live(""));
    }

    /// Dumps what the Claude TUI prints while starting (no message sent): `cargo test -- --ignored tui_startup --nocapture`
    #[test]
    #[ignore]
    fn tui_startup_dump() {
        let pair = native_pty_system().openpty(PtySize { rows: 32, cols: 110, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.args(["/c", &std::env::var("TUI_BIN").unwrap_or("claude".into())]);
        cmd.cwd(std::env::var("TUI_CWD").unwrap_or(".".into()));
        cmd.env("TERM", "xterm-256color");
        for k in host_session_env(std::env::vars().map(|(k, _)| k)) {
            cmd.env_remove(k);
        }
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let start = Instant::now();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        while start.elapsed() < Duration::from_secs(15) {
            if let Ok(c) = rx.recv_timeout(Duration::from_millis(200)) {
                if c.windows(4).any(|w| w == b"\x1b[6n") {
                    writer.write_all(b"\x1b[1;1R").unwrap();
                }
                let text: String = String::from_utf8_lossy(&c).chars().filter(|ch| !ch.is_control() || *ch == '\n').collect();
                println!("[{:>5}ms] {}", start.elapsed().as_millis(), text.replace('\n', " "));
            }
        }
        let _ = child.kill();
    }

    /// Dumps raw PTY output to a file while you drive the TUI into a permission picker in another way (a prompt in
    /// TUI_PROMPT is pasted after 8 s), to turn real screens into `picker_shown` fixtures:
    /// `TUI_BIN=agy TUI_OUT=picker.bin cargo test -- --ignored tui_picker_dump --nocapture`
    #[test]
    #[ignore]
    fn tui_picker_dump() {
        let pair = native_pty_system().openpty(PtySize { rows: 32, cols: 110, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.args(["/c", &std::env::var("TUI_BIN").unwrap_or("claude".into())]);
        cmd.cwd(std::env::var("TUI_CWD").unwrap_or(".".into()));
        cmd.env("TERM", "xterm-256color");
        for k in host_session_env(std::env::vars().map(|(k, _)| k)) {
            cmd.env_remove(k);
        }
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 || tx.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let (start, mut all, mut sent) = (Instant::now(), Vec::new(), false);
        let prompt = std::env::var("TUI_PROMPT").unwrap_or("run the shell command: echo hi".into());
        while start.elapsed() < Duration::from_secs(60) {
            if let Ok(c) = rx.recv_timeout(Duration::from_millis(200)) {
                if contains(&c, CURSOR_QUERY) {
                    writer.write_all(CURSOR_REPLY).unwrap();
                }
                all.extend_from_slice(&c);
            }
            if !sent && start.elapsed() > Duration::from_secs(8) {
                writer.write_all(format!("\x1b[200~{prompt}\x1b[201~").as_bytes()).unwrap();
                thread::sleep(Duration::from_millis(60));
                writer.write_all(b"\r").unwrap();
                sent = true;
            }
        }
        std::fs::write(std::env::var("TUI_OUT").unwrap_or("tui-picker.bin".into()), &all).unwrap();
        println!("picker_shown: {}", picker_shown(&plain(&all[all.len().saturating_sub(4096)..]), PICKER_GLYPHS));
        let _ = child.kill();
    }

    #[test]
    fn sees_a_claude_permission_picker() {
        let screen = "╭──────────────────────────────╮\r\n│ Bash command                 │\r\n│   git status                 │\r\n│ Do you want to proceed?      │\r\n│ ❯ 1. Yes                     │\r\n│   2. Yes, and don't ask again for git commands │\r\n│   3. No, and tell Claude what to do differently (esc) │\r\n╰──────────────────────────────╯\r\n";
        assert!(picker_shown(&plain(format!("\x1b[1m{screen}\x1b[0m").as_bytes()), picker_glyphs("claude-code")));
        // Claude's own question (AskUserQuestion): no answer words, a question right above
        assert!(picker_shown("Which database should we use?\n❯ 1. Postgres\n  2. SQLite\n", CLAUDE_PICKER_GLYPHS));
    }

    #[test]
    fn sees_a_radio_style_picker() {
        let screen = "Allow execution of: 'ls'?\n● 1. Yes, allow once\n  2. Yes, allow always\n  3. No, suggest changes (esc)\n";
        assert!(picker_shown(screen, picker_glyphs("antigravity")));
        // the same in Claude: `●` is the mark of its assistant messages there
        assert!(!picker_shown(screen, picker_glyphs("claude-code")));
    }

    #[test]
    fn numbered_text_is_no_picker() {
        // a numbered answer without a pointer
        assert!(!picker_shown("Options:\n1. Yes\n2. No\n", PICKER_GLYPHS));
        // a pasted prompt echoed back
        assert!(!picker_shown("> 1. do x\n  2. do y\n", PICKER_GLYPHS));
        // only option 1
        assert!(!picker_shown("Continue?\n❯ 1. Yes\n", PICKER_GLYPHS));
        // a pointer, but neither a question nor answer words
        assert!(!picker_shown("Steps\n❯ 1. build it\n  2. test it\n", PICKER_GLYPHS));
        // the options aren't the end of the output
        let long = format!("Proceed?\n❯ 1. Yes\n  2. No\n{}", "more text\n".repeat(12));
        assert!(!picker_shown(&long, PICKER_GLYPHS));
    }

    #[test]
    fn picker_check_reads_after_its_mark_and_only_the_last_4kb() {
        let mut s = Scrollback::default();
        s.push("Proceed?\r\n❯ 1. Yes\r\n  2. No\r\n".as_bytes());
        assert!(picker_shown(&s.picker_tail(), PICKER_GLYPHS));
        s.picker_mark = s.total;
        s.push(b"Running...\r\n");
        assert!(!picker_shown(&s.picker_tail(), PICKER_GLYPHS));
        assert_eq!(s.picker_tail().trim(), "Running...");
        s.push(&[b'x'; 5000]);
        assert_eq!(s.picker_tail().len(), 4096);
    }

    #[test]
    fn input_marker_seen_in_output() {
        let mut s = Scrollback::default();
        s.push(b"\x1b[6n\x1b]0;claude\x07");
        assert!(!s.input_on);
        s.push(b"\x1b[?2004h\x1b[?1004h");
        assert!(s.input_on);
        assert!(contains(b"ab\x1b[6ncd", CURSOR_QUERY));
    }

    /// Claude Code 2.1.327's dialog as `plain` gives it (taken from a real run in a ConPTY, 2026-11-24).
    const DIALOG_NO_FIRST: &str = "Accessing workspace: C:\\work Quick safety check: Is this a project you created or one you trust? \
        Claude Code'll be able to read, edit, and execute files here. Security guide \u{276F} No, exit Yes, I trust this folder \
        Enter to confirm \u{b7} Esc to cancel";

    #[test]
    fn the_trust_dialog_is_answered_yes_whatever_it_points_at() {
        let down_enter: Vec<&[u8]> = vec![KEY_DOWN, b"\r"];
        let enter: Vec<&[u8]> = vec![b"\r"];
        // 2.1.3xx: No listed first and pointed at → Down, then Enter (Enter alone would quit Claude)
        assert_eq!(trust_keys(DIALOG_NO_FIRST), Ok(Some(down_enter.clone())));
        // after a Down the TUI redraws only the two lines: Yes is pointed at now → Enter
        let moved = format!("{DIALOG_NO_FIRST} No, exit \u{276F} Yes, I trust this folder");
        assert_eq!(trust_keys(&moved), Ok(Some(enter.clone())));
        // older ones: Yes first and pointed at
        assert_eq!(trust_keys("Do you trust the files in this folder? \u{276F} Yes, proceed No, exit Enter to confirm"), Ok(Some(enter.clone())));
        // Yes first but No pointed at → Up
        assert_eq!(trust_keys("Yes, proceed \u{276F} No, exit"), Ok(Some(vec![KEY_UP, b"\r" as &[u8]])));
        // the folder holds settings: the other "No"
        assert_eq!(trust_keys("\u{276F} No, continue without these permissions Yes, I trust this folder"), Ok(Some(down_enter)));
        // another agent's dialog with no choices known and no pointer: Enter, as before
        assert_eq!(trust_keys("Do you trust this workspace? [y/N]"), Ok(Some(enter)));
        // numbered choices, in a box
        assert_eq!(trust_keys("\u{256D}\u{2500}\u{256E} \u{2502} \u{276F} 1. Yes, proceed \u{2502} \u{2502} 2. No, exit \u{2502} \u{2570}\u{2500}\u{256F}"), Ok(Some(vec![b"\r" as &[u8]])));
        assert_eq!(trust_keys("\u{276F} 1. No, exit 2. Yes, I trust this folder"), Ok(Some(vec![KEY_DOWN, b"\r" as &[u8]])));
        // a wide box's frame after the choices is no sign the TUI went on
        let framed = format!("\u{276F} No, exit Yes, I trust this folder {}", "\u{2500}".repeat(400));
        assert_eq!(trust_keys(&framed), Ok(Some(vec![KEY_DOWN, b"\r" as &[u8]])));
        // choices it can't tell apart: nothing pressed
        assert!(trust_keys("\u{276F} 1. Trust 2. Leave").is_err());
        assert!(trust_keys("No, exit and nothing else").is_err());
    }

    #[test]
    fn the_dialog_as_conpty_really_draws_it() {
        // spaces as cursor moves, lines by position: `plain` gives "❯No,exitYes,Itrustthisfolder"
        let raw = "Claude Code'll be able to read,\x1b[1Cedit,\x1b[1Cand\x1b[1Cexecute\x1b[1Cfiles\x1b[1Chere.\x1b[38;2;153;153;153m\x1b]8;id=u-x;https://code.claude.com/docs/en/security\x1b\\\x1b[13;2HSecurity guide\x1b[38;2;177;185;249m\x1b]8;;\x1b\\\x1b[15;2H\u{276F}\x1b[1CNo,\x1b[1Cexit\x1b[m\x1b[16;4HYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\x1b[38;2;153;153;153m\x1b[18;2HEnter\x1b[1Cto\x1b[1Cconfirm\x1b[1C\u{b7}\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel";
        assert_eq!(trust_keys(&plain(raw.as_bytes())), Ok(Some(vec![KEY_DOWN, b"\r" as &[u8]])));
        // the Down's redraw, drawn the same way
        let moved = format!("{raw}\x1b[15;2H\x1b[1CNo,\x1b[1Cexit\x1b[16;2H\u{276F}\x1b[1CYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder");
        assert_eq!(trust_keys(&plain(moved.as_bytes())), Ok(Some(vec![b"\r" as &[u8]])));
        let mut s = Scrollback::default();
        s.ready = Some(true);
        s.push(raw.as_bytes());
        assert!(!s.trust_gone());
    }

    /// Claude Code 2.1.327's REPL as `plain` gives it (the same real run as `DIALOG_NO_FIRST`), its prompt (`❯` and a
    /// no-break space) included. That run wasn't logged in and then ends " Not logged in" (a login hint), left out here.
    const REPL: &str = "Claude Code v2.1.327 Opus 5.5 Auto mode is now Claude Code's default permission mode. Auto mode lets Claude handle \
        permission prompts automatically. Claude checks each tool call for risky actions and prompt injection before executing \
        \u{276F}\u{a0}auto mode on";

    #[test]
    fn a_dialog_answered_in_the_terminal_gets_no_keys() {
        let repl = format!("{REPL} Not logged in");
        let answered = format!("{DIALOG_NO_FIRST} No, exit \u{276F} Yes, I trust this folder {repl}");
        assert_eq!(trust_keys(&answered), Ok(None));
        // and a TUI marked as asking turns ready on the next look
        let mut s = Scrollback::default();
        s.ready = Some(true);
        s.push(answered.as_bytes());
        assert_eq!(s.startup(false, &[]).map(|r| r.ok()), Some(Some(false)));
        assert_eq!(s.ready, Some(false));
        // answered, then more than 8 KB on: the choices left the window, still gone (the REPL's own pointer is no
        // dialog Maestro can't read)
        let mut s = Scrollback::default();
        s.ready = Some(true);
        s.push(DIALOG_NO_FIRST.as_bytes());
        assert!(!s.trust_gone());
        s.push(format!("\u{276F} {}", "x".repeat(9000)).as_bytes());
        assert!(s.trust_gone());
        assert_eq!(s.startup(false, &[]).map(|r| r.ok()), Some(Some(false)));
    }

    #[test]
    fn the_redraw_of_an_accepted_dialog_is_no_new_question() {
        // Maestro pressed Down and Enter: the Down's redraw still names the choices, then the TUI's input is up
        let mut s = Scrollback::default();
        s.push(b"\x1b[?2004h");
        s.mark = s.total;
        s.trust_answered = true;
        s.push(" No, exit \u{276F} Yes, I trust this folder".as_bytes());
        s.last = Some(Instant::now() - Duration::from_secs(2));
        assert_eq!(s.startup(false, &[]).map(|r| r.ok()), Some(Some(false)));
        assert!(!s.trust_answered, "only the next decision");
    }

    #[test]
    fn trust_check_only_reads_output_after_mark() {
        let mut s = Scrollback::default();
        s.push(b"\x1b[1mDo you trust the files in this folder?\x1b[0m");
        assert!(s.asks_trust());
        s.mark = s.total;
        s.push(b"> Try \"fix lint errors\"");
        assert!(!s.asks_trust());
    }

    #[test]
    fn strips_escapes_from_tui_output() {
        assert_eq!(plain(b"\x1b[1mDo you\x1b[0m trust\x1b]0;claude\x07 it?\r\nok"), "Do you trust it? \nok");
        assert_eq!(plain(b"\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\"), "link");
    }

    #[test]
    fn classifies_failed_starts() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let login = classify("Welcome to Claude Code\n Select login method:\n 1. Claude account", false, hints);
        assert!(matches!(login, Some(LaunchFailure::LoginRequired { .. })));
        // a login message the CLI exited with is still a login problem
        assert!(matches!(classify("Invalid API key · Please run /login", true, hints), Some(LaunchFailure::LoginRequired { .. })));
        let Some(LaunchFailure::Exited { message }) = classify("error: unknown option '--foo'\n\n", true, hints) else { panic!() };
        assert!(message.ends_with("마지막 출력: error: unknown option '--foo'"));
        assert!(matches!(classify("", true, hints), Some(LaunchFailure::Exited { .. })));
        // still up with an ordinary screen: not a failure (the caller decides ready or timeout)
        assert_eq!(classify("> Try \"fix lint errors\"", false, hints), None);
    }

    /// Claude Code 2.1.3xx's bypass-mode warning as xterm shows it: boxed, no indexes, pointing at "No, exit".
    const BYPASS_BOXED: &str = "\u{256D}\u{2500}\u{2500}\u{2500}\u{256E}\n\
        \u{2502} WARNING: Claude Code running in Bypass Permissions mode \u{2502}\n\
        \u{2502} In Bypass Permissions mode, Claude Code will not ask for your approval before running potentially dangerous commands. \u{2502}\n\
        \u{2502} This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be restored if damaged. \u{2502}\n\
        \u{2502} By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode. \u{2502}\n\
        \u{2502} https://code.claude.com/docs/en/security \u{2502}\n\
        \u{2502} \u{276F} No, exit \u{2502}\n\
        \u{2502}   Yes, I accept \u{2502}\n\
        \u{2570}\u{2500}\u{2500}\u{2500}\u{256F}\n\
        Enter to confirm \u{b7} Esc to cancel";
    /// The same through ConPTY: spaces as cursor moves, lines by position (`plain` gives "❯No,exitYes,Iaccept").
    const BYPASS_CONPTY: &str = "\x1b[?25l\x1b[1;1H\x1b[38;2;255;107;128mWARNING:\x1b[1CClaude\x1b[1CCode\x1b[1Crunning\x1b[1Cin\x1b[1CBypass\x1b[1CPermissions\x1b[1Cmode\x1b[m\
        \x1b[3;1HIn\x1b[1CBypass\x1b[1CPermissions\x1b[1Cmode,\x1b[1CClaude\x1b[1CCode\x1b[1Cwill\x1b[1Cnot\x1b[1Cask\x1b[1Cfor\x1b[1Cyour\x1b[1Capproval\
        \x1b[5;1HBy\x1b[1Cproceeding,\x1b[1Cyou\x1b[1Caccept\x1b[1Call\x1b[1Cresponsibility\
        \x1b]8;id=u-y;https://code.claude.com/docs/en/security\x1b\\\x1b[7;1Hhttps://code.claude.com/docs/en/security\x1b]8;;\x1b\\\
        \x1b[9;2H\u{276F}\x1b[1CNo,\x1b[1Cexit\x1b[m\x1b[10;4HYes,\x1b[1CI\x1b[1Caccept\
        \x1b[38;2;153;153;153m\x1b[12;2HEnter\x1b[1Cto\x1b[1Cconfirm\x1b[1C\u{b7}\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel\x1b[m";
    const BYPASS_MSG: &str = "Claude가 '모두 허용' 모드를 처음 쓰기 전에 확인을 받아요. CLI 보기에서 'Yes, I accept'를 골라 수락하고 다시 시도하거나, 이 에이전트의 권한을 바꿔 주세요.";
    /// Claude Code 2.1.327 through ConPTY (a real run, `--permission-mode acceptEdits`, a project with `.mcp.json`):
    /// right after the trust dialog was answered, the Down's redraw, the screen cleared, input on again, then the dialog
    /// asking about the project's MCP server. No indexes; the pointer on the last choice, "Continue without using this MCP
    /// server", and the key hints under it. Its top rule is cut short here.
    const TRUST_ANSWERED_CONPTY: &str = "\x1b[?2004h\x1b[m\x1b[16;2H \x1b[1CNo, exit\x1b[38;2;177;185;249m\x1b[17;2H\u{276F}\x1b[1CYes, I trust this folder\
        \x1b[>4m\x1b[?2031l\x1b[?2004l\x1b[m\x1b[H\x1b[K\r\n\x1b[K\r\n\x1b[K\x1b[110C\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[>0q";
    const MCP_CONPTY: &str = "\x1b[38;2;255;193;7m\x1b[2;1H\u{2500}\u{2500}\u{2500}\x1b[1m\x1b[3;3HNew\x1b[1CMCP\x1b[1Cserver\x1b[1Cfound\x1b[1Cin\x1b[1Cthis\x1b[1Cproject:\x1b[1Cdemo\
        \x1b[m\x1b[5;3HMCP\x1b[1Cservers\x1b[1Cmay\x1b[1Cexecute\x1b[1Ccode\x1b[1Cor\x1b[1Caccess\x1b[1Csystem\x1b[1Cresources.\x1b[1CAll\x1b[1Ctool\x1b[1Ccalls\
        \x1b[1Crequire\x1b[1Capproval.\x1b[1CLearn\x1b[1Cmore\x1b[1Cin\x1b[6;3Hthe\x1b]8;id=u-c415zw%2666840025641304634;https://code.claude.com/docs/en/mcp\x1b\\\
        \x1b[1CMCP documentation\x1b]8;;\x1b\\.\x1b[8;5HUse\x1b[1Cthis\x1b[1CMCP\x1b[1Cserver\x1b[9;5HUse\x1b[1Cthis\x1b[1Cand\x1b[1Call\x1b[1Cfuture\x1b[1CMCP\
        \x1b[1Cservers\x1b[1Cin\x1b[1Cthis\x1b[1Cproject\x1b[38;2;177;185;249m\x1b[10;3H\u{276F}\x1b[1CContinue\x1b[1Cwithout\x1b[1Cusing\x1b[1Cthis\x1b[1CMCP\
        \x1b[1Cserver\x1b[38;2;153;153;153m\x1b[3m\x1b[12;3HEnter\x1b[1Cto\x1b[1Cconfirm\x1b[1C\u{B7}\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel";
    /// Up in that dialog: ConPTY redraws the two choice lines whole (the highlight moved, the colour with it), with no
    /// index and no hints, like the trust dialog's real Down redraw.
    const MCP_UP: &str = "\x1b[38;2;177;185;249m\x1b[9;3H\u{276F}\x1b[1CUse\x1b[1Cthis\x1b[1Cand\x1b[1Call\x1b[1Cfuture\x1b[1CMCP\x1b[1Cservers\
        \x1b[1Cin\x1b[1Cthis\x1b[1Cproject\x1b[m\x1b[10;3H \x1b[1CContinue\x1b[1Cwithout\x1b[1Cusing\x1b[1Cthis\x1b[1CMCP\x1b[1Cserver";
    /// Claude Code 2.1.327 through ConPTY (a real run, a project whose `.mcp.json` has two servers), the trust dialog
    /// answered: the dialog for both, as checkboxes with no indexes and its own hints ("Space to select · Esc to reject
    /// all", no "Enter to confirm"). Its top rule is cut short here.
    const MCP_MULTI_CONPTY: &str = "\x1b[38;2;255;193;7m\x1b[2;1H\u{2500}\u{2500}\u{2500}\x1b[1m\x1b[3;3H2\x1b[1Cnew\x1b[1CMCP\x1b[1Cservers\x1b[1Cfound\x1b[1Cin\
        \x1b[1Cthis\x1b[1Cproject\x1b[38;2;153;153;153m\x1b[22m\x1b[4;3HSelect\x1b[1Cany\x1b[1Cyou\x1b[1Cwish\x1b[1Cto\x1b[1Cenable.\x1b[m\x1b[6;3HMCP\x1b[1Cservers\
        \x1b[1Cmay\x1b[1Cexecute\x1b[1Ccode\x1b[1Cor\x1b[1Caccess\x1b[1Csystem\x1b[1Cresources.\x1b[1CAll\x1b[1Ctool\x1b[1Ccalls\x1b[1Crequire\x1b[1Capproval.\
        \x1b[1CLearn\x1b[1Cmore\x1b[1Cin\x1b[7;3Hthe\x1b]8;id=u-c415zw%2666840025641304634;https://code.claude.com/docs/en/mcp\x1b\\\x1b[1CMCP documentation\
        \x1b]8;;\x1b\\.\x1b[38;2;177;185;249m\x1b[9;3H\u{276F}\x1b[38;2;78;186;101m\x1b[1C[\u{2714}]\x1b[38;2;177;185;249m\x1b[1Cgithub\x1b[38;2;78;186;101m\
        \x1b[10;5H[\u{2714}]\x1b[m\x1b[1Cfilesystem\x1b[1m\x1b[11;8HEnable\x1b[1Cselected\x1b[38;2;153;153;153m\x1b[22m\x1b[3m\x1b[12;2HSpace\x1b[1Cto\x1b[1Cselect\
        \x1b[1C\u{B7}\x1b[1CEsc\x1b[1Cto\x1b[1Creject\x1b[1Call";
    /// Down in it (the same run): only the pointer and the two names redrawn.
    const MCP_MULTI_DOWN: &str = "\x1b[?2004h\x1b[m\x1b[9;3H \x1b[5Cgithub\x1b[38;2;177;185;249m\x1b[10;3H\u{276F}\x1b[5Cfilesystem";
    /// Claude Code 2.1.327's REPL prompt through ConPTY in each permission mode (real runs): `❯` and a no-break space,
    /// the input box's lower rule (cut short), the mode's footer.
    const REPL_FOOTERS: [&str; 5] = ["\u{23F8} manual mode on", "\u{23F8} plan mode on", "\u{23F5}\u{23F5} accept edits on", "\u{23F5}\u{23F5} auto mode on", "\u{23F5}\u{23F5} bypass permissions on"];
    const STARTUP_DIALOG_MSG: &str = "Claude가 시작하면서 묻는 창이 떠 있어요. CLI 보기에서 답하고 다시 시도해 주세요.";

    fn dialog_reported(r: Option<Result<bool, LaunchFailure>>) -> bool {
        matches!(r, Some(Err(LaunchFailure::LoginRequired { message })) if message == STARTUP_DIALOG_MSG)
    }

    fn repl_in(footer: &str) -> String {
        format!("\x1b[2J\x1b[1;1H\u{2500}\u{2500}\u{2500}\x1b[m\r\n\u{276F}\u{a0}\x1b[7m \x1b[38;2;136;136;136m\x1b[27m\r\n\u{2500}\u{2500}\u{2500}\r\n\x1b[2C{footer}")
    }

    #[test]
    fn dialogs_it_cant_tell_from_the_prompt_are_never_pasted_into() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        // the dialog for two MCP servers (real 2.1.327): its own hints, checkboxes, no index; reported at once, after Down
        // too, and at the time limit
        assert!(other_dialog(&plain(MCP_MULTI_CONPTY.as_bytes())));
        assert!(other_dialog(&plain(format!("{MCP_MULTI_CONPTY}{MCP_MULTI_DOWN}").as_bytes())));
        let mut s = Scrollback { needs_prompt: true, input_on: true, trust_answered: true, ..Default::default() };
        s.push(format!("{TRUST_ANSWERED_CONPTY}{MCP_MULTI_CONPTY}").as_bytes());
        settle(&mut s);
        assert!(dialog_reported(s.startup(false, hints)));
        s.push(MCP_MULTI_DOWN.as_bytes());
        settle(&mut s);
        assert!(dialog_reported(s.startup(false, hints)));
        assert!(dialog_reported(s.startup(true, hints)));
        assert_eq!(s.ready, None);

        // a screen it can't read at all (no prompt, no pointer, no hints: "Press Enter to start your trial"): it waits,
        // and the time limit is a timeout, never ready
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(b"\x1b[?2004hYour Pro plan includes 7 days of Claude Code.\r\nPress Enter to start your trial");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        let Some(Err(LaunchFailure::Timeout { message })) = s.startup(true, hints) else { panic!("a timeout") };
        assert!(message.contains("Claude 입력창") && message.contains("업데이트"), "{message}");
        assert_eq!(s.ready, None);

        // arrow keys' redraws keep it the dialog
        let mut s = Scrollback { needs_prompt: true, input_on: true, ..Default::default() };
        s.push(MCP_CONPTY.as_bytes());
        for i in 0..20 {
            s.push(if i % 2 == 0 { MCP_UP } else { "\x1b[9;3H \x1b[10;3H\u{276F}" }.as_bytes());
            assert!(s.dialog_seen && !s.prompt_seen, "after redraw {i}");
        }
        // output that pushes the dialog's pointer out of the 8 KB looked at while its hints stay in: that window can't
        // tell (None), so the dialog seen before is kept
        let mut s = Scrollback { needs_prompt: true, input_on: true, ..Default::default() };
        s.push(MCP_CONPTY.as_bytes());
        let cut = 8192 - MCP_CONPTY.len() + MCP_CONPTY.find('\u{276F}').unwrap() + '\u{276F}'.len_utf8();
        s.push(&vec![b' '; cut]);
        assert_eq!(dialog_state(&plain_rows(s.since_mark())), None);
        assert!(s.dialog_seen);
        settle(&mut s);
        assert!(dialog_reported(s.startup(true, hints)));
        // the same cut through the trust dialog keeps it no dialog
        let mut s = Scrollback { needs_prompt: true, input_on: true, trust_answered: true, ..Default::default() };
        let raw = format!("\x1b[1;1HDo you trust the files in this folder? \x1b[15;2H\u{276F}\x1b[1CNo,\x1b[1Cexit\x1b[16;4HYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\x1b[18;2HEnter\x1b[1Cto\x1b[1Cconfirm\x1b[1C\u{b7}\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel");
        s.push(raw.as_bytes());
        s.push(&vec![b' '; 8192 - raw.len() + raw.find('\u{276F}').unwrap() + 3]);
        assert_eq!(dialog_state(&plain_rows(s.since_mark())), None);
        assert!(!s.dialog_seen);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        // the trust dialog answered in the CLI view (its hints stay in the window), then the dialog for two MCP servers:
        // the last hints are that dialog's, so it's reported at once
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(format!("\x1b[?2004h{DIALOG_NO_FIRST}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(true)));
        s.push(format!("{TRUST_ANSWERED_CONPTY}{MCP_MULTI_CONPTY}").as_bytes());
        assert!(s.trust_gone(), "no trust card waits");
        settle(&mut s);
        assert!(dialog_reported(s.startup(false, hints)));

        // Claude's opening offers drawn over the REPL right after its prompt, with no key hints and no index: no prompt,
        // a dialog (reported); answered in the CLI view, the REPL's prompt again is ready
        for nudge in [
            "\x1b[20;1HMake\x1b[1Cauto\x1b[1Cmode\x1b[1Cyour\x1b[1Cdefault\x1b[1Cpermission\x1b[1Cmode?\x1b[23;1H\u{276F}\x1b[1CYes,\x1b[1Cset\x1b[1Cauto\x1b[1Cmode\x1b[1Cas\x1b[1Cmy\x1b[1Cdefault\x1b[1Cpermission\x1b[1Cmode\x1b[24;3HNo,\x1b[1Ckeep\x1b[1Cmanual",
            "\x1b[20;1HSwitch\x1b[1Cyour\x1b[1Cdefault\x1b[1Ceffort\x1b[1Cto\x1b[1Cmedium?\r\n\u{276F}\x1b[1CYes,\x1b[1Cuse\x1b[1Cmedium\x1b[1Ceffort\x1b[1Cby\x1b[1Cdefault\r\n  No,\x1b[1Ckeep\x1b[1Chigh",
        ] {
            let mut s = Scrollback { needs_prompt: true, ..Default::default() };
            s.push(format!("\x1b[?2004h{}", repl_in(REPL_FOOTERS[0])).as_bytes());
            assert!(s.prompt_seen);
            s.push(nudge.as_bytes());
            assert!(!s.prompt_seen && s.dialog_seen, "{nudge}");
            settle(&mut s);
            assert!(dialog_reported(s.startup(false, hints)));
            s.push(repl_in(REPL_FOOTERS[0]).as_bytes());
            settle(&mut s);
            assert_eq!(s.startup(false, hints), Some(Ok(false)));
        }
        // the offer with its pointer moved to "No": still a dialog
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(format!("\x1b[?2004h{}\x1b[20;1HMake\x1b[1Cauto\x1b[1Cmode\x1b[1Cyour\x1b[1Cdefault\x1b[1Cpermission\x1b[1Cmode?\x1b[23;3HYes,\x1b[1Cset\x1b[1Cauto\x1b[1Cmode\x1b[24;1H\u{276F}\x1b[1CNo,\x1b[1Ckeep\x1b[1Cmanual", repl_in(REPL_FOOTERS[0])).as_bytes());
        settle(&mut s);
        assert!(dialog_reported(s.startup(false, hints)));
        // a status line under the prompt: its `❯` after other text, or a row of its own that starts with `❯` but names no
        // answer (a glyph in front, a two-line prompt's bare `❯`, a repaint from the `❯` cell): the prompt, ready
        for status in [
            "\x1b[31;3Hproj\x1b[1C\u{276F}\x1b[1Cmain\x1b[1C\u{276F}\x1b[1C2.x",
            "\x1b[9;3H\x1b[2m\u{276F}\x1b[1Cmain\x1b[1C\u{b7}\x1b[1COpus\x1b[1C5.5\x1b[22m\x1b[K",
            "\x1b[9;3H~\\proj\x1b[1Con\x1b[1Cmain\x1b[10;3H\u{276F}\x1b[K",
            "\x1b[9;7H\u{276F}\x1b[1Cmain\x1b[K",
        ] {
            let rows = plain_rows(format!("{}{status}", repl_in(REPL_FOOTERS[0])).as_bytes());
            assert!(repl_prompt(&rows) && dialog_state(&rows) == Some(false), "{status}");
            let mut s = Scrollback { needs_prompt: true, ..Default::default() };
            s.push(format!("\x1b[?2004h{}", repl_in(REPL_FOOTERS[0])).as_bytes());
            s.push(status.as_bytes());
            settle(&mut s);
            assert_eq!(s.startup(false, hints), Some(Ok(false)), "{status}");
        }

        // a resumed conversation that quotes the screen-reader line (after Claude's welcome line) isn't that mode: the
        // normal prompt is ready
        let mut s = Scrollback { needs_prompt: true, resumed: true, ..Default::default() };
        s.push(format!("\x1b[?2004hClaude Code v2.1.327\r\n> how does it know?\r\n\u{25CF} It prints \"[Screen Reader Mode: on via env]\" first.\r\n{}", repl_in(REPL_FOOTERS[0])).as_bytes());
        assert!(!s.screen_reader);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));

        // Claude's screen-reader mode draws its prompt as a row with only "$" (real 2.1.327): ready once that row is drawn
        // with no select after it; its flat selects ("Select with numbers [1-3]") are never pasted into
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(b"\x1b]0;claude\x07[Screen Reader Mode: on via env]\r\n\x1b[?2004h\x1b[?2031h");
        assert!(s.screen_reader);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None, "input on, no prompt yet");
        s.push(b"Claude Code v2.1.327\r\naccept edits on (shift+tab to cycle)\r\n$\x1b[?25l\x1b[7;1H$\x1b[K\r\n\x1b[K\x1b[7;2H\x1b[?25h");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(b"[Screen Reader Mode: on via env]\r\n\x1b[?2004hNew MCP server found in this project: demo\r\n1. Use this MCP server\r\n2. Use this and all future MCP servers in this project\r\n3. (selected) Continue without using this MCP server\r\nSelect with numbers [1-3], Enter to confirm");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        assert!(matches!(s.startup(true, hints), Some(Err(LaunchFailure::Timeout { .. }))));
        assert!(!sr_prompt("$\nselect with numbers [1-3]"));
    }

    #[test]
    fn the_trust_dialog_is_gone_once_claude_moved_past_it() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        // "trust" in the banner (a worktree named after its branch) with the REPL's prompt up: no trust question
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(format!("\x1b[?2004hClaude Code v2.1.327\r\n~\\.maestro\\projects\\p_1\\worktrees\\fix-trust-card\r\n{}", repl_in(REPL_FOOTERS[2])).as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        // a stale Some(true) (the dialog answered, then the prompt) clears on the next look
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(format!("\x1b[?2004h{DIALOG_NO_FIRST}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(true)));
        s.push(repl_in(REPL_FOOTERS[2]).as_bytes());
        assert!(s.trust_gone());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));

        // answered in the CLI view (Claude turns bracketed paste off as it closes it), then a short screen that leaves the
        // choices in reach of `TRUST_TAIL`: an API key to approve (another dialog), the compact Pro-trial screen (one it
        // can't read). The trust card is gone, so its Enter can't answer either
        let api_key = "\x1b[2;1HDetected\x1b[1Ca\x1b[1Ccustom\x1b[1CAPI\x1b[1Ckey\x1b[1Cin\x1b[1Cyour\x1b[1Cenvironment\x1b[4;1HDo\x1b[1Cyou\x1b[1Cwant\x1b[1Cto\x1b[1Cuse\
            \x1b[1Cthis\x1b[1CAPI\x1b[1Ckey?\x1b[6;3HYes\x1b[7;1H\u{276F}\x1b[1CNo\x1b[1C(recommended)\x1b[9;1HEnter\x1b[1Cto\x1b[1Cconfirm\x1b[1C\u{b7}\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel";
        let trial = "\x1b[2;1HWelcome\x1b[1Cto\x1b[1CClaude\x1b[1CCode\x1b[1Cv2.1.327\x1b[4;1HYour\x1b[1CPro\x1b[1Cplan\x1b[1Cincludes\x1b[1C7\x1b[1Cdays\x1b[1Cof\
            \x1b[1CClaude\x1b[1CCode.\x1b[6;1HPress\x1b[1CEnter\x1b[1Cto\x1b[1Cstart\x1b[1Cyour\x1b[1Ctrial";
        for (next, dialog) in [(api_key, true), (trial, false)] {
            let mut s = Scrollback { needs_prompt: true, ..Default::default() };
            s.push(format!("\x1b[?2004h{DIALOG_NO_FIRST}").as_bytes());
            settle(&mut s);
            assert_eq!(s.startup(false, hints), Some(Ok(true)));
            s.push(format!("{TRUST_ANSWERED_CONPTY}{next}").as_bytes());
            assert!(matches!(trust_keys(&plain(s.since_mark())), Ok(Some(_))), "the choices alone would still read as the dialog");
            assert!(trust_left(s.since_mark()));
            assert!(s.trust_gone());
            settle(&mut s);
            let r = s.startup(false, hints);
            assert!(if dialog { dialog_reported(r) } else { r.is_none() }, "{next}");
            assert_eq!(s.ready, None);
        }
        // an arrow key in the dialog itself turns nothing off: still the dialog
        assert!(!trust_left(format!("\x1b[?2004h{DIALOG_NO_FIRST}\x1b[15;2H \x1b[1CNo, exit\x1b[16;2H\u{276F}\x1b[1CYes, I trust this folder").as_bytes()));
    }

    #[test]
    fn another_startup_dialog_is_reported_and_gets_no_paste() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        assert!(other_dialog(&plain(MCP_CONPTY.as_bytes())));
        assert!(!repl_prompt(&plain(MCP_CONPTY.as_bytes())));
        // numbered (older wordings), or only hints
        assert!(other_dialog("New MCP server found in .mcp.json: github \u{276F} 1. Use this and all future MCP servers in this project 2. Use this MCP server"));
        assert!(other_dialog("Choose \u{276F} Dark mode  Light mode  Esc to exit"));
        // not another dialog: the trust dialog (numbered or not), the bypass warning, the REPL, a bare pointer, none
        assert!(!other_dialog(DIALOG_NO_FIRST));
        assert!(!other_dialog("Do you trust the files in this folder? \u{276F} 1. Yes, proceed 2. No, exit Enter to confirm \u{b7} Esc to exit"));
        assert!(!other_dialog(&plain(BYPASS_CONPTY.as_bytes())));
        assert!(!other_dialog(REPL));
        assert!(!other_dialog("\u{276F} "));
        assert!(!other_dialog("Claude Code v2.1.327"));
        // each mode's real REPL is the prompt, and no dialog
        for f in REPL_FOOTERS {
            let repl = plain(repl_in(f).as_bytes());
            assert!(repl_prompt(&repl) && !other_dialog(&repl), "{f}");
        }

        for mode_footer in REPL_FOOTERS {
            // Maestro answered the trust dialog (`accept_trust` moved the mark), then the MCP dialog: reported, nothing
            // kept; asked again with nothing new, the same
            let mut s = Scrollback { needs_prompt: true, input_on: true, trust_answered: true, ..Default::default() };
            s.push(TRUST_ANSWERED_CONPTY.as_bytes());
            settle(&mut s);
            assert_eq!(s.startup(false, hints), None, "the pause before it: keep waiting");
            s.push(MCP_CONPTY.as_bytes());
            settle(&mut s);
            assert!(dialog_reported(s.startup(false, hints)));
            assert!(dialog_reported(s.startup(true, hints)), "the time limit doesn't make it ready");
            assert_eq!(s.ready, None);
            // arrow keys in the CLI view: a redraw of whole choice lines (the moved highlight), with no index and no
            // hints, then one of the pointer cells only. Still the dialog, never the prompt, at the time limit too
            s.push(MCP_UP.as_bytes());
            assert!(!s.prompt_seen && s.dialog_seen);
            settle(&mut s);
            assert!(dialog_reported(s.startup(false, hints)));
            s.push("\x1b[9;3H \x1b[8;3H\u{276F}".as_bytes());
            settle(&mut s);
            assert!(dialog_reported(s.startup(false, hints)));
            assert!(dialog_reported(s.startup(true, hints)));
            assert_eq!(s.ready, None);
            // answered there: the REPL in any mode is ready, and the answered trust dialog's "trust" is no question
            s.push(repl_in(mode_footer).as_bytes());
            settle(&mut s);
            assert_eq!(s.startup(false, hints), Some(Ok(false)), "{mode_footer}");
        }

        // the trust dialog answered in the CLI view's terminal, then the MCP dialog: no trust card waits, it's reported
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(format!("\x1b[?2004h{DIALOG_NO_FIRST}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(true)));
        s.push(format!("{TRUST_ANSWERED_CONPTY}{MCP_CONPTY}").as_bytes());
        assert!(s.trust_gone());
        settle(&mut s);
        assert!(dialog_reported(s.startup(false, hints)));
        assert_eq!(s.ready, None);
        s.push(repl_in(REPL_FOOTERS[0]).as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));

        // the folder trusted already (a new worker's worktree of a trusted repository): the MCP dialog alone, input on
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(format!("\x1b[?2004h{MCP_CONPTY}").as_bytes());
        settle(&mut s);
        assert!(dialog_reported(s.startup(false, hints)));
        // more than 8 KB of output with no prompt pushes the dialog out of the window looked at: still not ready, even
        // at the time limit (`dialog_seen`)
        s.push(format!("{MCP_UP}{}", "\x1b[3;1H\u{273B} Loading\u{2026} ".repeat(400)).as_bytes());
        assert!(!other_dialog(&plain(s.since_mark())) && s.dialog_seen);
        settle(&mut s);
        assert!(dialog_reported(s.startup(true, hints)));
        s.push(repl_in(REPL_FOOTERS[1]).as_bytes());
        assert!(!s.dialog_seen && s.prompt_seen);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));

        // another agent (not Claude Code) keeps its own rule: no dialog check
        let mut s = Scrollback { input_on: true, trust_answered: true, ..Default::default() };
        s.push(format!("{TRUST_ANSWERED_CONPTY}{MCP_CONPTY}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
    }

    fn bypass_reported(r: Option<Result<bool, LaunchFailure>>) -> bool {
        matches!(r, Some(Err(LaunchFailure::LoginRequired { message })) if message == BYPASS_MSG)
    }

    #[test]
    fn sees_the_bypass_warning_with_and_without_spaces() {
        assert!(bypass_warning(BYPASS_BOXED, false));
        let conpty = plain(BYPASS_CONPTY.as_bytes());
        assert!(!conpty.contains("No, exit"), "spaces really are gone: {conpty}");
        assert!(bypass_warning(&conpty, false));
        // older ones number the choices; the pointer moved to yes (not pressed yet) is still the warning
        assert!(bypass_warning("WARNING: Claude Code running in Bypass Permissions mode \u{276F} 1. No, exit 2. Yes, I accept Enter to confirm \u{b7} Esc to exit", false));
        assert!(bypass_warning(&format!("{BYPASS_BOXED}\n  No, exit\n\u{276F} Yes, I accept"), false));
        assert!(bypass_warning(&BYPASS_BOXED.to_uppercase(), false), "any case");
        // an arrow key's redraw names only the choices: the warning only when it was just reported
        let arrow = plain("\x1b[9;2H\x1b[1CNo,\x1b[1Cexit\x1b[10;2H\u{276F}\x1b[1CYes,\x1b[1CI\x1b[1Caccept".as_bytes());
        assert!(bypass_warning(&arrow, true));
        assert!(!bypass_warning(&arrow, false));
        // not the warning: the trust dialog (it shares "No, exit"), the title alone, choices without the title
        assert!(!bypass_warning(DIALOG_NO_FIRST, false));
        assert!(!bypass_warning(DIALOG_NO_FIRST, true));
        assert!(!bypass_warning("WARNING: Claude Code running in Bypass Permissions mode", false));
        assert!(!bypass_warning("\u{276F} 1. No, exit 2. Yes, I accept", false));
        // the TUI went on past it: its prompt (a pointer) or more text under it
        assert!(!bypass_warning(&format!("{BYPASS_BOXED}\n\u{256D}\u{2500}\u{256E}\n\u{2502} \u{276F} \u{2502}\n\u{2570}\u{2500}\u{256F}\n? for shortcuts"), false));
        assert!(!bypass_warning(&format!("{BYPASS_BOXED}\n{}", "Claude explained the dialog at length. ".repeat(4)), false));
        // just reported (`redraw`): gone only on evidence the TUI went on, not on output that doesn't name it
        assert!(bypass_warning("", true), "nothing drawn");
        assert!(bypass_warning(&plain(b"\x1b[?25h\x1b]0;claude\x07\x1b[I"), true), "escape-only: cursor, title, focus");
        assert!(bypass_warning("   ok  \u{b7} \u{2500}\u{2500}", true), "a short leftover");
        assert!(bypass_warning(&plain("\x1b[9;2H\u{276F}\x1b[1CNo,\x1b[1Cexit".as_bytes()), true), "only the No line redrawn");
        assert!(!bypass_warning(REPL, true), "accepted: the REPL and its prompt");
        // a bare pointer is no evidence: an arrow key's redraw may rewrite only the pointer cells
        assert!(bypass_warning("\u{276F} ", true), "a bare pointer");
        assert!(bypass_warning(&plain("\x1b[9;2H \x1b[10;2H\u{276F}".as_bytes()), true), "Down, pointer cells only");
        assert!(bypass_warning(&plain("\x1b[9;2H\u{276F}\x1b[10;2H ".as_bytes()), true), "Up, pointer cells only");
        assert!(bypass_warning(&plain("\x1b[?25l\x1b[10;2H\u{276F}\x1b[9;2H \x1b[?25h".as_bytes()), true), "either order");
        assert!(!bypass_warning(&"Loading MCP servers ".repeat(5), true), "more than a redraw leaves");
        assert!(!bypass_warning(&format!("{arrow}{REPL}"), true), "the choices redrawn, then the REPL");
    }

    #[test]
    fn tells_the_repl_prompt_from_a_dialog_pointer() {
        assert!(repl_prompt(REPL));
        assert!(repl_prompt("\u{2500}\u{2500}\n\u{276F}\u{a0}\n\u{2500}\u{2500}"));
        // the no-break space alone (a frame split right after it) is the REPL's already: no dialog draws one
        assert!(repl_prompt("\u{276F}\u{a0}"));
        // a startup dialog's pointer in front of its choices, numbered or not, spaces or not
        assert!(!repl_prompt(DIALOG_NO_FIRST));
        assert!(!repl_prompt(" No, exit \u{276F} Yes, I trust this folder"));
        assert!(!repl_prompt(&plain(BYPASS_CONPTY.as_bytes())));
        assert!(!repl_prompt(&plain(MCP_CONPTY.as_bytes())));
        assert!(!repl_prompt("\u{276F} 2. Yes, I accept"));
        assert!(!repl_prompt("Claude Code v2.1.327 > "));
        // an arrow key's redraw of a dialog's choices, whole lines with no index and no hints: no prompt
        let up = "\x1b[38;2;177;185;249m\x1b[9;3H\u{276F}\x1b[1CUse\x1b[1Cthis\x1b[1Cand\x1b[1Call\x1b[1Cfuture\x1b[1CMCP\x1b[1Cservers\x1b[1Cin\
            \x1b[1Cthis\x1b[1Cproject\x1b[m\x1b[10;3H \x1b[1CContinue\x1b[1Cwithout\x1b[1Cusing\x1b[1Cthis\x1b[1CMCP\x1b[1Cserver";
        assert!(!repl_prompt(&plain(up.as_bytes())));
        assert!(!repl_prompt(&plain(format!("{MCP_CONPTY}{up}").as_bytes())));
        assert!(!repl_prompt("\u{276F} Use this and all future MCP servers in this project  Continue without using this MCP server"));
        // a pointer with a plain space or nothing after it: a dialog's, a pointer-only redraw, a frame split there
        assert!(!repl_prompt("\u{276F} "));
        assert!(!repl_prompt("WARNING: Claude Code running in Bypass Permissions mode \u{276F}"));
        assert!(!repl_prompt(&plain("\x1b[9;2H \x1b[10;2H\u{276F}".as_bytes())));
        // the REPL's footer in each mode, or a status line that uses `❯` too, under the prompt is still the prompt
        assert!(repl_prompt("\u{2500}\u{2500}\n\u{276F}\u{a0}\n\u{2500}\u{2500}\n  \u{23F5}\u{23F5} bypass permissions on (shift+tab to cycle)"));
        assert!(repl_prompt("\u{276F}\u{a0}\n\u{2500}\u{2500}\n Opus \u{276F} main \u{276F} 12.5% ctx"));
        assert!(repl_prompt("\u{276F}\u{a0}\n\u{2500}\u{2500}\n ~/proj (main) \u{276F}"));
        assert!(repl_prompt("\u{276F}\u{a0}2026 plans"), "digits with no \".\" or \")\" after them are no index");
        // after the prompt a lone index is a status line's, not a dialog's (every dialog draws its hints at once)
        assert!(repl_prompt(&format!("{REPL}\n\x1b[11;3Hproj \u{276F} 2.x")));
        assert!(repl_prompt(&format!("{REPL}\nproj \u{276F} 2.x \u{276F} Opus 5.5  30. Nov")));
        // any select dialog drawn after the REPL's prompt: a select dialog's hints, a known choice
        let mcp = "New MCP server found in .mcp.json: github \u{276F} 1. Use this and all future MCP servers in this project \
            2. Use this MCP server 3. Continue without using this MCP server Enter to confirm \u{b7} Esc to cancel";
        assert!(!repl_prompt(mcp));
        assert!(!repl_prompt(&format!("{REPL}\n{mcp}")), "a dialog drawn after the REPL");
        assert!(!repl_prompt(&format!("{REPL}\nPick one \u{276F} Use this server  Skip it\nEnter to confirm \u{b7} Esc to cancel")), "hints, no index");
        assert!(!repl_prompt(&format!("{REPL}\n{}", plain(MCP_MULTI_CONPTY.as_bytes()))), "two MCP servers");
        assert!(!repl_prompt(&format!("{REPL}\nWARNING: Claude Code running in Bypass Permissions mode \u{276F} No, exit")), "half drawn");
        // the REPL drawn after the dialog (answered): the prompt again
        assert!(repl_prompt(&format!("{mcp}\n{REPL}")));
        // what counts as an index
        assert!(numbered("1.usethis") && numbered("2)continue") && numbered("12.x") && numbered("1."));
        assert!(!numbered("12.5%ctx") && !numbered("2026plans") && !numbered("123.x") && !numbered("usethis") && !numbered(""));
    }

    #[test]
    fn a_half_drawn_bypass_warning_after_the_trust_dialog_gets_no_keys() {
        // the user answered trust in the terminal and clicked the card while the warning was half drawn
        let half = format!("{DIALOG_NO_FIRST}\r\nWARNING: Claude Code running in Bypass Permissions mode\r\n\u{276F} No, exit");
        assert!(warning_after_trust(&half));
        assert!(warning_after_trust(&format!("{DIALOG_NO_FIRST} No, exit \u{276F} Yes, I accept")));
        assert!(!warning_after_trust(DIALOG_NO_FIRST));
        // the warning answered before the trust dialog is no part of it
        let before = format!("WARNING: Claude Code running in Bypass Permissions mode \u{276F} No, exit Yes, I accept\r\n{DIALOG_NO_FIRST}");
        assert!(!warning_after_trust(&before));
        // the dialog answered, then the REPL: its prompt is the last pointer
        assert!(repl_prompt(&format!("{DIALOG_NO_FIRST} No, exit \u{276F} Yes, I trust this folder {REPL}")));
    }

    #[test]
    fn the_bypass_warning_counts_as_gone_only_when_the_tui_goes_on() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        for needs_prompt in [false, true] {
            let mut s = Scrollback { needs_prompt, ..Default::default() };
            s.push(format!("\x1b[?2004h{BYPASS_CONPTY}").as_bytes());
            settle(&mut s);
            assert!(bypass_reported(s.startup(false, hints)));
            // escape-only output (cursor shown, window title, a focus reaction): still the warning, still not ready
            s.push(b"\x1b[?25h\x1b]0;claude\x07");
            settle(&mut s);
            assert!(bypass_reported(s.startup(false, hints)), "{needs_prompt}");
            assert_eq!(s.ready, None);
            s.push(b"\x1b[I\x1b[?1004h");
            settle(&mut s);
            assert!(bypass_reported(s.startup(true, hints)), "the time limit doesn't make it ready either");
            assert_eq!(s.ready, None);
            // a few spaces, a short leftover of a partial redraw
            s.push(b"   \x1b[1C \x1b[12;2H ok \x1b[m");
            settle(&mut s);
            assert!(bypass_reported(s.startup(false, hints)), "{needs_prompt}");
            assert_eq!(s.ready, None);
            // accepted in the CLI view: Claude 2.1.327's REPL is ready
            s.push(format!("\x1b[2J{REPL}").as_bytes());
            settle(&mut s);
            assert_eq!(s.startup(false, hints), Some(Ok(false)));
            assert_eq!(s.ready, Some(false));
        }
    }

    #[test]
    fn claude_waits_for_its_prompt() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        // Maestro answered the trust dialog (`accept_trust` moved the mark): the Down's redraw, then a pause with input
        // up and no prompt yet. For Claude Code that's not ready (the warning or another dialog may still come); keep
        // waiting
        let answered = |needs_prompt| {
            let mut s = Scrollback { needs_prompt, input_on: true, trust_answered: true, ..Default::default() };
            s.push(" No, exit \u{276F} Yes, I trust this folder\x1b[2J".as_bytes());
            s
        };
        let mut s = answered(true);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        assert_eq!(s.ready, None);
        // up to the time limit, then a timeout: a prompt drawn some other way (an older build) is never taken for ready
        let mut late = answered(true);
        late.push(b"\r\n> ");
        settle(&mut late);
        assert_eq!(late.startup(false, hints), None);
        assert!(matches!(late.startup(true, hints), Some(Err(LaunchFailure::Timeout { .. }))));
        // then the warning: reported
        s.push(BYPASS_CONPTY.as_bytes());
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        assert_eq!(s.ready, None);
        // then accepted: the REPL with its prompt is ready, and no trust question
        s.push(format!("\x1b[2J{REPL}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        // no warning at all (accepted long ago): the REPL is ready straight away
        let mut s = answered(true);
        s.push(REPL.as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        // a plain start: the paste marker alone isn't ready, the prompt is
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(b"\x1b[?2004hClaude Code v2.1.327");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        // a pointer split before its no-break space isn't the prompt yet; with it, it is
        s.push("\x1b[5;1H\u{276F}".as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        s.push("\u{a0}\x1b[7m \x1b[27m\r\n\u{23F5}\u{23F5} bypass permissions on".as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        // the trust dialog itself is still asked (no paste goes there)
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(format!("\x1b[?2004h{DIALOG_NO_FIRST}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(true)));
        // answered in the CLI view's terminal, and the TUI drew on without its prompt yet: no trust card, not ready
        s.push(format!(" No, exit \u{276F} Yes, I trust this folder\x1b[2J{}", "Loading MCP servers ".repeat(10)).as_bytes());
        assert!(s.trust_gone());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        assert_eq!(s.ready, None);
        s.push(format!("\x1b[2J{REPL}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)), "the answered dialog's \"trust\" is no new question");

        // another agent (not Claude Code): the paste marker and a pause are ready
        let mut s = answered(false);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        let mut s = Scrollback::default();
        s.push(b"\x1b[?2004hClaude Code v2.1.327");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
    }

    #[test]
    fn a_repl_prompt_pushed_out_by_animation_still_counts() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        // spinner frames with no pointer, more than the 8 KB looked at
        let spin = "\x1b[3;1H\u{273B} Loading MCP servers\u{2026} ".repeat(400);
        assert!(spin.len() > 8192);
        let started = || {
            let mut s = Scrollback { needs_prompt: true, ..Default::default() };
            s.push(format!("\x1b[?2004h{REPL}").as_bytes());
            assert!(s.prompt_seen);
            s
        };
        // the REPL's prompt drawn once, then the animation: ready, though the prompt left the window
        let mut s = started();
        s.push(spin.as_bytes());
        assert!(!repl_prompt(&plain(s.since_mark())), "the prompt left the window");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        // never drawn: not ready, then the time limit
        let mut s = Scrollback { needs_prompt: true, ..Default::default() };
        s.push(b"\x1b[?2004hClaude Code v2.1.327");
        s.push(spin.as_bytes());
        assert!(!s.prompt_seen && !s.dialog_seen);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        assert!(matches!(s.startup(true, hints), Some(Err(LaunchFailure::Timeout { .. }))));
        // the prompt, then another dialog (in pieces, split after its pointer and before its hints): it clears what was
        // seen once its hints are drawn (a lone index after the prompt could be a status line's), and the dialog is kept
        // once the animation pushes it out of the window: reported, at the time limit too
        let mut s = started();
        s.push("New MCP server found in .mcp.json: github \u{276F}".as_bytes());
        assert!(s.prompt_seen, "a pointer with nothing after it yet decides nothing");
        s.push(b" 1. Use this and all future MCP servers in this project");
        assert!(s.prompt_seen, "a lone index after the prompt decides nothing either");
        s.push(" 2. Use this MCP server\r\nEnter to confirm \u{b7} Esc to cancel".as_bytes());
        assert!(!s.prompt_seen && s.dialog_seen);
        s.push(spin.as_bytes());
        settle(&mut s);
        assert!(dialog_reported(s.startup(false, hints)));
        assert!(dialog_reported(s.startup(true, hints)));
        // the prompt, then the warning (split after its pointer too): the warning's pointer is no prompt, it's reported
        // and moving the mark drops anything seen before; never ready, whatever comes until the REPL is drawn again
        let mut s = started();
        let (head, tail) = BYPASS_CONPTY.split_at(BYPASS_CONPTY.find("\u{276F}").unwrap() + "\u{276F}".len());
        s.push(head.as_bytes());
        s.push(tail.as_bytes());
        assert!(!s.prompt_seen);
        s.prompt_seen = true; // as if seen: the report must drop it with the mark
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        assert!(!s.prompt_seen);
        // a pointer-only arrow redraw: still the warning, nothing seen
        s.push("\x1b[9;2H \x1b[10;2H\u{276F}".as_bytes());
        assert!(!s.prompt_seen);
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        assert!(bypass_reported(s.startup(true, hints)));
        assert_eq!(s.ready, None);
        // reported, then the TUI draws on with no prompt (more than a redraw of the warning): not ready, then the time
        // limit
        let mut s = started();
        s.push(BYPASS_CONPTY.as_bytes());
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        s.push(spin.as_bytes());
        assert!(!s.prompt_seen);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        assert!(matches!(s.startup(true, hints), Some(Err(LaunchFailure::Timeout { .. }))));
        assert_eq!(s.ready, None);
    }

    #[test]
    fn the_bypass_warning_is_never_answered_and_reported_until_accepted() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        // input on and quiet on the warning: reported, not ready (nothing gets pasted); asked again with nothing new,
        // still the warning
        let mut s = Scrollback::default();
        s.push(format!("\x1b[?2004h{BYPASS_CONPTY}").as_bytes());
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        assert!(bypass_reported(s.startup(false, hints)));
        assert!(bypass_reported(s.startup(true, hints)), "the time limit doesn't make it ready");
        assert_eq!(s.ready, None);
        // the warning's choices are no picker to report later
        assert!(s.picker_tail().is_empty());
        // an arrow key in the CLI view: its redraw is still the warning
        s.push("\x1b[9;2H\x1b[1CNo,\x1b[1Cexit\x1b[10;2H\u{276F}\x1b[1CYes,\x1b[1CI\x1b[1Caccept".as_bytes());
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        // accepted there: the TUI draws its REPL, which is ready, and that is kept
        s.push(format!("\x1b[2J{REPL}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        assert_eq!(s.startup(true, hints), Some(Ok(false)));

        // before input is up too (no paste marker yet), and the time limit reports it rather than a timeout
        let mut s = Scrollback::default();
        s.push(BYPASS_BOXED.as_bytes());
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        let mut s = Scrollback::default();
        s.push(BYPASS_BOXED.as_bytes());
        assert!(bypass_reported(s.startup(true, hints)));

        // a resumed session isn't let off like the login check: the warning drawn over its history is reported
        let mut s = Scrollback { resumed: true, ..Default::default() };
        s.push(format!("> fix the build\r\n\u{25CF} Done.\r\n\x1b[?2004h{BYPASS_CONPTY}").as_bytes());
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        // history that only quotes it, with the prompt drawn under it, is no warning
        let mut s = Scrollback { resumed: true, ..Default::default() };
        s.push(format!("> what does this say?\r\n{BYPASS_BOXED}\r\n\x1b[?2004h\u{2500}\u{2500}\u{2500}\r\n\u{276F} \r\n\u{2500}\u{2500}\u{2500}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
    }

    #[test]
    fn the_bypass_warning_after_the_trust_dialog_is_no_trust_choice() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        // the trust dialog first: Maestro's card asks it
        let mut s = Scrollback::default();
        s.push(format!("\x1b[?2004h{DIALOG_NO_FIRST}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(true)));
        // answered in the CLI view's terminal, then the warning: its "No, exit" must not read as the trust dialog's
        // (that would press keys into it), and the trust dialog counts as gone
        s.push(format!(" No, exit \u{276F} Yes, I trust this folder\x1b[2J{BYPASS_CONPTY}").as_bytes());
        assert!(s.bypass_up());
        assert!(s.trust_gone(), "no trust card waits");
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));
        assert_eq!(s.ready, None);
        // accepted: ready, no trust question left
        s.push(format!("\x1b[2J{REPL}").as_bytes());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));

        // Maestro answered the trust dialog (`accept_trust` moves the mark), then the warning: reported
        let mut s = Scrollback { input_on: true, trust_answered: true, ..Default::default() };
        s.push(format!(" No, exit \u{276F} Yes, I trust this folder\x1b[2J{BYPASS_CONPTY}").as_bytes());
        settle(&mut s);
        assert!(bypass_reported(s.startup(false, hints)));

        // the other way round: the warning accepted before Maestro looked, then the trust dialog. That one is the
        // trust question, and its keys are its own (Down to "Yes, I trust this folder")
        let mut s = Scrollback::default();
        s.push(format!("{BYPASS_CONPTY}\x1b[2J\x1b[?2004h{DIALOG_NO_FIRST}").as_bytes());
        assert!(!s.bypass_up());
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(true)));
        assert_eq!(trust_keys(&plain(s.since_mark())), Ok(Some(vec![KEY_DOWN, b"\r" as &[u8]])));
    }

    #[test]
    fn startup_decides_ready_login_or_timeout() {
        let hints = catalog::get("claude-code").unwrap().login_hints;
        let settle = |s: &mut Scrollback| s.last = Instant::now().checked_sub(Duration::from_secs(1));
        // still drawing: keep waiting; quiet without the input marker: keep waiting until the time is up
        let mut s = Scrollback::default();
        s.push(b"Welcome to Claude Code");
        assert_eq!(s.startup(false, hints), None);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), None);
        assert!(matches!(s.startup(true, hints), Some(Err(LaunchFailure::Timeout { .. }))));

        // a login screen, even with input on; asked again with nothing new, it's still the login screen
        let mut s = Scrollback::default();
        s.push(b"\x1b[?2004h Select login method:");
        settle(&mut s);
        assert!(matches!(s.startup(false, hints), Some(Err(LaunchFailure::LoginRequired { .. }))));
        assert!(matches!(s.startup(false, hints), Some(Err(LaunchFailure::LoginRequired { .. }))));
        // logged in from the CLI view: the prompt that follows is ready, and that is kept
        s.push(b"Login successful\r\n> ");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        assert_eq!(s.startup(true, hints), Some(Ok(false)));

        // input up and quiet on the trust dialog
        let mut s = Scrollback::default();
        s.push(b"\x1b[?2004hDo you trust the files in this folder?");
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(true)));

        // a resumed session redraws an old turn that failed on a lapsed login: once input is up, that's history
        let history = "> fix the build\r\nInvalid API key · Please run /login\r\n\x1b[?2004h> ".as_bytes();
        let mut s = Scrollback { resumed: true, ..Default::default() };
        s.push(history);
        settle(&mut s);
        assert_eq!(s.startup(false, hints), Some(Ok(false)));
        // a fresh start showing the same text is still a login problem
        let mut s = Scrollback::default();
        s.push(history);
        settle(&mut s);
        assert!(matches!(s.startup(false, hints), Some(Err(LaunchFailure::LoginRequired { .. }))));
    }
}
