import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { Snapshot } from '../src/types';
import { quietRoom } from './rooms';
import { relay } from './wire';

// 구경과 투입 자리(이슈 #47)다. 방에는 넷보다 많이 들어와 구경할 수 있고, 투입은 자리 넷을 가진 사람만 한다. 자리는 먼저 투입한 사람이 갖고,
// 쓰러져 기다리는 동안 내놓을 수 있다. 판정은 서버가 하므로(SeatTests) 여기서는 화면이 보이는 것(명단, 투입 안내, 양보 버튼, 알림)을 본다.
// 싸우는 넷은 브라우저 없이 서버에 바로 붙는 대원(Fighter)이다. 브라우저 다섯을 띄우지 않는다.

const wsUrl = () => (process.env.ARGUS_URL ?? 'http://127.0.0.1:5077').replace(/^http/, 'ws') + '/ws';

// 브라우저 없이 서버에 붙어 투입하는 대원이다. 서버가 보내는 스냅샷을 모아 둔다.
class Fighter {
  snapshot: Snapshot | undefined;
  camp = { x: 0, y: 0 };
  errors: string[] = [];
  private constructor(readonly id: string, private readonly ws: WebSocket) {
    ws.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (message.type === 'error') this.errors.push(String(message.reason));
      if (message.type !== 'snapshot') return;
      this.snapshot = message;
      if (message.map) this.camp = { x: message.map.campX, y: message.map.campY };
    });
  }

  static async join(request: APIRequestContext, room: string, name: string) {
    const response = await request.post(`/api/rooms/${room}/join`, { data: { name, slots: ['strike', 'parry', 'grab', 'strike'] } });
    expect(response.status(), name).toBe(200);
    const guest = await response.json();
    const ws = new WebSocket(wsUrl());
    await new Promise<void>(resolve => ws.addEventListener('open', () => resolve()));
    const fighter = new Fighter(guest.id, ws);
    fighter.send({ type: 'hello', room: guest.room, token: guest.token });
    await expect.poll(() => fighter.snapshot?.room).toBe(guest.room);
    return fighter;
  }

  send(value: object) { this.ws.send(JSON.stringify(value)); }
  me() { return this.snapshot?.players.find(player => player.id === this.id); }
  async deploy() {
    this.send({ type: 'deploy', ...this.camp });
    await expect.poll(() => this.me()?.state, { timeout: 10000 }).toBe('alive');
  }
  close() { this.ws.close(); }
}

// 조용한 방을 만들고 그 방의 코드를 돌려준다. 만든 사람(화면)은 투입하지 않고 기다린다.
async function openRoom(page: Page, name: string) {
  await page.goto(quietRoom);
  await page.getByLabel('호출명').fill(name);
  await page.locator('#create').click();
  await expect(page.locator('#room-code')).not.toHaveText('------');
  return page.locator('#room-code').innerText();
}

