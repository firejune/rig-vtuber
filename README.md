# rig-vtuber

웹캠으로 [rig-c](https://github.com/rig-c) 캐릭터를 움직이는 Electron 앱입니다. 카메라가 읽은 머리 방향과 시선을 리그의 다이얼에 실시간으로 씁니다.

지금은 파일럿 단계입니다.

| 카메라가 읽는 것 | 리그 다이얼 | 상태 |
| --- | --- | --- |
| 머리 좌우 · 상하 · 기울기 | `yaw_dial` · `pitch_dial` · `roll_dial` | 동작 |
| 몸 방향 (머리 좌우를 따라감) | `body_yaw_dial` | 동작 |
| 시선 | `gaze_x_dial` · `gaze_y_dial` | 동작 |
| 눈 깜빡임 · 눈썹 | 눈 본 · 눈썹 본 | 동작 |
| 표정 프리셋 (미소 · 크게 웃기 · 슬픔 · 하품 · 의심) | `expr_*` 애니메이션 | 감지 동작, 리그에 애니메이션이 있으면 재생. [docs/PRESETS.md](docs/PRESETS.md) |
| 입 모양 | 없음 | 리그에 입 모양이 생기면 연결 |

## 실행

```bash
bun install     # 얼굴 인식 모델(약 3.8 MB)을 한 번 내려받습니다
bun run start
```

창이 뜨면 포인터를 따라 캐릭터가 움직입니다. **카메라 켜기**를 누르면 웹캠 입력으로 바뀝니다. 카메라가 정면에 있지 않으면 화면을 바라본 채 **지금 자세를 정면으로**를 누릅니다. 얼굴이 0.5초 넘게 안 보이면 캐릭터는 정면으로 돌아갑니다.

## 구조

- `src/tracker.ts`: 웹캠 영상을 MediaPipe Face Landmarker에 넣어 머리 변환 행렬과 블렌드셰이프를 받습니다. 영상은 기기 밖으로 나가지 않습니다.
- `src/face-math.ts`: 행렬과 블렌드셰이프를 −1..1 요청값으로 바꿉니다. DOM이 없는 순수 계산이고 `bun test`가 지킵니다.
- `src/dials.ts`: 컴파일된 모델에서 다이얼 슬라이더를 찾고, 임계 감쇠 스프링을 거쳐 `@rig-c/play`의 `adjust` 훅으로 본에 씁니다.
- `src/main.ts`: `@rig-c/play`로 포즈를 계산하고 `@rig-c/pixi`로 WebGL에 그립니다.
- `electron/main.cjs`: 창과 카메라 권한, 빌드 결과를 서빙하는 `app://` 프로토콜입니다.

## 캐릭터

리그가 갖춰야 할 본 · 슬라이더 · 애니메이션 이름은 [docs/RIG-SPEC.md](docs/RIG-SPEC.md)에 있습니다.

`public/model/`의 모델은 rig-c 사이트의 [head-turn 데모](https://rig-c.org/demos/head-turn/)에서 가져온 컴파일 결과(`skeleton.model.json` · `skeleton.png`)입니다. `rigc build`가 쓴 다른 모델로 바꿔 넣을 수 있고, 사양에 맞는 이름을 가진 것만 연결됩니다.

## 검증

```bash
bun run typecheck
bun run test
bun run smoke   # 앱을 띄워 다이얼 바인딩과 트래커 시작을 확인하고 smoke.png를 남깁니다
```

`smoke`는 Chromium의 가짜 카메라를 쓰므로 실제 얼굴로 방향이 맞는지는 확인하지 않습니다.
