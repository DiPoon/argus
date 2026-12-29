---
paths:
  - "tests/Argus.Server.Tests/**/*.cs"
---

# 서버 검사 — 자체 콘솔 하네스

## 실행과 하나만 실행하기

서버 검사는 xUnit이 아니라 `tests/Argus.Server.Tests/Program.cs`의 자체 콘솔 하네스다. 인자 없이 돌리면 `Main()`이 열일곱 개의 `Register` 호출로 모든 검사를 등록한 뒤 순서대로 실행한다. 이름으로 고르는 필터는 없고, `-- determinism`을 주면 결정론 검사(`DeterminismTests`, `FixedTests`, `ClientParityTests`, `GeneratorTests`)만 돌린다. `-- vectors`는 검사 대신 클라이언트 예측 대조 자료를 다시 쓴다. 전체가 빌드를 포함해 20초 안팎이면 끝나므로 보통 그대로 돌린다. 하나만 보려면 `Program.cs`의 `Register` 호출을 임시로 줄이거나 해당 `*Tests.cs`의 `Register`에서 `tests.Add` 줄을 임시로 주석 처리한다. **임시 수정을 되돌리고 전체를 다시 통과시킨 뒤 커밋한다.**

검사 하나는 `Register` 안의 `tests.Add(new TestCase("영어 문장으로 쓴 이름", 메서드))` 한 줄이고, 실패는 예외다. 출력은 검사마다 `PASS 이름`이나 `FAIL 이름`, 마지막 줄은 `280/280 checks passed`다(2026-12-11. `-- determinism`은 26개, 약 13초).

## 파일마다 다루는 것