test('a fifth person watches a room of four fighters and cannot deploy, and a fighter cannot yield', async ({ browser, request }) => {
  const host = await browser.newContext();
  const fighters: Fighter[] = [];
  try {
    // 방을 연 사람이 넷과 함께 들어와 있지만 투입하지 않는다. 먼저 투입한 넷이 자리를 갖는다(들어온 차례가 아니다).
    const watcher = await host.newPage();
    const room = await openRoom(watcher, 'Watcher');
    for (const name of ['A', 'B', 'C', 'D']) fighters.push(await Fighter.join(request, room, name));
    for (const fighter of fighters) await fighter.deploy();
    // 다섯째는 구경한다. 명단 머리가 넷과 구경 하나를 가르고, 자리를 가진 넷이 01~04 번호로 먼저 오며 다섯째는 흐리게 뒤에 온다.
    await expect(watcher.locator('#team-count')).toHaveText('4 / 4 · 구경 1');
    await expect(watcher.locator('#roster .member')).toHaveCount(5);
    await expect(watcher.locator('#roster .member').last()).toHaveClass(/watching/);
    await expect(watcher.locator('#roster .member').last()).toContainText('구경 · 자리가 나면 투입');
    await expect(watcher.locator('#roster .member-number')).toHaveText(['01', '02', '03', '04', '—']);
    // 투입 안내가 까닭을 알리고 투입 버튼은 막힌다. 위치는 미리 골라 둘 수 있다.
    await expect(watcher.locator('#deploy-kicker')).toHaveText('SPECTATING');
    await expect(watcher.locator('#deploy-title')).toHaveText('투입 자리가 모두 찼습니다');
    await watcher.getByRole('button', { name: '캠프 선택' }).click();
    await expect(watcher.locator('#deploy')).toBeDisabled();
    await expect(watcher.locator('#deploy')).toHaveText('자리 없음');
    await expect(watcher.locator('#yield')).toBeHidden();

    // 살아서 싸우는 대원은 자리를 내놓지 못한다. 서드파티 클라이언트가 보내도 서버가 까닭과 함께 거절하고, 자리는 그대로다.
    fighters[1].send({ type: 'yield' });
    await expect.poll(() => fighters[1].errors).toEqual(['yield']);
    await expect(watcher.locator('#deploy')).toBeDisabled();
    // 자리 없는 사람이 화면을 거치지 않고 투입을 보내도 서버가 자리가 찼다는 까닭으로 거절한다.
    const sixth = await Fighter.join(request, room, 'F');
    fighters.push(sixth);
    sixth.send({ type: 'deploy', ...sixth.camp });
    await expect.poll(() => sixth.errors).toEqual(['seats']);
    expect(sixth.me()?.state).toBe('waiting');
    expect(sixth.me()?.seat).toBe(0);
    // 자리가 없는 사람의 양보는 아무 일도 하지 않고 오류도 보내지 않는다(이미 양보한 사람의 둘째 누름과 같다, PR #53 2차 리뷰 3).
    // 뒤에 보낸 투입의 거절이 오기 전에 양보의 오류가 오지 않았으면 오지 않은 것이다(같은 제어 통로로 차례대로 온다).
    sixth.send({ type: 'yield' });
    sixth.send({ type: 'deploy', ...sixth.camp });
    await expect.poll(() => sixth.errors).toEqual(['seats', 'seats']);
    await expect(watcher.locator('#team-count')).toHaveText('4 / 4 · 구경 2');
  } finally {
    for (const fighter of fighters) fighter.close();
    await host.close();
  }
});

