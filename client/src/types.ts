export type Position = { x: number; y: number };
export type Skill = 'strike' | 'parry' | 'grab' | 'spin' | 'spinblock' | 'spingrab' | 'dash';
export type Affinity = 'strike' | 'block' | 'channel' | 'none';
export const skillNames: Record<Skill, string> = { strike: '근접 타격', parry: '받아치기', grab: '잡기', spin: '회전 베기', spinblock: '회전 방어', spingrab: '회전 잡기', dash: '대시' };
export const affinityNames: Record<Affinity, string> = { strike: '타격', block: '방어', channel: '잡기', none: '반격' };
// 기술에는 몸에 도는 기운과 범위에 깔리는 장판이 있다(protocol v6). auraSeconds는 기운이 도는 가장 짧은 시간,
// zoneSeconds는 장판이 깔려 있는 시간, duration은 버튼을 짧게 눌렀을 때 기술 전체의 길이다.
export interface SkillDefinition {
  id: Skill; kind: Affinity; mana: number; auraSeconds: number; zoneSeconds: number;
  duration: number; range: number; halfWidth: number;
  // 기술별 동작. 그림도 id가 아니라 이 속성으로 정한다.
  // plainZone은 장판에 상성이 없는 기술(받아치기의 반격)이다.
  plainZone: boolean; singleTarget: boolean; breaksStructures: boolean;
  // 조준하지 않는 둘레 기술이다. 기운이 모든 방향으로 돌고, 장판이 대원 둘레의 원(반지름 range)이다.
  around: boolean;
  // 대시다. 0보다 크면 기술을 쓰는 동안(duration) 걷던 쪽으로(서 있었으면 조준한 쪽으로) 모두 이만큼 움직인다. 기운도 장판도 없다.
  // evades면 그 기술을 쓰는 동안 적의 나간 장판에 맞지 않는다.
  dashDistance: number; evades: boolean;
}
// 대원의 기술과 적의 행동이다. startedAt부터 contactAt 전까지 몸에 기운이 돌고, contactAt에 장판이 나가 기운이 사라지며,
// activeUntil에 장판이 걷힌다. 대원의 단계는 aura·zone·recovery, 적의 단계는 telegraph·active·recovery다.
// 대원이 버튼을 누르고 있는 동안에는 서버가 최대 기운 시간까지 누른다고 보고 세 시각을 보낸다. 떼면 당겨진다.
export interface CombatAction {
  id: number; skill: string; kind: Affinity; slot: number; tier: number;
  // 대원의 대시는 시작부터 끝까지 dash다.
  phase: 'aura' | 'zone' | 'dash' | 'telegraph' | 'active' | 'recovery';
  // 시각은 서버가 지금 정해 둔 틱 그대로다. 대원이 버튼을 누르고 있어 기운이 이어지는 중(held)이면 contactAt은 지금 놓았을 때
  // 장판이 나가는 시각이고, 누르고 있는 동안 한 틱씩 뒤로 밀린다. activeUntil과 endsAt도 함께 밀린다.
  aim: number; startedAt: number; contactAt: number; activeUntil: number; endsAt: number;
  // 대원의 기술에만 있다. held는 버튼을 누르고 있어 기운이 이어지는 중인지, holdUntil은 계속 누르고 있을 때 장판이 나가는 시각
  // (늦어도 이때는 나간다)이다(protocol v6).
  held?: boolean; holdUntil?: number;
  range: number; halfWidth: number;
  // 대시가 가는 방향(길이 1)의 Raw다. 대원의 대시에만 있다. 내 대시를 서버와 같은 계산으로 이어 그리는 데 쓴다.
  dashX?: number; dashY?: number;
  // 적의 행동이 노린 대원의 id다. 대원의 행동과 노린 대원이 없는 행동에는 없다(protocol v5, 2026-11-08).
  target?: string;
}
// x·y는 그리기용(소수 둘째 자리로 반올림)이고, rawX·rawY는 예측용 고정소수점 Raw(4096분의 1 단위 정수)다.
export interface Player extends Position {
  rawX: number; rawY: number;
  id: string; name: string; slots: Skill[]; state: 'waiting' | 'deploying' | 'alive';
  connected: boolean; hasDeployed: boolean; aim: number; hp: number; maxHp: number;
  // 가진 투입 자리의 번호(1~seats)다. 0이면 자리 없이 구경한다(이슈 #47). 화면의 대원 색도 이 번호로 고른다.
  seat: number;
  mana: number; maxMana: number; busy: number; actions: CombatAction[];
  deploy: number; kills: number; deaths: number; ack: number; landingX: number; landingY: number;
}
export interface Enemy extends Position {
  rawX: number; rawY: number;
  id: number; kind: 'grunt' | 'breaker' | 'warden' | 'chainer'; name: string; radius: number;
  hp: number; maxHp: number; tiers: number[]; action: CombatAction | null;
}
export interface Snapshot {
  type: 'snapshot'; version: number; room: string; you: string; now: number; elapsed: number;
  phase: 'staging' | 'active' | 'ended'; result: 'success' | 'failure' | null;
  // 벽 배열(base64)이다. 칸마다 0 빈 땅, 1 부술 수 있는 벽, 2 부술 수 없는 벽, 3 분대가 아직 보지 못한 칸이다(protocol v5).
  // 판 번호는 벽이 부서지거나 분대가 새 칸을 볼 때 바뀐다.
  walls: string; mapRevision: number;
  // 투입 자리의 수다(이슈 #47). 방에는 이보다 많은 사람이 들고, 자리 없는 사람은 구경한다.
  seats: number;
  // 작전이 시작된 뒤 분대가 처치한 적의 수다. 나간 대원의 처치도 들어 있어 결과 화면은 명단의 kills를 더하지 않고 이것을 쓴다(이슈 #71).
  squadKills: number;
  // 탈출 지점은 분대가 그 칸을 보기 전까지 null이다. 시설과 보급도 본 칸에 있는 것만 온다(protocol v5).
  extraction: (Position & { progress: number; duration: number; unlocked: boolean }) | null;
  map: { width: number; height: number; cell: number; columns: number; rows: number; campX: number; campY: number };
  rules: { deploy: number; speed: number; playerRadius: number; guardHalfAngle: number; maxAuraSeconds: number; skills: SkillDefinition[] };
  players: Player[]; enemies: Enemy[];
  facilities: (Position & { id: number; hp: number; maxHp: number })[];
  // kind는 보급 종류(시설 자리 상자도 field)이고 uses는 남은 횟수다. 다 쓴 상자는 0, 부목표 상자는 1에서 회수하면 0이다.
  supplies: (Position & { id: number; kind: 'camp' | 'field' | 'objective'; objective: boolean; collected: boolean; uses: number; cooldown: number })[];
  effects: (Position & { id: number; kind: string; until: number })[];
  sight: number[][]; notices: { id: number; at: number; text: string }[];
  // 내가 눌렀지만 앞의 기술이 끝나지 않아 아직 시작하지 못한 누름의 슬롯이다. 누른 차례대로이고, 없으면 빠진다(protocol v6).
  // 기다리는 누름은 그 버튼을 누르고 있는 동안만 남는다. 진행 중인 기술과 달리 다른 곳에 드러나지 않아 서버가 따로 알린다.
  waiting?: number[];
  // waiting 가운데 버튼을 이미 뗀 누름의 슬롯이다. 방금 짧게 눌렀다 뗀 누름이 한 틱 더 남은 것이다. 다음 틱에 앞의 기술이 끝나면
  // 시작하고 아니면 버려진다. 없으면 빠진다. 내 기술 차례를 미리 계산할 때 쥐고 기다리는 누름과 가르는 데 쓴다.
  waitingReleased?: number[];
  // 내가 체력을 깎인 횟수다(작전 내내 늘기만 함). 이 수가 늘면 화면이 "내가 맞은 소리"를 내고(cues.ts) 훈련 안내에 피격 줄을 띄운다(main.ts). 수신자별 값이다.
  hurtCount?: number;
  // 지금 보이는 효과(effects) 가운데 나에게 난 피격 효과의 id다. 없으면 빠진다. 내 피격을 동료가 맞은 소리로 한 번 더 내지 않게 거른다.
  hurtEffects?: number[];
  // 지난 1초 동안 서버가 처리를 끝낸 내 누름과 그 결과다(난 차례). 없으면 빠진다. 앞 기술 뒤에서 기다리던 누름이 시작했는지, 버려졌는지,
  // 같은 슬롯의 다른 누름이 대신했는지를 화면이 이것으로 안다(main.ts의 settleQueuedPresses). 수신자별 값이다.
  presses?: PressOutcome[];
}
// 누름 하나의 결과다. seq는 그 누름을 실은 입력의 순번이다. 한 입력에 같은 슬롯을 여럿 눌렀으면 결과는 하나다.
// started: 그 누름으로 기술을 시작함. dropped: 마나가 모자라거나 앞 기술이 끝나기 전에 떼어 버려짐.
// replaced: 다른 입력에 실린 같은 슬롯의 누름이 대신함(그 누름의 결과가 따로 온다).
export type PressOutcome = { seq: number; slot: number; result: 'started' | 'dropped' | 'replaced' };
// 서버가 보내는 그대로의 스냅샷. 벽은 바뀔 때만, 규칙과 맵은 접속 직후에만 담긴다(protocol v3부터).
// 벽은 전체(walls)가 오거나, 이미 받은 배열에서 바뀐 칸만(wallChanges: [칸 번호, 값, …], 앞에서부터 적용) 온다(protocol v5).
export type SnapshotWire = Omit<Snapshot, 'walls' | 'rules' | 'map'> & Partial<Pick<Snapshot, 'walls' | 'rules' | 'map'>> & { wallChanges?: number[] };

