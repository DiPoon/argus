import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { Heard, maxCuesPerSnapshot, place, snapshotCues, type Cue, type CueKind } from '../src/cues';
import type { Snapshot } from '../src/types';
import { quietRoom } from './rooms';
import { relay } from './wire';

// 게임 소리(이슈 #35, 2026-11-24)다. 무엇을 울릴지(cues.ts)는 브라우저 없이 만든 스냅샷으로 보고, 소리를 내는 흐름(main.ts·sound.ts)은
// 소리 장치(AudioContext)를 기록하는 가짜로 바꿔 게임 서버의 조용한 방에서 본다. 검사 브라우저로는 실제 소리를 들을 수 없다.

type Partial2 = { [key: string]: unknown };
// cues.ts가 읽는 값만 채운 스냅샷이다. 나(p)는 (500, 500)에 서 있다.
function state(extra: Partial2 = {}): Snapshot {
  return {
    room: 'ROOM01', you: 'p', phase: 'active', result: null, extraction: null,
    players: [{ id: 'p', x: 500, y: 500, state: 'alive', hp: 6, maxHp: 6, mana: 0 }, { id: 'q', x: 900, y: 500, state: 'alive', hp: 6, maxHp: 6, mana: 0 }],
    effects: [], enemies: [], facilities: [], supplies: [], map: { width: 1000, height: 1000 },
    ...extra,
  } as unknown as Snapshot;
}
const effect = (id: number, kind: string, x: number, y = 500) => ({ id, kind, x, y, until: 9 });
const telegraph = (id: number, action: number, kind: string, x: number, tier = 1) =>
  ({ id, x, y: 500, action: { id: action, kind, tier, phase: 'telegraph' } });
const kinds = (cues: Cue[]) => cues.map(cue => cue.kind).sort();

// 내가 맞은 횟수(hurtCount)와 지금 보이는 내 피격 효과(hurtEffects)를 담은 스냅샷이다. 둘 다 서버가 수신자별로 보내는 값이다.
const hurt = (count: number, mine: number[] = [], extra: Partial2 = {}) => state({ hurtCount: count, hurtEffects: mine, ...extra });

test('a new effect sounds once, and my own hurt is what the server says happened to me', () => {
  const before = state({ hurtCount: 0, effects: [effect(10, 'hit', 520)] });
  const effects = [effect(10, 'hit', 520), effect(11, 'break', 520), effect(12, 'hurt', 503), effect(13, 'hurt', 900), effect(14, 'unknown', 500)];
  const after = hurt(1, [12], { effects });
  // 접속 직후(이전 스냅샷 없음)와 방이 바뀐 때는 지난 일을 울리지 않는다.
  expect(snapshotCues(undefined, after)).toEqual([]);
  expect(snapshotCues(state({ room: 'OTHER1' }), after)).toEqual([]);
  // 이미 들은 효과(10)와 모르는 종류(14)는 울리지 않는다. 내가 맞은 횟수가 늘었으면 myHurt를 한 번 낸다. 내 피격 효과(12)는 동료가 맞은
  // 소리로 한 번 더 내지 않고, 동료의 피격(13)은 hurt다.
  const cues = snapshotCues(before, after);
  expect(kinds(cues)).toEqual(['break', 'hurt', 'myHurt']);
  expect(cues.find(cue => cue.kind === 'myHurt')).toMatchObject({ pan: 0, gain: 1 });
  // 같은 효과는 다음 스냅샷에서 다시 울리지 않고, 횟수가 그대로면 내가 맞은 소리도 다시 나지 않는다.
  expect(snapshotCues(after, after)).toEqual([]);
  // 화면이 짐작하던 때 틀렸던 장면들이다(PR #42 리뷰 1·ee96b62·c1d5077·572ee03·be47593). 이제는 서버가 알린 값만 본다.
  // 겹쳐 선 동료가 맞았다. 피격이 내 자리(3 떨어짐)에 났지만 내가 맞은 것이 아니다.
  expect(kinds(snapshotCues(hurt(0), hurt(0, [], { effects: [effect(20, 'hurt', 503)] })))).toEqual(['hurt']);
  // 맞은 뒤 대시로 빠졌다. 내 피격 효과가 내 자리에서 150 멀어도 내가 맞은 소리 하나다.
  expect(kinds(snapshotCues(hurt(0), hurt(1, [21], { effects: [effect(21, 'hurt', 650)] })))).toEqual(['myHurt']);
  // 혼자 떨어져 맞아 내 피격 효과가 시야 밖이다(효과가 없다). 같은 0.1초에 멀리서 동료가 맞은 것은 그대로 동료의 소리다.
  expect(kinds(snapshotCues(hurt(0), hurt(1, [], { effects: [effect(22, 'hurt', 710)] })))).toEqual(['hurt', 'myHurt']);
  // 같은 0.1초에 두 적에게 맞았다. 내가 맞은 소리 하나다.
  expect(kinds(snapshotCues(hurt(0), hurt(2, [23, 24], { effects: [effect(23, 'hurt', 500), effect(24, 'hurt', 505)] })))).toEqual(['myHurt']);
  // 같은 0.1초에 보급을 받고 맞았다(2 → 6 → 5). 거꾸로 맞고 보급을 받아 체력이 도로 가득해도(3 → 2 → 6) 내가 맞은 소리다.
  const healed = (hp: number, count: number, mine: number[], extra: Partial2 = {}) => hurt(count, mine, { players: [{ id: 'p', x: 500, y: 500, state: 'alive', hp, maxHp: 6, mana: 24 }], ...extra });
  expect(kinds(snapshotCues(healed(2, 0, []), healed(5, 1, [26], { effects: [effect(25, 'heal', 500), effect(26, 'hurt', 500)] })))).toEqual(['heal', 'myHurt']);
  expect(kinds(snapshotCues(healed(3, 0, []), healed(6, 1, [28], { effects: [effect(27, 'heal', 500), effect(28, 'hurt', 500)] })))).toEqual(['heal', 'myHurt']);
  // 곁의 동료가 보급을 받고 한 걸음 벗어났고, 다른 동료는 곁(5)에서 맞고 쓰러졌다. 나는 맞지 않았다.
  expect(kinds(snapshotCues(hurt(0), hurt(0, [], { effects: [effect(29, 'heal', 600), effect(30, 'hurt', 505)] })))).toEqual(['heal', 'hurt']);
  // 착지한 0.1초 안에 맞았다(지난 스냅샷의 나는 투입 중). 맞지 않았으면 소리가 없다.
  const landing = hurt(0, [], { players: [{ id: 'p', x: 500, y: 500, state: 'deploying', hp: 6, maxHp: 6, mana: 0 }] });
  expect(kinds(snapshotCues(landing, hurt(1)))).toEqual(['myHurt']);
  expect(kinds(snapshotCues(landing, hurt(0)))).toEqual([]);
});

test('the same kind of effect in one snapshot sounds once from the nearest, so a crowd does not add up', () => {
  // 회전 베기로 내 둘레의 병사 다섯을 한꺼번에 받아쳤다. 받아친 소리 다섯은 같은 순간에 시작해 파형이 똑같이 겹치므로, 가장 가까운 하나만
  // 낸다(PR #42 리뷰, ee96b62). 종류가 다르면 따로 낸다.
  const effects = [...[560, 540, 470, 455, 530].map((x, i) => effect(30 + i, 'break', x)), effect(40, 'hit', 900), effect(41, 'hit', 300)];
  const cues = snapshotCues(state(), state({ effects }));
  expect(kinds(cues)).toEqual(['break', 'hit']);
  expect(cues.find(cue => cue.kind === 'break')!.gain).toBeCloseTo(place(530, 500, { x: 500, y: 500 }).gain);
  expect(cues.find(cue => cue.kind === 'hit')!.pan).toBeLessThan(0);
});

test('a telegraph or an effect that leaves the view for a snapshot and comes back does not sound again', () => {
  // 모퉁이 너머 엘리트의 예고가 시선이 끊겼다 이어질 때마다 새 예고 소리로 다시 났다(PR #42 리뷰, ee96b62). 들은 것은 끝날 때까지 기억한다.
  const heard = new Heard();
  const seen = state({ now: 10, enemies: [{ ...telegraph(1, 100, 'channel', 700), action: { id: 100, kind: 'channel', tier: 2, phase: 'telegraph', endsAt: 12 } }], effects: [{ ...effect(50, 'hit', 650), until: 10.5 }] });
  const gone = state({ now: 10.1 });
  const back = state({ now: 10.2, enemies: seen.enemies, effects: seen.effects });
  expect(kinds(snapshotCues(state({ now: 9.9 }), seen, heard))).toEqual(['hit', 'telegraph']);
  expect(snapshotCues(seen, gone, heard)).toEqual([]);
  expect(snapshotCues(gone, back, heard)).toEqual([]);
  // 끝난 것은 잊는다(기억이 작전 내내 늘지 않는다).
  snapshotCues(back, state({ now: 13 }), heard);
  expect([heard.actions.size, heard.effects.size]).toEqual([0, 0]);
});

test('a sound sits left or right of me and fades with distance down to a floor', () => {
  const me = { x: 500, y: 500 };
  expect(place(500, 500, me)).toEqual({ pan: 0, gain: 1 });
  expect(place(260, 500, me).pan).toBeCloseTo(-.5);
  expect(place(740, 500, me).pan).toBeCloseTo(.5);
  expect(place(2000, 500, me).pan).toBe(1);
  // 멀수록 작아지고, 아주 멀어도 가장 작은 값(0.25) 아래로는 줄지 않는다. 보이는 곳의 일이다.
  expect(place(760, 500, me).gain).toBeLessThan(place(600, 500, me).gain);
  expect(place(5000, 500, me).gain).toBeCloseTo(.25);
  // 쓰러졌거나 투입을 기다리면 화면이 전체 지도라 맵 가운데(960)에서 듣는다. 맵 왼쪽 끝(200)에서 쓰러진 나에게는 오른쪽이지만 화면에서는 가운데의
  // 왼쪽인 싸움(700)이 왼쪽에서 들린다. 맵의 끝(1920)이 소리의 끝이다. 여럿 가운데 가장 가까운 것도 맵 가운데에서 고른다(PR #42 리뷰, 4bb183a).
  const heardFrom = (mine: string, ...xs: number[]) => {
    const big = { map: { width: 1920, height: 1440 }, players: [{ id: 'p', x: 200, y: 720, state: mine }] };
    return snapshotCues(state(big), state({ ...big, effects: xs.map((x, i) => effect(i + 1, 'hit', x, 720)) }))[0];
  };
  for (const mine of ['waiting', 'deploying']) {
    expect(heardFrom(mine, 700).pan).toBeCloseTo(-260 / 960);
    expect(heardFrom(mine, 1920).pan).toBe(1);
    expect(heardFrom(mine, 1440).pan).toBeCloseTo(.5);
    expect(heardFrom(mine, 300, 900).pan).toBeCloseTo(-60 / 960);
  }
  expect(heardFrom('alive', 700).pan).toBe(1);
  expect(heardFrom('alive', 300, 900).pan).toBeCloseTo(100 / 480);
});

