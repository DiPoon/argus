---
paths:
  - "client/tests/**"
  - "client/playwright.config.ts"
---

# 브라우저 검사 — Playwright

## 준비

- 설정(`client/playwright.config.ts`): 작업자 1, 재시도 0, 검사 제한 90초, 화면 1440×960, `--disable-webgl`(Canvas 렌더러 경로를 검사한다), 기본 주소는 `ARGUS_URL`이나 `http://127.0.0.1:5077`이다. 검사 브라우저는 훈련을 마친 브라우저(localStorage `argus-tutorial=done`, `storageState`)로 시작한다. 처음 온 사람은 로비 대신 첫 방문 화면을 보므로(`client-main.md`의 "튜토리얼"), 이 값이 없으면 로비에서 시작하는 검사가 모두 막힌다. `browser.newContext()`로 손으로 연 문맥에도 들어가고(2026-11-24에 재서 확인), 파일의 `test.use({ storageState })`도 그 파일에서 손으로 연 문맥에까지 들어간다. 첫 방문을 보는 `tutorial.spec.ts`는 파일 전체를 빈 저장소로 두고, 훈련을 마친 브라우저가 필요한 검사만 `addInitScript`로 값을 넣는다.
- 서버가 필요한 검사는 클라이언트를 먼저 빌드하고(`npm --prefix client run build`, `wwwroot`가 있어야 화면이 나온다) 서버를 `Argus__Missions__AllowHandmade=true`와 `Argus__Limits__EntriesPerMinute=1000`으로 띄운 뒤 돌린다. 앞의 것이 없으면 손으로 만든 맵과 조용한 방의 방 만들기가 HTTP 403이다. 뒤의 것이 없으면 운영 한도(주소당 1분에 방 만들기와 참가를 합쳐 30번)에 걸려, 검사가 빨리 돌 때 429를 받는다(2026-11-22 CI에서 초대 검사가 그렇게 실패했다). 전체를 돌리는 서버는 `Argus__Limits__MaxRooms=64`도 준다. 검사는 방을 계속 만들고 모두 끊긴 방은 재접속 유예(120초) 동안 남아, 운영의 방 수 상한(32)으로는 `squad.spec.ts` 바로 뒤의 `touch.spec.ts` 검사가 "서버의 작전 공간이 가득 찼습니다"(503)를 받았다(2026-12-07, PR #48. CI가 남긴 기록으로 센 동시 방 수가 32였고, 검사 둘을 더하기 전 CI는 30). 공용 `~/.cache/argus-work/tools/srv.sh`는 셋을 모두 준다.
- 검사가 끝나면 서버를 SIGTERM으로 끈다. 남은 기록은 `dotnet run --project tools/Argus.Replay -- server/Argus.Server/recordings --strict`로 재생해 볼 수 있다(CI가 그렇게 한다). 서버를 띄운 때와 같은 커밋에서 재생한다. 그 사이에 커밋하면 기록을 모두 다른 코드 버전으로 건너뛴다(`recording.md`).

## 파일마다 필요한 것

| 파일 | 검사 수 | 게임 서버 | 다루는 것 |
| --- | --- | --- | --- |
| `fixed.spec.ts` | 10 | 필요 없음(브라우저도 쓰지 않음) | `fixed-vectors.json`과 `fixed.ts`·`movement.ts`의 계산이 Raw까지 같은지 |
| `world.spec.ts` | 44 | 필요 없음(검사가 Vite 서버를 띄워 실제 `World`에 만든 스냅샷을 넣는다) | 그리기, 원호, 색, 예측과 서버 재조정, 대시 꼬리 |
| `minimap.spec.ts` | 16 | 일부만(`drawing` 묶음은 Vite 서버, 배치 검사는 게임 서버) | 미니맵 화소, 크기, 자리와 겹침, 휴대폰의 알림이 대원·기술 버튼을 덮지 않는지와 한 줄씩 보이는 차례(끊긴 채 화면을 돌린 때 포함), 나간 방의 알림이 다음 방에 보이지 않는지 |
| `game.spec.ts` | 29 | 필요 | 재접속 중의 제보 내용(이슈 #69), 그래픽 준비 중 나가기, 서버에 닿지 못한 참가의 안내, 결과 화면의 분대 처치(이슈 #71), 입력(겹쳐 누름, 창을 다녀온 키), 누르는 사이에 스냅샷이 와도 나는 버튼 click(이슈 #52), 재접속, 치트 방지 경계(위조 상태·잘못된 장비·순번 재생·신원 탈취) |
| `graphics.spec.ts` | 21 | 필요(조용한 방) | 그래픽 준비 실패(이슈 #76): 그리기 파일을 받지 못한 때의 안내와 다시 누르기(처음 파일과 나중 파일), 스스로 새로 고쳐 같은 대원으로 들어감(주소에 다른 방의 초대가 있어도), 새 판이 올라간 서버의 404, 누름마다 한 번만 새로 고침, 저장소를 막았거나 표시만 저장하지 못하는 탭, 다시 받아 보는 요청에 답이 없는 망, 처음 요청이 답 없이 멈춘 망과 느린 망과 포기한 뒤에 도착한 파일과 안내 전에 나갔다 다시 누름과 접속했던 대원의 새로 고침과 처음 들어가다 멈춘 화면의 새로 고침과 새로 고치는 사이에 로비로 간 화면, 새로 고쳐도 남는 알림, 다시 받아 보는 사이의 나가기, 그래픽 장치를 쓸 수 없을 때의 안내와 같은 대원. 세 엔진 모두 통과하지만, Playwright로 요청을 막으면 WebKit이 실패를 기억하지 않아 WebKit의 그 성질은 부르는 방법(`cache: 'reload'`)으로만 본다. 빌드한 화면이어야 한다(`vite:preloadError`와 `modulepreload` 링크는 빌드에만 있다) |
| `storage.spec.ts` | 5 | 필요 | 탭 저장소가 막혔거나 `null`이거나 꽉 찬 탭의 참가·나가기·돌아가기(이슈 #70) |
| `touch.spec.ts` | 26 | 필요 | 터치 로비와 조작, 휴대폰 크기별 배치, 스타일시트에 `:has(`가 없는지 |
| `hands.spec.ts` | 6 | 필요 | 손 그림의 짝과 자리, 마스크 |
| `invite.spec.ts` | 12 | 필요(주소 계산의 두 검사만 브라우저도 쓰지 않음) | 초대 링크의 주소와 열리는 범위, 복사, 초대받은 로비의 모양과 자리와 Tab 차례, 초대를 치우는 때, 복구 정보와의 우선순위 |
| `mission.spec.ts` | 1 | 필요(손으로 만든 맵) | 임무 봇이 작전을 끝까지 진행 |
| `keys.spec.ts` | 31 | 앞의 일곱은 필요 없음(브라우저도 쓰지 않음), 나머지는 필요 | 키 설정의 계산(기본값·맞바꾸기·저장 값·막는 키·키 이름·조사), 이슈 #44의 일곱 장면, 바꾸지 않은 브라우저의 조합 키, 옮긴 키도 다 쓴 입력이 되는지, 착지 전의 지도 클릭과 다른 버튼을 쥔 채 투입 위치 고르기, 이동에 붙인 마우스 버튼을 쥔 채 쓰러졌다 다시 투입, 자동 반복하지 않는 Shift로 걷기, Firefox의 Shift+우클릭 알림, 지도에서 누르는 다섯 마우스 버튼과 옆 버튼의 뒤로 가기(CDP라 Chromium만), 자판 글자, 설정 화면의 조작, 긴 키 이름의 자리, 낮은 창의 설정 화면, Cmd를 쥔 채 뗀 키(이슈 #49. Chromium이 아닌 브라우저는 macOS Safari처럼 Cmd를 쥔 동안의 keyup을 삼키고 `userAgentData`를 지워 흉내 냄. Chromium 160 이상은 Cmd를 떼도 잊지 않음. 판은 `userAgentData`를 바꿔 흉내 내고, 159는 keyup이 오지 않는 설치한 창과 오는 탭을 따로 봄. 판의 경계는 계산만. 소리 막대를 잡은 채 잊은 키의 자동 반복)와 Cmd에 상관없는 다른 조합 키·마우스·Shift·손가락(손가락은 CDP라 Chromium만) |
| `squad.spec.ts` | 42 | 필요(조용한 방과 짧은 방 `?layout=brief`. 비밀과 링크 모양의 검사만 브라우저도 쓰지 않음) | 분대 비밀과 링크의 모양, 첫 작전과 링크로 들어오기, 다시 들른 로비, 작전이 끝난 뒤 다음 작전으로 따라가기(분대원과 방 코드로 들어온 사람), 가득 찬 작전, 모두 떠난 작전, 나왔다가 같은 작전에 다시 들어가면 나왔던 대원으로(가득 찬 작전 포함), 로비가 옛 작전을 보이는 동안 분대가 새 작전으로 옮겼으면 옛 몸이 아니라 새 작전으로, 열린 탭에 붙여 넣은 분대 링크(작전 중과 로비, 틀린 링크), 틀린 분대 링크로 작전에 돌아가는 탭, 들어가기의 답을 기다리는 사이 붙여 넣은 링크(`page.route`로 요청을 붙잡아 둠), 방 코드로 돌아가도 나왔던 대원이고 분대의 방, 돌아가기의 답을 받기 전에 새로 고친 탭(`route.fetch` 뒤 `abort`로 답만 버림), 투입 전후에 장비를 바꾸러 나왔다 돌아옴, 작전 중에 새로 고친 뒤 결과 화면의 다음 작전, 상태의 첫 답 전에 잠긴 주된 버튼(로비와 첫 방문 건너뛰기. 상태 답을 붙잡아 둠), 모두 떠났지만 가득 찬 작전(서버 답을 바꿔 봄), 결과 화면의 다음 작전이 모두 떠난 작전이면 새 작전, 방 코드로 들어온 사람의 결과 화면 로비와 옛 코드로 옮긴 작전의 자기 몸, 다음 작전 합류가 실패해도 남는 코드(참가 요청을 409로 바꿈), 재접속 중의 나가기(`routeWebSocket`으로 끊음), 열려 보이지만 끊긴 연결에서의 나가기(`routeWebSocket`으로 오가는 글만 버림), 분대를 저장하지 못하는 창, 다른 탭이 분대를 바꾼 뒤의 결과 화면과 로비(결과 화면의 로비와 실패한 다음 작전이 받은 코드를 남김), 결과 화면에서 1008로 닫힌 연결(방 코드로 들어온 사람은 받은 코드를 남김), 끝난 지 5분이 지나 서버가 닫은 결과 화면(1000 뒤 다시 붙으려다 1008. 로비에 까닭과 분대의 작전·받은 코드가 남음, 이슈 #50), 거둔 다음 작전과 옆 패널로 나온 뒤에 남는 다음 작전, 답하지 않는 상태 요청과 들어가기 요청, 새 분대와 옛 링크, 첫 방문과 틀린 링크, PC 로비의 첫 화면에 보이는 분대 줄(`toBeInViewport`), 주된 버튼의 ↗를 누르는 사이에 온 상태 답, 결과 화면의 더블클릭, 막 뜬 결과 카드의 누름과 버튼 자리, 분대 주소로 연 PC 로비의 커서와 Enter, 휴대폰 로비와 결과 카드 |
| `spectate.spec.ts` | 6 | 필요(조용한 방. 싸우는 넷은 브라우저 없이 Node의 WebSocket으로 붙는 `Fighter`. 안내 글자를 대조하는 검사 하나만 서버도 브라우저도 쓰지 않음) | 구경과 투입 자리(이슈 #47): 넷이 싸우는 방의 다섯째가 보는 명단(자리 번호, 흐린 구경, 머리 `4 / 4 · 구경 n`)·투입 안내·막힌 버튼, 서드파티가 보낸 `yield`·`deploy`의 거절 까닭, 쓰러져 기다리는 자리 주인의 양보 버튼(스냅샷의 내 상태를 바꿔 띄움. 구경하는 사람이 없으면 숨고, 더블클릭해도 한 번만 보냄)과 서버의 답, 자리 없는 사람의 양보는 오류 없음, 서버 안내가 이미 알린 자리는 화면이 다시 알리지 않음(화면이 찾는 글자와 서버 `Match.SeatFreedSuffix`가 같은지 두 파일을 읽어 봄), 자리가 났다는 알림과 먼저 가져간 자리의 `seats` 안내(스냅샷의 자리를 바꿔 봄), 분대 로비의 구경 줄과 다섯째의 참가. 서버 판정은 `SeatTests`가 본다 |
| `tutorial.spec.ts` | 7 | 필요(튜토리얼 방) | 첫 방문 화면과 그 예외(초대 링크, 저장소를 막은 창), PC에서 키보드로 훈련을 끝까지 진행, 건너뛰기·로비의 훈련 버튼·새로 고침·나온 뒤의 HUD, 409로 돌아간 훈련 방, 휴대폰 일곱 크기(짧은 세로 화면 둘 포함)에서 안내 상자와 알림의 자리, 피격 줄이 서버가 센 맞은 횟수로만 뜨는지(이슈 #51) |
| `sound.spec.ts` | 20 | 일부만(울릴 사건 일곱은 브라우저도 쓰지 않음, 실제 소리 장치 다섯은 Vite 서버, 흐름 여덟은 게임 서버의 조용한 방) | 게임 소리의 사건, 켜는 때와 설정, 소리 장치를 기록하는 가짜(`AudioContext`를 바꾼다), 메모리에 그린 크기, 동시 상한, 소리의 예외. WebKit은 모두 통과, Firefox는 이 환경에서 소리 장치가 켜지지 않아 실제 소리 장치 검사 둘이 멈춘다 |

Vite 서버를 띄우는 스펙(`world`·`minimap`·`sound`)은 그 root를 스펙 파일 기준의 client 폴더로 정한다. 정하지 않았을 때는 실행한 폴더가 root가 되어, 저장소 루트에서 `-c client/playwright.config.ts`로 돌리면 `/src`를 찾지 못해 실패했다(PR #42 리뷰, ee96b62).

**같은 문맥의 탭은 분대를 함께 기억한다**(이슈 #46, `localStorage`의 `argus-squad`). 로비의 새 작전 시작은 그 분대의 작전에 들어가므로, 한 문맥의 두 탭이 차례로 새 작전 시작을 누르면 같은 방에 들어간다. 다른 사람을 흉내 내는 탭은 `browser.newContext()`로 따로 연다. 방 코드로 참가하는 탭은 같은 문맥이어도 된다. 진행 중인 분대 작전에서 나온 탭이 다시 그 작전에 들어가면 새 대원이 아니라 나왔던 대원으로 돌아간다(탭별 `sessionStorage`의 `argus-left`, `client-main.md`). 새 대원이 필요한 검사는 다른 탭이나 문맥으로 들어간다. "작전에서 나가기"는 서버에 `leave`를 보내 그 대원을 떠난 것으로 세게 한다. 페이지를 닫거나 연결만 끊으면 재접속 유예 동안 있는 대원이라 그 작전은 모두 떠난 작전이 아니다. 방에서 나온 직후에는 로비의 주된 버튼이 분대 상태를 다시 받을 때까지(0.5초 남짓) 잠긴다. Playwright의 클릭은 풀리기를 기다리지만 Tab 차례는 잠긴 버튼을 건너뛴다.

실제로 끝난 작전이 필요한 검사는 짧은 방(`?layout=brief`, `mission.md`)에서 캠프에 투입한다. 착지(5초)하고 1초면 성공으로 끝난다. 화면만 보는 검사는 예전처럼 스냅샷의 `phase`를 바꾼다. 그러면 서버의 작전은 그대로라 분대의 다음 작전으로 가는 버튼(`#again`)이 같은 작전에 다시 들어가므로, 그런 검사는 로비로 가는 버튼(`#result-lobby`)으로 나온다.

그리기나 예측만 고쳤으면 서버 없이 `cd client && npx playwright test tests/world.spec.ts tests/fixed.spec.ts`로 먼저 본다.

도우미: `rooms.ts`(`quietRoom`, 조용한 방의 주소), `wire.ts`(`relay`: 페이지와 서버 사이의 WebSocket을 가운데서 이어, 보낸 입력을 모으고 스냅샷을 바꾸거나 잡아 두고 연결을 끊는다). `fixed-vectors.json`은 서버가 만든 자료라 손으로 고치지 않는다(`dotnet run --project tests/Argus.Server.Tests -- vectors`).

## 조용한 방

조용한 방은 손으로 만든 맵에 처음 적도 증원도 없는 방이다(`quietRoom`, 주소의 `?layout=quiet`. 배치는 `mission.md`). 생성 작전에서는 처음 적들이 캠프로 와서 대원을 치고(가만히 선 대원은 가장 이르면 4초에 처음 맞고 9초에 쓰러진다), 맞거나 받아친 기술은 그 순간 기술 목록에서 빠지므로, 기술이 스냅샷에 보이는지로 확인하는 검사가 적 하나에 흔들린다. **기술을 쓰거나 대원이 오래 살아 있어야 하는 새 브라우저 검사는 조용한 방에서 돌린다.** 배치만 보는 검사도 착지한 뒤 8초를 넘기면 그렇다. 혼자인 대원이 쓰러지면 작전이 끝나 화면이 바뀐다. 캠프에 선 대원이 쓰러지는 판은 착지 뒤 10초 안에 시드 300개 가운데 1판, 12초 안에 14판, 15초 안에 78판이다(2026-11-16). 미니맵의 휴대폰 배치 검사가 생성 작전에서 15초쯤 걸려 그렇게 한 번 실패했고 조용한 방으로 옮겼다. 조용한 방의 맵은 늘 40×30칸이라, 맵 비율에 기대는 배치는 가장 좁은 맵과 가장 넓은 맵의 비율을 덮어써서 잰다(`minimap.spec.ts`가 `--minimap-ratio`를 `!important`로 덮는다). 같은 내용이 `rooms.ts`의 주석에도 있다.

## 화면을 두 번 재서 견주는 검사

보이는 요소나 계산된 값을 두 번 갈무리해 견주는 검사는 화면이 가라앉은 뒤에 잰다. 작전 화면의 투입 안내는 첫 스냅샷이 오기 전부터 보이지만, 임무 진행 상자와 합류 알림은 첫 스냅샷이 와야 생기고 알림은 3.5초 뒤 사라진다. 그 사이에 재면 두 갈무리 사이에 생기거나 사라진 요소를 재려던 차이로 읽는다. `touch.spec.ts`의 폭 경계 검사가 2026-11-20에 전체 실행에서 한 번 그렇게 실패했다(서버가 보내는 글을 붙잡아 두고 재 보니, 첫 스냅샷 전에는 실패한 비교에서 늘어난 바로 그 일곱 줄만 없었다). 첫 스냅샷이 온 것(`#touch-mission`에 글이 있음)과 알림이 숨은 것(`#toast`)을 기다린 뒤 잰다. 스냅샷이 늦게 오는 때는 `page.routeWebSocket`으로 서버가 보내는 글을 늦춰 흉내 낼 수 있다.

## 서버 시각이 걸린 값은 스냅샷의 시각으로 기다린다

"누르고 0.3초 뒤에는 이만큼"처럼 서버의 시간 흐름에 달린 값을 보는 검사는 벽시계(`waitForTimeout`)로 기다린 뒤 마지막 스냅샷을 읽지 않는다. 스냅샷의 서버 시각(`now`)이 그 시점에 닿을 때까지 `expect.poll`로 기다리고 그 스냅샷에서 읽는다. CI 실행기에서는 스냅샷이 한두 장 늦게 닿는 일이 있어, 벽시계로 기다리면 마지막 스냅샷이 0.1~0.2초 전의 것일 수 있다(2026-11-23, `game.spec.ts`의 누르고 있는 기운 검사가 그렇게 실패했다). 이런 검사가 늦은 스냅샷을 견디는지는, 관찰 도우미가 스냅샷 몇 장을 늦게 받는 것으로 두는 임시 검사로 본다. `routeWebSocket`으로 페이지가 받는 프레임을 버려도 `page.on('websocket')`으로 받는 관찰 도우미에는 걸리지 않는다.

## 이름으로 고르기

Playwright는 이름으로 고를 수 있다.

```bash
cd client
npx playwright test tests/mission.spec.ts
npx playwright test -g "late join"
ARGUS_URL=http://127.0.0.1:8080 npm run test:e2e   # 다른 포트
```

## root 권한 없이 브라우저 검사 환경 만들기

`playwright install --with-deps`는 apt로 시스템 라이브러리를 설치하므로 root 권한이 필요하다. 그럴 수 없으면 브라우저와 빠진 라이브러리를 따로 받아 환경 변수로 알려 준다. 이 개발 환경(WSL)에서는 `libnss3`, `libnspr4`, `libasound2t64`가 빠져 있었다. `/tmp`는 재시작할 때 지워지므로 유지되는 곳에 둔다.

```bash
D=$HOME/.cache/argus-browser
mkdir -p $D/browsers $D/debs $D/root
(cd client && PLAYWRIGHT_BROWSERS_PATH=$D/browsers npx playwright install --only-shell chromium)
(cd $D/debs && apt-get download libnss3 libnspr4 libasound2t64)
for deb in $D/debs/*.deb; do dpkg -x "$deb" $D/root; done
cd client && PLAYWRIGHT_BROWSERS_PATH=$D/browsers LD_LIBRARY_PATH=$D/root/usr/lib/x86_64-linux-gnu npm run test:e2e
```

저장소가 Windows 드라이브(WSL의 `/mnt/e` 같은 곳)에 있으면 검사 결과 폴더를 리눅스 쪽 디스크로 돌린다(`npx playwright test --output $D/test-results`). Playwright는 실패했을 때 남기려고 검사 내내 기록(trace)을 그 폴더에 쓰는데, Windows 드라이브에는 쓰기가 느리다. 화면 크기 33가지를 재는 미니맵 휴대폰 배치 검사가 35초에서 45~90초로 늘어, 전체 실행에서 제한 시간 90초에 한 번 걸렸다(2026-11-17). 결과 폴더만 옮기면 다시 35초다. CI 실행기는 리눅스 디스크라 해당하지 않는다.

### WebKit·Firefox로 돌리기

CI와 기본 설정은 Chromium(Canvas 렌더러)만 쓴다. 다른 엔진의 동작이 걸린 변경(이미지 읽기 등)은 임시 설정 파일로 WebKit·Firefox에서도 돌려 본다(2026-11-22, PR #37 리뷰 1번). 설정에 `projects: [{ name: 'webkit', use: { browserName: 'webkit' } }, { name: 'firefox', use: { browserName: 'firefox' } }]`만 두고 Chromium 전용 `--disable-webgl`은 뺀다. 두 엔진은 이 환경에서 소프트웨어 WebGL로 그려, Pixi가 WebGL 렌더러를 쓴다. 그래서 화소를 읽는 검사는 그린 직후 캔버스를 2D 캔버스로 옮겨 읽는다(WebGL 캔버스는 `getContext('2d')`가 없다).

- `npx playwright install webkit firefox`(위의 `PLAYWRIGHT_BROWSERS_PATH`). Firefox는 그대로 돌았다. 다만 글자 폭을 재려면 홈 폴더에 둔 한글 글꼴을 Firefox의 샌드박스가 읽게 해야 한다(임시 설정의 `launchOptions.firefoxUserPrefs`에 `security.sandbox.content.read_path_whitelist`로 글꼴 폴더). `FONTCONFIG_FILE`만 주면 한글을 네모로 그려 폭이 40%쯤 넓다. 폭 441px의 위쪽 줄이 그렇게 맞닿은 것처럼 보였고, 글꼴을 읽게 하니 31px 떨어져 있었다(2026-12-09).
- WebKit은 시스템 라이브러리 마흔 개쯤이 빠져 있었다. Playwright 소스(`playwright-core`의 `nativeDeps`, `ubuntu24.04-x64`의 `webkit` 목록)의 꾸러미를 위처럼 `apt-get download`로 받아 따로 푼다(`$D/root-webkit`). 없는 이름이 하나라도 있으면 전체가 멈추므로 하나씩 받는다. 받은 뒤 `ldd`로 `not found`를 다시 찾아 그 꾸러미도 받는다(두세 번 되풀이). `libbacktrace`·`libjxl`은 WebKit 묶음의 `sys/lib`에 들어 있다.
- WebKit의 감싸는 스크립트(`webkit-*/minibrowser-wpe/MiniBrowser`, `minibrowser-gtk/MiniBrowser`)가 `LD_LIBRARY_PATH`를 덮어쓰므로, 바깥 값을 뒤에 잇게 고친다(`…/sys/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}`).
- 실행: `LD_LIBRARY_PATH=$D/root-webkit/usr/lib/x86_64-linux-gnu:$D/root/usr/lib/x86_64-linux-gnu PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 PLAYWRIGHT_BROWSERS_PATH=$D/browsers npx playwright test -c <임시 설정> …`. 미리 확인하는 라이브러리 검사는 gstreamer 플러그인까지 요구해 건너뛴다.