test('a seat holder waiting to redeploy sees the yield button only while someone watches, and the server answers it', async ({ browser, request }) => {
  const host = await browser.newContext();
  const fighters: Fighter[] = [];
  try {
    // 화면의 대원(Holder)이 자리를 가진 넷 가운데 하나다. 조용한 방에는 적이 없어 쓰러뜨릴 수 없으므로, 착지한 뒤 서버의 스냅샷에서
    // 내 상태만 "쓰러져 기다림"으로 바꿔 그 화면을 띄운다. 서버는 여전히 살아 있는 대원으로 알아 내놓기를 까닭과 함께 거절한다.
    // 쓰러진 대원의 내놓기를 서버가 받는 것과 그 뒤의 자리는 SeatTests가 본다.
    const holder = await host.newPage();
    // 보낸 yield를 센다(더블클릭해도 한 번만 나가는지).
    await holder.addInitScript(() => {
      const sent = { yields: 0 };
      Object.assign(window, { sent });
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.includes('"yield"')) sent.yields++;
        return send.call(this, data);
      };
    });
    const wire = await relay(holder);
    const room = await openRoom(holder, 'Holder');
    await holder.getByRole('button', { name: '캠프 선택' }).click();
    await holder.locator('#deploy').click();
    await expect(holder.locator('#combat-hud')).toBeVisible({ timeout: 10000 });
    await expect(holder.locator('#yield')).toBeHidden();
    for (const name of ['A', 'B', 'C']) fighters.push(await Fighter.join(request, room, name));
    for (const fighter of fighters) await fighter.deploy();
    wire.change = data => ({ ...data, players: data.players.map(player => player.id === data.you ? { ...player, state: 'waiting', actions: [] } : player) });
    await expect(holder.locator('#deploy-panel')).toBeVisible();
    await expect(holder.locator('#deploy-kicker')).toHaveText('REINFORCEMENT');
    // 자리 없는 사람이 아무도 없으면 받을 사람이 없어 양보 버튼을 보이지 않는다. 캠프 선택 옆에 쓸 일 없는 버튼을 두지 않는다(PR #53 리뷰 nit 1).
    await expect(holder.locator('#camp')).toBeVisible();
    await expect(holder.locator('#yield')).toBeHidden();
    await expect(holder.locator('#deploy-description')).not.toContainText('양보');
    // 다섯째(D)가 들어와 구경하면 보인다.
    fighters.push(await Fighter.join(request, room, 'D'));
    await expect(holder.locator('#yield')).toBeVisible();
    // 구경하는 사람(D)이 있으니 양보할 수 있다고 알린다.
    await expect(holder.locator('#deploy-description')).toContainText('구경하는 대원에게 자리를 양보할 수도 있습니다');
    // 더블클릭해도 양보는 한 번만 나간다. 답을 기다리는 동안 버튼을 숨긴다(PR #53 2차 리뷰 3). 서버는 아직 살아 있는 대원으로 알아 까닭과 함께 거절한다.
    await holder.locator('#yield').dblclick();
    await expect(holder.locator('#toast')).toContainText('쓰러져 투입을 기다리는 동안에만 자리를 내놓을 수 있습니다.');
    expect(await holder.evaluate(() => (window as unknown as { sent: { yields: number } }).sent.yields)).toBe(1);
    // 거절되면 버튼이 돌아온다.
    await expect(holder.locator('#yield')).toBeVisible();
    // 투입 중(5초를 세는 중)에는 내놓지 못하므로 양보 버튼을 숨긴다.
    wire.change = data => ({ ...data, players: data.players.map(player => player.id === data.you ? { ...player, state: 'deploying', deploy: 3, actions: [] } : player) });
    await expect(holder.locator('#deploy-kicker')).toHaveText('DEPLOYMENT IN PROGRESS');
    await expect(holder.locator('#yield')).toBeHidden();
  } finally {
    for (const fighter of fighters) fighter.close();
    await host.close();
  }
});

test('a spectator is told when a seat frees, and a second presser for the same seat is told the seats are full', async ({ browser, request }) => {
  const host = await browser.newContext();
  const fighters: Fighter[] = [];
  try {
    const watcher = await host.newPage();
    const wire = await relay(watcher);
    const room = await openRoom(watcher, 'Watcher');
    for (const name of ['A', 'B', 'C', 'D']) fighters.push(await Fighter.join(request, room, name));
    for (const fighter of fighters) await fighter.deploy();
    await expect(watcher.locator('#deploy-title')).toHaveText('투입 자리가 모두 찼습니다');
    await watcher.getByRole('button', { name: '캠프 선택' }).click();
    // 한 자리가 난 것처럼 보인다(서버에서는 여전히 넷이 자리를 가진다). 자리가 났다고 알리고 투입 버튼이 열린다.
    const freed = fighters[0].id;
    wire.change = data => ({ ...data, players: data.players.map(player => player.id === freed ? { ...player, seat: 0, state: 'waiting' } : player) });
    await expect(watcher.locator('#toast')).toContainText('투입 자리가 났습니다 · 먼저 투입하는 대원이 자리를 갖습니다');
    await expect(watcher.locator('#deploy')).toBeEnabled();
    await expect(watcher.locator('#deploy-kicker')).toHaveText('READY TO DEPLOY');
    // 누르지만 그 자리는 이미 다른 사람이 가졌다(서버에서는 찬 자리). 서버가 자리가 찼다는 까닭으로 거절하고 화면이 그대로 알린다.
    await watcher.locator('#deploy').click();
    await expect(watcher.locator('#toast')).toContainText('투입 자리가 모두 찼습니다. 자리가 나면 투입할 수 있습니다.');
    await expect(watcher.locator('#deploy')).toBeEnabled();
    expect(fighters[0].me()?.seat).toBe(1);
  } finally {
    for (const fighter of fighters) fighter.close();
    await host.close();
  }
});