test('a telegraph sounds when it starts, by affinity and tier, once per affinity and tier for a crowd from the nearest', () => {
  const before = state({ enemies: [telegraph(1, 100, 'strike', 560)] });
  const after = state({ enemies: [
    telegraph(1, 100, 'strike', 560),
    telegraph(2, 101, 'strike', 620), telegraph(3, 102, 'strike', 900),
    telegraph(4, 103, 'block', 700), telegraph(5, 104, 'block', 600, 2),
    { id: 6, x: 520, y: 500, action: { id: 105, kind: 'channel', tier: 1, phase: 'active' } },
  ] });
  const cues = snapshotCues(before, after);
  // 이미 들은 예고(100)와 공격 창이 열린 행동(105)은 울리지 않는다. 타격 둘은 가까운 하나만, 방어는 1티어와 2티어를 따로 울린다.
  expect(cues.map(cue => `${cue.affinity}${cue.tier}`).sort()).toEqual(['block1', 'block2', 'strike1']);
  expect(cues.find(cue => cue.affinity === 'strike')!.gain).toBeCloseTo(place(620, 500, { x: 500, y: 500 }).gain);
  // 가장 가까운 것은 거리로 고른다. 둘 다 멀어 크기가 가장 작은 값(0.25)으로 같아도, 목록에서 먼저 온 먼 쪽(오른쪽 900 거리)이 아니라
  // 가까운 쪽(왼쪽 600 거리)의 자리에서 난다(PR #42 리뷰 9).
  const far = snapshotCues(state(), state({ enemies: [telegraph(7, 110, 'strike', 1400), telegraph(8, 111, 'strike', -100)] }));
  expect(far).toHaveLength(1);
  expect(far[0].pan).toBe(-1);
});

test('a destroyed facility, a picked objective, each second of extraction, my fall and the end of the operation sound', () => {
  const before = state({
    facilities: [{ id: 1, x: 600, y: 500, hp: 1 }],
    supplies: [{ id: 7, x: 520, y: 500, objective: true, collected: false }, { id: 8, x: 520, y: 500, objective: false, collected: false }],
    extraction: { x: 700, y: 500, progress: 3.9, duration: 20, unlocked: true },
  });
  const after = state({
    facilities: [{ id: 1, x: 600, y: 500, hp: 0 }, { id: 2, x: 650, y: 500, hp: 0 }],
    supplies: [{ id: 7, x: 520, y: 500, objective: true, collected: true }, { id: 8, x: 520, y: 500, objective: false, collected: true }],
    extraction: { x: 700, y: 500, progress: 4.1, duration: 20, unlocked: true },
  });
  // 처음 본 부서진 시설(2)과 부목표가 아닌 상자(8)는 울리지 않는다.
  expect(kinds(snapshotCues(before, after))).toEqual(['extract', 'facility', 'pickup']);
  // 확보 시간이 같은 초 안에서 늘면 울리지 않는다.
  const same = state({ extraction: { x: 700, y: 500, progress: 4.6, duration: 20, unlocked: true } });
  expect(snapshotCues(state({ extraction: { x: 700, y: 500, progress: 4.1, duration: 20, unlocked: true } }), same)).toEqual([]);

  // 내가 쓰러졌다. 그 순간 작전이 끝나면 작전 종료 소리만 낸다.
  const down = state({ players: [{ id: 'p', x: 500, y: 500, state: 'waiting' }] });
  expect(kinds(snapshotCues(state(), down))).toEqual(['down']);
  expect(kinds(snapshotCues(state(), state({ ...down, phase: 'ended', result: 'failure', players: down.players })))).toEqual(['defeat']);
  expect(kinds(snapshotCues(state(), state({ phase: 'ended', result: 'success' })))).toEqual(['victory']);
});

// 섞인 무리와 싸우는 한 스냅샷이다. 종류가 다른 효과 아홉과 예고 넷, 내가 맞음, 작전 종료로 상한(8)을 넘긴다.
const crowdKinds = ['break', 'partial', 'draw', 'guard', 'hit', 'heal', 'deploy', 'evade', 'hurt'];
const crowd = () => hurt(1, [300], {
  phase: 'ended', result: 'success',
  effects: [...crowdKinds.map((kind, i) => effect(100 + i, kind, 500 + (i % 2 === 0 ? 1 : -1) * i * 40)), effect(300, 'hurt', 500)],
  enemies: ['strike', 'block', 'channel'].map((kind, i) => telegraph(10 + i, 200 + i, kind, 520 + i * 30)).concat([telegraph(13, 203, 'strike', 540, 2)]),
});

test('a crowded snapshot keeps the loudest sounds up to the limit, the end of the operation included', () => {
  // 내 자리 가까이의 소리(크기 1에 가까움)가 몰려도 작전 종료와 내가 맞은 소리를 먼저 낸다. 나머지는 큰 것부터다.
  const cues = snapshotCues(state(), crowd());
  expect(cues).toHaveLength(maxCuesPerSnapshot);
  expect(cues.slice(0, 2).map(cue => cue.kind)).toEqual(['myHurt', 'victory']);
  for (let i = 3; i < cues.length; i++) expect(cues[i].gain).toBeLessThanOrEqual(cues[i - 1].gain);
});

// 소리 장치를 기록하는 가짜다. 만든 장치 수, 시작한 소리(발진기의 처음 주파수, 소음), 크기 조절 노드의 값을 남긴다.
async function recordAudio(page: Page) {
  await page.addInitScript(() => {
    // broken이 참이면 발진기·소음을 만들 때마다 예외를 낸다(소리 코드의 예외가 게임 처리를 멈추지 않는지 본다).
    const log = { contexts: 0, resumes: 0, suspends: 0, broken: false, stuck: false, frozen: undefined as number | undefined, sounds: [] as { type: string; frequency?: number }[], gains: [] as { value: number }[] };
    (window as unknown as { audioLog: typeof log }).audioLog = log;
    const param = (value = 0) => ({ value, setValueAtTime(v: number) { this.value = v; }, linearRampToValueAtTime() { }, exponentialRampToValueAtTime() { } });
    const node = () => ({ connect(next: unknown) { return next; }, disconnect() { } });
    const ended = (source: { onended: (() => void) | null }, when: number) => { setTimeout(() => source.onended?.(), Math.max(0, (when - performance.now() / 1000) * 1000)); };
    class FakeContext {
      state = 'suspended';
      sampleRate = 8000;
      destination = node();
      // frozen이 있으면 소리 장치의 시계가 그 값에 멈춰 있다(실제 장치의 시계는 성기게 나아가, 연달아 처리한 스냅샷의 소리가 같은 시각을 받는다).
      get currentTime() { return log.frozen ?? performance.now() / 1000; }
      constructor() { log.contexts += 1; (log as unknown as { context: unknown }).context = this; }
      // 실제 장치처럼 켜기·멈추기는 비동기로 바뀌고 부른 차례대로 줄을 선다. 켜기는 30ms 걸린다.
      queue = Promise.resolve();
      // stuck이면 켜기가 끝나지 않는다(출력 장치가 없는 환경). 상태가 바뀌면 statechange를 알린다.
      listeners: (() => void)[] = [];
      addEventListener(type: string, listener: () => void) { if (type === 'statechange') this.listeners.push(listener); }
      change(state: string) { this.state = state; for (const listener of this.listeners) listener(); }
      resume() {
        log.resumes += 1;
        if (log.stuck) return new Promise<void>(() => { });
        this.queue = this.queue.then(() => new Promise(done => setTimeout(done, 30))).then(() => this.change('running'));
        return this.queue;
      }
      suspend() { log.suspends += 1; this.queue = this.queue.then(() => this.change('suspended')); return this.queue; }
      createGain() { const gain = { ...node(), gain: param(1) }; log.gains.push(gain.gain); return gain; }
      createStereoPanner() { return { ...node(), pan: param() }; }
      createBiquadFilter() { return { ...node(), type: 'lowpass', frequency: param() }; }
      createBuffer(_channels: number, length: number) { return { getChannelData: () => new Float32Array(length) }; }
      // 멈추는 시각(stop)에 onended를 부른다. 실제 소리 장치처럼 끝난 소리를 한 번에 울리는 소리 수에서 뺀다.
      createOscillator() {
        if (log.broken) throw new Error('망가진 소리 장치');
        const oscillator = { ...node(), type: 'sine', frequency: param(), onended: null as (() => void) | null, start() { log.sounds.push({ type: 'tone', frequency: oscillator.frequency.value }); }, stop(when: number) { ended(oscillator, when); } };
        return oscillator;
      }
      createBufferSource() {
        if (log.broken) throw new Error('망가진 소리 장치');
        const source = { ...node(), buffer: null, onended: null as (() => void) | null, start() { log.sounds.push({ type: 'noise' }); }, stop(when: number) { ended(source, when); } };
        return source;
      }
    }
    Object.defineProperty(window, 'AudioContext', { value: FakeContext, configurable: true });
  });
}
type AudioLog = { contexts: number; resumes: number; suspends: number; broken: boolean; stuck: boolean; frozen?: number; sounds: { type: string; frequency?: number }[]; gains: { value: number }[] };
const audioLog = (page: Page) => page.evaluate(() => (window as unknown as { audioLog: AudioLog }).audioLog);