// base64 벽 배열에 바뀐 칸([칸 번호, 값, …])을 앞에서부터 적용한 새 base64 배열이다. 같은 칸이 두 번 나오면 뒤의 값이 남는다.
export function applyWallChanges(walls: string, changes: readonly number[]): string {
  const tiles = Uint8Array.from(atob(walls), c => c.charCodeAt(0));
  for (let i = 0; i + 1 < changes.length; i += 2) tiles[changes[i]] = changes[i + 1];
  let binary = '';
  for (const tile of tiles) binary += String.fromCharCode(tile);
  return btoa(binary);
}
export interface Guest { room: string; id: string; token: string }
// 분대 상태의 답(POST /api/squads/status, 이슈 #46)이다. 진행 중인 작전이 없으면 operation이 null이다.
// players는 방에 든 대원(연결이 끊겨 복구를 기다리는 대원 포함), present는 지금 방에 있는 대원, fighting은 그 가운데 살아 있거나 투입 중인 대원이다.
// maxPlayers는 방에 들 수 있는 사람 수(넘으면 가득 참), seated는 투입 자리를 가진 대원, seats는 투입 자리의 수다(이슈 #47).
export interface SquadOperation { room: string; players: number; present: number; fighting: number; maxPlayers: number; seated: number; seats: number; phase: 'staging' | 'active'; elapsed: number }
export interface SquadStatus { operation: SquadOperation | null }
export interface Control { x: number; y: number; aim: number }
