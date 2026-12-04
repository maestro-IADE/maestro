import { BUBBLE_WIDTHS, CHAT_FONTS, CHAT_LEADINGS, CHAT_SIZES, CHAT_WIDTHS, useSettings } from "../settings";
import { isHex } from "../palette";
import { Group, Row, Seg } from "./parts";
import { CircleAlert } from "../icons";

/** A Seg's options from one of the settings' step tables (id → { label }). */
const opts = <K extends string>(table: Record<K, { label: string }>) => (Object.keys(table) as K[]).map((id) => [id, table[id].label] as const);

/** A ! right after a label shown in two sections: the other section, in its tooltip. */
export function SharedMark({ other, what }: { other: string; what: string }) {
  return (
    <span className="set-shared" title={`${other}의 ${what}과 같은 값이에요`} aria-label={`${other}의 ${what}과 같은 값`}>
      <CircleAlert size={13} />
    </span>
  );
}

/**
 * 말풍선 색: the colour of your own message's bubble in the theme in use. 자동 (pressed) while the theme decides it:
 * the picker then shows what that comes to. Picking a colour gives it to this theme alone; 자동 gives it back.
 * For a palette of your own the same value is set in its editor too (모양 → 팔레트 편집 → 말풍선), so the label
 * carries `SharedMark`.
 */
export function BubbleColor() {
  const s = useSettings();
  const set = s.bubbleColors?.[s.theme];
  // (what the theme's own comes to now, read from the page: the selected surface, also when the colours are turned over)
  const own = getComputedStyle(document.documentElement).getPropertyValue("--mae-selected").trim().toLowerCase();
  const put = (hex: string | undefined) => {
    const next = { ...(s.bubbleColors ?? {}) };
    if (hex) next[s.theme] = hex;
    else delete next[s.theme];
    s.set({ bubbleColors: next });
  };
  return (
    <span className="theme-color">
      <input type="color" aria-label="말풍선 색" value={isHex(set) ? set : isHex(own) ? own : "#333333"} onChange={(e) => put(e.target.value.toLowerCase())} />
      <button type="button" aria-pressed={!set} onClick={() => put(undefined)}>자동</button>
    </span>
  );
}

/**
 * 채팅: what only the conversation with an agent has. Its font, size, line spacing, widths and your bubble's colour,
 * with a preview.
 * (docs/features/ui/settings-dialog.md; the look shared by the whole app is 모양.)
 */
export function ChatSection() {
  const s = useSettings();
  return (
    <Group>
      <Row label="글꼴">
        <Seg value={s.chatFont ?? "default"} options={opts(CHAT_FONTS)} onChange={(v) => s.set({ chatFont: v })} />
      </Row>
      <Row label="글자 크기">
        <Seg value={s.chatSize ?? "md"} options={opts(CHAT_SIZES)} onChange={(v) => s.set({ chatSize: v })} />
      </Row>
      <Row label="줄 간격">
        <Seg value={s.chatLeading ?? "normal"} options={opts(CHAT_LEADINGS)} onChange={(v) => s.set({ chatLeading: v })} />
      </Row>
      <Row label="대화 폭">
        <Seg value={s.chatWidth ?? "normal"} options={opts(CHAT_WIDTHS)} onChange={(v) => s.set({ chatWidth: v })} />
      </Row>
      <Row label="말풍선 폭">
        <Seg value={s.chatBubble ?? "normal"} options={opts(BUBBLE_WIDTHS)} onChange={(v) => s.set({ chatBubble: v })} />
      </Row>
      <Row label={<>말풍선 색<SharedMark other="모양 → 팔레트 편집" what="말풍선" /></>}>
        <BubbleColor />
      </Row>
      <div className="chat-preview" aria-label="채팅 미리보기">
        <div className="msg-user"><div className="bubble">로그인 화면에서 비밀번호를 틀리면 어떻게 돼?</div></div>
        <div className="msg-text">세 번까지는 다시 입력할 수 있고, 네 번째부터는 5분 동안 잠겨요. 잠긴 동안에는 화면에 남은 시간이 보여요.</div>
      </div>
    </Group>
  );
}