test('sound starts with the first press, plays the landing and a press, and keeps its switch and volume', async ({ page }) => {
  await recordAudio(page);
  const wire = await relay(page);
  await page.goto(quietRoom);
  // 누르기 전에는 소리 장치를 만들지 않는다(브라우저의 자동 재생 정책).
  expect((await audioLog(page)).contexts).toBe(0);
  await expect(page.locator('#sound-toggle')).toHaveText('소리 켬');
  await page.locator('#create').click();
  expect((await audioLog(page)).contexts).toBe(1);
  expect((await audioLog(page)).resumes).toBeGreaterThan(0);
  // 첫 스냅샷을 받은 뒤에 캠프를 고른다. 그 전에는 캠프 버튼이 아무것도 하지 않는다.
  await expect(page.locator('#mission-state')).toHaveText('투입 대기');
  await page.locator('#camp').click();
  await page.locator('#deploy').click();
  // 착지하면 투입 효과의 소리가 난다.
  await expect.poll(() => wire.player?.state, { timeout: 15000 }).toBe('alive');
  await expect.poll(async () => (await audioLog(page)).sounds.length).toBeGreaterThan(0);
  // 마나가 없을 때 누른 기술은 막힌 소리(150Hz 두 번)를 낸다. 서버는 그 누름을 버린다.
  const heard = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit1');
  await expect.poll(async () => (await audioLog(page)).sounds.slice(heard).filter(sound => sound.frequency === 150).length).toBe(2);
  // 마나가 없을 때 네 기술을 한꺼번에 눌렀다(합성 키라 한 입력에 실린다). 서버는 넷을 모두 버렸다고 한 스냅샷에 알린다. 똑같은 막힌 소리가 같은
  // 순간에 겹치면 그 수만큼 커지므로 하나만 낸다(PR #42 리뷰, 189c488).
  const four = (await audioLog(page)).sounds.length;
  const blockedTones = async () => (await audioLog(page)).sounds.slice(four).filter(sound => sound.frequency === 150).length;
  await page.evaluate(() => {
    for (const slot of [1, 2, 3, 4]) for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { code: `Digit${slot}`, key: String(slot) }));
  });
  await expect.poll(() => wire.inputs.some(input => input.pressed.length === 4)).toBe(true);
  await expect.poll(blockedTones).toBe(2);
  await page.waitForTimeout(500);
  expect(await blockedTones()).toBe(2);
  // 스냅샷의 마나가 1일 때 거의 함께 누른 두 기술은 앞의 것만 누른 순간에 확인음(타격 900Hz)을 낸다. 뒤의 것은 서버의 결과로 정해 막힌 소리다
  // (PR #42 리뷰 5). 실제 서버의 마나는 0이라 둘 다 버리므로, 스냅샷의 마나를 1로 바꾸고 1번의 결과는 시작한 것으로 바꿔 만든다.
  wire.change = data => {
    data.players.find(player => player.id === data.you)!.mana = 1;
    return { ...data, presses: data.presses?.map(press => (press.slot === 1 ? { ...press, result: 'started' as const } : press)) };
  };
  await page.waitForTimeout(400);
  const pair = (await audioLog(page)).sounds.length;
  // 두 누름 사이에 1번을 확인한 스냅샷(마나는 다시 1)이 닿으면 2번도 확인음이라, 두 누름 동안 스냅샷을 잡아 둔다(PR #42 리뷰, 572ee03).
  // 2번은 1번 뒤에서 기다리는 누름이라 서버가 처리한 뒤의 사실로 정한다. 그래서 풀어 준 뒤에 막힌 소리가 난다(서버는 마나가 없어 버린다).
  wire.holding = true;
  await page.keyboard.press('Digit1');
  await page.keyboard.press('Digit2');
  await expect.poll(async () => (await audioLog(page)).sounds.slice(pair).map(sound => sound.frequency)).toEqual([900]);
  wire.release();
  await expect.poll(async () => (await audioLog(page)).sounds.slice(pair).map(sound => sound.frequency)).toEqual([900, 150, 150]);
  // 잡아 둔 동안 확인받지 못한 입력이 쌓여 예측이 잠깐 꺼질 수 있다. 서버의 확인이 따라잡을 때까지 기다린다.
  await expect.poll(() => wire.snapshot!.players.find(player => player.id === wire.snapshot!.you)!.ack).toBeGreaterThanOrEqual((wire.inputs.at(-1) as unknown as { seq: number }).seq - 3);

  // 아이폰이 전화·알림으로 소리 장치를 끊어 둔(interrupted) 뒤의 첫 누름이다. 그 누름이 장치를 다시 켜는데 켜기는 비동기(가짜 장치에서 30ms)라,
  // 켜진 뒤에 그 누름의 소리를 낸다. 켜지기 전에 낸 소리를 버렸을 때는 이 누름의 소리가 나지 않았다(PR #42 리뷰, 5dd28f0).
  await page.waitForTimeout(400);
  await page.evaluate(() => (window as unknown as { audioLog: { context: { change(state: string): void } } }).audioLog.context.change('interrupted'));
  const woke = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit1');
  await expect.poll(async () => (await audioLog(page)).sounds.slice(woke).filter(sound => sound.frequency === 900).length).toBe(1);

  // 끄면 소리를 내지 않는다. 다시 열어도 꺼져 있다.
  await page.locator('#sound-toggle').click();
  await expect(page.locator('#sound-toggle')).toHaveText('소리 끔');
  await expect(page.locator('#sound-side')).toHaveText('소리 끔');
  const muted = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit1');
  await page.waitForTimeout(300);
  expect((await audioLog(page)).sounds.length).toBe(muted);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('argus-sound')!))).toEqual({ on: false, volume: .6 });

  // PC 옆 패널에는 소리 조절이 없다(위쪽 줄에 있다). 크기는 위쪽 줄의 막대로 고친다. 소리 장치 전체의 크기(첫 크기 노드)는 막대 값의 0.8배다
  // (막대 100이 0.8, 몰린 소리의 여유, PR #42 리뷰 572ee03).
  await expect(page.locator('.side-bottom .sound-controls')).toBeHidden();
  await page.locator('#sound-toggle').click();
  await expect(page.locator('#sound-toggle')).toHaveText('소리 켬');
  await page.locator('#sound-volume-top').fill('30');
  expect((await audioLog(page)).gains[0].value).toBeCloseTo(.24);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('argus-sound')!))).toEqual({ on: true, volume: .3 });

  // 버튼의 이름은 "소리"이고 켬·끔은 눌림(aria-pressed)으로 알린다(PR #42 리뷰 7).
  // PC는 위쪽 줄의 버튼이 보이고, 옆 패널의 버튼은 숨어 있다(터치 화면의 서랍용). 숨은 버튼도 같은 상태다.
  await expect(page.getByRole('button', { name: '소리', exact: true, pressed: true })).toHaveCount(1);
  await expect(page.locator('#sound-side')).toHaveAttribute('aria-pressed', 'true');

  // 아이폰이 전화·알림으로 끊어 둔 소리 장치(interrupted)도 다음 누름에서 다시 켠다(PR #42 리뷰 4).
  const resumed = (await audioLog(page)).resumes;
  await page.evaluate(() => { ((window as unknown as { audioLog: { context: { state: string } } }).audioLog.context).state = 'interrupted'; });
  await page.locator('#canvas-host').click({ position: { x: 600, y: 300 } });
  await expect.poll(async () => (await audioLog(page)).resumes).toBeGreaterThan(resumed);
  await expect.poll(() => page.evaluate(() => (window as unknown as { audioLog: { context: { state: string } } }).audioLog.context.state)).toBe('running');

  // 연결이 끊겼다 다시 붙으면, 다시 붙은 뒤 첫 스냅샷은 소리 없이 기준으로만 받는다. 끊긴 동안 시설이 부서져도 늦게 울리지 않는다
  // (PR #42 리뷰 8). 시설 소리는 70Hz로 시작한다. 끊기 전에는 서 있는 시설을, 끊은 뒤에는 부서진 시설을 보낸다.
  let broken = false;
  // 맵(map)은 첫 스냅샷에만 오므로 자리는 내 대원 옆으로 잡는다. 마나도 1로 둔다(아래 재접속 중의 누름).
  wire.change = data => {
    const me = data.players.find(player => player.id === data.you)!;
    me.mana = 1;
    return { ...data, facilities: [...data.facilities, { id: 4242, x: me.x + 100, y: me.y, hp: broken ? 0 : 1, maxHp: 1 }] };
  };
  await page.waitForTimeout(400);
  const before = (await audioLog(page)).sounds.length;
  broken = true;
  wire.drop();
  await expect(page.locator('#connection')).toContainText('재접속 중');
  // 재접속 중에 누른 기술은 서버에 닿지 않으므로 마나가 있어도 막힌 소리(150Hz 두 번)를 낸다(PR #42 리뷰, c1d5077).
  const offline = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit1');
  await expect.poll(async () => (await audioLog(page)).sounds.slice(offline).map(sound => sound.frequency)).toEqual([150, 150]);
  await expect(page.locator('#connection')).toContainText('분대 연결됨', { timeout: 10000 });
  await page.waitForTimeout(500);
  expect((await audioLog(page)).sounds.slice(before).filter(sound => sound.frequency === 70)).toEqual([]);
  wire.change = data => data;

  // 작전이 끝나면 서버가 누름을 받지 않으므로 확인음도 내지 않는다(PR #42 리뷰 5). 작전 종료 소리가 난 뒤에 센다. 마나는 1로 둔다. 마나가
  // 모자라 보이면 누른 순간에는 어차피 소리를 내지 않아, 작전이 끝났는지 보는 조건을 가를 수 없다(PR #42 리뷰, 6d8a19a).
  wire.change = data => { data.players.find(player => player.id === data.you)!.mana = 1; return { ...data, phase: 'ended', result: 'success' }; };
  await expect(page.locator('#result')).toBeVisible();
  await page.waitForTimeout(500);
  const ended = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit1');
  await page.waitForTimeout(300);
  expect((await audioLog(page)).sounds.length).toBe(ended);
  wire.change = data => data;

  await page.reload();
  await expect(page.locator('#sound-toggle')).toHaveText('소리 켬');
  await expect(page.locator('#sound-volume-top')).toHaveValue('30');
});

