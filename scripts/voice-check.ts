// 음성 입력's pure parts (src/voice/voiceModel.ts): where a dictated phrase goes in a text box, the shortcut, the
// settings keys `maestro settings` offers, and what the pill and a model row show. Run: `npm test`.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { applyVocab, insertPhrase, isVoiceKey, progressText, tail, VOICE_DEFAULTS, VOICE_SETTING_KEYS } from "../src/voice/voiceModel.ts";

// at the caret, a space only where words would touch; a selection is replaced
deepStrictEqual(insertPhrase("", 0, 0, " 안녕하세요 "), { value: "안녕하세요", caret: 5 });
deepStrictEqual(insertPhrase("PR을", 3, 3, "머지해 줘"), { value: "PR을 머지해 줘", caret: 9 });
deepStrictEqual(insertPhrase("a  b", 2, 2, "x"), { value: "a x b", caret: 3 });
deepStrictEqual(insertPhrase("hello world", 6, 11, "there"), { value: "hello there", caret: 11 });
deepStrictEqual(insertPhrase("끝", 1, 1, "."), { value: "끝.", caret: 2 });
deepStrictEqual(insertPhrase("x\n", 2, 2, "다음 줄"), { value: "x\n다음 줄", caret: 6 });
deepStrictEqual(insertPhrase("abc", 1, 1, "  "), { value: "abc", caret: 1 });

// Ctrl+Shift+Space (⌘ on macOS), not with Alt, not without Shift
const k = (o: Partial<{ code: string; key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }>) => ({ code: "Space", key: " ", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });
ok(isVoiceKey(k({ ctrlKey: true, shiftKey: true })));
ok(isVoiceKey(k({ metaKey: true, shiftKey: true })));
ok(!isVoiceKey(k({ ctrlKey: true })));
ok(!isVoiceKey(k({ ctrlKey: true, shiftKey: true, altKey: true })));

// every key names a real setting, and its default is one of its values
for (const s of VOICE_SETTING_KEYS) {
  const name = s.key.slice("voice.".length) as keyof typeof VOICE_DEFAULTS;
  ok(name in VOICE_DEFAULTS, s.key);
  if (s.values && VOICE_DEFAULTS[name] !== "") ok(s.values.includes(VOICE_DEFAULTS[name]), s.key);
}
equal(VOICE_DEFAULTS.enabled, false);

// 어휘: heard apart or in another case, written as given; a Korean particle stays; other words untouched
equal(applyVocab("use effect 고쳐 줘", "useEffect"), "useEffect 고쳐 줘");
equal(applyVocab("pr을 열어 줘.", "PR"), "PR을 열어 줘.");
equal(applyVocab("Use-Effect.", "useEffect"), "useEffect.");
equal(applyVocab("타입 스크립트 설정", "TypeScript"), "타입 스크립트 설정");
equal(applyVocab("type script 설정 고쳐", "TypeScript\nconfig"), "TypeScript 설정 고쳐");
// an English phrase: words are not joined (React hooks read as plain English there)
equal(applyVocab("type script config", "TypeScript\nconfig"), "type script config");
equal(applyVocab("we use state machines here", "useState"), "we use state machines here");
equal(applyVocab("make sure you use effect sparingly", "useEffect"), "make sure you use effect sparingly");
equal(applyVocab("a b c", "a"), "a b c");
equal(applyVocab("아무 말", ""), "아무 말");
equal(applyVocab("use  effect  끝", "useEffect"), "useEffect  끝");
equal(applyVocab("pr 열어 줘", "PR"), "PR 열어 줘");
equal(applyVocab("useeffect 고쳐", "useEffect"), "useEffect 고쳐");
// terms spelled like ordinary words: an English phrase keeps its own words
equal(applyVocab("can you set up the server", "setup"), "can you set up the server");
equal(applyVocab("please log in to the site", "login"), "please log in to the site");
equal(applyVocab("check out the main branch", "checkout"), "check out the main branch");
equal(applyVocab("back up the database first", "backup"), "back up the database first");
equal(applyVocab("let's go home and fix it", "Go\nIT"), "let's go home and fix it");
equal(applyVocab("open a pr please", "PR"), "open a pr please");

equal(progressText(50, 200), "25%");
equal(progressText(300, 200), "100%");
equal(progressText(5_000_000, 0), "5MB");
equal(tail(["짧은 말"]), "짧은 말");
ok(tail(["가나다라 ".repeat(30)], 20).startsWith("…"));
console.log("voice-check ok");

// the cloud key is never a setting: nothing `maestro settings get` shows or the page keeps holds it
ok(!VOICE_SETTING_KEYS.some((s) => /key|secret|token/i.test(s.key)));
ok(!Object.keys(VOICE_DEFAULTS).some((k) => /key|secret|token/i.test(k)));
console.log("voice-check key ok");