// 화면은 서버 안내의 덧붙임 글자(Match.SeatFreedSuffix)를 찾아 같은 일의 알림을 한 줄 더 띄우지 않는다. 두 글자가 어긋나면 아래 검사의 가짜 안내로는
// 드러나지 않고 실제 화면에서 알림 두 줄이 돌아오므로, 두 파일의 글자가 같은지 본다(PR #53 3차 리뷰 2).
test('the client looks for the same seat notice words the server adds', () => {
  const server = readFileSync(new URL('../../server/Argus.Server/Game/Match.cs', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const serverWords = server.match(/SeatFreedSuffix = "([^"]+)"/)?.[1];
  const clientWords = client.match(/const seatNoticeText = '([^']+)'/)?.[1];
  expect(serverWords).toBeTruthy();
  expect(clientWords).toBe(serverWords);
});

test('a seat freed with the server notice telling spectators to deploy does not add a second notice of the same thing', async ({ browser, request }) => {
  const host = await browser.newContext();
  const fighters: Fighter[] = [];
  try {
    const watcher = await host.newPage();
    const wire = await relay(watcher);
    const room = await openRoom(watcher, 'Watcher');
    for (const name of ['A', 'B', 'C', 'D']) fighters.push(await Fighter.join(request, room, name));
    for (const fighter of fighters) await fighter.deploy();
    await expect(watcher.locator('#deploy-title')).toHaveText('투입 자리가 모두 찼습니다');
    // 한 자리가 나면서 같은 스냅샷에 서버 안내("○○ 투입 자리 양보 · 구경 중인 대원이 투입할 수 있습니다")가 온 것처럼 바꾼다.
    // 화면은 그 안내만 띄우고 "투입 자리가 났습니다"를 한 줄 더 띄우지 않는다(PR #53 2차 리뷰 4).
    const freed = fighters[0].id;
    wire.change = data => ({
      ...data,
      players: data.players.map(player => player.id === freed ? { ...player, seat: 0, state: 'waiting' } : player),
      notices: [...data.notices, { id: 100000, at: data.now, text: 'A 투입 자리 양보 · 구경 중인 대원이 투입할 수 있습니다' }],
    });
    await expect(watcher.locator('#toast')).toContainText('A 투입 자리 양보 · 구경 중인 대원이 투입할 수 있습니다');
    await expect(watcher.locator('#deploy-kicker')).toHaveText('READY TO DEPLOY');
    expect(await watcher.locator('#toast').textContent()).not.toContain('투입 자리가 났습니다');
  } finally {
    for (const fighter of fighters) fighter.close();
    await host.close();
  }
});

test('the squad lobby shows watchers and lets a fifth member into a squad operation of four fighters', async ({ browser, request, baseURL }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  const fighters: Fighter[] = [];
  try {
    const alpha = await first.newPage();
    const room = await openRoom(alpha, 'Alpha');
    const secret = await alpha.evaluate(() => localStorage.getItem('argus-squad'));
    for (const name of ['A', 'B', 'C', 'D']) fighters.push(await Fighter.join(request, room, name));
    for (const fighter of fighters) await fighter.deploy();
    const late = await second.newPage();
    await late.goto(new URL(`/#squad=${secret}`, baseURL).href);
    // 다섯이 든 작전이다. 예전에는 넷이면 가득 참이었다. 이제 자리 넷을 넘는 사람은 구경으로 들어온다.
    await expect(late.locator('#squad-text')).toHaveText(/^분대 작전 \d\d:\d\d · 4\/4명 · 구경 1 · 전투 4$/);
    await late.getByLabel('호출명').fill('Late');
    await late.locator('#create').click();
    await expect(late.locator('#room-code')).toHaveText(room);
    await expect(late.locator('#team-count')).toHaveText('4 / 4 · 구경 2');
    await expect(late.locator('#deploy-title')).toHaveText('투입 자리가 모두 찼습니다');
  } finally {
    for (const fighter of fighters) fighter.close();
    await first.close();
    await second.close();
  }
});
