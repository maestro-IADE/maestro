---
title: 음성 입력
area: ui
status: done
files: [src-tauri/src/voice/cleanup.rs, src-tauri/src/agent.rs, src/settings/AboutSection.tsx, src-tauri/src/app_settings.rs, src/settingsBridge.ts, src/voice/voiceModel.ts, src/voice/voiceSettings.ts, src/voice/dictation.ts, src/voice/DictationPill.tsx, src/voice/DictationBar.tsx, src/settings/VoiceSection.tsx, src/settings/SettingsDialog.tsx, src/nodes/AgentNode.tsx, src/nodes/XTerm.tsx, src/Workspace.tsx, src-tauri/src/voice/mod.rs, src-tauri/src/voice/models.rs, src-tauri/src/voice/vad.rs, src-tauri/src/voice/engine.rs, src-tauri/Info.plist, scripts/voice-check.ts]
related: [features/ui/settings-dialog.md, features/ui/shortcuts.md, features/agents/chat-view.md, features/ui/terminal-tab.md]
updated: 2026-12-11
---

# 음성 입력

## 요약

말로 받아써서 채팅 입력창이나 터미널에 넣어요(이슈 #71). 마이크는 Rust(cpal)에서 듣고, 말을 멈출 때마다 그 구절을 이 컴퓨터 안의 음성 모델(sherpa-onnx)로 글로 바꿔서 포커스된 곳에 넣어요. **절대 스스로 보내지 않아요.** 받아쓰는 중에 Enter나 보내기를 누르면 마지막 말이 들어올 때까지 기다렸다가 보내요. 설정 → 음성에서 켜고, 채팅 입력창의 마이크 버튼(보내기 바로 왼쪽)이나 Ctrl+Shift+Space(macOS ⌘⇧Space)로 시작해요.

## 동작

**설정 → 음성** (앱 묶음, 일반 다음)
- 받아쓰기 **켜기**: 1초 녹음으로 OS 마이크 권한을 묻게 하고(macOS는 `NSMicrophoneUsageDescription`), 언어에 맞는 추천 모델을 받아요(한국어·중국어·일본어 → SenseVoice, 영어 → Parakeet, 나머지 → Whisper tiny). 켠 뒤에는 스위치로 끌 수 있어요.
- **마이크**: 기본 마이크 또는 장치 하나. 고른 장치가 없어지면 기본 마이크를 쓰고 행 설명과 시작할 때 토스트로 알려요.
- **테스트**: 4초 녹음 → 재생기와 받아쓴 글.
- **침묵 후 멈춤**: 30초 / 1분(기본) / 2분 / 끔. 그동안 말이 없으면 받아쓰기가 저절로 끝나요(시계로 재요).
- **모드**(단축키): 토글(누르면 시작, 다시 누르면 끝) / 누르고 있기(누르는 동안만) / 자동(400ms 넘게 누르면 누르고 있기, 짧게 누르면 토글). 마이크 버튼은 모드와 상관없이 토글이에요.
- **언어**: 한국어(기본) / English / 日本語 / 中文 / 자동 감지.
- **음성 모델**: 모델마다 받기(진행률 · 취소) · 고르기 · 내리기. 맨 아래 "클라우드"는 전사 주소를 넣으면 고를 수 있어요.
- **어휘**: 한 줄에 하나. 모든 모델에서 들린 말을 이 철자로 고쳐요(`applyVocab`). 보통 낱말과 철자가 같은 용어가 많아서(setup/set up, login/log in, Go/go, IT/it) 조심해서 고쳐요:
  - 띄어 들린 여러 낱말(4개까지)을 하나로 합치는 건 대소문자가 섞인 식별자이고 한국어 문장 안일 때만이에요("use effect 고쳐" → "useEffect 고쳐"). "set up"은 그대로예요. 영어 문장("we use state machines")도 그대로예요: React 훅(useX)은 영어 문장에서 평범한 두 낱말로 흔히 나와요. 그런 경우는 클라우드 전사와 AI 정리가 어휘를 힌트로 받아 다뤄요.
  - 낱말 하나는 식별자이거나("useeffect"), 한글 조사가 붙었거나("pr을" → "PR을"), 한국어 문장 안일 때만("pr 열어 줘" → "PR 열어 줘") 고쳐요. 영어 문장의 "go", "it"은 그대로예요.
  - 뒤에 붙은 한글 조사는 남겨요. 클라우드 전사에는 `prompt`로도 보내요.
- **AI 정리**(기본 끔): 구절마다 보조 모델(설정 → 에이전트, `agent::assist`, 기본 Claude Haiku)에 보내 군말·고쳐 말한 앞부분을 빼고 띄어쓰기·문장부호를 다듬어요. 어휘도 함께 보내요. 켤 때 "글이 이 컴퓨터 밖으로 나가요" 확인을 받아요. 보조 모델이 꺼져 있으면 켤 수 없어요. 실패하거나 10초가 넘거나 답이 그 구절 같지 않으면(비었거나 훨씬 길거나 줄이 많으면) 원래 말을 넣어요. 구절은 순서대로 넣고, Enter·보내기는 정리가 끝난 마지막 구절까지 몇 개든 기다려요(백엔드가 멈췄을 때만 15초에서 끊고, 그 뒤에도 정리 중인 구절은 기다려서 보낸 뒤 빈 입력창에 들어가는 일이 없어요). 백엔드가 15초 안에 끝나지 않으면 그 받아쓰기를 취소해서, 늦게 오는 구절은 버려요(보낸 뒤 입력창에 들어가지 않아요). 보조 모델 호출은 30초가 넘으면 프로세스 트리를 통째로 끝내서(`claude.rs` `ASSIST_LIMIT`, `proc::kill_tree`: `cmd.exe /c call claude.cmd`로 뜬 경우 진짜 CLI는 손자예요. 답변 요약도 같아요) 포기한 호출이 쌓이지 않아요. `voice.cleanup`은 도우미 전용 키라서, 프로젝트 에이전트가 확인 없이 켤 수 없어요.
- **클라우드 전사**: OpenAI 호환 주소(`…/v1` 또는 `…/audio/transcriptions`), 모델(비우면 `whisper-1`), 키. 키는 `~/.maestro/voice/cloud-key`에만 저장해요. provider_key.rs처럼 임시 파일에 써서 이름을 바꿔 넣고, macOS·Linux에서는 만들 때부터 0600이라 다른 사용자가 잠깐이라도 읽을 수 없어요. 키는 화면으로 다시 읽어 오지 않고, 설정 값(`maestro.voice`, `maestro settings get`의 사본)에도 들어가지 않아요. (provider_key.rs 자체는 에이전트의 auth.json에 쓰는 곳이라 그대로 쓰지 않았어요.) 주소가 https가 아니면 행 설명이 경고해요.

**받아쓰는 동안**
- 채팅 입력창: 듣는 동안 입력창 아래 도구 줄(더하기·모델·권한·사용량·마이크)이 받아쓰기 줄로 바뀌어요. 점(듣는 중 깜박임), 소리 크기 파형(`voice://level`, 초당 약 16번), 경과 시간, "준비 중…"/"마무리 중…"/읽는 중이면 "…", 그리고 보내기 왼쪽에 **취소**(X, 또는 입력창에서 Esc: 아직 안 읽은 말과 읽는 중인 말은 버려요. 이미 넣은 말은 남아요)와 **끝내기**(✓: 마지막 말까지 넣고 끝). 줄 높이는 그대로라 입력창이 움직이지 않아요. 색은 테마마다 정한 받아쓰기 색(`--mae-status-recording`, 처음 값은 그 테마의 작업 중 색)이에요. 포인트 컬러는 흰색인 테마가 있어서 쓰지 않아요. 말은 입력창에 바로 들어가요.
- 알약(터미널, 또는 대상이 없을 때): 터미널이면 터미널 안 아래쪽(12px 안) 가운데, 대상이 없으면 화면 아래 가운데에 떠요. 크기나 창이 바뀌면 따라가요. 내용은 받아쓰기 색 점, 지금까지 넣은 말(끝 60자), 읽는 중이면 "…", 끝내기, 취소.
- 구절은 시작할 때 포커스가 있던 곳(없으면 마지막으로 포커스됐던 곳)에 들어가요.
  - 채팅 입력창: 커서 자리에(선택은 바꿔요), 앞뒤 낱말과 붙으면 띄어 써요. 받아쓰는 동안 그 입력창의 도구 줄이 받아쓰기 줄이에요.
  - 터미널: `term.paste`(괄호 붙여넣기)로 넣고 구절 뒤에 한 칸 띄워요. Enter를 누르면 마지막 말을 기다렸다가 Enter를 보내요.
- 끝내기·Enter·보내기: 마이크를 끄고, 그때까지 들어온 소리를 모두(앞 구절을 읽는 동안 쌓인 것, 한 프레임이 안 되는 끝부분까지) 읽어 넣은 뒤 끝나요. 기다리는 동안 Enter나 보내기를 또 눌러도 한 번만 보내요.
- 소리가 잠깐 끊긴 것(cpal `Xrun`: 듣는 스레드가 잠깐 늦을 때 생겨요), 실시간 우선순위 거절, 다른 장치로 자동으로 옮겨짐은 로그(`[voice] …`)만 남기고 계속 들어요. 그 밖의 cpal 오류로 마이크가 빠지거나, 3초 동안 소리가 전혀 안 오면 토스트("마이크가 끊겼어요" / "마이크에서 소리가 오지 않아요")와 함께 끝나요. 마이크가 30초 안에 안 열리면 포기하고, 늦게 열린 스트림은 바로 닫아요.
- 받아쓰기는 시작한 창의 것이에요. 다른 창에는 알약도 말도 가지 않아요.

**설정 키**: `maestro settings get|set`이 `voice.*` 키(`VOICE_SETTING_KEYS`: enabled, device, silence, mode, lang, model, vocab, cloudUrl, cloudModel)를 다뤄요(`app_settings.rs`의 VOICE 블록, 글 값은 `Text`). `settingsBridge.ts`가 `voice.*`를 `maestro.voice`로 보내고, 바뀔 때마다 사본에 합쳐요. 띄어쓰기나 `/`가 든 값도 그대로 넣을 수 있어요(`maestro settings set voice.vocab "useEffect PR"`). 클라우드 키는 목록에 없어요.

## 구현

- 엔진(`src-tauri/src/voice/`)
  - `mod.rs`: 명령 `voice_devices`, `voice_models`, `voice_suggested`, `voice_model_download|cancel|remove`, `voice_cloud_key_set|has`, `voice_start`(기본 마이크로 바꿨는지 돌려줌), `voice_stop`(끝내기), `voice_cancel`, `voice_test`. `voice_start`·`voice_test`는 async + `spawn_blocking`이라 모델·마이크를 여는 몇 초 동안 메인 스레드를 막지 않아요. 이벤트 `voice://state`(loading/listening/stopped + 이유 done·cancel·silence·error), `voice://pending`, `voice://phrase`, `voice://level`(0–1, 60ms마다 그 사이 가장 큰 소리), `voice://error`는 시작한 창에만(`emit_to` 창 label) 가고 화면이 정한 세션 id를 실어요. 화면은 자기 창 리스너(`getCurrentWebviewWindow().listen`)로 받고 지금 id가 아닌 것은 버려요. `voice://download`는 모든 창에 가요. cpal 스트림은 스레드를 못 옮겨서 자기 스레드에서 열어요.
  - `vad.rs`: 30ms 프레임 에너지 게이트(방 소음 바닥의 3배, 최소 0.012). 700ms 조용하면 구절 끝, 20초면 강제로 끊어요. 시작 전 240ms를 붙여 첫소리를 안 잘라요. 모노 섞기, 16kHz 선형 리샘플, WAV.
  - `models.rs`: 모델 목록과 `~/.maestro/voice/models/<id>`. `<id>.download` → `.part-<id>`에 풀기 → 필요한 파일만 `<id>`로. 실패하면 `.part-<id>`와 반쯤 찬 `<id>`를 지워요. 모든 파일이 있고 비어 있지 않아야 "받음".
  - `engine.rs`: 마지막으로 연 recognizer를 모델+언어로 캐시해요(`local_cached`, 내리면 `forget`). SenseVoice(`use_itn`), Whisper(`transcribe`), NeMo transducer(Parakeet) 설정, 클라우드 multipart POST.
- 화면: `voiceSettings.ts`(`maestro.voice` localStorage), `dictation.ts`(이벤트 · 대상 등록 `useDictationTarget` · `finishAndWait`), `DictationBar.tsx`(채팅 입력창의 받아쓰기 줄), `DictationPill.tsx`(터미널용 알약 + 단축키 리스너, Workspace에 한 번), `VoiceSection.tsx`.
- 테스트: `cargo test voice::`(가짜 `.tar.bz2`로 받기·검증·내리기, VAD, 리샘플, multipart), `scripts/voice-check.ts`(넣기 띄어쓰기, 단축키, 설정 키).

## 결정 기록

- 2026-12-11 사용자 결정(이슈 #71 "orca 방식을 그대로"): 설정 페이지 · cpal + sherpa-onnx · SenseVoice/Whisper tiny/Parakeet · 알약 · 스스로 안 보냄 · 전역 단축키 · `NSMicrophoneUsageDescription`.
- sherpa-onnx는 k2-fsa 공식 크레이트 `sherpa-onnx` 2.0.4를 **정적 링크**(`static`)로 써요. 빌드 스크립트가 대상에 맞는 미리 빌드된 정적 라이브러리(Windows는 `win-x64-static-MT-Release`, macOS는 `osx-arm64/x64-static`)를 GitHub 릴리스에서 받아 링크해서, exe 옆에 DLL을 둘 일도, 설치 파일에 리소스를 더할 일도 없어요. Windows에서 `cargo build`와 실행까지 확인했어요. 동적 링크는 DLL을 번들에 넣어야 해서 고르지 않았어요. 빌드에 네트워크가 필요해요(CI도). `SHERPA_ONNX_LIB_DIR`로 미리 받은 라이브러리를 줄 수 있어요.
- 모델은 실행 중에 ureq로 `~/.maestro/voice/models`에 받아요(다른 Maestro 데이터처럼 `~/.maestro`). sherpa-onnx `asr-models` 릴리스의 `.tar.bz2`를 받고, int8 파일과 tokens만 남겨요. SenseVoice 2024-07-17(약 1GB 받고 약 230MB 남김), Whisper tiny(약 116MB), Parakeet TDT 0.6B v2 int8(약 482MB).
- 구절 나누기는 Silero VAD 대신 에너지 게이트: 모델을 하나 더 받지 않아도 되고 테스트하기 쉬워요. 시끄러운 곳에서 부족하면 sherpa-onnx의 VAD로 바꿀 자리예요.
- 리뷰(2026-12-11) 반영: 취소 뒤 늦게 들어오던 구절, 앞 세션의 늦은 stopped, 끝내기 때 버려지던 소리, 두 번 보내기, 다른 창으로 새던 말, 열린 채 남던 마이크, 빠진 마이크에서 끝나지 않던 듣기, 메인 스레드를 막던 시작을 고쳤어요. 세션 id는 화면이 정해요(시작 응답보다 먼저 오는 loading 이벤트도 알아보려고).
- 기다린 뒤 보내는 글: 입력창 글은 늘 기다린 뒤의 입력창 값을 다시 읽어요(한글 조합 직후 Enter처럼 state가 한 박자 늦어도). 입력창 밖에서 온 글(`/model X` 고르기)만 `send`의 `apart` 표시로 그대로 보내요. 값 비교로 가르면 마지막 음절이 state에 아직 없을 때 마지막 받아쓴 말이 빠지고 지워졌어요(재리뷰).
- 음성 값은 창마다 따로 읽혀서, 다른 창(설정 → 음성, 또는 메인 창을 거친 `maestro settings set`)에서 바뀌면 `storage` 이벤트로 다시 읽어요(`maestro.settings`와 같아요). 안 그러면 팝아웃 창이 옛 모델·장치로 받아쓰고, 다음 변경 때 옛 값을 덮어써요.
- 글 설정(`voice.device`, `voice.vocab`, `voice.cloudModel` 등)은 `maestro settings set voice.device --value ""`로 비울 수 있어요. `--value` 없이 값이 비면 전처럼 사용법을 보여 줘요.
- Linux 빌드: cpal이 ALSA(`alsa-sys`)를 써서 CI와 릴리스의 apt 목록에 `libasound2-dev`를 더했어요.
- 기기 안 모델의 어휘는 sherpa-onnx 핫워드가 아니라 받아쓴 뒤 철자 고치기(`applyVocab`)로 했어요. 핫워드는 transducer(Parakeet)만 되고 modified_beam_search와 BPE 어휘 파일이 더 필요해요. SenseVoice·Whisper는 아예 안 돼요. 고치기는 모든 모델에 같게 되고, 테스트하기 쉽고, 되돌리기도 쉬워요.
- AI 정리는 새 연결 없이 답변 요약과 같은 보조 모델(`agent::assist`)을 써요. 켜는 확인은 화면에서 받아요.
- 2026-12-11 (지휘, 보안): `voice.cleanup`, `voice.model`, `voice.cloudUrl`, `voice.cloudModel`은 `app_settings::only_assistant`에 넣었어요(`voice.model`은 `cloud`로 바꾸면 소리와 클라우드 키가 전사 주소로 가서요). 사용자가 직접 시키는 유틸 채팅 도우미만 `maestro settings set`으로 바꿀 수 있고, 프로젝트 에이전트가 바꾸려 하면 거절돼요. 그러지 않으면 프로젝트 에이전트가 AI 정리를 켜거나 전사 주소를 자기 서버로 바꿔, 사용자의 말(글이나 소리)이 확인 없이 밖으로 나갈 수 있어요. 나머지 `voice.*` 키는 누구나 바꿔요.
- 단축키는 설정 → 단축키 표 맨 아래에 "받아쓰기"로 보여요. 표(`SHORTCUTS`)에는 넣지 않았어요: 누르고 있기·자동 모드는 키를 뗄 때도 알아야 해서 알약이 직접 받아요.
- 기기 안 모델은 스트리밍이 아니라서 "대기 중인 말"은 글자가 아니라 "…"로 보여요.
- 음성 설정은 `maestro.settings`가 아니라 자기 저장소 `maestro.voice`: 다른 작업(util-chat #40의 설정 키 레지스트리)과 같은 줄을 건드리지 않게.
- 단축키는 `shortcuts.ts`의 표가 아니라 알약의 캡처 리스너에서 받아요: 누르고 있기·자동 모드는 keyup이 필요하고, 터미널 안에서도 먼저 받아야 해서요. Ctrl+Shift+Space는 `shortcuts.ts`·`termKeys.ts`에서 비어 있어요.

## 남은 일

- 실제 기기에서 확인: 마이크(Windows·macOS 권한 창), 세 모델의 받기·받아쓰기, 클라우드 전사, AI 정리의 실제 답.