test('a skill pressed behind another one sounds by what the server says happened to that press', async ({ page }) => {
  // 서버가 알린 마지막 상태에서 쉬고 있을 때 누른 기술만 누른 순간에 소리를 정한다. 그 밖의 누름(앞 기술 뒤에서 기다리는 누름 등)은 서버가 그
  // 누름을 처리한 결과(수신자별 값 presses: 입력의 순번과 슬롯마다 started·dropped·replaced)로 정한다(PR #42 리뷰 be47593·f6aa71e·dc88a8a·5dd28f0,
  // 총괄 지시 2026-11-29). 검사는 가짜 앞 기술(마나 1)과 서버가 알릴 결과(waiting·presses)를 스냅샷에 넣어 만든다. 실제 서버는 마나가 0이라
  // 누름을 버리므로 waiting·presses는 검사가 정한 값으로 덮는다. 확인음은 높이로 가른다(2번 방어 520Hz, 3번 잡기 700Hz, 막힌 소리 150Hz).
  // 흐름 검사에서 떼어 냈다. 느린 기계에서는 페이지가 키를 뗀 것을 1초 가까이 늦게 받는다.
  await recordAudio(page);
  const wire = await relay(page);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#mission-state')).toHaveText('투입 대기');
  await page.locator('#camp').click();
  await page.locator('#deploy').click();
  await expect.poll(() => wire.player?.state, { timeout: 15000 }).toBe('alive');
  await expect.poll(async () => (await audioLog(page)).sounds.length).toBeGreaterThan(0);
  // slot을 누른 입력의 순번들이다(보낸 차례).
  const pressesOf = (slot: number) => wire.inputs.filter(input => input.pressed.includes(slot)).map(input => (input as unknown as { seq: number }).seq);
  const lastPress = (slot: number) => pressesOf(slot).at(-1) ?? -1;
  type Result = 'started' | 'dropped' | 'replaced';
  // 서버가 알릴 결과를 정한다. 앞 기술은 endsIn초 뒤에 끝나는 것으로 보내고, server가 돌려준 값을 덮는다. server는 이 장면에서 누른 slot의
  // 순번들(누른 차례)을 받는다.
  const scene = (endsIn: number, server: (pressed: (slot: number) => number[]) => { waiting?: number[]; presses?: { seq: number; slot: number; result: Result }[]; done?: boolean }) => {
    const base = [1, 2, 3, 4].map(lastPress);
    const pressed = (slot: number) => pressesOf(slot).filter(seq => seq > base[slot - 1]);
    wire.change = data => {
      const me = data.players.find(player => player.id === data.you)!;
      const facts = server(pressed);
      me.mana = 1;
      me.actions = facts.done ? [] : [{ id: 777001, skill: me.slots[0], kind: 'strike', slot: 1, tier: 1, phase: 'aura', aim: 0, startedAt: data.now, contactAt: data.now + endsIn, activeUntil: data.now + endsIn, endsAt: data.now + endsIn, held: false, holdUntil: data.now + endsIn }];
      return { ...data, waiting: facts.waiting ?? [], waitingReleased: [], presses: facts.presses ?? [] };
    };
  };
  const heardSince = async (start: number) => {
    const heard = (await audioLog(page)).sounds.slice(start);
    return { blocked: heard.some(sound => sound.frequency === 150), confirmed: [...new Set(heard.filter(sound => sound.frequency !== 150).map(sound => sound.frequency))] };
  };
  const count = async (start: number, frequency: number) => (await audioLog(page)).sounds.slice(start).filter(sound => sound.frequency === frequency).length;
  const settle = async () => { wire.change = data => data; await page.waitForTimeout(500); };

  // 앞 기술(2.5초) 중에 2번을 톡 눌렀다. 서버는 앞 기술이 끝나기 전에 뗀 누름을 버렸다고 알린다. 막힌 소리다.
  scene(2.5, pressed => ({ presses: pressed(2).map(seq => ({ seq, slot: 2, result: 'dropped' as const })) }));
  await page.waitForTimeout(400);
  let start = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit2');
  await expect.poll(async () => (await heardSince(start)).blocked).toBe(true);
  expect((await heardSince(start)).confirmed).toEqual([]);
  await settle();

  // 앞 기술 중에 2번을 톡 눌렀는데, 서버에서는 앞 기술이 완벽 대응으로 일찍 끝나 2번이 바로 시작했다. 확인음이다. 누른 순간의 예측으로 시각을
  // 정해 두었을 때는 이 장면에서 막힌 소리가 났다(PR #42 리뷰, f6aa71e).
  scene(2.5, pressed => (pressed(2).length === 0 ? {} : { done: true, presses: [{ seq: pressed(2)[0], slot: 2, result: 'started' }] }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit2');
  await expect.poll(async () => (await heardSince(start)).confirmed).toEqual([520]);
  expect((await heardSince(start)).blocked).toBe(false);
  await settle();

  // 3번을 쥐고 기다린다. 서버가 기다리는 누름으로 알리는 동안은 소리가 없고, 시작했다고 알리면 확인음이다. 알리는 때는 검사가 정한다(시각으로
  // 정했을 때는 느린 기계에서 확인이 늦어 이미 시작한 뒤를 보았다).
  let go = false;
  scene(2.5, pressed => {
    if (pressed(3).length === 0) return {};
    return go ? { done: true, presses: [{ seq: pressed(3)[0], slot: 3, result: 'started' }] } : { waiting: [3] };
  });
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await page.keyboard.down('Digit3');
  await expect.poll(() => pressesOf(3).length).toBeGreaterThan(0);
  await page.waitForTimeout(700);
  expect(await heardSince(start)).toEqual({ blocked: false, confirmed: [] });
  go = true;
  await expect.poll(async () => (await heardSince(start)).confirmed).toEqual([700]);
  await page.keyboard.up('Digit3');
  expect((await heardSince(start)).blocked).toBe(false);
  await settle();

  // 앞 기술 중에 2번을 톡 누르고 0.15초 뒤에 다시 눌렀다(다른 입력에 실림). 서버는 뒤의 누름이 앞 누름을 대신했다고(replaced) 알리고 뒤의 누름이
  // 시작했다. 서버의 누름은 하나이므로 확인음도 하나이고, 대신한 누름에 막힌 소리를 내지 않는다(PR #42 리뷰, f6aa71e).
  scene(2.5, pressed => {
    const seqs = pressed(2);
    if (seqs.length < 2) return { waiting: seqs.length > 0 ? [2] : [] };
    return { done: true, presses: seqs.map((seq, i) => ({ seq, slot: 2, result: i < seqs.length - 1 ? 'replaced' as const : 'started' as const })) };
  });
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  const sentTwice = pressesOf(2).length;
  // 두 누름이 다른 입력에 실렸는지 먼저 본다. 느린 기계에서 시간만 기다리면 같은 입력에 실려 다른 장면이 된다.
  await page.keyboard.press('Digit2');
  await expect.poll(() => pressesOf(2).length).toBe(sentTwice + 1);
  await page.keyboard.press('Digit2');
  await expect.poll(() => pressesOf(2).length).toBe(sentTwice + 2);
  await expect.poll(() => count(start, 520)).toBe(1);
  await page.waitForTimeout(500);
  expect(await count(start, 520)).toBe(1);
  expect((await heardSince(start)).blocked).toBe(false);
  await settle();

  // 쉬는 중에 같은 입력 간격 안에 2번을 두 번 눌렀다(한 번의 처리 안에서 눌렀다 떼고 다시 누름). 첫 누름이 바로 확인음을 냈다. 한 입력에 실려
  // 서버의 누름은 하나이고 결과도 그 순번의 것 하나라 확인음도 하나다. 거듭 누른 것도 자리를 만들면 그 결과로 확인음이 하나 더 났다. 쉬는 중이라야
  // 가른다. 둘 다 결과로 나면 같은 순간이라 하나로 묶여 들린다(sound.ts의 samePressGap).
  scene(2.5, pressed => ({ done: true, presses: pressed(2).map(seq => ({ seq, slot: 2, result: 'started' as const })) }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await page.evaluate(() => {
    for (const type of ['keydown', 'keyup', 'keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { code: 'Digit2', key: '2' }));
  });
  await expect.poll(() => wire.inputs.some(input => input.pressed.filter(slot => slot === 2).length === 2)).toBe(true);
  await expect.poll(() => count(start, 520)).toBe(1);
  await page.waitForTimeout(500);
  expect(await count(start, 520)).toBe(1);
  await settle();

  // 앞 기술 중에 2번을 누른 뒤, 그 입력을 보내기 전에 창이 포커스를 잃었다(blur). 그 누름은 서버에 가지 않는다. 다시 2번을 누르면 서버의
  // 누름은 그것 하나라 확인음도 하나다. 보내지 못한 누름의 자리를 남겼을 때는 뒤 누름의 순번을 가져가 확인음이 둘 났다(PR #42 리뷰, dc88a8a).
  scene(2.5, pressed => (pressed(2).length === 0 ? {} : { done: true, presses: [{ seq: pressed(2)[0], slot: 2, result: 'started' }] }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  const sentBefore = pressesOf(2).length;
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', key: '2' }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit2', key: '2' }));
    window.dispatchEvent(new Event('blur'));
  });
  await page.waitForTimeout(300);
  expect(pressesOf(2)).toHaveLength(sentBefore);
  await page.keyboard.press('Digit2');
  await expect.poll(() => count(start, 520)).toBe(1);
  await page.waitForTimeout(500);
  expect(await count(start, 520)).toBe(1);
  await settle();

  // 쉬는 중에 2번을 눌러 바로 확인음이 났고, 같은 입력 간격에 3번을 여덟 번 눌렀다(합성 키). 입력 하나에는 누름이 여덟까지라 맨 앞의 2번이 버려져
  // 서버에 가지 않는다. 버린 2번의 자리를 지우며 막힌 소리로 바로잡는다. 서버는 3번을 시작했다고 알리므로 막힌 소리는 그것 하나다. 다시 2번을
  // 누르면 확인음이 하나 더 난다. 자리를 남겼을 때는 뒤 누름의 순번을 가져가 확인음이 둘 났다(PR #42 리뷰, 54e1a01).
  const burst = (codes: string[]) => page.evaluate(codes => {
    for (const code of codes) for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { code, key: code.slice(-1) }));
  }, codes);
  const started = (pressed: (slot: number) => number[], slot: number) => pressed(slot).map(seq => ({ seq, slot, result: 'started' as const }));
  scene(2.5, pressed => ({ done: true, presses: [...started(pressed, 2), ...started(pressed, 3)] }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  const sentTwos = pressesOf(2).length;
  await burst(['Digit2', ...Array<string>(8).fill('Digit3')]);
  await expect.poll(() => wire.inputs.some(input => input.pressed.length === 8 && input.pressed.every(slot => slot === 3))).toBe(true);
  expect(pressesOf(2)).toHaveLength(sentTwos);
  await expect.poll(() => count(start, 700)).toBe(1);
  expect([await count(start, 520), await count(start, 150)]).toEqual([1, 2]);
  await page.keyboard.press('Digit2');
  await expect.poll(() => count(start, 520)).toBe(2);
  await page.waitForTimeout(500);
  expect(await count(start, 520)).toBe(2);
  await settle();

  // 쉬는 중에 2번을 눌러 바로 확인음이 났고, 같은 입력 간격에 3번 일곱 번과 다시 2번을 눌렀다(합성 키). 넘친 맨 앞의 2번은 버려지지만 뒤의 2번이 같은
  // 입력에 실려, 서버의 2번 누름은 하나이고 확인음도 하나다. 넘친 누름을 버린 뒤에 같은 간격의 거듭 누름인지 보았을 때는 뒤의 2번이 자리를 하나 더
  // 만들어 확인음이 둘 났다(PR #42 리뷰, fc340bd).
  scene(2.5, pressed => ({ done: true, presses: started(pressed, 2) }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await burst(['Digit2', ...Array<string>(7).fill('Digit3'), 'Digit2']);
  await expect.poll(() => wire.inputs.some(input => input.pressed.length === 8 && input.pressed.indexOf(2) === 7)).toBe(true);
  await expect.poll(() => count(start, 520)).toBe(1);
  await page.waitForTimeout(500);
  expect(await count(start, 520)).toBe(1);
  await settle();

  // 2번을 쥐고 기다리다가 시작했는데, 그 소식이 오기 전에 2번을 떼었다 다시 눌렀다. 뒤의 누름은 방금 시작한 2번 뒤에서 기다렸다가 시작한다.
  // 서버의 누름이 둘이라 확인음도 둘이다. 슬롯마다 자리 하나만 두었을 때는 뒤의 누름이 자리를 받지 못해 소리를 잃었다(PR #42 리뷰, 5dd28f0).
  let first = -1;
  let both = false;
  scene(2.5, pressed => {
    const seqs = pressed(2);
    if (seqs.length === 0) return {};
    if (first < 0) first = seqs[0];
    if (seqs.length === 1) return { waiting: [2] };
    const presses: { seq: number; slot: number; result: Result }[] = [{ seq: first, slot: 2, result: 'started' }];
    if (both) presses.push({ seq: seqs[1], slot: 2, result: 'started' });
    return { done: both, waiting: both ? [] : [2], presses };
  });
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await page.keyboard.down('Digit2');
  await page.waitForTimeout(400);
  await page.keyboard.up('Digit2');
  await page.keyboard.down('Digit2');
  await expect.poll(() => pressesOf(2).filter(seq => seq > first).length).toBeGreaterThan(0);
  await expect.poll(() => count(start, 520)).toBe(1);
  both = true;
  await expect.poll(() => count(start, 520)).toBe(2);
  await page.keyboard.up('Digit2');
  expect((await heardSince(start)).blocked).toBe(false);
  await settle();

  // 앞 기술이 곧(1틱 뒤) 끝나는 순간 3번을 톡 눌렀다. 입력이 예측보다 일찍 닿으면 앞 기술이 아직 끝나지 않아 서버가 버린다. 소리는 서버의 결과로
  // 정하므로 막힌 소리이고 확인음은 없다. 입력이 닿은 첫 틱에 시작한다는 예측으로 바로 냈을 때는 확인음이 났다(PR #42 리뷰, 5dd28f0).
  scene(1 / 30, pressed => ({ presses: pressed(3).map(seq => ({ seq, slot: 3, result: 'dropped' as const })) }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit3');
  await expect.poll(async () => (await heardSince(start)).blocked).toBe(true);
  expect((await heardSince(start)).confirmed).toEqual([]);
  await settle();

  // 서버가 알린 마지막 상태에서 쉬고 있을 때(쓰는 기술도 기다리는 누름도 없음) 누른 기술은 서버를 기다리지 않고 바로 낸다. 스냅샷을 2.5초
  // 잡아 두어 예측이 꺼진 동안에도 같다. 이 누름은 언제 닿든 닿은 첫 틱에 시작한다.
  wire.change = data => { data.players.find(player => player.id === data.you)!.mana = 1; return { ...data, waiting: [], presses: [] }; };
  await page.waitForTimeout(400);
  wire.holding = true;
  await page.waitForTimeout(2500);
  start = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit3');
  await expect.poll(async () => (await heardSince(start)).confirmed).toEqual([700]);
  expect((await heardSince(start)).blocked).toBe(false);
  wire.release();
  await settle();

  // 쉬는 중인데 스냅샷의 마나는 0이다(보급 상자가 막 채운 것을 화면은 아직 모름). 서버는 그 틱에 마나를 채워 이 누름으로 기술을 시작했다고
  // 알린다. 마나가 모자라 보이면 바로 내지 않고 서버의 결과로 정하므로 확인음이고 막힌 소리는 없다. 막힌 소리를 바로 냈을 때는 기술이 나갔는데
  // 막힌 소리만 났다(PR #42 리뷰, 6d8a19a).
  const refilledFrom = lastPress(3);
  wire.change = data => {
    const me = data.players.find(player => player.id === data.you)!;
    me.mana = 0;
    me.actions = [];
    const presses = pressesOf(3).filter(seq => seq > refilledFrom).map(seq => ({ seq, slot: 3, result: 'started' as const }));
    return { ...data, waiting: [], waitingReleased: [], presses };
  };
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await page.keyboard.press('Digit3');
  await expect.poll(async () => (await heardSince(start)).confirmed).toEqual([700]);
  expect((await heardSince(start)).blocked).toBe(false);
  await settle();

  // 쉬는 중에 3번을 톡 눌러 바로 확인음이 났고, 다음 입력에 3번을 또 톡 눌렀다. 두 입력이 서버의 한 틱 전에 함께 닿아(휴대폰에서 입력이 몰려 옴)
  // 서버는 앞 누름을 뒤 누름이 대신했다고(replaced) 알리고 뒤 누름으로 기술을 한 번 시작한다. 확인음은 바로 낸 하나뿐이다. 바로 낸 누름의 자리를
  // 두지 않았을 때는 뒤 누름의 started로 확인음이 하나 더 났다(PR #42 리뷰, fc340bd). 두 결과를 알린 스냅샷을 몇 번 보낸 뒤에 센다.
  let told = 0;
  scene(2.5, pressed => {
    const seqs = pressed(3);
    if (seqs.length < 2) return { done: true, waiting: seqs.length > 0 ? [3] : [] };
    told++;
    return { done: true, presses: [{ seq: seqs[0], slot: 3, result: 'replaced' }, { seq: seqs[1], slot: 3, result: 'started' }] };
  });
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  const sentThrees = pressesOf(3).length;
  await page.keyboard.press('Digit3');
  await expect.poll(() => pressesOf(3).length).toBe(sentThrees + 1);
  expect(await count(start, 700)).toBe(1);
  await page.keyboard.press('Digit3');
  await expect.poll(() => pressesOf(3).length).toBe(sentThrees + 2);
  await expect.poll(() => told).toBeGreaterThan(3);
  await page.waitForTimeout(200);
  expect(await count(start, 700)).toBe(1);
  expect((await heardSince(start)).blocked).toBe(false);
  await settle();

  // 쉬는 중에 3번을 톡 눌러 바로 확인음이 났고, 그 입력을 보내기 전에 2번과 3번을 또 톡 눌렀다(합성 키, 한 입력에 [3, 2, 3]). 서버는 다시 누른
  // 3번을 2번 뒤로 보내 2번을 시작하고 3번은 버린다(서버 검사 PressOutcomes). 3번의 확인음을 막힌 소리로 바로잡는다. 소리 없이 지웠을 때는 나가지
  // 않은 3번이 나간 것처럼 들렸다(PR #42 리뷰, 189c488).
  scene(2.5, pressed => ({
    done: true,
    presses: [...pressed(2).map(seq => ({ seq, slot: 2, result: 'started' as const })), ...pressed(3).map(seq => ({ seq, slot: 3, result: 'dropped' as const }))],
  }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  await burst(['Digit3', 'Digit2', 'Digit3']);
  await expect.poll(() => wire.inputs.some(input => input.pressed.join() === '3,2,3')).toBe(true);
  await expect.poll(() => count(start, 150)).toBe(2);
  await page.waitForTimeout(500);
  expect([await count(start, 700), await count(start, 520), await count(start, 150)]).toEqual([1, 1, 2]);
  await settle();

  // 쉬는 중에 3번을 톡 눌러 바로 확인음이 났고, 다음 입력에 2번과 3번을 톡 눌렀다. 두 입력이 서버의 한 틱 전에 함께 닿아 앞의 3번은 뒤의 3번이
  // 대신하고(replaced), 뒤의 3번은 2번 뒤에서 버려졌다. 3번은 한 번도 나가지 않았으므로 확인음을 물려받은 뒤의 3번이 막힌 소리로 바로잡는다
  // (PR #42 리뷰, 189c488).
  scene(2.5, pressed => {
    const threes = pressed(3), twos = pressed(2);
    if (threes.length < 2) return { done: true, waiting: threes.length > 0 ? [3] : [] };
    return { done: true, presses: [{ seq: threes[0], slot: 3, result: 'replaced' }, { seq: twos[0], slot: 2, result: 'started' }, { seq: threes[1], slot: 3, result: 'dropped' }] };
  });
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  const sentSwapped = pressesOf(3).length;
  await page.keyboard.press('Digit3');
  await expect.poll(() => pressesOf(3).length).toBe(sentSwapped + 1);
  await burst(['Digit2', 'Digit3']);
  await expect.poll(() => count(start, 150)).toBe(2);
  await page.waitForTimeout(500);
  expect([await count(start, 700), await count(start, 520), await count(start, 150)]).toEqual([1, 1, 2]);
  await settle();

  // 새 연결이 막 열리는 사이에(연결이 아직 CONNECTING) 3번을 눌렀고, 다음 입력을 보낼 때는 열려 있어 그 누름이 서버에 닿았다. 소리는 보낼 때와
  // 서버의 결과로 정하므로 확인음이고 막힌 소리는 없다. 누른 순간에 연결을 보고 막힌 소리를 냈을 때는 막힌 소리 뒤에 기술이 나갔다
  // (PR #42 리뷰, fc340bd). 연결 상태는 누르는 동안만 CONNECTING으로 보이게 한다. Playwright의 routeWebSocket이 넣는 대역은 readyState를
  // 연결마다 자기 속성으로 두므로, 입력을 보내는 연결을 send에서 잡아 그 연결의 값만 바꾼다.
  scene(2.5, pressed => ({ done: true, presses: pressed(3).map(seq => ({ seq, slot: 3, result: 'started' as const })) }));
  await page.evaluate(() => {
    const live = window as unknown as { liveSocket?: WebSocket };
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, ...data: Parameters<WebSocket['send']>) { live.liveSocket = this; send.apply(this, data); };
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { liveSocket?: WebSocket }).liveSocket !== undefined)).toBe(true);
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  const sentOpening = pressesOf(3).length;
  await page.evaluate(() => {
    const socket = (window as unknown as { liveSocket: WebSocket }).liveSocket;
    const own = Object.getOwnPropertyDescriptor(socket, 'readyState');
    Object.defineProperty(socket, 'readyState', { configurable: true, get: () => WebSocket.CONNECTING });
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', key: '3' }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit3', key: '3' }));
    } finally {
      if (own) Object.defineProperty(socket, 'readyState', own);
      else delete (socket as unknown as { readyState?: number }).readyState;
    }
  });
  await expect.poll(() => pressesOf(3).length).toBe(sentOpening + 1);
  await expect.poll(async () => (await heardSince(start)).confirmed).toEqual([700]);
  expect((await heardSince(start)).blocked).toBe(false);
  await settle();

  // 쉬는 중에 3번을 눌러 바로 확인음이 났는데, 그 입력을 보내기 전에 창이 포커스를 잃었다(blur). 그 누름은 서버에 가지 않으므로 막힌 소리로
  // 바로잡는다. 바로 낸 누름만 소리 없이 지웠을 때는 기술이 나가지 않았는데 확인음만 들렸다(PR #42 리뷰, 8c12dd8).
  scene(2.5, () => ({ done: true }));
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  const sentBlurred = pressesOf(3).length;
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', key: '3' }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit3', key: '3' }));
    window.dispatchEvent(new Event('blur'));
  });
  await expect.poll(async () => (await heardSince(start)).blocked).toBe(true);
  expect((await heardSince(start)).confirmed).toEqual([700]);
  expect(pressesOf(3)).toHaveLength(sentBlurred);
  await settle();

  // 앞 기술 중에 2번을 누른 바로 뒤, 그 입력을 보내기 전에 작전이 끝나는 스냅샷이 왔다. 끝난 뒤에는 서버가 누름을 받지 않으므로 보내지 못한
  // 누름에도 막힌 소리를 내지 않는다. 그 틈(33ms)을 정해진 차례로 만들려고, 누른 처리 안에서 작전이 끝난 스냅샷을 연결에 바로 넣는다
  // (liveSocket은 위 CONNECTING 장면에서 잡은 연결이다). 넣기 전에 서버의 스냅샷을 잡아 두어, 확인하는 동안 작전 중 스냅샷이 끝난 화면을
  // 되돌리지 않게 한다(WebKit에서는 결과 상자를 보기 전에 다음 스냅샷이 되돌렸다). 놓아주면 다시 작전 중이다.
  scene(2.5, () => ({}));
  await page.waitForTimeout(400);
  wire.holding = true;
  await page.waitForTimeout(200);
  start = (await audioLog(page)).sounds.length;
  const endedNow = JSON.stringify({ ...wire.snapshot!, phase: 'ended', result: 'success' });
  await page.evaluate(ended => {
    const socket = (window as unknown as { liveSocket: WebSocket }).liveSocket;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', key: '2' }));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit2', key: '2' }));
    socket.dispatchEvent(new MessageEvent('message', { data: ended }));
  }, endedNow);
  await expect(page.locator('#result')).toBeVisible();
  await page.waitForTimeout(300);
  expect((await heardSince(start)).blocked).toBe(false);
  wire.release();
  await settle();
  await expect(page.locator('#result')).toBeHidden();

  // 2번을 쥐고 기다리는 동안 작전이 끝났다. 기다리던 누름은 소리 없이 버린다(작전 종료 뒤에는 서버가 누름을 받지 않는다, PR #42 리뷰 f6aa71e).
  scene(2.5, pressed => (pressed(2).length === 0 ? {} : { waiting: [2] }));
  await page.waitForTimeout(400);
  await page.keyboard.down('Digit2');
  await page.waitForTimeout(400);
  start = (await audioLog(page)).sounds.length;
  wire.change = data => ({ ...data, phase: 'ended', result: 'success' });
  await expect(page.locator('#result')).toBeVisible();
  await page.keyboard.up('Digit2');
  await page.waitForTimeout(600);
  const after = (await audioLog(page)).sounds.slice(start);
  expect(after.filter(sound => sound.frequency === 150 || sound.frequency === 520)).toEqual([]);
});
test('the volume slider takes the arrow keys only while it has the focus, and letting go of it with a pointer drops the focus', async ({ page }) => {
  // 크기 막대의 키다. 규칙은 "막대에 포커스가 있으면 방향키는 막대, 아니면 대원" 하나이고, 포인터로 만진 막대는 놓을 때 포커스를 뺀다
  // (총괄 지시 2026-11-29). 아래 장면은 막대에 어떻게 왔는지를 짐작하던 때 리뷰가 찾은 빈틈들이다(PR #42 리뷰 6, 재리뷰 가,
  // ee96b62·c1d5077·572ee03의 리뷰). 흐름 검사에서 떼어 냈다. 한 검사에 모으면 느린 기계에서 제한 시간 90초를 넘겼다(2026-11-28).
  const wire = await relay(page);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#mission-state')).toHaveText('투입 대기');
  await page.locator('#camp').click();
  await page.locator('#deploy').click();
  await expect.poll(() => wire.player?.state, { timeout: 15000 }).toBe('alive');
  await page.locator('#sound-volume-top').fill('30');

  // 크기 막대를 마우스로 눌러 고치면 놓을 때 포커스가 빠진다. D도 →도 오른쪽으로 걷고 막대는 그대로다(PR #42 재리뷰 가: 마우스로 고친 뒤
  // 방향키가 크기만 바꿨다).
  const slider = page.locator('#sound-volume-top');
  await slider.click();
  await expect(slider).not.toBeFocused();
  const clicked = await slider.inputValue();
  for (const key of ['KeyD', 'ArrowRight']) {
    const sent = wire.inputs.length;
    await page.keyboard.down(key);
    await expect.poll(() => wire.inputs.slice(sent).some(input => input.moveX === 1)).toBe(true);
    await page.keyboard.up(key);
  }
  await expect(slider).toHaveValue(clicked);
  // 창을 다녀왔다(Alt+Tab). 커서가 있던 막대에 blur·focus가 온다. 그래도 →는 걷는다(PR #42 리뷰, ee96b62).
  await slider.evaluate(element => { element.dispatchEvent(new FocusEvent('blur')); element.dispatchEvent(new FocusEvent('focus')); });
  const returned = wire.inputs.length;
  await page.keyboard.down('ArrowRight');
  await expect.poll(() => wire.inputs.slice(returned).some(input => input.moveX === 1)).toBe(true);
  await page.keyboard.up('ArrowRight');
  await expect(slider).toHaveValue(clicked);
  // 막대를 끌다가 막대 밖에서 놓아도 포커스가 빠진다(놓는 것을 창에서 듣는다).
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.up();
  await expect(slider).not.toBeFocused();
  // →를 쥐고 걷는 중에 막대를 마우스로 누르고 있다(끄는 중이라 포커스가 막대에 있다). 쥐고 있던 →의 자동 반복은 대원의 키라 막대는 그대로다.
  // 막대로 넘겼을 때는 반복마다 크기가 5씩 올랐다(PR #42 리뷰, db998fb).
  await page.keyboard.down('ArrowRight');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(slider).toBeFocused();
  const dragged = await slider.inputValue();
  for (let i = 0; i < 4; i++) await page.keyboard.down('ArrowRight');
  await expect(slider).toHaveValue(dragged);
  await page.mouse.up();
  await page.keyboard.up('ArrowRight');
  await expect(slider).not.toBeFocused();
  await slider.fill(clicked);
  // 키보드로(소리 버튼에서 Tab으로) 막대에 다시 오면 방향키는 막대를 움직인다(PR #42 리뷰 6).
  await page.locator('#sound-toggle').focus();
  await page.keyboard.press('Tab');
  await expect(slider).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue(String(Number(clicked) + 5));
  // Tab으로 온 막대에 포커스가 있는 채 창을 다녀왔다. 포커스가 막대에 그대로라 방향키는 막대를 움직인다(PR #42 리뷰, 572ee03).
  await slider.evaluate(element => {
    element.dispatchEvent(new FocusEvent('blur'));
    window.dispatchEvent(new FocusEvent('blur'));
    window.dispatchEvent(new FocusEvent('focus'));
    element.dispatchEvent(new FocusEvent('focus'));
  });
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue(String(Number(clicked) + 10));
  // 누른 폼 요소에 커서를 주지 않는 브라우저(macOS Safari)다. 막대를 눌렀지만 커서는 오지 않았고, 그 뒤 Tab으로 막대에 왔다. 방향키는
  // 막대를 움직인다(PR #42 리뷰, ee96b62). 막대에 pointerdown만 보내 흉내 낸다.
  await page.locator('#sound-toggle').focus();
  await slider.dispatchEvent('pointerdown');
  await page.keyboard.press('Tab');
  await expect(slider).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue(String(Number(clicked) + 15));
  // macOS Safari의 Option+Tab으로 막대에 왔다(Alt가 눌린 Tab). 포커스가 있으므로 방향키는 막대를 움직인다(PR #42 리뷰, c1d5077). 이 엔진은
  // Option+Tab으로 포커스를 옮기지 않으므로 키 이벤트를 보내고 포커스는 직접 옮긴다.
  await page.locator('.build-tag').click();
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', altKey: true }));
    (document.getElementById('sound-volume-top') as HTMLInputElement).focus();
  });
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue(String(Number(clicked) + 20));
  // 마우스로 막대를 누른 뒤 창을 다녀왔다(창 바꾸기의 Tab이 페이지에 새어 들어와도). 포커스는 이미 빠졌으므로 →는 걷는다.
  await page.locator('.build-tag').click();
  await slider.click();
  const leaked = await slider.inputValue();
  await page.evaluate(() => {
    const element = document.getElementById('sound-volume-top')!;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', altKey: true }));
    element.dispatchEvent(new FocusEvent('blur'));
    window.dispatchEvent(new FocusEvent('blur'));
    window.dispatchEvent(new FocusEvent('focus'));
    element.dispatchEvent(new FocusEvent('focus'));
  });
  const switched = wire.inputs.length;
  await page.keyboard.down('ArrowRight');
  await expect.poll(() => wire.inputs.slice(switched).some(input => input.moveX === 1)).toBe(true);
  await page.keyboard.up('ArrowRight');
  await expect(slider).toHaveValue(leaked);
  // Tab으로 막대에 온 뒤라도, 다른 곳을 눌렀다가 마우스로 막대를 다시 누르면 →는 걷는다(놓을 때 포커스가 빠진다).
  await page.locator('#sound-toggle').focus();
  await page.keyboard.press('Tab');
  await expect(slider).toBeFocused();
  await page.locator('.build-tag').click();
  await slider.click();
  const again = await slider.inputValue();
  const reclicked = wire.inputs.length;
  await page.keyboard.down('ArrowRight');
  await expect.poll(() => wire.inputs.slice(reclicked).some(input => input.moveX === 1)).toBe(true);
  await page.keyboard.up('ArrowRight');
  await expect(slider).toHaveValue(again);
  await slider.fill('30');
});