| 파일 | 검사 수 | 다루는 것 | 함께 읽을 규칙 |
| --- | --- | --- | --- |
| `LifecycleTests.cs` | 51 | 투입·재접속·보급·임무 종료, 나간 대원의 처치도 든 분대 처치(`SquadKillsOutliveMembers`), `RoomHost`(방 만들기와 상한, 연결. 같은 연결을 두 번 떼어도 한 번만 `DetachOnce`), 스냅샷 전송 모양(`TimedWireShape`·`SkillWireTimes`·`SharedSnapshot`·`EnemyWireShape`·`PersonalHurt`) | `server-runtime.md` |
| `EquipmentTests.cs` | 19 | 장비 칸, 마나, 누른 차례와 기다리는 누름 | `input.md` |
| `CombatTests.cs` | 39 | 상성 아홉 가지, 받아치기, 잡기, 2티어 합산, 같은 순간의 판정, 기술 속성(`SkillFlags`·`AroundSkills`) | `combat.md` |
| `AuraTests.cs` | 16 | 기운·장판 모델, 누르고 있는 기운, 같은 순간의 장판, 사슬병의 잡기 Ⅱ(`GrabElite`) | `combat.md`, `input.md` |
| `DashTests.cs` | 7 | 대시 | `combat.md` |
| `EncounterTests.cs` | 39 | 적 출현과 증원의 종류(`ReinforcementShares`·`ReinforcementsOverTime`), 예고와 방향, 조향 장면 | `steering.md` |
| `DeterminismTests.cs` | 7 | 시드 난수 고정값, 같은 시드 같은 상태, `TickClock`, 이식성(`PortabilityCheck`가 IL을 읽는다) | `determinism.md` |
| `FixedTests.cs` | 9 | 고정소수점과 각도, 고정값 | `determinism.md` |
| `ClientParityTests.cs` | 2 | 클라이언트 대조 자료가 지금 계산과 같은지. `-- vectors`가 이 파일의 `Write`로 자료를 다시 쓴다 | `prediction.md` |
| `RecordingTests.cs` | 13 | 기록, 재생, 보관, 제보 | `recording.md` |
| `LayoutTests.cs` | 6 | 배치 검증, 맵 크기 | `mission.md` |
| `GeneratorTests.cs` | 8 | 맵 생성 조건과 고정값(SHA-256) | `mission.md` |
| `ExplorationTests.cs` | 8 | 분대가 본 칸, 바뀐 벽 보내기 | `authority.md` |
| `SquadTests.cs` | 28 | 분대 주소의 지시문 장면(따라가기, 다음 작전, 동시에 누름, 가득 참, 모두 떠난 작전과 바꾸기, 방 코드로 들어온 사람, 쉬는 분대, 새 분대), 비밀이 기록·응답·스냅샷·`next`에 남지 않음(`SecretStaysOut`), 요청 검증, 끝난 방이 주소별 방 수 상한을 빨리 놓음(`EndedRoomRelease`), 모두 끊긴 뒤 한참 지나 끝난 작전도 끝난 때부터 유예(`LateEnd`), 상태 조회 한도가 넘치지 않음(`StatusLimitBound`), 바꾸기가 방을 만들지 못해도 남은 작전을 쥠(`FailedReplace`), 나왔던 대원으로는 분대의 지금 작전에서만 돌아감(`RejoinCurrent`), 분대의 끝난 작전 모두가 가장 새 작전을 받음(`LatestNext`), 나가기로 나온 대원만 떠난 것으로 셈(`DropIsNotLeaving`), 돌아가면 접속 전에도 곧바로 있는 대원(`ReturnCountsAtOnce`, 분대 주소와 방 코드), 분대가 옮긴 뒤에 끝난 작전도 분대의 지금 작전을 받음(`LateEndFollowsSquad`), 분대가 떠난 방의 코드로 새로 오면 분대의 지금 작전(`CodeJoinFollowsSquad`), 방 코드 참가와 바꾸기를 함께 눌러도 한 작전(`CodeJoinAndReplaceTogether`, 검사의 시드 함수가 새 방을 만드는 틈에 참가를 끼워 넣는다. 경합을 재는 검사는 스레드를 함께 출발시키기보다 이렇게 틈을 정해 끼워 넣어야 변형이 잡힌다), 연결 없는 나가기(`LeaveWithoutConnection`, 돌아간 뒤 늦게 닿은 옛 토큰의 알림은 아무 일도 하지 않음), 같은 옛 토큰으로 돌아가기를 다시 보내도 같은 대원과 토큰·옛 연결의 늦은 leave는 버림(`RepeatedReturn`), 돌아가기의 답을 받기 전에 새로 고친 탭이 옛 토큰으로 같은 대원에 접속하고 그 탭의 나가기가 들음(`ReturnAnswerLost`), 투입하기 전에 돌아오면 요청의 장비이고 투입한 뒤에는 그대로(`ReturnLoadout`), 알린 다음 작전이 끝나거나 사라지면 거두되 더 새 작전은 그대로이고 끊긴 사이에 거둔 것은 다시 붙을 때 알림(`NextTakenBack`), 같은 분대의 두 방이 같은 순간에 끝나도 끝난 작전이 다음 작전으로 남지 않음(`EndedTogether`, 방 잠금을 쥐어 그 틈을 만든다). 나가기를 흉내 낼 때는 `LeaveOperation`(`MarkLeft` 뒤 `Detach`)을 쓰고, `Detach`만 부르면 망이 끊긴 것이다 | `server-runtime.md`, `authority.md` |
| `SeatTests.cs` | 16 | 구경과 투입 자리의 지시문 장면(이슈 #47): 넷이 싸우는 방의 다섯째는 들어와 구경하고 투입은 자리가 찼다는 까닭으로 거절, 쓰러진 사람의 자리, 쓰러진 뒤 양보하면 구경하던 사람이 그 자리 번호로 투입하고 양보한 사람은 방에 남음, 양보할 수 없는 때(살아 있음·투입 중·자리 없음·끝난 작전), 아무도 갖지 않은 자리 되찾기, 나간 사람의 자리(싸우는 몸은 쓰러질 때, 기다리는 몸은 다음 틱에 빔. 몸은 남아 돌아오면 구경, 빈 자리면 다시 투입)와 빈 자리 하나에 둘이 누름, 자리가 남은 방, 구경하는 사람이 몇이든 실패, 방의 인원 상한 8(분대는 409), 싸우다 나갔다 돌아오면 자리 그대로, 접속해 있는 대원에게 늦게 닿은 나가기는 자리를 비우지 않음(`StrayLeave`), HTTP 나가기가 반쯤 열린 연결을 떼어 쓰러진 사람의 자리가 곧 비고 살아 있던 탭은 다시 붙어 자리를 지킴(`HttpLeaveDropsHalfOpen`, `RoomHost`와 메시지 하나를 처리하는 `Program.Handle`을 거쳐 떼어 낸 연결의 투입이 자리를 가져가지 못하는 것까지 본다), 끝난 작전에서 나가도 자리와 안내가 그대로(`LeaveEnded`), 요약과 기록 재생(`yield`·`leave`·`return` 줄과 유예로 빈 자리, 적에게 쓰러진 사람의 양보 `YieldReplays`), 분대 상태의 `seated`·`seats` | `server-runtime.md`, `authority.md` |
| `RoomLifetimeTests.cs` | 5 | 방의 수명이 방 수를 오래 붙잡지 않음(이슈 #50): 결과 화면이 열린 끝난 방도 끝난 지 5분이면 닫히고 연결과 기록이 닫히며 분대의 지금 작전은 남음(`EndedRoomCloses`), 진행 중인 작전과 바꾸기로 둔 뒤 누가 돌아온 작전은 시간으로 닫지 않음(`LiveRoomStays`), 나가기와 새 작전 시작을 잇달아 다섯 번 해도 다섯째가 시작하고 제보가 든 둔 방은 30초를 채움(`RepeatedReplace`), 바꾸기로 둔 방은 30초 뒤 지우고 그동안은 남긴 몸으로 돌아가거나 분대의 지금 작전으로 따라가고, 돌아와 싸우는 방은 다음 바꾸기도 지우지 않음(`SetAsideRoomRelease`), 한 주소가 분대 여럿으로 바꾸기를 되풀이해도 주소당 방 수를 넘지 않음(`ReplaceCannotFill`). 시간은 방의 시각(`EndedAt`·`ReplacedAt`·`LastVisit`)을 앞으로 돌려 흘린다 | `server-runtime.md` |
| `TutorialTests.cs` | 7 | 튜토리얼 훈련장의 배치, 훈련 병사(한 상성·제자리·체력 3), 증원 없음, 방, 요약, 기록 재생 | `mission.md` |

## 도우미(`Program.cs`, `Pad.cs`)

- `Fixture`: 손으로 만든 맵(배치를 받는 생성자도 있다. 튜토리얼 훈련장 검사가 쓴다), 시드 73, 기본 규칙은 `new Rules { MaxEnemies = 0 }`이라 처음 적도 증원도 없다(`PlaceInitialEnemy`가 상한을 보고 넘어간다). 대원 `p`가 캠프에 착지해 살아 있는 상태로 시작한다. 적은 검사가 아래 도우미로 직접 둔다.
- `TestTools.Advance(match, 초)`: 정수 틱으로만 진행하고 나머지는 한 틱으로 올린다. `StepUntil(match, 틱)`은 틱을 정확히 맞춘다.
- `TestTools.NewHost(...)`: 검사의 `RoomHost`는 모두 이것으로 만든다. 방마다 정수 1, 2, 3, …의 시드를 차례로 쓴다(`TestSeeds`).
- `TestTools.Scout(match, player, point)`: 캠프에서 먼 곳을 다루기 전에 그곳을 본 칸으로 만든다. 안 본 칸은 스냅샷에 실리지 않고 투입도 받지 않는다.
- `Check`·`Equal`·`Near`·`Throws<T>`·`Distance`: 확인과 비교.
- `Ally`(동료 대원), `Target`(대원 오른쪽 50에 두는, 움직이지도 행동하지도 않는 적), `Threat`·`BeginAction`(기술을 쓰는 중인 적. 기술이 `arrivesIn`초 뒤에 닿게 시작 틱을 앞당긴다. 검사가 직접 만든 행동은 `TargetId`가 없어 돌지 않는다).
- `Prepare`: 입력을 거치지 않고 대원의 기술을 시작한다. 버튼은 이미 놓은 것이라 기운은 가장 짧게만 돈다. 누르고 있는 장면은 입력으로 만든다.
- `Gone(player, action)`: 기술이 목록에서 빠졌는지(완벽 대응을 냈거나 끊김).
- `Pad`: 클라이언트처럼 입력을 틱마다 보낸다(`Send`는 틱을 진행하지 않고, `Play`·`Run`·`Press`·`Tap`·`RunUntilBusyLeft`는 진행한다). **입력을 다루는 검사는 `Pad`를 쓴다.** 입력 없이 시간을 흘리면 0.35초 무입력 처리가 버튼을 뗀 것으로 만들어 결함을 가린다.

## 쓰는 방식

- 새로 쓰거나 고치는 검사는 `AGENTS.md`의 C# 작성 방식을 따른다. 기존 검사의 간결한 표현은 그대로 두어도 된다.
- 시간은 틱으로 센다. 실제 시간과 소켓에 기대는 검사는 거의 `LifecycleTests`와 `RecordingTests`에 있고, CI는 이런 검사를 리눅스에서만 돌린다.
- 규칙을 고정하는 검사를 더할 때는 그 규칙을 일부러 틀리게 바꿔 검사가 잡는지 본다(변형 검사). 고정값(SHA-256, 첫 난수)이 바뀌는 변경은 의도한 것인지 확인한 뒤 새 값으로 고친다.
- 새 검사 파일을 만들면 `Program.cs`의 `Main`에 `Register` 호출을 더한다. 운영체제에 따라 달라질 수 있는 계산의 검사면 `determinism` 묶음에도 넣는다.