test('turning the sound off while the audio device is still starting leaves it stopped, and back on before it stops leaves it running', async ({ page }) => {
  // 첫 누름이 소리 버튼이면 그 누름의 pointerdown에서 장치를 만들어 켜기 시작하고, click에서 끈다. 그때 장치는 아직 켜지는 중(suspended)이다.
  // running일 때만 멈추면 곧이어 켜진 장치가 작전 내내 돌았다(PR #42 리뷰, c1d5077). 가짜 장치는 켜기에 30ms 걸린다.
  await recordAudio(page);
  await page.goto(quietRoom);
  await page.locator('#sound-toggle').click();
  await expect(page.locator('#sound-toggle')).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(300);
  const log = await audioLog(page);
  expect(log.contexts).toBe(1);
  expect(log.suspends).toBeGreaterThan(0);
  const state = () => page.evaluate(() => (window as unknown as { audioLog: { context: { state: string } } }).audioLog.context.state);
  expect(await state()).toBe('suspended');
  // 다시 켠 뒤, 켜진 장치를 끈 바로 그 처리 안에서 다시 켰다. 앞서 건 suspend가 끝나기 전이라 장치는 아직 running으로 보인다(WebKit은 suspend가
  // 끝나야 state가 바뀐다, 2026-12-05에 잼. 가짜 장치도 같다). 켜는 쪽이 마지막이므로 장치는 켜진 채 남는다. running이면 resume을 건너뛰었을 때는
  // 곧이어 앞의 suspend가 끝나 버튼은 켬인데 장치가 멈춰 있었다(PR #42 리뷰, db998fb).
  await page.locator('#sound-toggle').click();
  await expect.poll(state).toBe('running');
  await page.evaluate(() => { const toggle = document.getElementById('sound-toggle')!; toggle.click(); toggle.click(); });
  await expect(page.locator('#sound-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  expect(await state()).toBe('running');
});

test('a sound that throws does not stop the notices or the skill being held', async ({ page }) => {
  // 소리를 만들다 예외가 나도 안내가 뜨고, 누른 기술 키는 누르고 있는 것으로 적힌다(PR #42 리뷰, ee96b62). 예외가 새어 나가면 스냅샷 처리의
  // 안내와 키 누름의 적기가 그 자리에서 멈췄다.
  await recordAudio(page);
  const wire = await relay(page);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#mission-state')).toHaveText('투입 대기');
  await page.locator('#camp').click();
  await page.locator('#deploy').click();
  await expect.poll(() => wire.player?.state, { timeout: 15000 }).toBe('alive');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.evaluate(() => { (window as unknown as { audioLog: AudioLog }).audioLog.broken = true; });
  // 소리가 나는 새 효과(타격)와 안내 하나를 한 스냅샷에만 함께 보낸다. 거듭 보내면 첫 장에서 처리가 멈춰도 다음 장에서 안내가 떠 가려진다
  // (PR #42 리뷰, 572ee03). 예외가 밖으로 새지도 않는다(pageerror). 안내가 소리보다 먼저인 차례는 Sound.play가 예외를 삼키는 한 밖에서
  // 따로 고정할 수 없다.
  let sent = false;
  wire.change = data => {
    if (sent) return data;
    sent = true;
    const me = data.players.find(player => player.id === data.you)!;
    return { ...data, effects: [...data.effects, { id: 909090, kind: 'hit', x: me.x + 40, y: me.y, until: data.now + 5 }], notices: [...data.notices, { id: 1_000_000, at: data.now, text: '검사 안내: 소리가 망가져도 뜬다' }] };
  };
  await expect(page.getByText('검사 안내: 소리가 망가져도 뜬다')).toBeVisible();
  // 쉬는 중에 마나가 있어 누른 순간 확인음을 내려다 예외가 난다. 그래도 누르고 있는 동안 보낸 입력의 held에 1번이 있다. 스냅샷의 마나를 1로 둔다
  // (마나가 모자라 보이면 바로 내지 않고 서버의 결과를 기다린다).
  wire.change = data => { data.players.find(player => player.id === data.you)!.mana = 1; return data; };
  await page.waitForTimeout(400);
  const before = wire.inputs.length;
  await page.keyboard.down('Digit1');
  await expect.poll(() => wire.inputs.slice(before).some(input => input.held.includes(1))).toBe(true);
  await page.keyboard.up('Digit1');
  expect(errors).toEqual([]);
});

test('snapshots that arrive together after a stall sound each kind once', async ({ page }) => {
  // 연결이 끊기지 않은 채 밀렸던 스냅샷들이 한꺼번에 오면 장마다 앞 장과 견준 소리가 같은 순간에 시작해, 같은 종류면 그 수만큼 더해졌다
  // (PR #42 리뷰, 572ee03). 같은 소리는 50ms 안에 다시 내지 않는다. 스냅샷마다 새 받아치기 효과(880Hz로 시작)를 넣어 잡아 두었다 푼다.
  // 푸는 동안 가짜 장치의 시계를 멈춰, 검사 기계가 느려 장들이 50ms보다 벌어져 닿아도 같은 시각을 받게 한다.
  await recordAudio(page);
  const wire = await relay(page);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#mission-state')).toHaveText('투입 대기');
  await page.locator('#camp').click();
  await page.locator('#deploy').click();
  await expect.poll(() => wire.player?.state, { timeout: 15000 }).toBe('alive');
  await page.waitForTimeout(1500);
  let next = 920000;
  wire.change = data => {
    const me = data.players.find(player => player.id === data.you)!;
    next += 1;
    return { ...data, effects: [...data.effects, { id: next, kind: 'break', x: me.x + 30, y: me.y, until: data.now + .4 }] };
  };
  wire.holding = true;
  await page.waitForTimeout(1000);
  const start = (await audioLog(page)).sounds.length;
  const held = wire.held.length;
  wire.change = data => data;
  await page.evaluate(() => { const log = (window as unknown as { audioLog: AudioLog }).audioLog; log.frozen = performance.now() / 1000; });
  wire.release();
  // 시계는 검사가 끝날 때까지 멈춰 둔다. 느린 기계에서 늦게 처리된 장도 같은 시각을 받는다.
  await page.waitForTimeout(1500);
  expect(held).toBeGreaterThan(5);
  expect((await audioLog(page)).sounds.slice(start).filter(sound => sound.frequency === 880)).toHaveLength(1);
});

test('two tabs keep each other\'s sound settings, and a held key does not pile up attempts to start the audio device', async ({ browser }) => {
  // 탭 A에서 크기를 낮춘 뒤 먼저 열려 있던 탭 B에서 끄면 A의 크기가 남는다. 이 탭이 쥔 값으로 통째로 썼을 때는 크기가 되돌아갔다
  // (PR #42 리뷰, 572ee03).
  const context = await browser.newContext();
  // 단언이 실패해도 컨텍스트를 닫는다. 남으면 워커가 끝날 때까지 그 페이지의 연결이 방을 붙잡아 둔다(PR #42 리뷰, 8c12dd8).
  try {
    const a = await context.newPage();
    const b = await context.newPage();
    await recordAudio(a);
    await recordAudio(b);
    await a.goto(quietRoom);
    await b.goto(quietRoom);
    await a.locator('#sound-volume-top').fill('20');
    await b.locator('#sound-toggle').click();
    expect(await b.evaluate(() => JSON.parse(localStorage.getItem('argus-sound')!))).toEqual({ on: false, volume: .2 });
    // 거꾸로 B가 끈 뒤 A가 크기를 고쳐도 꺼 둔 것이 남는다.
    await a.locator('#sound-volume-top').fill('30');
    expect(await a.evaluate(() => JSON.parse(localStorage.getItem('argus-sound')!))).toEqual({ on: false, volume: .3 });
    await b.locator('#sound-toggle').click();
    expect(await a.evaluate(() => JSON.parse(localStorage.getItem('argus-sound')!))).toEqual({ on: true, volume: .3 });
    // 소리 장치가 켜지지 못하는 환경(켜기가 끝나지 않음)에서 키를 쥐고 있어도, 자동 반복마다 켜기를 다시 부르지 않는다(PR #42 리뷰, 572ee03).
    await a.evaluate(() => { (window as unknown as { audioLog: AudioLog }).audioLog.stuck = true; });
    await a.locator('.build-tag').click();
    const resumes = (await audioLog(a)).resumes;
    await a.keyboard.down('KeyW');
    for (let i = 0; i < 10; i++) await a.keyboard.down('KeyW');
    await a.keyboard.up('KeyW');
    expect((await audioLog(a)).resumes).toBe(resumes + 1);
  } finally {
    await context.close();
  }
});

test('a phone keeps the sound switch and volume in the menu drawer', async ({ browser }) => {
  // 터치 화면은 위쪽 줄(PC의 소리 조절)이 없다. ☰ 서랍의 아래쪽에서 끄고 켜고 크기를 고친다.
  const context = await browser.newContext({ viewport: { width: 533, height: 320 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await recordAudio(page);
    await page.goto(quietRoom);
    await expect(page.locator('#sound-toggle')).toBeHidden();
    await page.locator('#create').click();
    await expect(page.locator('#mission-state')).toHaveText('투입 대기');
    await page.evaluate(() => document.fullscreenElement ? document.exitFullscreen() : undefined);
    await page.locator('#touch-menu').click();
    await page.locator('#sound-side').scrollIntoViewIfNeeded();
    await expect(page.locator('#sound-side')).toBeVisible();
    await page.locator('#sound-side').click();
    await expect(page.locator('#sound-side')).toHaveText('소리 끔');
    await page.locator('#sound-volume').fill('80');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('argus-sound')!))).toEqual({ on: false, volume: .8 });
  } finally {
    await context.close();
  }
});

test.describe('on a real audio device', () => {
  // 실제 소리 장치(검사 브라우저의 Web Audio)로 모든 소리를 한 번씩 낸다. 가짜 장치는 잘못된 값(0으로 가는 지수 곡선 등)을 거르지 않는다.
  // 게임 서버 없이 Vite 서버가 sound.ts만 올린 쪽을 연다.
  let server: ViteDevServer;
  let url: string;
  test.beforeAll(async () => {
    server = await createServer({
      configFile: false,
      // 실행한 폴더와 관계없이 client 폴더를 root로 둔다(/src/sound.ts). 저장소 루트에서 -c client/playwright.config.ts로 돌리면 찾지 못했다.
      root: fileURLToPath(new URL('..', import.meta.url)),
      server: { host: '127.0.0.1', port: 0 },
      plugins: [{
        name: 'sound-test-page',
        configureServer(devServer) {
          devServer.middlewares.use('/__sound_test', (_request, response) => {
            response.setHeader('Content-Type', 'text/html');
            response.end(`<!doctype html><html><body><button id="go">소리</button><script type="module">
              import { Sound } from '/src/sound.ts';
              window.testSound = new Sound();
              window.soundErrors = [];
              window.addEventListener('error', event => window.soundErrors.push(String(event.message)));
              window.addEventListener('unhandledrejection', event => window.soundErrors.push(String(event.reason)));
              document.getElementById('go').addEventListener('click', () => window.testSound.unlock());
              // 소리 하나를 소리 장치 대신 메모리에 그려(OfflineAudioContext) 가장 큰 값, 실효값, 마지막으로 소리가 있는 때(초)를 잰다.
              class Offline extends OfflineAudioContext {
                constructor() { super(2, 44100 * 2, 44100); }
                get state() { return 'running'; }
                resume() { return Promise.resolve(); }
                // Firefox의 OfflineAudioContext에는 suspend가 없다. 끄기(setEnabled(false))가 부르므로 아무것도 하지 않는 것으로 둔다.
                suspend() { return Promise.resolve(); }
              }
              // 여러 소리를 같은 순간에 내어 함께 그린다(한 스냅샷의 소리).
              window.renderCues = async cues => {
                const live = window.AudioContext;
                window.AudioContext = Offline;
                const sound = new Sound();
                sound.unlock();
                window.AudioContext = live;
                for (const cue of cues) sound.play(cue);
                const buffer = await sound.context.startRendering();
                let peak = 0, sum = 0, last = 0;
                for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
                  const data = buffer.getChannelData(channel);
                  for (let i = 0; i < data.length; i++) {
                    const value = Math.abs(data[i]);
                    peak = Math.max(peak, value); sum += value * value;
                    if (value > .001) last = Math.max(last, i / buffer.sampleRate);
                  }
                }
                return { peak, rms: Math.sqrt(sum / (buffer.length * buffer.numberOfChannels)), last };
              };
              window.renderCue = cue => window.renderCues([cue]);
              // 메모리에 그리는 장치에 묶인 소리다. 그리기 전에는 장치의 시계가 0에 멈춰 있어, 같은 순간에 낸 소리를 기계 빠르기와 관계없이 본다.
              window.offlineSound = () => {
                const live = window.AudioContext;
                window.AudioContext = Offline;
                const sound = new Sound();
                sound.unlock();
                window.AudioContext = live;
                return sound;
              };
              window.soundReady = true;
            </script></body></html>`);
          });
        },
      }],
    });
    await server.listen();
    url = server.resolvedUrls!.local[0] + '__sound_test';
  });
  test.afterAll(async () => { await server.close(); });

  test('every sound plays on a real audio device without an error and lets its voices go', async ({ page }) => {
    await page.goto(url);
    await page.waitForFunction(() => (window as unknown as { soundReady?: boolean }).soundReady === true);
    await page.locator('#go').click();
    await page.waitForFunction(() => (window as unknown as { testSound: { context?: { state: string } } }).testSound.context?.state === 'running');
    const kinds: CueKind[] = ['press', 'empty', 'break', 'partial', 'draw', 'guard', 'hit', 'hurt', 'myHurt', 'heal', 'deploy', 'evade',
      'telegraph', 'facility', 'pickup', 'extract', 'victory', 'defeat', 'down'];
    const result = await page.evaluate(async kinds => {
      type Played = { play(cue: unknown): void; active: number };
      const sound = (window as unknown as { testSound: Played }).testSound;
      const cues = [...kinds.map(kind => ({ kind, pan: -.5, gain: .8, affinity: 'strike', tier: 1 })),
        ...['strike', 'block', 'channel', 'none'].flatMap(affinity => [1, 2].map(tier => ({ kind: 'telegraph', pan: .5, gain: .6, affinity, tier }))),
        ...['block', 'channel', 'none'].map(affinity => ({ kind: 'press', pan: 0, gain: 1, affinity }))];
      // 한 번에 울리는 소리의 상한(24)을 넘지 않게 여덟씩 나눠 낸다. 묶음마다 울리는 수가 는 만큼을 모은다. Sound.play는 만들다 예외가
      // 난 소리를 삼키므로(그 소리만 버림), 소리가 빠졌는지는 이 수로 본다(PR #42 리뷰, 572ee03).
      let most = 0;
      const added: number[] = [];
      for (let i = 0; i < cues.length; i += 8) {
        const before = sound.active;
        for (const cue of cues.slice(i, i + 8)) sound.play(cue);
        added.push(sound.active - before);
        most = Math.max(most, sound.active);
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
      return { most, added, left: sound.active, errors: (window as unknown as { soundErrors: string[] }).soundErrors };
    }, kinds);
    expect(result.errors).toEqual([]);
    expect(result.added).toEqual([8, 8, 8, 6]);
    expect(result.most).toBe(8);
    // 다 울린 소리의 노드는 끊고 센 수를 돌린다.
    expect(result.left).toBe(0);
  });

  test('a full set of voices still lets my own hurt, the end of the operation and my presses through', async ({ page }) => {
    // 한 번에 울리는 소리가 상한(24)이면 새 소리를 버리되, 나에게 일어난 일과 작전 종료(PR #42 리뷰 3), 누름의 소리는 낸다.
    await page.goto(url);
    await page.waitForFunction(() => (window as unknown as { soundReady?: boolean }).soundReady === true);
    await page.locator('#go').click();
    await page.waitForFunction(() => (window as unknown as { testSound: { context?: { state: string } } }).testSound.context?.state === 'running');
    const counts = await page.evaluate(() => {
      type Played = { play(cue: unknown): void; active: number };
      const sound = (window as unknown as { testSound: Played }).testSound;
      // 같은 소리는 50ms 안에 다시 내지 않으므로 서로 다른 소리 스물넷으로 채운다(타격은 빼 둔다).
      const fill = [...['break', 'partial', 'draw', 'guard', 'hurt', 'heal', 'deploy', 'evade', 'facility', 'pickup', 'extract', 'down', 'defeat'].map(kind => ({ kind })),
        ...['strike', 'block', 'channel', 'none'].flatMap(affinity => [1, 2].map(tier => ({ kind: 'telegraph', affinity, tier }))),
        ...['strike', 'block', 'channel'].map(affinity => ({ kind: 'press', affinity }))];
      for (const cue of fill) sound.play({ ...cue, pan: 0, gain: .2 });
      const full = sound.active;
      sound.play({ kind: 'hit', pan: 0, gain: 1 });
      const afterHit = sound.active;
      sound.play({ kind: 'myHurt', pan: 0, gain: 1 });
      sound.play({ kind: 'victory', pan: 0, gain: 1 });
      // 내가 누른 기술의 확인음과 막힌 소리도 낸다(PR #42 리뷰, c1d5077).
      sound.play({ kind: 'press', pan: 0, gain: 1, affinity: 'none' });
      sound.play({ kind: 'empty', pan: 0, gain: 1 });
      return { full, afterHit, afterMine: sound.active };
    });
    expect(counts).toEqual({ full: 24, afterHit: 24, afterMine: 28 });
  });

  test('the same sound within fifty milliseconds plays once, turning the sound off ends what is playing, and a starting device keeps my own sounds', async ({ page }) => {
    // 밀렸던 스냅샷이 한꺼번에 와도 같은 소리는 하나만 난다(PR #42 리뷰, 572ee03). 소리를 끄면 울리던 소리를 그 자리에서 끝낸다. 멈춘 장치의
    // 소리가 다시 켤 때 멈춘 자리부터 이어 울리다 끊겼다(같은 리뷰).
    // 실제 장치의 시계는 느린 기계에서 잇단 호출 사이에도 50ms를 넘게 나아가므로, 시계가 멈춰 있는 메모리 장치로 본다.
    await page.goto(url);
    await page.waitForFunction(() => (window as unknown as { soundReady?: boolean }).soundReady === true);
    const counts = await page.evaluate(() => {
      type Played = { play(cue: unknown): void; setEnabled(on: boolean): void; active: number; context: object };
      const sound = (window as unknown as { offlineSound: () => Played }).offlineSound();
      for (let i = 0; i < 3; i++) sound.play({ kind: 'break', pan: 0, gain: 1 });
      const same = sound.active;
      // 누름의 소리는 같은 순간(10ms 안)의 것만 하나로 묶는다. 겹치면 그 수만큼 커진다(PR #42 리뷰, 189c488). 20ms 벌어지면 따로 난다. 거의 함께 누른
      // 같은 상성의 두 기술은 둘 다 확인음이다(PR #42 리뷰, be47593). 장치의 시계를 1초, 1.005초, 1.02초로 정해 확인음과 막힌 소리를 한 번씩 낸다.
      let clock = 1;
      Object.defineProperty(sound.context, 'currentTime', { configurable: true, get: () => clock });
      const presses = [1, 1.005, 1.02].map(at => {
        clock = at;
        sound.play({ kind: 'press', pan: 0, gain: 1, affinity: 'strike' });
        sound.play({ kind: 'empty', pan: 0, gain: 1 });
        return sound.active - same;
      });
      sound.play({ kind: 'defeat', pan: 0, gain: 1 });
      sound.play({ kind: 'telegraph', pan: 0, gain: 1, affinity: 'strike', tier: 1 });
      sound.play({ kind: 'telegraph', pan: 0, gain: 1, affinity: 'strike', tier: 2 });
      const different = sound.active;
      sound.setEnabled(false);
      const off = sound.active;
      sound.setEnabled(true);
      return { same, presses, different, off };
    });
    expect(counts).toEqual({ same: 1, presses: [2, 2, 4], different: 8, off: 0 });
    // 장치가 켜지는 동안 온 소리는 여덟까지 모았다가 켜지면 낸다. 넘치면 오래된 싸움 소리부터 버리고, 장치를 켠 그 누름의 확인음과 내가 맞은 소리는
    // 남긴다(PR #42 리뷰, 4bb183a). 켜지지 않은 장치(suspended)에 열둘을 낸 뒤 켠다.
    const woken = await page.evaluate(() => {
      type Waking = { unlock(): void; play(cue: unknown): void; active: number; context: EventTarget; waking: { cue: { kind: string } }[] };
      const sound = (window as unknown as { offlineSound: () => Waking }).offlineSound();
      let device = 'suspended';
      Object.defineProperty(sound.context, 'state', { configurable: true, get: () => device });
      sound.unlock();
      const kinds = ['press', 'myHurt', 'break', 'partial', 'draw', 'guard', 'hit', 'hurt', 'heal', 'deploy', 'evade', 'facility'];
      for (const kind of kinds) sound.play({ kind, pan: 0, gain: 1, affinity: kind === 'press' ? 'strike' : undefined });
      const waiting = sound.waking.map(item => item.cue.kind);
      device = 'running';
      sound.context.dispatchEvent(new Event('statechange'));
      return { waiting, played: sound.active };
    });
    expect(woken).toEqual({ waiting: ['press', 'myHurt', 'hit', 'hurt', 'heal', 'deploy', 'evade', 'facility'], played: 8 });
  });

  test('a crowded snapshot stays below clipping at full volume', async ({ page }) => {
    // 한 스냅샷의 소리는 같은 순간에 함께 시작한다. 같은 종류가 여럿이면 파형이 똑같이 겹쳐 크기가 그 수만큼 더해졌다(PR #42 리뷰, ee96b62).
    // 회전 베기로 내 둘레의 병사 다섯을 받아치며 맞은 스냅샷과, 상한(8)까지 찬 섞인 무리의 스냅샷을 가장 큰 크기(1)로 함께 그린다.
    await page.goto(url);
    await page.waitForFunction(() => (window as unknown as { soundReady?: boolean }).soundReady === true);
    const spin = snapshotCues(state(), hurt(1, [41], { effects: [...[505, 495, 510, 490, 500].map((x, i) => effect(30 + i, 'break', x)), effect(40, 'hit', 500), effect(41, 'hurt', 500)] }));
    const mixed = snapshotCues(state(), crowd());
    expect(mixed).toHaveLength(maxCuesPerSnapshot);
    // 가장 큰 소리 여덟이 내 곁(45~50)에서 한꺼번에 났다. 받아침·부분 대응·비김·방어·타격, 타격 Ⅱ 예고, 내가 맞고 쓰러짐이다. 크기 막대 100이
    // 장치 크기 1이었을 때는 1.1쯤으로 넘쳤다(PR #42 리뷰, 572ee03).
    const near = ['break', 'partial', 'draw', 'guard', 'hit'].map((kind, i) => effect(60 + i, kind, 455 + i));
    const loud = snapshotCues(state(), state({
      hurtCount: 1,
      players: [{ id: 'p', x: 500, y: 500, state: 'waiting', hp: 0, maxHp: 6, mana: 0 }],
      effects: near, enemies: [telegraph(70, 400, 'strike', 548, 2)],
    }));
    expect(loud.map(cue => cue.kind).sort()).toEqual(['break', 'down', 'draw', 'guard', 'hit', 'myHurt', 'partial', 'telegraph']);
    const peaks = await page.evaluate(async groups => {
      type Render = (cues: unknown[]) => Promise<{ peak: number }>;
      const render = (window as unknown as { renderCues: Render }).renderCues;
      localStorage.setItem('argus-sound', JSON.stringify({ on: true, volume: 1 }));
      const results: number[] = [];
      for (const cues of groups) results.push((await render(cues)).peak);
      return results;
    }, [spin, mixed, loud]);
    for (const peak of peaks) expect(peak).toBeLessThan(.95);
  });

  test('every sound is audible, stays below clipping at full volume and ends within a second and a half', async ({ page }) => {
    await page.goto(url);
    await page.waitForFunction(() => (window as unknown as { soundReady?: boolean }).soundReady === true);
    const kinds: CueKind[] = ['press', 'empty', 'break', 'partial', 'draw', 'guard', 'hit', 'hurt', 'myHurt', 'heal', 'deploy', 'evade',
      'telegraph', 'facility', 'pickup', 'extract', 'victory', 'defeat', 'down'];
    const measured = await page.evaluate(async kinds => {
      type Render = (cue: unknown) => Promise<{ peak: number; rms: number; last: number }>;
      const render = (window as unknown as { renderCue: Render }).renderCue;
      localStorage.setItem('argus-sound', JSON.stringify({ on: true, volume: 1 }));
      const results: Record<string, { peak: number; rms: number; last: number }> = {};
      for (const kind of kinds) results[kind] = await render({ kind, pan: 0, gain: 1, affinity: 'strike', tier: 2 });
      for (const affinity of ['block', 'channel', 'none']) results[`press-${affinity}`] = await render({ kind: 'press', pan: 0, gain: 1, affinity });
      for (const affinity of ['block', 'channel']) results[`telegraph-${affinity}`] = await render({ kind: 'telegraph', pan: 0, gain: 1, affinity, tier: 1 });
      return results;
    }, kinds);
    for (const [kind, sound] of Object.entries(measured)) {
      // 가장 작은 소리(탈출 확보의 1초 소리)도 들리고, 가장 큰 크기(1)에서도 넘치지(1 이상) 않는다.
      expect(sound.peak, kind).toBeGreaterThan(.02);
      expect(sound.peak, kind).toBeLessThan(.95);
      expect(sound.last, kind).toBeLessThan(1.5);
    }
  });
});
