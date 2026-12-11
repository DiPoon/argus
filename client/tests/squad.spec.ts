import { expect, test, type Browser, type BrowserContext, type Page, type WebSocketRoute } from '@playwright/test';
import { linkReach, squadCopiedNotices } from '../src/invite';
import { newSquadSecret, readSquadLink, squadLink, validSquadSecret, withoutSquadLink } from '../src/squad';
import type { SquadStatus } from '../src/types';
import { quietRoom } from './rooms';
import { relay } from './wire';

// 분대 주소(이슈 #46)다. 링크의 # 뒤에 든 긴 비밀이 분대이고, 로비의 주된 버튼이 "분대의 작전이 있으면 참가, 없으면 시작"이다.
// 지시문이 정한 장면을 실제 서버로 본다. 같은 브라우저의 탭은 분대를 함께 기억하므로(localStorage) 다른 사람은 다른 문맥으로 연다.

// 캠프에 착지하고 1초면 작전이 끝나는 짧은 방이다(서버 설정 Argus:Missions:AllowHandmade가 켜져 있어야 한다).
// 결과 화면과 다음 작전을 실제 서버의 작전 종료로 본다. 스냅샷만 바꿔 끝난 것처럼 보이면 서버의 분대는 그 작전을 아직 진행 중으로 본다.
const briefRoom = '/?layout=brief';

const secretOf = (page: Page) => page.evaluate(() => localStorage.getItem('argus-squad'));
const linkOf = (baseURL: string | undefined, secret: string) => squadLink(new URL(baseURL!).origin, '/', secret);

// 클립보드에 쓴 글을 붙잡는다. 그 문맥의 모든 탭이다.
async function catchCopies(context: BrowserContext) {
  await context.addInitScript(() => {
    const copied: string[] = [];
    Object.assign(window, { copied });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => { copied.push(text); return Promise.resolve(); } } });
  });
}
const copiedBy = (page: Page) => page.evaluate(() => (window as unknown as { copied: string[] }).copied);

// 로비의 주된 버튼으로 분대의 작전에 들어간다(있으면 참가, 없으면 시작). 들어간 방의 코드를 돌려준다.
async function enterSquad(page: Page, name: string) {
  await page.getByLabel('호출명').fill(name);
  await page.locator('#create').click();
  await expect(page.locator('#room-code')).not.toHaveText('------');
  return page.locator('#room-code').innerText();
}

// 방 코드로 참가한다. 분대 주소를 모르는 사람이다.
async function joinByCode(page: Page, code: string, name: string) {
  await page.goto('/');
  await page.getByLabel('호출명').fill(name);
  await page.getByLabel('방 코드').fill(code);
  await page.getByRole('button', { name: '참가', exact: true }).click();
  await expect(page.locator('#room-code')).toHaveText(code);
}

// 첫 스냅샷이 오기 전의 캠프 선택은 아무 일도 하지 않으므로 투입 버튼이 풀릴 때까지 누른다.
async function deployAtCamp(page: Page) {
  await expect(async () => {
    await page.getByRole('button', { name: '캠프 선택' }).click();
    await expect(page.locator('#deploy')).toBeEnabled({ timeout: 500 });
  }).toPass();
  await page.locator('#deploy').click();
}

// 서버의 분대 상태다. 화면과 같은 요청이다.
const statusOf = (page: Page, secret: string) => page.evaluate(async squad => {
  const response = await fetch('/api/squads/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ squad }) });
  return response.json() as Promise<SquadStatus>;
}, secret);

// 그 페이지가 서버에게서 받은 모든 글(HTTP 답과 WebSocket 프레임)이다. 분대 비밀이 새지 않았는지 본다.
function heard(page: Page) {
  const texts: string[] = [];
  page.on('websocket', socket => socket.on('framereceived', frame => texts.push(String(frame.payload))));
  page.on('response', response => { void response.text().then(text => texts.push(text), () => { }); });
  return texts;
}

const newContexts = (browser: Browser, count: number) => Promise.all(Array.from({ length: count }, () => browser.newContext()));

test('a squad secret is 128 random bits after #, and the address gives it back', () => {
  // 난수 16바이트를 base64url로 쓴 22글자다. +와 /는 -와 _로, 끝의 =는 뺀다.
  expect(newSquadSecret(bytes => bytes.map((_, index) => index))).toBe('AAECAwQFBgcICQoLDA0ODw');
  expect(newSquadSecret(bytes => bytes.fill(0xff))).toBe(`${'_'.repeat(21)}w`);
  expect(newSquadSecret(bytes => bytes.fill(0xfb))).toBe('-_v7-_v7-_v7-_v7-_v7-w');
  const made = new Set(Array.from({ length: 50 }, () => newSquadSecret()));
  expect(made.size).toBe(50);
  for (const secret of made) expect(validSquadSecret(secret), secret).toBe(true);
  // 링크는 출처와 경로에 #squad=비밀이다. # 뒤는 브라우저가 서버로 보내지 않는다.
  const secret = 'AAECAwQFBgcICQoLDA0ODw';
  expect(squadLink('https://argus.example', '/', secret)).toBe(`https://argus.example/#squad=${secret}`);
  expect(readSquadLink(`#squad=${secret}`)).toEqual({ secret, malformed: false });
  expect(readSquadLink(`#squad=%20${secret}%20`)).toEqual({ secret, malformed: false });
  expect(readSquadLink('')).toEqual({ malformed: false });
  expect(readSquadLink('#top')).toEqual({ malformed: false });
  // 짧거나(서버는 22글자부터 받는다), 길거나(64글자까지), base64url 밖의 글자가 든 비밀은 모양이 틀린 링크다.
  for (const bad of ['#squad=', '#squad=short', `#squad=${'a'.repeat(21)}`, `#squad=${'a'.repeat(65)}`, `#squad=${secret}!`, `#squad=${secret.slice(0, 21)}+`, `#squad=${secret}%3D`]) {
    expect(readSquadLink(bad), bad).toEqual({ malformed: true });
  }
  expect(readSquadLink(`#squad=${'a'.repeat(64)}`)).toEqual({ secret: 'a'.repeat(64), malformed: false });
  // 읽은 뒤에는 주소창에서 뺀다. 다른 인자는 남는다.
  expect(withoutSquadLink(`https://argus.example/?layout=quiet#squad=${secret}`)).toBe('https://argus.example/?layout=quiet');
  expect(withoutSquadLink(`https://argus.example/#squad=${secret}`)).toBe('https://argus.example/');
});

test('the first operation makes the squad, its copied link brings a friend in with one press, and a later visit shows the squad operation', async ({ browser, baseURL }) => {
  const [first, second] = await newContexts(browser, 2);
  await catchCopies(first);
  await catchCopies(second);
  try {
    // 분대를 기억하지 않는 브라우저다. PC 로비에는 분대 줄이 없고 주된 버튼은 새 작전 시작이다.
    const alpha = await first.newPage();
    await alpha.goto(quietRoom);
    expect(await secretOf(alpha)).toBeNull();
    await expect(alpha.locator('#squad-status')).toBeHidden();
    await expect(alpha.locator('#create')).toHaveText('새 작전 시작 ↗');
    await expect(alpha.locator('#new-squad')).toBeHidden();
    // 첫 작전을 시작하면 분대가 생긴다. 초대 링크 복사는 그 분대의 링크다.
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    expect(validSquadSecret(secret)).toBe(true);
    await deployAtCamp(alpha);
    await alpha.getByRole('button', { name: /초대 링크 복사/ }).click();
    const link = linkOf(baseURL, secret);
    await expect.poll(() => copiedBy(alpha)).toEqual([link]);
    await expect(alpha.locator('#toast div').filter({ hasText: '링크를 복사' })).toHaveText(squadCopiedNotices[linkReach(new URL(baseURL!).hostname)]);

    // 받은 사람이 링크를 연다. 분대를 기억하고 주소창에서 비밀을 뺀다. 로비는 분대의 작전(경과 시간, 인원, 싸우는 대원)을 보인다.
    const bravo = await second.newPage();
    await bravo.goto(link);
    await expect(bravo.locator('#lobby')).toBeVisible();
    expect(new URL(bravo.url()).hash).toBe('');
    expect(await secretOf(bravo)).toBe(secret);
    await expect(bravo.locator('#squad-text')).toHaveText(/^분대 작전 \d\d:\d\d · 1\/4명 · 전투 1$/);
    await expect(bravo.locator('#create')).toHaveText('분대 작전에 참가 ↗');
    await expect(bravo.locator('#squad-rejoin')).toBeHidden();
    // 다른 탭(같은 브라우저)도 같은 분대를 본다. 링크 없이 맨 주소로 다시 와도 분대의 작전이다.
    const later = await second.newPage();
    await later.goto('/');
    await expect(later.locator('#squad-text')).toHaveText(/^분대 작전 \d\d:\d\d · 1\/4명 · 전투 1$/);
    // 한 번 누르면 그 작전에 들어가 투입 자리를 고른다. 시작한 사람은 아무것도 누르지 않았다.
    expect(await enterSquad(bravo, 'Bravo')).toBe(room);
    await expect(bravo.locator('#team-count')).toHaveText('2 / 4');
    await expect(alpha.locator('#team-count')).toHaveText('2 / 4');
    await expect(alpha.locator('#roster')).toContainText('Bravo');
    await deployAtCamp(bravo);
    await expect(bravo.locator('#deploy-panel')).toBeHidden({ timeout: 10000 });
    // 로비에 남은 탭은 5초마다 다시 물어 늘어난 인원을 보인다.
    await expect(later.locator('#squad-text')).toHaveText(/^분대 작전 \d\d:\d\d · 2\/4명 · 전투 2$/, { timeout: 12000 });
    // 들어간 사람도 같은 분대 링크를 복사한다. 다시 나눌 필요가 없다.
    await bravo.getByRole('button', { name: /초대 링크 복사/ }).click();
    await expect.poll(() => copiedBy(bravo)).toEqual([link]);
  } finally { await first.close(); await second.close(); }
});

test('when a squad operation ends, one press starts the next, squad members follow with one press, and a member by room code follows without the squad link', async ({ browser, baseURL }) => {
  // 브라우저 넷이 작전 둘을 지나므로 오래 걸린다. CPU를 한 코어로 묶은 기계에서 90초를 넘겼다(2026-12-03).
  test.slow();
  const [first, second, third, fourth] = await newContexts(browser, 4);
  await catchCopies(third);
  try {
    const alpha = await first.newPage();
    const wire = await relay(alpha);
    await alpha.goto(briefRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    // 분대원 둘은 분대 링크로, 하나는 방 코드로 들어온다. 셋은 투입하지 않고 기다린다.
    const bravo = await second.newPage();
    await bravo.goto(linkOf(baseURL, secret));
    expect(await enterSquad(bravo, 'Bravo')).toBe(room);
    const delta = await fourth.newPage();
    await delta.goto(linkOf(baseURL, secret));
    expect(await enterSquad(delta, 'Delta')).toBe(room);
    // 방 코드로 들어오는 사람은 자기 분대가 따로 있다(전에 다른 분대 링크를 받았다). 그 분대는 그대로이고 이 분대의 비밀을 받지 않는다.
    const charlie = await third.newPage();
    const charlieHeard = heard(charlie);
    const own = newSquadSecret();
    await charlie.goto(linkOf(baseURL, own));
    await expect(charlie.locator('#squad-text')).toHaveText('내 분대 · 진행 중인 작전 없음');
    await joinByCode(charlie, room, 'Charlie');
    await expect(alpha.locator('#team-count')).toHaveText('4 / 4');
    await expect.poll(() => wire.player?.slots.length).toBe(4);
    const slots = wire.player!.slots;

    // 시작한 사람이 캠프에 착지하면 작전이 끝난다(짧은 방). 모두 결과 화면을 본다.
    await deployAtCamp(alpha);
    for (const page of [alpha, bravo, charlie, delta]) await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });
    // 분대 링크로 들어온 사람은 곧바로 다음 작전을 시작하거나, 로비로 가서 장비를 바꾼다. 방 코드로 들어온 사람은 예전처럼 로비로 간다.
    for (const page of [alpha, bravo, delta]) {
      await expect(page.locator('#again')).toHaveText('다음 작전 시작 ↗');
      await expect(page.locator('#result-lobby')).toBeVisible();
      await expect(page.locator('#result-next')).toBeHidden();
    }
    await expect(charlie.locator('#again')).toHaveText('다음 작전 준비 ↗');
    await expect(charlie.locator('#result-lobby')).toBeHidden();
    // 끝난 작전은 분대의 작전이 아니다.
    expect((await statusOf(alpha, secret)).operation).toBeNull();

    // 한 사람이 한 번 눌러 다음 작전을 시작한다. 호출명과 장비는 그대로다.
    await alpha.locator('#again').click();
    await expect(alpha.locator('#room-code')).not.toHaveText('------');
    const next = await alpha.locator('#room-code').innerText();
    expect(next).not.toBe(room);
    await expect(alpha.locator('#roster')).toContainText('Alpha');
    await expect.poll(() => wire.snapshot?.room).toBe(next);
    expect(wire.player!.slots).toEqual(slots);
    // 남은 사람의 결과 화면에 알린다. 끌고 가지 않고, 한 번 누르면 들어간다. 다시 나눌 것은 없다.
    for (const page of [bravo, charlie, delta]) {
      await expect(page.locator('#result-next')).toHaveText(`분대원이 다음 작전을 시작했습니다 · 방 ${next}`);
      await expect(page.locator('#again')).toHaveText('다음 작전에 합류 ↗');
      await expect(page.locator('#room-code')).toHaveText(room);
    }
    await expect(charlie.locator('#result-lobby')).toBeVisible();
    await bravo.locator('#again').click();
    await expect(bravo.locator('#room-code')).toHaveText(next);
    await expect(bravo.locator('#roster')).toContainText('Bravo');
    await charlie.locator('#again').click();
    await expect(charlie.locator('#room-code')).toHaveText(next);
    // 장비를 바꾸려는 사람은 로비를 거친다. 로비도 분대의 다음 작전을 보이고, 한 번 누르면 같은 작전이다.
    await delta.locator('#result-lobby').click();
    await expect(delta.locator('#lobby')).toBeVisible();
    await expect(delta.locator('#squad-text')).toHaveText(/^분대 작전 투입 준비 · 3\/4명$/);
    await expect(delta.locator('#callsign')).toHaveValue('Delta');
    await delta.locator('input[name="free-slot"][value="dash"]').locator('..').click();
    await delta.locator('#create').click();
    await expect(delta.locator('#room-code')).toHaveText(next);
    await expect(alpha.locator('#team-count')).toHaveText('4 / 4');
    await expect(alpha.locator('#roster')).toContainText('자유 대시');

    // 방 코드로 들어온 사람은 분대 링크를 받지 않는다. 이 브라우저는 자기 분대를 그대로 기억하고, 서버가 보낸 어느 글에도 이 분대의 비밀이 없다.
    // 다음 작전의 알림은 받았다(같은 글 묶음에 있다).
    expect(await secretOf(charlie)).toBe(own);
    expect(charlieHeard.some(text => text.includes('"type":"next"'))).toBe(true);
    expect(charlieHeard.filter(text => text.includes(secret))).toEqual([]);
    // 그 사람이 복사하면 방 코드를 실은 초대 링크다. 자기 분대의 링크가 아니다(받은 사람이 이 방이 아니라 그 사람의 분대로 간다).
    await charlie.getByRole('button', { name: /초대 링크 복사/ }).click();
    await expect.poll(() => copiedBy(charlie)).toEqual([new URL(`/?room=${next}`, baseURL).href]);
  } finally { for (const context of [first, second, third, fourth]) await context.close(); }
});

test('a full squad operation tells the member it is full and does not start a second one', async ({ browser, baseURL, request }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(quietRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    // 방 코드로 일곱이 더 들어와 방이 찬다(참가만 하고 접속하지 않은 자리도 15초 동안은 그 사람의 자리다). 투입 자리(넷)를 넘는 사람도
    // 들어와 구경할 수 있으므로(이슈 #47) 가득 참은 방의 인원 상한(8)에서 난다.
    for (const name of ['B', 'C', 'D', 'E', 'F', 'G', 'H']) {
      const response = await request.post(`/api/rooms/${room}/join`, { data: { name, slots: ['strike', 'parry', 'grab', 'strike'] } });
      expect(response.status(), name).toBe(200);
    }
    const late = await second.newPage();
    await late.goto(linkOf(baseURL, secret));
    await expect(late.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 4/4명 · 구경 4 · 가득 참');
    await late.locator('#create').click();
    await expect(late.locator('#lobby-error')).toHaveText('분대의 작전이 가득 찼습니다. 자리가 나면 다시 참가하세요.');
    await expect(late.locator('#lobby')).toBeVisible();
    // 둘째 작전을 만들지 않았다. 분대의 작전은 그대로다.
    expect((await statusOf(late, secret)).operation?.room).toBe(room);
    await expect(alpha.locator('#team-count')).toHaveText('4 / 4 · 구경 4');
  } finally { await first.close(); await second.close(); }
});

test('an operation everyone left shows its time, the main button starts a new one instead, and the old one can still be joined', async ({ page }) => {
  await page.goto(quietRoom);
  const room = await enterSquad(page, 'Alpha');
  const secret = (await secretOf(page))!;
  await deployAtCamp(page);
  // 착지하면 작전 시간이 흐른다(아무도 투입하지 않은 작전과 적는 법이 다르다).
  await expect.poll(async () => (await statusOf(page, secret)).operation?.phase, { timeout: 15000 }).toBe('active');
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  // 아무도 없는 작전이다. 작전 시간이 보이고, 주된 버튼은 새 작전 시작이다. 남은 작전에 들어가는 글 버튼이 따로 있다.
  await expect(page.locator('#squad-text')).toHaveText(/^분대 작전 \d\d:\d\d · 접속한 대원 없음$/);
  await expect(page.locator('#create')).toHaveText('새 작전 시작 ↗');
  await expect(page.locator('#squad-rejoin')).toBeVisible();
  const next = await enterSquad(page, 'Alpha');
  expect(next).not.toBe(room);
  // 그 작전도 두고 나오면 그 작전이 분대의 작전이다. 아무도 투입하지 않은 작전은 작전 시간(첫 착지부터) 대신 투입 준비로 적는다.
  // 남은 작전에 참가를 누르면 그 작전에 들어간다.
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await expect(page.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음');
  await expect(page.locator('#squad-rejoin')).toBeVisible();
  await page.locator('#squad-rejoin').click();
  await expect(page.locator('#room-code')).toHaveText(next);
});

test('leaving a running squad operation and joining it again returns to the same member, even when the operation is full', async ({ browser, baseURL, request }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(quietRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    const bravo = await second.newPage();
    await bravo.goto(linkOf(baseURL, secret));
    expect(await enterSquad(bravo, 'Bravo')).toBe(room);
    await expect(alpha.locator('#team-count')).toHaveText('2 / 4');

    // 나왔다가 다시 누르면 새 대원이 아니라 나왔던 대원으로 돌아간다. 끊긴 몸은 재접속 유예 동안 그 자리에 남아 있다(PR #48 리뷰 3).
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(alpha.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 2/4명');
    await alpha.locator('#create').click();
    await expect(alpha.locator('#room-code')).toHaveText(room);
    await expect(alpha.locator('#toast div').filter({ hasText: '나갔던 대원' })).toHaveText('나갔던 대원으로 돌아왔습니다');
    await expect(bravo.locator('#team-count')).toHaveText('2 / 4');

    // 나와서 훈련에 잠깐 들렀다 와도 같다. 훈련에 들어가며 나온 기록을 지웠을 때는 새 대원이 되어 세 자리를 차지했다(PR #48 16차 리뷰 2).
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    await alpha.locator('#lobby-tutorial').click();
    await expect(alpha.locator('body')).toHaveClass(/\btutorial\b/);
    await alpha.locator('#leave').click();
    await alpha.locator('#create').click();
    await expect(alpha.locator('#room-code')).toHaveText(room);
    await expect(alpha.locator('#team-count')).toHaveText('2 / 4');

    // 나온 지 오래되어(재접속 유예가 거의 끝남) 몸이 곧 빠질 때는 그 토큰을 쓰지 않고 새로 참가한다. 옛 몸은 유예가 끝날 때까지 남는다.
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    await alpha.evaluate(() => {
      const left = JSON.parse(sessionStorage.getItem('argus-left')!) as { at: number };
      sessionStorage.setItem('argus-left', JSON.stringify({ ...left, at: left.at - 115_000 }));
    });
    await alpha.locator('#create').click();
    await expect(alpha.locator('#room-code')).toHaveText(room);
    await expect(bravo.locator('#team-count')).toHaveText('3 / 4');

    // 한 자리를 방 코드로 더 채워 네 자리가 찼다. 방금 나온 사람의 로비는 가득 참이 아니라 참가를 보이고, 누르면 자기 몸으로 돌아간다.
    // 새로 참가했다면 120초 동안 "분대의 작전이 가득 찼습니다"였다.
    const filled = await request.post(`/api/rooms/${room}/join`, { data: { name: 'D', slots: ['strike', 'parry', 'grab', 'strike'] } });
    expect(filled.status()).toBe(200);
    await expect(bravo.locator('#team-count')).toHaveText('4 / 4');
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(alpha.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 4/4명');
    await alpha.locator('#create').click();
    await expect(alpha.locator('#room-code')).toHaveText(room);
    await expect(alpha.locator('#lobby-error')).toHaveText('');
    await expect(bravo.locator('#team-count')).toHaveText('4 / 4');
  } finally { await first.close(); await second.close(); }
});

test('a member whose lobby still shows an operation the squad has left joins the squad\'s current one, not the old member there', async ({ browser, baseURL }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(quietRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    const bravo = await second.newPage();
    await bravo.goto(linkOf(baseURL, secret));
    expect(await enterSquad(bravo, 'Bravo')).toBe(room);
    // 둘 다 나온다. 아무도 없는 작전이고, 둘 다 그 작전에 나왔던 대원을 남겨 두었다.
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    await bravo.getByRole('button', { name: /작전에서 나가기/ }).click();
    for (const page of [alpha, bravo]) await expect(page.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음', { timeout: 10000 });
    // B의 로비는 더 묻지 못한다(답을 받지 못한 물음은 아는 상태를 그대로 둔다). 그 사이 A가 아무도 없는 작전을 두고 새 작전을 시작한다.
    await bravo.route('**/api/squads/status', route => route.abort());
    const fresh = await enterSquad(alpha, 'Alpha');
    expect(fresh).not.toBe(room);
    // B의 로비는 아직 옛 작전을 보인다. 남은 작전에 참가를 누르면 옛 작전의 몸으로 돌아가지 않고 분대의 지금 작전에 들어가 A와 만난다.
    // 로비가 본 작전으로 클라이언트가 정했을 때는 아무도 없는 옛 작전에 혼자 들어갔다(PR #48 재리뷰 3).
    await expect(bravo.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음');
    await bravo.locator('#squad-rejoin').click();
    await expect(bravo.locator('#room-code')).toHaveText(fresh);
    await expect(alpha.locator('#team-count')).toHaveText('2 / 4');
    await expect(bravo.locator('#toast div').filter({ hasText: '나갔던 대원' })).toHaveCount(0);
  } finally { await first.close(); await second.close(); }
});

test('a squad link pasted into an open tab switches the squad at once and leaves the address bar, without pulling the tab out of its operation', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(quietRoom);
    const room = await enterSquad(page, 'Alpha');
    const old = (await secretOf(page))!;
    // 작전 중에 다른 분대의 링크를 주소창에 붙여 넣는다. # 뒤만 바뀌어 페이지를 다시 읽지 않는다(hashchange).
    // 처음 열 때만 읽었을 때는 아무 일도 없고 비밀이 주소창에 남았다(PR #48 재리뷰 2). 작전은 그대로이고, 바뀐 분대는 로비에서 쓴다.
    const other = newSquadSecret();
    await page.evaluate(secret => { location.hash = `squad=${secret}`; }, other);
    await expect(page.locator('#toast div').filter({ hasText: '받은 링크의 분대로' })).toHaveText('받은 링크의 분대로 바꿨습니다 · 로비에서 시작하는 작전부터');
    expect(await secretOf(page)).toBe(other);
    expect(new URL(page.url()).hash).toBe('');
    await expect(page.locator('#operation')).toBeVisible();
    await expect(page.locator('#room-code')).toHaveText(room);
    await page.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(page.locator('#squad-text')).toHaveText('내 분대 · 진행 중인 작전 없음');

    // 로비에서 옛 분대의 링크를 붙여 넣으면 다음 물음(5초)을 기다리지 않고 곧바로 그 분대를 묻는다.
    const asked = page.waitForRequest(request => request.url().endsWith('/api/squads/status') && JSON.parse(request.postData() ?? '{}').squad === old, { timeout: 2500 });
    await page.evaluate(secret => { location.hash = `squad=${secret}`; }, old);
    await expect(page.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
    await asked;
    expect(await secretOf(page)).toBe(old);
    expect(new URL(page.url()).hash).toBe('');
    await expect(page.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음', { timeout: 10000 });
    await expect(page.locator('#squad-rejoin')).toBeVisible();

    // 모양이 틀린 링크는 알리고 주소에서 뺀다. 기억하던 분대는 그대로다.
    await page.evaluate(() => { location.hash = 'squad=short'; });
    await expect(page.locator('#link-error')).toHaveText('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
    expect(new URL(page.url()).hash).toBe('');
    expect(await secretOf(page)).toBe(old);
  } finally { await context.close(); }
});

test('a tab that returns to its operation from a malformed squad link still says the link is wrong', async ({ page }) => {
  await page.goto(quietRoom);
  const room = await enterSquad(page, 'Alpha');
  const secret = (await secretOf(page))!;
  // 메신저가 잘라 버린 분대 링크를 같은 탭에서 연다. 복구 정보가 있으니 작전으로 돌아가는데, 링크가 틀렸다는 것도 알린다.
  // 알리지 않았을 때는 링크가 주소창에서 말없이 사라져 받은 사람이 분대에 든 줄 알았다(PR #48 10차 리뷰 1).
  await page.goto('/#squad=short');
  await expect(page.locator('#room-code')).toHaveText(room);
  await expect(page.locator('#toast div').filter({ hasText: '분대 링크' })).toHaveText('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
  expect(new URL(page.url()).hash).toBe('');
  expect(await secretOf(page)).toBe(secret);
});

test('a squad link pasted while the lobby waits for an entry says the operation is the squad of the press', async ({ browser, baseURL }) => {
  const context = await browser.newContext();
  await catchCopies(context);
  try {
    const page = await context.newPage();
    await page.goto(quietRoom);
    await page.getByLabel('호출명').fill('Alpha');
    // 느린 망에서 새 작전 시작을 누르고 답을 기다린다. 요청을 붙잡아 둔다.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/squads/enter', async route => { await held; await route.continue(); });
    const sent = page.waitForRequest('**/api/squads/enter');
    await page.locator('#create').click();
    const request = await sent;
    const pressed = JSON.parse(request.postData() ?? '{}').squad as string;
    expect(await secretOf(page)).toBe(pressed);
    // 그 사이에 친구의 분대 링크를 주소창에 붙여 넣는다. 로비는 바꿨다고 알린다.
    const friend = newSquadSecret();
    await page.evaluate(secret => { location.hash = `squad=${secret}`; }, friend);
    await expect(page.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
    // 요청은 누른 때의 분대로 나갔으므로 그 분대의 작전에 든다. 작전 화면에서 그렇다고 알린다. 알리지 않았을 때는 바꿨다는 안내 뒤에 옛 분대의
    // 작전에 말없이 들어갔고, 초대 링크 복사도 옛 분대 주소였다(PR #48 10차 리뷰 2).
    release();
    await expect(page.locator('#room-code')).not.toHaveText('------');
    await expect(page.locator('#toast div').filter({ hasText: '들어가는 사이' })).toHaveText('들어가는 사이 분대가 바뀌었습니다 · 로비에서 시작하는 작전부터');
    await page.getByRole('button', { name: /초대 링크 복사/ }).click();
    await expect.poll(() => copiedBy(page)).toEqual([linkOf(baseURL, pressed)]);
    expect(await secretOf(page)).toBe(friend);
  } finally { await context.close(); }
});

test('going back to a squad operation by its room code returns to the same member and keeps it the squad\'s room', async ({ browser, baseURL }) => {
  const context = await browser.newContext();
  await catchCopies(context);
  try {
    const page = await context.newPage();
    await page.goto(quietRoom);
    const room = await enterSquad(page, 'Alpha');
    const secret = (await secretOf(page))!;
    // 나가기로 나오면 서버가 떠난 것으로 센다. 로비는 모두 떠난 작전을 보인다.
    await page.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(page.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음');
    // 방 코드를 쳐서 돌아간다. 서버가 나왔던 대원을 돌려주고, 곧바로 있는 대원으로 센다(PR #48 3차 리뷰 1).
    await page.getByLabel('방 코드').fill(room);
    await page.getByRole('button', { name: '참가', exact: true }).click();
    await expect(page.locator('#room-code')).toHaveText(room);
    await expect(page.locator('#toast div').filter({ hasText: '나갔던 대원' })).toHaveText('나갔던 대원으로 돌아왔습니다');
    await expect(page.locator('#team-count')).toHaveText('1 / 4');
    // 분대 주소로 들어갔던 방이라는 표시를 되살린다. 초대 링크 복사는 방 코드 링크가 아니라 분대 주소다(3차 리뷰 4).
    await page.getByRole('button', { name: /초대 링크 복사/ }).click();
    await expect.poll(() => copiedBy(page)).toEqual([linkOf(baseURL, secret)]);
  } finally { await context.close(); }
});

test('a member going back before deploying takes the loadout chosen in the lobby, and one who has deployed keeps theirs', async ({ page, baseURL }) => {
  // 작전에 네 번 들어가고 착지까지 기다리므로 오래 걸린다.
  test.slow();
  await page.goto(quietRoom);
  const room = await enterSquad(page, 'Alpha');
  const secret = (await secretOf(page))!;
  const choose = (skill: string) => page.locator(`label:has(input[name="free-slot"][value="${skill}"])`).click();
  const notice = page.locator('#toast div').filter({ hasText: '나갔던 대원' });
  const gear = page.locator('.member.self .roster-loadout');
  await expect(gear).toContainText('자유 근접 타격');
  // 투입하기 전에 장비를 잘못 고른 것을 알아챘다. 작전 화면에는 바꾸는 곳이 없어 나가서 바꾸고 돌아온다. 새 장비다.
  // 서버가 요청의 장비를 버렸을 때는 잘못 고른 장비로 싸우거나 2분 가까이 기다려야 했다(PR #48 11차 리뷰 3).
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await choose('dash');
  await page.locator('#squad-rejoin').click();
  await expect(page.locator('#room-code')).toHaveText(room);
  await expect(notice).toHaveText('나갔던 대원으로 돌아왔습니다');
  await expect(gear).toContainText('자유 대시');
  await expect(page.locator('#team-count')).toHaveText('1 / 4');
  // 나와서 로비를 새로 고치고 손대지 않은 채 돌아간다. 로비가 이 탭의 입력을 기억해 같은 장비다. 처음 값으로 돌아갔을 때는 그 기본 장비가
  // 새로 고른 장비인 것처럼 자기 장비를 덮었다(12차 리뷰 2).
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await page.reload();
  await expect(page.locator('#callsign')).toHaveValue('Alpha');
  await page.locator('#squad-rejoin').click();
  await expect(page.locator('#room-code')).toHaveText(room);
  await expect(gear).toContainText('자유 대시');
  // 작전 중인 탭을 분대 링크로 다시 열어 돌아가도 같다.
  await page.goto(linkOf(baseURL, secret));
  await page.locator('#create').click();
  await expect(page.locator('#room-code')).toHaveText(room);
  await expect(gear).toContainText('자유 대시');
  await expect(page.locator('#team-count')).toHaveText('1 / 4');
  // 투입한 뒤에는 서버가 장비를 받지 않는다. 돌아오면 장비가 그대로라고 알린다. 로비에서 고친 칸은 다음 작전에 쓰도록 그대로 둔다.
  await deployAtCamp(page);
  await expect(page.locator('.member.self .alive-dot')).toBeAttached({ timeout: 15000 });
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await choose('spin');
  await page.locator('#squad-rejoin').click();
  await expect(page.locator('#room-code')).toHaveText(room);
  await expect(notice).toHaveText('나갔던 대원으로 돌아왔습니다 · 장비는 그대로입니다');
  await expect(gear).toContainText('자유 대시');
  await expect(page.locator('input[name="free-slot"][value="spin"]')).toBeChecked();
  // 다음 작전에 쓰려고 고친 칸은 새로 고쳐도 남는다.
  await page.reload();
  await expect(gear).toContainText('자유 대시');
  await expect(page.locator('input[name="free-slot"][value="spin"]')).toBeChecked();
});

test('after a reload in an operation, the next one from the result screen keeps the callsign and loadout', async ({ page }) => {
  const state = await fakeEndWithNext(page);
  await page.goto(quietRoom);
  await page.locator('label:has(input[name="slot-2"][value="spinblock"])').click();
  await page.locator('label:has(input[name="free-slot"][value="dash"])').click();
  const room = await enterSquad(page, '갑');
  // 작전 중에 페이지를 다시 읽는다(휴대폰에서 화면을 껐다 켬). 같은 대원으로 돌아오지만 로비의 입력란은 처음 값으로 돌아갔다.
  await page.reload();
  await expect(page.locator('#room-code')).toHaveText(room);
  await expect(page.locator('#roster')).toContainText('갑');
  state.ending = true;
  await expect(page.locator('#again')).toHaveText('다음 작전에 합류 ↗');
  // 다음 작전도 같은 호출명과 장비로 들어간다. 입력란의 처음 값으로 들어갔을 때는 "대원"과 기본 장비였다(PR #48 11차 리뷰 2).
  await page.route('**/api/squads/enter', route => route.fulfill({ status: 409, json: { error: '분대의 작전이 가득 찼습니다.' } }));
  const sent = page.waitForRequest('**/api/squads/enter');
  await page.locator('#again').click();
  const body = JSON.parse((await sent).postData()!) as { name: string; slots: string[] };
  expect({ name: body.name, slots: body.slots }).toEqual({ name: '갑', slots: ['strike', 'spinblock', 'grab', 'dash'] });
  // 들어가지 못해 로비에 남아도 로비가 그 값을 보인다.
  await expect(page.locator('#lobby-error')).toHaveText('분대의 작전이 가득 찼습니다.');
  await expect(page.locator('#callsign')).toHaveValue('갑');
  await expect(page.locator('input[name="free-slot"][value="dash"]')).toBeChecked();
});

for (const [name, welcome] of [['the lobby opens', false], ['the welcome is skipped', true]] as const) {
  test(`when ${name}, the main button stays closed until the first squad status arrives`, async ({ browser }) => {
    // 첫 방문 화면은 훈련을 마치지 않은 브라우저다(빈 저장소).
    const context = await browser.newContext(welcome ? { storageState: { cookies: [], origins: [] } } : {});
    try {
      const page = await context.newPage();
      await page.addInitScript(secret => localStorage.setItem('argus-squad', secret), newSquadSecret());
      // 분대의 작전은 모두 나가기로 떠난 작전이고, 느린 망이라 상태의 첫 답이 늦다.
      let answer!: () => void;
      const held = new Promise<void>(resolve => { answer = resolve; });
      const operation = { room: 'ABCDEF', players: 1, present: 0, fighting: 0, maxPlayers: 8, seated: 1, seats: 4, phase: 'active', elapsed: 12 };
      await page.route('**/api/squads/status', async route => { await held; await route.fulfill({ json: { operation } }); });
      await page.route('**/api/squads/enter', route => route.fulfill({ status: 409, json: { error: '시험' } }));
      await page.goto('/');
      if (welcome) await page.locator('#tutorial-skip').click();
      // 답이 오기 전에는 누를 수 없고, 묻는 중이라고 보인다. 눌렸을 때는 replace 없이 나가, 떠난 몸만 선 작전에 혼자 들거나 409였다(PR #48 11차 리뷰 1).
      await expect(page.locator('#create')).toBeDisabled({ timeout: 2000 });
      await expect(page.locator('#squad-status')).toBeVisible();
      await expect(page.locator('#squad-text')).toHaveText('내 분대 · 작전 확인 중', { timeout: 1000 });
      answer();
      await expect(page.locator('#squad-text')).toHaveText('분대 작전 00:12 · 접속한 대원 없음');
      const sent = page.waitForRequest('**/api/squads/enter');
      await page.locator('#create').click();
      expect(JSON.parse((await sent).postData()!).replace).toBe('ABCDEF');
    } finally { await context.close(); }
  });
}

test('a tab that reloads before the answer of going back to its own member still gets back to that member', async ({ page, baseURL }) => {
  await page.goto(quietRoom);
  const room = await enterSquad(page, 'Alpha');
  const secret = (await secretOf(page))!;
  // 작전 중인 탭에서 분대 링크를 다시 연다. 이 탭의 복구 정보가 있어도 로비가 분대의 작전을 보이고, 주된 버튼은 같은 대원으로 돌아간다.
  await page.goto(linkOf(baseURL, secret));
  await expect(page.locator('#create')).toBeEnabled();
  // 누르면 서버는 같은 대원을 돌려주며 토큰을 새로 낸다. 그 답이 망에서 사라진다(요청은 서버에 닿고 답만 페이지에 오지 않는다).
  let answered = false;
  await page.route('**/api/squads/enter', async route => { await route.fetch(); answered = true; await route.abort(); });
  await page.locator('#create').click();
  await expect.poll(() => answered).toBe(true);
  // 새로 고치면 복구 정보의 옛 토큰으로 저절로 접속한다. 서버가 그 토큰을 받지 않았을 때는 1008로 닫혀 복구 정보를 지웠고, 몸은 재접속 유예
  // 동안 자리를 차지한 채 남았다(PR #48 9차 리뷰 1).
  await page.unroute('**/api/squads/enter');
  await page.reload();
  await expect(page.locator('#room-code')).toHaveText(room);
  await expect(page.locator('#team-count')).toHaveText('1 / 4');
  await expect(page.locator('#lobby-error')).toHaveText('');
});

test('an operation everyone left that is still full of their members says it is full and hides joining it', async ({ page, baseURL }) => {
  // 여덟이 모두 나가기로 떠났고, 떠난 몸 여덟이 재접속 유예 동안 방의 인원 상한을 차지한다(이슈 #47부터 가득 참은 방의 인원 상한 8에서 난다).
  // 서버의 답을 이렇게 바꿔 화면만 본다.
  const operation = { room: 'ABCDEF', players: 8, present: 0, fighting: 0, maxPlayers: 8, seated: 4, seats: 4, phase: 'active', elapsed: 83.4 };
  await page.route('**/api/squads/status', route => route.fulfill({ json: { operation } }));
  await page.goto(linkOf(baseURL, newSquadSecret()));
  // 그 작전에 자기 몸이 없는 사람에게는 남은 작전에 참가를 보이지 않는다. 누르면 늘 가득 참(409)이었다(PR #48 3차 리뷰 3).
  await expect(page.locator('#squad-text')).toHaveText('분대 작전 01:23 · 4/4명 · 구경 4 · 가득 참');
  await expect(page.locator('#squad-rejoin')).toBeHidden();
  await expect(page.locator('#create')).toHaveText('새 작전 시작 ↗');
  // 그 작전에서 나왔던 탭은 가득 차 있어도 그 몸으로 돌아가므로 보인다.
  await page.evaluate(() => sessionStorage.setItem('argus-left', JSON.stringify({ guest: { room: 'ABCDEF', id: 'x', token: 'y' }, at: Date.now() })));
  await page.reload();
  await expect(page.locator('#squad-text')).toHaveText('분대 작전 01:23 · 접속한 대원 없음');
  await expect(page.locator('#squad-rejoin')).toBeVisible();
});

test('the next operation on the result screen starts a new one instead of joining one everyone has left', async ({ browser, baseURL }) => {
  // 브라우저 둘이 작전 둘을 지나므로 오래 걸린다.
  test.slow();
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(briefRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    const bravo = await second.newPage();
    await bravo.goto(linkOf(baseURL, secret));
    expect(await enterSquad(bravo, 'Bravo')).toBe(room);
    await deployAtCamp(alpha);
    for (const page of [alpha, bravo]) await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });
    // A가 다음 작전을 시작했다가 장비를 바꾸려고 나가기로 나온다. 그 작전은 모두 떠난 작전이다. B의 결과 화면은 그 작전을 알고 있다.
    await alpha.locator('#again').click();
    await expect(alpha.locator('#room-code')).not.toHaveText('------');
    const next = await alpha.locator('#room-code').innerText();
    expect(next).not.toBe(room);
    await expect(bravo.locator('#result-next')).toHaveText(`분대원이 다음 작전을 시작했습니다 · 방 ${next}`);
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(alpha.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음');
    // B가 다음 작전에 합류를 누르면 로비처럼 새 작전을 시작한다. 떠난 몸만 선 그 작전에 혼자 들어가지 않는다(PR #48 4차 리뷰 2).
    await bravo.locator('#again').click();
    await expect.poll(async () => {
      const code = await bravo.locator('#room-code').innerText();
      return code === '------' || code === room ? 'waiting' : code;
    }, { timeout: 15000 }).not.toBe('waiting');
    const fresh = await bravo.locator('#room-code').innerText();
    expect(fresh).not.toBe(next);
    expect((await statusOf(bravo, secret)).operation?.room).toBe(fresh);
  } finally { await first.close(); await second.close(); }
});

test('a member by room code keeps the next operation when going to the lobby from the result screen, and an old code brings them back to the same member', async ({ browser, baseURL }) => {
  // 브라우저 둘이 작전 둘을 지나므로 오래 걸린다.
  test.slow();
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(briefRoom);
    const room = await enterSquad(alpha, 'Alpha');
    // 방 코드로 들어오는 사람은 자기 분대가 따로 있다. 로비의 주된 버튼은 그 분대를 가리킨다.
    const charlie = await second.newPage();
    await charlie.goto(linkOf(baseURL, newSquadSecret()));
    await expect(charlie.locator('#squad-text')).toHaveText('내 분대 · 진행 중인 작전 없음');
    await joinByCode(charlie, room, 'Charlie');
    await deployAtCamp(alpha);
    for (const page of [alpha, charlie]) await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });
    await alpha.locator('#again').click();
    await expect(alpha.locator('#room-code')).not.toHaveText('------');
    const next = await alpha.locator('#room-code').innerText();
    await expect(charlie.locator('#result-next')).toHaveText(`분대원이 다음 작전을 시작했습니다 · 방 ${next}`);
    // 장비를 바꾸려고 로비로 간다. 로비는 받은 다음 작전의 참가를 앞세운다. 남기지 않았을 때는 그 방으로 갈 길이 없었다(PR #48 5차 리뷰 2).
    await charlie.locator('#result-lobby').click();
    await expect(charlie.locator('#lobby')).toHaveClass(/\binvited\b/);
    await expect(charlie.locator('#join')).toHaveText(`${next} 방에 참가 ↗`);
    await charlie.locator('#join').click();
    await expect(charlie.locator('#room-code')).toHaveText(next);
    await expect(alpha.locator('#team-count')).toHaveText('2 / 4');
    // 그 작전에서 나가기로 나온 뒤, 끝난 작전의 옛 코드로 다시 참가한다. 서버가 분대의 지금 작전으로 옮기고, 거기 남긴 자기 대원으로 돌아간다.
    // 새 대원이 되면 한 사람이 두 자리를 차지했다(5차 리뷰 3).
    await charlie.getByRole('button', { name: /작전에서 나가기/ }).click();
    await charlie.getByLabel('방 코드').fill(room);
    await charlie.getByRole('button', { name: '참가', exact: true }).click();
    await expect(charlie.locator('#room-code')).toHaveText(next);
    await expect(charlie.locator('#toast div').filter({ hasText: '나갔던 대원' })).toHaveText('나갔던 대원으로 돌아왔습니다');
    await expect(charlie.locator('#toast div').filter({ hasText: '옮겨 간' })).toHaveText(`분대가 옮겨 간 작전 ${next}에 들어왔습니다`);
    await expect(alpha.locator('#team-count')).toHaveText('2 / 4');
  } finally { await first.close(); await second.close(); }
});

test('a member by room code whose join to the next operation fails keeps that room code in the lobby', async ({ browser }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(quietRoom);
    const room = await enterSquad(alpha, 'Alpha');
    // 방 코드로 들어온 사람이다. 작전을 실제로 끝내지 않고 스냅샷을 작전 종료로 바꾸고, 분대원이 다음 작전을 시작했다는 알림을 넣는다.
    const charlie = await second.newPage();
    let ending = false;
    let told = false;
    await charlie.routeWebSocket(/\/ws$/, ws => {
      const server = ws.connectToServer();
      server.onMessage(message => {
        if (ending && typeof message === 'string') {
          const data = JSON.parse(message);
          if (data.type === 'snapshot') message = JSON.stringify({ ...data, phase: 'ended', result: 'success' });
          ws.send(message);
          if (!told) { told = true; ws.send(JSON.stringify({ type: 'next', room: 'ZZZZZ2' })); }
          return;
        }
        ws.send(message);
      });
    });
    await joinByCode(charlie, room, 'Charlie');
    ending = true;
    await expect(charlie.locator('#result-next')).toHaveText('분대원이 다음 작전을 시작했습니다 · 방 ZZZZZ2');
    // 그 작전은 그 사이에 가득 찼다. 참가가 409로 실패해도 받은 방 코드는 로비의 입력란에 남아, 자리가 나면 다시 누를 수 있다(PR #48 7차 리뷰 3).
    await charlie.route('**/api/rooms/ZZZZZ2/join', route => route.fulfill({ status: 409, json: { error: '들어갈 수 없는 방입니다.' } }));
    await charlie.locator('#again').click();
    await expect(charlie.locator('#lobby')).toBeVisible();
    await expect(charlie.locator('#lobby-error')).toHaveText('들어갈 수 없는 방입니다.');
    await expect(charlie.locator('#room-input')).toHaveValue('ZZZZZ2');
  } finally { await first.close(); await second.close(); }
});

test('leaving while the connection is down still tells the server, so the operation counts as everyone left', async ({ page }) => {
  // 페이지와 서버 사이의 WebSocket을 가운데서 잇다가 끊는다. 끊은 뒤의 재접속은 받지 않는다.
  let down = false;
  let live: { page: WebSocketRoute; server: WebSocketRoute } | undefined;
  await page.routeWebSocket(/\/ws$/, ws => {
    if (down) { void ws.close({ code: 4000, reason: 'down' }); return; }
    live = { page: ws, server: ws.connectToServer() };
  });
  await page.goto(quietRoom);
  const room = await enterSquad(page, 'Alpha');
  const secret = (await secretOf(page))!;
  await expect.poll(() => live !== undefined).toBe(true);
  // 망이 끊긴다. 서버는 나가기 알림 없이 연결이 닫힌 것을 보므로 떠난 대원으로 치지 않는다.
  down = true;
  const droppedAt = await page.evaluate(() => Date.now());
  await live!.server.close();
  await live!.page.close({ code: 4000, reason: 'down' });
  await expect(page.locator('#toast div').filter({ hasText: '연결을 복구' })).toBeVisible();
  await expect.poll(async () => (await statusOf(page, secret)).operation?.present).toBe(1);
  // 재접속을 기다리는 동안 나가기를 누르면 leave 메시지를 보낼 연결이 없으므로 HTTP로 알린다(PR #48 4차 리뷰 3).
  const told = page.waitForRequest(request => request.url().endsWith(`/api/rooms/${room}/leave`));
  // 나간 기록은 나가기를 누른 때가 아니라 연결이 끊긴 때부터 센다. 서버의 재접속 유예가 그때부터다(8차 리뷰 2).
  await page.waitForTimeout(2000);
  const clickedAt = await page.evaluate(() => Date.now());
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await told;
  await expect(page.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음');
  const left = await page.evaluate(() => JSON.parse(sessionStorage.getItem('argus-left')!) as { at: number });
  expect(left.at).toBeGreaterThanOrEqual(droppedAt);
  expect(left.at).toBeLessThan(clickedAt - 1000);
});

test('leaving while a dead connection still looks open also tells the server over HTTP', async ({ page }) => {
  // 페이지와 서버 사이의 WebSocket을 가운데서 잇다가, 연결은 연 채 오가는 글만 버린다. 망이 바뀐 휴대폰에서 죽은 연결이 브라우저에 OPEN으로
  // 남은 것과 같다. 그 사이 누른 나가기의 leave 메시지는 서버에 닿지 않는다.
  let dead = false;
  await page.routeWebSocket(/\/ws$/, ws => {
    const server = ws.connectToServer();
    ws.onMessage(message => { if (!dead) server.send(message); });
    server.onMessage(message => { if (!dead) ws.send(message); });
  });
  await page.goto(quietRoom);
  const room = await enterSquad(page, 'Alpha');
  const secret = (await secretOf(page))!;
  await expect.poll(async () => (await statusOf(page, secret)).operation?.present).toBe(1);
  dead = true;
  // 연결 상태와 관계없이 HTTP로도 알린다. 연결이 OPEN일 때 보내지 않았을 때는 그 작전이 재접속 유예 동안 있는 대원 하나로 남았다(PR #48 6차 리뷰 1).
  const told = page.waitForRequest(request => request.url().endsWith(`/api/rooms/${room}/leave`));
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await told;
  await expect(page.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음');
});

test('a squad the browser cannot store replaces the stored one instead of falling back to it', async ({ page, baseURL }) => {
  const old = newSquadSecret();
  await page.goto(linkOf(baseURL, old));
  await expect(page.locator('#squad-text')).toHaveText('내 분대 · 진행 중인 작전 없음');
  // 저장소가 가득 차 분대를 적지 못하게 된다.
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (key === 'argus-squad') throw new DOMException('저장 공간이 가득 찼습니다', 'QuotaExceededError');
      set.call(this, key, value);
    };
  });
  // 받은 다른 분대의 링크를 붙여 넣으면 그 분대를 묻는다. 저장소에 남은 옛 분대로 돌아가지 않는다(PR #48 4차 리뷰 4).
  const fresh = newSquadSecret();
  const asked = page.waitForRequest(request => request.url().endsWith('/api/squads/status') && JSON.parse(request.postData() ?? '{}').squad === fresh, { timeout: 2500 });
  await page.evaluate(secret => { location.hash = `squad=${secret}`; }, fresh);
  await asked;
  await expect(page.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
  expect(await secretOf(page)).toBeNull();
});

// 분대 주소로 들어간 작전을 끝난 것으로 보이게 하고, 분대원이 다음 작전 ZZZZZ2를 시작했다는 알림을 넣는다(실제로 끝내지 않는다).
// 페이지 쪽 연결(route)을 남겨 두어 검사가 그 연결을 닫을 수 있다.
async function fakeEndWithNext(page: Page) {
  const state: { ending: boolean, told: boolean, route?: WebSocketRoute } = { ending: false, told: false };
  await page.routeWebSocket(/\/ws$/, ws => {
    state.route = ws;
    const server = ws.connectToServer();
    server.onMessage(message => {
      if (state.ending && typeof message === 'string') {
        const data = JSON.parse(message);
        if (data.type === 'snapshot') message = JSON.stringify({ ...data, phase: 'ended', result: 'success' });
        ws.send(message);
        if (!state.told) { state.told = true; ws.send(JSON.stringify({ type: 'next', room: 'ZZZZZ2' })); }
        return;
      }
      ws.send(message);
    });
  });
  return state;
}

// 결과 카드의 다음 작전 버튼이 그 글로 바뀐 바로 그때와 0.5초 뒤에, 두 버튼의 가운데를 누르면 무엇이 받는지 적어 둔다(버튼이면 그 id, 카드의 다른
// 곳이면 card). 검사가 밖에서 재면 느린 실행기에서 막는 시간이 지난 뒤일 수 있어 페이지 안에서 잰다.
async function watchResult(page: Page, text: string, mash = false) {
  await page.evaluate(([text, mash]) => {
    const mashed: { press: number, at: number, hit: string }[] = [];
    Object.assign(window, { mashed });
    const result = document.getElementById('result')!, again = document.getElementById('again')!;
    const seen: string[] = [];
    const look = () => {
      for (const id of ['again', 'result-lobby']) {
        const button = document.getElementById(id)!, area = button.getBoundingClientRect();
        const hit = document.elementFromPoint(area.left + area.width / 2, area.top + area.height / 2);
        // 화면 밖이면(null) 누를 수 없다. 휴대폰의 카드는 위쪽 줄 높이(ResizeObserver)를 받기 전의 한순간 버튼이 화면 밖에 있다.
        seen.push(button.contains(hit) ? id : hit === null || result.contains(hit) ? 'card' : 'outside');
      }
    };
    Object.assign(window, { seen, look });
    new MutationObserver((_, observer) => {
      if (result.hidden || !again.textContent!.startsWith(text)) return;
      observer.disconnect();
      const shown = performance.now();
      look();
      window.setTimeout(look, 500);
      // 싸우던 손이 0.15초마다 2.4초까지 다음 작전 버튼 자리를 누른다. 간격을 막음이 늘어나는 0.4초보다 넉넉히 짧게 두어 느린 실행기에서도 이어진다.
      if (mash) for (let press = 300; press <= 2400; press += 150) {
        window.setTimeout(() => {
          const area = again.getBoundingClientRect();
          const where = { clientX: area.left + area.width / 2, clientY: area.top + area.height / 2, bubbles: true };
          const hit = document.elementFromPoint(where.clientX, where.clientY) ?? result;
          mashed.push({ press, at: performance.now() - shown, hit: again.contains(hit) ? 'again' : 'card' });
          hit.dispatchEvent(new PointerEvent('pointerdown', where));
        }, press);
      }
    }).observe(result, { attributes: true, childList: true, subtree: true });
  }, [text, mash] as const);
}
const seenResult = (page: Page) => page.evaluate(() => (window as unknown as { seen: string[] }).seen);

for (const [name, phone] of [['a PC', false], ['a phone', true]] as const) {
  test(`on ${name} the result card takes no press right after it appears, and the notice of a next operation does not move its buttons`, async ({ browser }) => {
    const context = await browser.newContext(phone ? { viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true } : {});
    try {
      const page = await context.newPage();
      const state = await fakeEndWithNext(page);
      // 분대원의 다음 작전은 아직 없다.
      state.told = true;
      await page.goto(quietRoom);
      await enterSquad(page, 'Alpha');
      await watchResult(page, '다음 작전 시작', true);
      state.ending = true;
      // 카드는 싸우던 손 밑에 뜬다. 뜨자마자 받았을 때는 싸우던 누름이 버튼에 떨어져, 결과를 보지 못한 채 분대의 새 작전이 시작되거나 로비로 갔다
      // (PR #48 15차 리뷰 1). 뒤의 지도로 새지도 않는다.
      await expect.poll(() => seenResult(page)).toEqual(['card', 'card', 'card', 'card']);
      // 누름이 이어지는 동안에는 더 막는다(0.8초로 못 박았을 때는 조금 더 연타한 사람이 그대로 걸렸다). 다만 2초까지다.
      const mashed = () => page.evaluate(() => (window as unknown as { mashed: { press: number, at: number, hit: string }[] }).mashed);
      await expect.poll(async () => (await mashed()).length).toBe(15);
      // 느린 기계에서는 누르기로 한 시각(press)보다 늦게 누른다(at). 실제로 누른 시각이 2초 안이고 그때까지 누름 사이가 벌어지지 않았을 때만 막혔어야
      // 한다. 벌어졌으면 막음이 풀린 것이 맞다. 2초 상한 뒤에 누르기로 한 것은 막음을 푸는 타이머보다 뒤에 돌므로 언제 눌렀든 받아야 한다.
      let last = 400;
      for (const { press, at, hit } of await mashed()) {
        if (at - last < 350 && at < 1900) { expect(hit, `${Math.round(at)}ms`).toBe('card'); last = Math.max(last, at); }
        else last = -Infinity;
        if (press >= 2250) expect(hit, `${press}ms`).toBe('again');
      }
      await expect(page.locator('#result')).not.toHaveClass(/\bheld\b/);
      await page.evaluate(() => (window as unknown as { look: () => void }).look());
      expect((await seenResult(page)).slice(4)).toEqual(['again', 'result-lobby']);
      // 분대원이 다음 작전을 시작했다는 줄이 나타나도 버튼은 그 자리다. 줄이 끼어들었을 때는 버튼이 밀려, 로비에서 장비 바꾸기를 누르려던 사람이
      // 합류를 눌렀다(15차 리뷰 3). 분대의 작전은 버튼이 하는 일이 같으므로 누름도 그대로 받는다.
      const places = () => page.evaluate(() => ['again', 'result-lobby'].map(id => {
        const area = document.getElementById(id)!.getBoundingClientRect();
        return { left: area.left, top: area.top, right: area.right, bottom: area.bottom };
      }));
      const before = await places();
      await expect(page.locator('#result-next')).toBeHidden();
      await watchResult(page, '다음 작전에 합류');
      state.route!.send(JSON.stringify({ type: 'next', room: 'ZZZZZ2' }));
      await expect(page.locator('#again')).toHaveText('다음 작전에 합류 ↗');
      await expect(page.locator('#result-next')).toBeVisible();
      await expect.poll(() => seenResult(page)).toEqual(['again', 'result-lobby', 'again', 'result-lobby']);
      expect(await places()).toEqual(before);
      state.route!.send(JSON.stringify({ type: 'next', room: null }));
      await expect(page.locator('#result-next')).toBeHidden();
      expect(await places()).toEqual(before);
      // 나갔다가 들어간 다음 작전의 카드도 막는다.
      await page.locator('#result-lobby').click();
      state.ending = false;
      await enterSquad(page, 'Alpha');
      await watchResult(page, '다음 작전 시작');
      state.ending = true;
      await expect.poll(() => seenResult(page)).toEqual(['card', 'card', 'card', 'card']);
    } finally { await context.close(); }
  });
}

test('after another tab switched squads, going to the lobby from the result screen keeps the next operation to join', async ({ browser, baseURL }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const state = await fakeEndWithNext(page);
    await page.goto(quietRoom);
    await enterSquad(page, 'Alpha');
    state.ending = true;
    await expect(page.locator('#result-next')).toHaveText('분대원이 다음 작전을 시작했습니다 · 방 ZZZZZ2');
    // 같은 브라우저의 다른 탭에서 다른 분대 링크를 열었다. 로비의 주된 버튼은 이제 그 분대를 가리킨다.
    const tab = await context.newPage();
    await tab.goto(linkOf(baseURL, newSquadSecret()));
    await expect(tab.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
    // 장비를 바꾸려고 로비로 간다. 받은 다음 작전의 참가를 앞세운다. 앞세우지 않았을 때는 그 코드가 사라지고 주된 버튼이 다른 분대로 들어갔다(PR #48 8차 리뷰 1).
    await page.locator('#result-lobby').click();
    await expect(page.locator('#lobby')).toHaveClass(/\binvited\b/);
    await expect(page.locator('#join')).toHaveText('ZZZZZ2 방에 참가 ↗');
    // 결과 카드의 다음 작전 줄도 처음 값으로 비웠다(방마다 바뀌는 글, 8차 리뷰 4).
    expect(await page.locator('#result-next').textContent()).toBe('');
    // 이 로비에 분대 링크를 붙여 넣으면 남은 초대를 치우고 그 분대의 작전을 앞세운다. 남겼을 때는 분대를 바꿨다고 알리면서 주된 버튼과 Enter가
    // 초대의 방으로 들어갔다(16차 리뷰 1).
    const pasted = newSquadSecret();
    await page.evaluate(secret => { location.hash = `squad=${secret}`; }, pasted);
    await expect(page.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
    await expect(page.locator('#lobby')).not.toHaveClass(/\binvited\b/);
    await expect(page.locator('#create')).toHaveClass(/\bprimary\b/);
    await expect(page.locator('#create')).toBeEnabled();
    await page.route('**/api/**', route => route.fulfill({ status: 409, json: { error: '시험' } }));
    const sent = page.waitForRequest(request => request.url().endsWith('/enter') || request.url().endsWith('/join'));
    await expect(page.getByLabel('호출명')).toBeFocused();
    await page.keyboard.press('Enter');
    expect(new URL((await sent).url()).pathname).toBe('/api/squads/enter');
    expect((JSON.parse((await sent).postData()!) as { squad: string }).squad).toBe(pasted);
  } finally { await context.close(); }
});

test('after another tab switched squads, a failed next operation from the result screen leaves the next operation to join', async ({ browser, baseURL }) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const state = await fakeEndWithNext(page);
    await page.goto(quietRoom);
    await enterSquad(page, 'Alpha');
    state.ending = true;
    await expect(page.locator('#result-next')).toHaveText('분대원이 다음 작전을 시작했습니다 · 방 ZZZZZ2');
    const tab = await context.newPage();
    await tab.goto(linkOf(baseURL, newSquadSecret()));
    await expect(tab.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
    // 이 방의 분대로 다음 작전에 들어가려다 가득 차 실패한다. 로비에 남는데, 받은 다음 작전의 참가가 앞에 있다(8차 리뷰 1).
    await page.route('**/api/squads/enter', route => route.fulfill({ status: 409, json: { error: '분대의 작전이 가득 찼습니다.' } }));
    await page.locator('#again').click();
    await expect(page.locator('#lobby-error')).toHaveText('분대의 작전이 가득 찼습니다.');
    await expect(page.locator('#lobby')).toHaveClass(/\binvited\b/);
    await expect(page.locator('#join')).toHaveText('ZZZZZ2 방에 참가 ↗');
  } finally { await context.close(); }
});

test('a member by room code whose connection expires on the result screen keeps the next operation to join', async ({ browser }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    const alphaState = await fakeEndWithNext(alpha);
    await alpha.goto(quietRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const charlie = await second.newPage();
    const state = await fakeEndWithNext(charlie);
    await joinByCode(charlie, room, 'Charlie');
    state.ending = true;
    alphaState.ending = true;
    await expect(charlie.locator('#result-next')).toHaveText('분대원이 다음 작전을 시작했습니다 · 방 ZZZZZ2');
    await expect(alpha.locator('#result-next')).toHaveText('분대원이 다음 작전을 시작했습니다 · 방 ZZZZZ2');
    // 결과 화면을 띄운 채 30초 넘게 끊겼다 돌아오면 끝난 방은 이미 지워져, 서버가 다시 붙는 연결을 1008로 닫는다. 지금 연결을 1008로 닫아
    // 그 장면을 만든다. 방 코드로 들어온 사람은 받은 다음 작전의 참가가 로비에 남는다. 남지 않았을 때는 따라갈 길을 잃었다(PR #48 9차 리뷰 2).
    state.route!.close({ code: 1008, reason: '참가 정보가 만료되었습니다' });
    // 결과 화면에서 왔으므로 끝난 작전의 방이 닫혔다고 알린다(이슈 #50).
    await expect(charlie.locator('#lobby-error')).toHaveText('끝난 작전의 방이 닫혔습니다. 다음 작전에 참가해 주세요.');
    // 왜 로비에 왔는지는 작전 버튼 아래에 있다. 첫 화면 밖이므로 보이게 스크롤한다(PR #48 16차 리뷰 7).
    await expect(charlie.locator('#lobby-error')).toBeInViewport({ ratio: 1 });
    await expect(charlie.locator('#lobby')).toHaveClass(/\binvited\b/);
    await expect(charlie.locator('#join')).toHaveText('ZZZZZ2 방에 참가 ↗');
    // 분대 주소로 들어온 사람은 로비의 주된 버튼이 분대의 작전으로 가므로 받은 코드를 앞세우지 않는다.
    alphaState.route!.close({ code: 1008, reason: '참가 정보가 만료되었습니다' });
    await expect(alpha.locator('#lobby-error')).toHaveText('끝난 작전의 방이 닫혔습니다.');
    await expect(alpha.locator('#lobby')).not.toHaveClass(/\binvited\b/);
  } finally { await first.close(); await second.close(); }
});

// 서버가 닫는 연결을 흉내 낸다. 평소에는 서버로 잇고, refuse를 켠 뒤의 새 연결은 서버에 닿기 전에 1008로 닫는다(방이 지워져 서버가 하는 일과 같다).
async function closingRoom(page: Page) {
  const state: { refuse: boolean, route?: WebSocketRoute, server?: WebSocketRoute } = { refuse: false };
  await page.routeWebSocket(/\/ws$/, ws => {
    if (state.refuse) { ws.close({ code: 1008, reason: '참가 정보가 만료되었습니다' }); return; }
    state.route = ws;
    state.server = ws.connectToServer();
  });
  return state;
}

test('a result screen left open is closed with its room, and the lobby says why and still offers the squad operation or the next one', async ({ browser, baseURL }) => {
  // 브라우저 셋이 실제로 끝나는 작전을 지나므로 오래 걸린다.
  test.slow();
  const [first, second, third] = await newContexts(browser, 3);
  try {
    const alpha = await first.newPage();
    await alpha.goto(briefRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    const bravo = await second.newPage();
    const bravoState = await closingRoom(bravo);
    await bravo.goto(linkOf(baseURL, secret));
    expect(await enterSquad(bravo, 'Bravo')).toBe(room);
    const charlie = await third.newPage();
    const charlieState = await closingRoom(charlie);
    await joinByCode(charlie, room, 'Charlie');
    await deployAtCamp(alpha);
    for (const page of [alpha, bravo, charlie]) await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });
    // 5분 안에는 지금과 같다. Alpha가 결과 화면에서 다음 작전을 시작하고, 자리를 비운 Bravo와 방 코드로 들어온 Charlie의 결과 화면이 그것을 받는다.
    await alpha.locator('#again').click();
    await expect(alpha.locator('#room-code')).not.toHaveText(room);
    await expect(alpha.locator('#room-code')).not.toHaveText('------');
    const next = await alpha.locator('#room-code').innerText();
    for (const page of [bravo, charlie]) await expect(page.locator('#result-next')).toHaveText(`분대원이 다음 작전을 시작했습니다 · 방 ${next}`);

    // 끝난 지 5분이 지나 서버가 방을 지우고 연결을 1000으로 닫는다(서버 Room.EndedRoomLimit, 서버 검사가 시간을 본다). 화면은 다시 붙으려다
    // 방이 없어 1008을 받고 로비로 간다. 그 장면을 가운데서 만든다.
    for (const state of [bravoState, charlieState]) {
      state.refuse = true;
      state.server!.close();
      state.route!.close({ code: 1000, reason: '연결 종료' });
    }
    // 다시 붙기 전(1.5초)의 알림은 이어질 임무가 없으니 임무가 계속된다고 하지 않는다.
    await expect(bravo.locator('#toast')).toContainText('연결을 복구하고 있습니다.', { timeout: 1000 });
    expect(await bravo.locator('#toast').textContent()).not.toContain('임무');
    // 자리를 비웠다 돌아온 Bravo는 로비에서 방이 닫힌 까닭과 분대의 지금 작전을 보고, 한 번 눌러 들어간다.
    await expect(bravo.locator('#lobby')).toBeVisible({ timeout: 10000 });
    await expect(bravo.locator('#lobby-error')).toHaveText('끝난 작전의 방이 닫혔습니다.');
    await expect(bravo.locator('#lobby-error')).toBeInViewport({ ratio: 1 });
    await expect(bravo.locator('#squad-text')).toHaveText(/^분대 작전 투입 준비 · 1\/4명$/);
    await expect(bravo.locator('#create')).toHaveText('분대 작전에 참가 ↗');
    bravoState.refuse = false;
    await bravo.locator('#create').click();
    await expect(bravo.locator('#room-code')).toHaveText(next);
    // 방 코드로 들어온 Charlie에게는 받아 둔 다음 작전이 로비에 남는다.
    await expect(charlie.locator('#lobby')).toBeVisible({ timeout: 10000 });
    await expect(charlie.locator('#lobby-error')).toHaveText('끝난 작전의 방이 닫혔습니다. 다음 작전에 참가해 주세요.');
    await expect(charlie.locator('#join')).toHaveText(`${next} 방에 참가 ↗`);
    charlieState.refuse = false;
    await charlie.locator('#join').click();
    await expect(charlie.locator('#room-code')).toHaveText(next);
    await expect(alpha.locator('#team-count')).toHaveText('3 / 4');
  } finally { for (const context of [first, second, third]) await context.close(); }
});

test('a next operation taken back leaves the result screen, and leaving by the side panel keeps one that still stands', async ({ browser }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    const alphaState = await fakeEndWithNext(alpha);
    await alpha.goto(quietRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const charlie = await second.newPage();
    const state = await fakeEndWithNext(charlie);
    await joinByCode(charlie, room, 'Charlie');
    state.ending = true;
    await expect(charlie.locator('#again')).toHaveText('다음 작전에 합류 ↗');
    // 알린 작전이 끝나 서버가 거둔다. 남겨 두었을 때는 끝난 작전의 합류를 눌러 409를 받았다(PR #48 11차 리뷰).
    state.route!.send(JSON.stringify({ type: 'next', room: null }));
    await expect(charlie.locator('#result-next')).toBeHidden();
    await expect(charlie.locator('#again')).toHaveText('다음 작전 준비 ↗');
    await expect(charlie.locator('#result-lobby')).toBeHidden();
    // 분대가 또 다음 작전을 시작하면 로비로 가던 버튼이 그 자리에서 합류가 된다. 그 순간 로비로 가려고 누른 것이 합류가 되지 않게 잠깐 받지 않는다.
    await expect(charlie.locator('#result')).not.toHaveClass(/\bheld\b/);
    await watchResult(charlie, '다음 작전에 합류');
    // 분대가 또 다음 작전을 시작했다. 결과 카드가 아니라 옆 패널의 나가기로 나와도 받은 작전의 참가가 로비에 남는다. 남지 않았을 때는 받은 코드가
    // 사라지고 로비의 주된 버튼이 이 사람 자신의 분대를 가리켰다(PR #48 11차 리뷰).
    state.route!.send(JSON.stringify({ type: 'next', room: 'ZZZZZ3' }));
    await expect(charlie.locator('#result-next')).toHaveText('분대원이 다음 작전을 시작했습니다 · 방 ZZZZZ3');
    await expect.poll(() => seenResult(charlie)).toEqual(['card', 'card', 'card', 'card']);
    await charlie.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(charlie.locator('#lobby')).toHaveClass(/\binvited\b/);
    await expect(charlie.locator('#join')).toHaveText('ZZZZZ3 방에 참가 ↗');
    // 분대 주소로 들어온 사람은 로비의 주된 버튼이 분대의 작전으로 가므로 받은 코드를 앞세우지 않는다.
    alphaState.ending = true;
    await expect(alpha.locator('#again')).toHaveText('다음 작전에 합류 ↗');
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(alpha.locator('#lobby')).toBeVisible();
    await expect(alpha.locator('#lobby')).not.toHaveClass(/\binvited\b/);
  } finally { await first.close(); await second.close(); }
});

test('the next operation on the result screen follows the squad this tab entered, even after another tab switched squads', async ({ browser, baseURL }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(briefRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const secret = (await secretOf(alpha))!;
    const bravo = await second.newPage();
    await bravo.goto(linkOf(baseURL, secret));
    expect(await enterSquad(bravo, 'Bravo')).toBe(room);
    await deployAtCamp(alpha);
    for (const page of [alpha, bravo]) await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });
    // 분대원이 다음 작전을 시작했다. 결과를 보던 사람에게 그 방이 알려진다.
    await bravo.locator('#again').click();
    await expect(bravo.locator('#room-code')).not.toHaveText('------');
    const next = await bravo.locator('#room-code').innerText();
    expect(next).not.toBe(room);
    await expect(alpha.locator('#result-next')).toHaveText(`분대원이 다음 작전을 시작했습니다 · 방 ${next}`);
    // 그 사이에 같은 브라우저의 다른 탭에서 다른 분대 링크를 열었다. 브라우저가 기억하는 분대가 바뀐다.
    const other = newSquadSecret();
    const tab = await first.newPage();
    await tab.goto(linkOf(baseURL, other));
    await expect(tab.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
    expect(await secretOf(alpha)).toBe(other);
    // 결과 화면의 버튼은 이 탭이 든 분대의 다음 작전으로 간다. 브라우저가 기억하는 분대로 가면 다른 분대의 새 작전이 생겼다(PR #48 리뷰 1).
    await alpha.locator('#again').click();
    await expect(alpha.locator('#room-code')).toHaveText(next);
    await expect(bravo.locator('#team-count')).toHaveText('2 / 4');
    expect((await statusOf(alpha, other)).operation).toBeNull();
  } finally { await first.close(); await second.close(); }
});

test('a lobby asks again at once when another tab switches the squad, and a status request that never answers stops blocking the main button', async ({ browser, baseURL }) => {
  const context = await browser.newContext();
  try {
    const host = await context.newPage();
    await host.goto(quietRoom);
    const room = await enterSquad(host, 'Alpha');
    const secret = (await secretOf(host))!;
    // 같은 브라우저의 로비 탭이 그 작전을 보인다.
    const lobby = await context.newPage();
    await lobby.goto('/');
    await expect(lobby.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 1/4명');
    // 막 물은 뒤에 다른 탭이 새 분대를 만든다. 다음 물음(5초 뒤)을 기다리지 않고 곧바로 새 분대를 묻는다(PR #48 리뷰 6).
    const changer = await context.newPage();
    await changer.goto('/');
    await expect(changer.locator('#new-squad')).toBeVisible();
    await lobby.waitForResponse(response => response.url().endsWith('/api/squads/status'));
    const asked = lobby.waitForRequest(request => request.url().endsWith('/api/squads/status') && JSON.parse(request.postData() ?? '{}').squad !== secret, { timeout: 3500 });
    await changer.locator('#new-squad').click();
    // 확인은 문구를 읽을 틈(0.7초) 뒤부터 받는다.
    await changer.waitForTimeout(800);
    await changer.locator('#new-squad').click();
    await asked;
    await expect(lobby.locator('#squad-text')).toHaveText('내 분대 · 진행 중인 작전 없음');
    await expect(lobby.locator('#create')).toHaveText('새 작전 시작 ↗');
    expect((await statusOf(lobby, secret)).operation?.room).toBe(room);

    // 방에서 나온 로비의 상태 요청이 답을 받지 못한다(망을 바꾸는 휴대폰의 반쯤 끊긴 연결). 모르는 동안 잠근 주된 버튼을, 시간 제한으로
    // 요청을 그만두고 풀어 준다. 서버는 누를 때 다시 정한다(PR #48 리뷰 5). 모르는 것을 "작전 없음"이라고 단정하지 않고, 버튼 글도 참가와
    // 시작 어느 쪽이든 맞는 말이다(8차 리뷰 3).
    await host.route('**/api/squads/status', () => { /* 답하지 않는다. */ });
    await host.getByRole('button', { name: /작전에서 나가기/ }).click();
    await expect(host.locator('#squad-text')).toHaveText('내 분대 · 작전 확인 중');
    await expect(host.locator('#create')).toBeDisabled();
    await expect(host.locator('#squad-text')).toHaveText('내 분대 · 작전을 확인하지 못함', { timeout: 8000 });
    await expect(host.locator('#create')).toBeEnabled();
    await expect(host.locator('#create')).toHaveText('작전에 들어가기 ↗');
  } finally { await context.close(); }
});

test('a new squad gets a new link, the old link leads only to the old squad, and opening another squad link switches with a note', async ({ browser, baseURL }) => {
  const [first, second] = await newContexts(browser, 2);
  try {
    const alpha = await first.newPage();
    await alpha.goto(quietRoom);
    const room = await enterSquad(alpha, 'Alpha');
    const old = (await secretOf(alpha))!;
    await alpha.getByRole('button', { name: /작전에서 나가기/ }).click();
    // 새 분대는 두 번 눌러 만든다. 더블클릭은 한 번 누른 것과 같다. 둘째 누름이 확인이 되면 문구를 읽을 틈 없이 분대를 잃었다(PR #48 13차 리뷰 1).
    await expect(alpha.locator('#new-squad')).toHaveText('새 분대 만들기');
    await alpha.locator('#new-squad').dblclick();
    await expect(alpha.locator('#new-squad')).toHaveText('한 번 더 누르면 새 분대를 만듭니다');
    expect(await secretOf(alpha)).toBe(old);
    // 4초가 지나면 처음으로 돌아간다. Enter를 누르고 있어도(자동 반복) 한 번 누른 것과 같다.
    await expect(alpha.locator('#new-squad')).toHaveText('새 분대 만들기', { timeout: 8000 });
    await alpha.locator('#new-squad').focus();
    for (let i = 0; i < 12; i++) { await alpha.keyboard.down('Enter'); await alpha.waitForTimeout(100); }
    await alpha.keyboard.up('Enter');
    await expect(alpha.locator('#new-squad')).toHaveText('한 번 더 누르면 새 분대를 만듭니다');
    expect(await secretOf(alpha)).toBe(old);
    // 문구를 읽고 다시 누르면 만든다.
    await alpha.locator('#new-squad').click();
    const fresh = (await secretOf(alpha))!;
    expect(fresh).not.toBe(old);
    expect(validSquadSecret(fresh)).toBe(true);
    await expect(alpha.locator('#squad-text')).toHaveText('새 분대를 만들었습니다 · 작전을 시작하고 링크를 나누세요');
    // 이 버튼은 PC 로비 맨 아래라 위쪽 분대 줄의 안내가 보이지 않을 수 있다. 누른 자리에서도 알린다.
    await expect(alpha.locator('#new-squad')).toHaveText('새 분대를 만들었습니다');
    await expect(alpha.locator('#create')).toHaveText('새 작전 시작 ↗');
    const next = await enterSquad(alpha, 'Alpha');
    expect(next).not.toBe(room);
    expect((await statusOf(alpha, fresh)).operation?.room).toBe(next);
    // 옛 링크는 옛 분대다. 새 분대의 작전을 보이지 않고, 들어가도 새 분대의 작전이 아니다.
    const oldMember = await second.newPage();
    await oldMember.goto(linkOf(baseURL, old));
    await expect(oldMember.locator('#squad-text')).toHaveText('분대 작전 투입 준비 · 접속한 대원 없음');
    const elsewhere = await enterSquad(oldMember, 'Old');
    expect([room, next]).not.toContain(elsewhere);
    // 다른 분대의 링크를 열면 그 분대로 바꾸고 알린다. 있던 작전으로 저절로 돌아가지 않고 로비에서 그 분대의 작전을 보인다.
    await alpha.goto(linkOf(baseURL, old));
    await expect(alpha.locator('#lobby')).toBeVisible();
    await expect(alpha.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
    expect(await secretOf(alpha)).toBe(old);
    await expect(alpha.locator('#squad-text')).toHaveText(/^분대 작전 \d\d:\d\d · 1\/4명 · 전투 0$|^분대 작전 투입 준비 · 1\/4명$/, { timeout: 10000 });
  } finally { await first.close(); await second.close(); }
});

test('a first visit by a squad link shows the lobby instead of the welcome, and a malformed squad link is dropped with a note', async ({ browser, baseURL }) => {
  // 훈련을 시작한 적이 없는 브라우저다(첫 방문 화면이 나온다).
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.locator('#welcome')).toBeVisible();
    // 분대 링크로 오면 첫 방문 화면 대신 로비다. 분대의 작전에 곧바로 합류하게 한다. 훈련은 로비의 훈련 버튼으로 한다.
    // # 뒤만 다른 주소로 가면 페이지를 다시 읽지 않으므로(같은 문서 안의 이동) 빈 페이지를 거친다.
    const secret = newSquadSecret();
    await page.goto('about:blank');
    await page.goto(linkOf(baseURL, secret));
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#welcome')).toBeHidden();
    await expect(page.locator('#squad-text')).toHaveText('내 분대 · 진행 중인 작전 없음');
    expect(new URL(page.url()).hash).toBe('');
    // 모양이 틀린 링크는 알리고 주소에서 뺀다. 기억하던 분대는 그대로다.
    await page.goto('about:blank');
    await page.goto('/#squad=short');
    await expect(page.locator('#link-error')).toHaveText('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
    expect(new URL(page.url()).hash).toBe('');
    expect(await secretOf(page)).toBe(secret);
    // 첫 방문 화면이 열린 탭에 모양이 틀린 링크를 붙여 넣어도 로비로 바뀌고, 기억하는 분대를 물어 주된 버튼이 풀린다.
    // 묻지 않았을 때는 "작전 확인 중"으로 잠긴 채 남았다(PR #48 3차 리뷰 7).
    await page.goto('about:blank');
    await page.goto('/');
    await expect(page.locator('#welcome')).toBeVisible();
    await page.evaluate(() => { location.hash = 'squad=short'; });
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#link-error')).toHaveText('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
    await expect(page.locator('#squad-text')).toHaveText('내 분대 · 진행 중인 작전 없음');
    await expect(page.locator('#create')).toBeEnabled();
    expect(new URL(page.url()).hash).toBe('');
  } finally { await context.close(); }
});

test('on a PC the squad line, the note that the squad changed and a wrong squad link are on the first screen of the lobby', async ({ page, baseURL }) => {
  const operation = { room: 'ABCDEF', players: 2, present: 1, fighting: 1, maxPlayers: 8, seated: 1, seats: 4, phase: 'active', elapsed: 754 };
  await page.route('**/api/squads/status', route => route.fulfill({ json: { operation } }));
  await page.goto(linkOf(baseURL, newSquadSecret()));
  // 작전 버튼 위에 두었을 때는 장비 선택지에 밀려 1080p 이하의 첫 화면에 없었다. 분대 링크를 열어도 분대에 관한 것이 하나도 보이지 않았고, 분대가
  // 바뀌었다는 6초짜리 안내는 스크롤하기 전에 사라졌다(PR #48 14차 리뷰 1). toBeVisible은 화면 밖이어도 통과하므로 toBeInViewport로 본다.
  for (const size of [{ width: 1920, height: 945 }, { width: 1536, height: 730 }, { width: 1366, height: 650 }, { width: 1024, height: 600 }]) {
    const name = `${size.width}x${size.height}`;
    await page.setViewportSize(size);
    await page.goto('about:blank');
    await page.goto('/');
    await expect(page.locator('#squad-text'), name).toHaveText('분대 작전 12:34 · 2/4명 · 전투 1');
    await expect(page.locator('#squad-text'), name).toBeInViewport({ ratio: 1 });
    await page.goto('about:blank');
    await page.goto(linkOf(baseURL, newSquadSecret()));
    await expect(page.locator('#squad-text'), name).toHaveText('받은 링크의 분대로 바꿨습니다');
    await expect(page.locator('#squad-text'), name).toBeInViewport({ ratio: 1 });
    await page.goto('about:blank');
    await page.goto('/#squad=short');
    await expect(page.locator('#link-error'), name).toHaveText('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
    await expect(page.locator('#link-error'), name).toBeInViewport({ ratio: 1 });
  }
  // 로비를 맨 아래로 내려 둔 채 주소창에 붙여 넣어도 결과가 보인다.
  const paste = async (hash: string) => {
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.locator('#squad-text')).not.toBeInViewport();
    await page.evaluate(value => { location.hash = value; }, hash);
  };
  await paste(`squad=${newSquadSecret()}`);
  await expect(page.locator('#squad-text')).toHaveText('받은 링크의 분대로 바꿨습니다');
  await expect(page.locator('#squad-text')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#link-error')).toHaveText('');
  await paste('squad=short');
  await expect(page.locator('#link-error')).toHaveText('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
  await expect(page.locator('#link-error')).toBeInViewport({ ratio: 1 });
});

test('on a PC a squad link puts the cursor on the callsign, and Enter there presses the main button', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1366, height: 650 });
  // 초대 링크 복사가 분대 주소가 되면서, 받은 사람이 이름을 적고 Enter로 들어가던 길이 없어졌었다(PR #48 15차 리뷰 2). 상태의 첫 답은 붙잡아 둔다.
  let answer!: () => void;
  const held = new Promise<void>(resolve => { answer = resolve; });
  const operation = { room: 'ABCDEF', players: 2, present: 2, fighting: 1, maxPlayers: 8, seated: 1, seats: 4, phase: 'active', elapsed: 754 };
  await page.route('**/api/squads/status', async route => { await held; await route.fulfill({ json: { operation } }); });
  const entered: string[] = [];
  await page.route('**/api/squads/enter', async route => {
    entered.push((JSON.parse(route.request().postData()!) as { name: string }).name);
    await route.fulfill({ status: 409, json: { error: '분대의 작전이 가득 찼습니다.' } });
  });
  const callsign = page.getByLabel('호출명'), hint = page.locator('.if-linked'), create = page.locator('#create');
  await page.goto(linkOf(baseURL, newSquadSecret()));
  await expect(callsign).toBeFocused();
  await expect(hint).toHaveText(/호출명을 적고 Enter를 눌러도 됩니다\.$/);
  await expect(hint).toBeInViewport({ ratio: 1 });
  // 처음 값이 골라져 있어 그대로 적으면 덮인다. 버튼이 잠긴 동안(상태를 모름)과 한글을 조합하는 중의 Enter는 아무 일도 하지 않는다.
  await page.keyboard.type('갑');
  await expect(callsign).toHaveValue('갑');
  await expect(create).toBeDisabled();
  await page.keyboard.press('Enter');
  answer();
  await expect(create).toHaveText('분대 작전에 참가 ↗');
  await expect(create).toBeEnabled();
  await callsign.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await page.waitForTimeout(200);
  expect(entered).toEqual([]);
  await page.keyboard.press('Enter');
  // 들어가지 못한 까닭은 작전 버튼 아래에 있다. 첫 화면 밖이므로 보이게 내린다.
  await expect(page.locator('#lobby-error')).toHaveText('분대의 작전이 가득 찼습니다.');
  await expect(page.locator('#lobby-error')).toBeInViewport({ ratio: 1 });
  expect(entered).toEqual(['갑']);

  // 링크 없이 온 로비는 그 분대를 기억해도 예전처럼 커서를 두지 않고 Enter를 받지 않는다.
  await page.goto('about:blank');
  await page.goto('/');
  await expect(create).toBeEnabled();
  await expect(hint).toBeHidden();
  await expect(callsign).not.toBeFocused();
  await callsign.press('Enter');
  await page.waitForTimeout(200);
  expect(entered).toEqual(['갑']);
  // 로비에 붙여 넣은 링크도 처음 연 것과 같다. 새 분대를 만들면 그 링크의 로비가 아니다.
  await page.locator('#room-input').focus();
  await page.evaluate(secret => { location.hash = `squad=${secret}`; }, newSquadSecret());
  await expect(callsign).toBeFocused();
  await expect(hint).toBeVisible();
  await page.locator('#new-squad').click();
  await expect(page.locator('#new-squad')).toHaveText('한 번 더 누르면 새 분대를 만듭니다');
  await page.waitForTimeout(800);
  await page.locator('#new-squad').click();
  await expect(page.locator('#new-squad')).toHaveText('새 분대를 만들었습니다');
  await expect(hint).toBeHidden();

  // 실제 서버에서 Enter로 들어간다. 작전에 들어갔다 나온 로비는 평소 로비다.
  await page.unroute('**/api/squads/status');
  await page.unroute('**/api/squads/enter');
  await page.goto('about:blank');
  await page.goto(linkOf(baseURL, newSquadSecret()));
  await expect(callsign).toBeFocused();
  await expect(create).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.locator('#room-code')).not.toHaveText('------');
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(create).toBeEnabled();
  await expect(hint).toBeHidden();
});

test('a press on the arrow of the main button still counts when the squad status arrives in the middle of it', async ({ page }) => {
  await page.addInitScript(secret => localStorage.setItem('argus-squad', secret), newSquadSecret());
  await page.route('**/api/squads/status', route => route.fulfill({ json: { operation: null } }));
  await page.route('**/api/squads/enter', route => route.fulfill({ status: 409, json: { error: '시험' } }));
  await page.goto('/');
  await expect(page.locator('#create')).toBeEnabled();
  const arrow = page.locator('#create span');
  await arrow.scrollIntoViewIfNeeded();
  const area = (await arrow.boundingBox())!;
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.down();
  // 누르고 있는 사이에 상태의 답이 와서 로비를 다시 그린다. 버튼의 내용까지 다시 썼을 때는 누르고 있던 ↗가 사라져 클릭이 없어졌다(PR #48 14차 리뷰 3).
  const answered = page.waitForResponse('**/api/squads/status');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await answered;
  await page.waitForTimeout(100);
  await page.mouse.up();
  await expect(page.locator('#lobby-error')).toHaveText('시험');
});

test('an entry the server never answers is given up with a note, and the lobby takes presses again', async ({ page }) => {
  await page.goto(quietRoom);
  // 망이 반쯤 끊겨 들어가기의 답이 오지 않는다. 기다리는 동안 로비는 누름을 받지 않는다. 시간 제한이 없었을 때는 새로 고칠 때까지 그대로였다
  // (PR #48 16차 리뷰 3).
  await page.route('**/api/squads/enter', () => { });
  await page.locator('#create').click();
  await expect(page.locator('#lobby')).toHaveClass(/\bheld\b/);
  await expect(page.locator('#lobby-error')).toHaveText('서버가 답하지 않습니다. 다시 눌러 주세요.', { timeout: 20000 });
  await expect(page.locator('#lobby-error')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#lobby')).not.toHaveClass(/\bheld\b/);
  // 망이 돌아와 다시 누르면 들어간다.
  await page.unroute('**/api/squads/enter');
  await enterSquad(page, 'Alpha');
});

for (const [id, name] of [['again', 'the next operation'], ['result-lobby', 'the lobby']] as const) {
  test(`a second press right after leaving the result screen for ${name} does not change the loadout behind it`, async ({ page }) => {
    const state = await fakeEndWithNext(page);
    await page.goto(quietRoom);
    const chosen = page.locator('input[name="slot-2"][value="spinblock"]');
    const other = page.locator('label:has(input[name="slot-2"][value="parry"])');
    await page.locator('label:has(input[name="slot-2"][value="spinblock"])').click();
    await enterSquad(page, 'Alpha');
    // 느린 망이다. 다음 작전에 들어가는 요청의 답을 붙잡아 둔다.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/squads/enter', async route => { await held; await route.fulfill({ status: 409, json: { error: '시험' } }); });
    state.ending = true;
    await expect(page.locator(`#${id}`)).toBeVisible();
    // 결과 화면의 버튼을 더블클릭한 것이다. 둘째 누름은 막 나타난 로비의 장비 선택지 위에 떨어진다. 어느 선택지인지는 창 크기에 달렸으므로
    // 첫 누름 바로 뒤에 그 선택지 자리를 누가 받는지 본다. 선택지가 받았을 때는 장비가 말없이 바뀐 채 들어갔다(PR #48 14차 리뷰 2).
    const sent = id === 'again' ? page.waitForRequest('**/api/squads/enter') : undefined;
    const reached = await page.evaluate(id => {
      document.getElementById(id)!.click();
      const label = document.querySelector('input[name="slot-2"][value="parry"]')!.closest('label')!;
      label.scrollIntoView({ block: 'center' });
      const area = label.getBoundingClientRect();
      return label.contains(document.elementFromPoint(area.left + area.width / 2, area.top + area.height / 2));
    }, id);
    expect(reached).toBe(false);
    if (sent) {
      expect((JSON.parse((await sent).postData()!) as { slots: string[] }).slots[1]).toBe('spinblock');
      // 답을 기다리는 동안은 시간이 지나도 받지 않는다.
      await page.waitForTimeout(700);
      const area = (await other.boundingBox())!;
      await page.mouse.click(area.x + area.width / 2, area.y + area.height / 2);
      await expect(chosen).toBeChecked();
      release();
      await expect(page.locator('#lobby-error')).toHaveText('시험');
    }
    // 그 뒤에는 로비에서 장비를 바꿀 수 있다.
    await other.click();
    await expect(chosen).not.toBeChecked();
  });
}

test('on a phone the button that joins the operation everyone left is tall enough for a finger and the lobby still fits', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await page.addInitScript(secret => localStorage.setItem('argus-squad', secret), newSquadSecret());
    const deserted = { room: 'ABCDEF', players: 1, present: 0, fighting: 0, maxPlayers: 8, seated: 1, seats: 4, phase: 'active', elapsed: 754 };
    let operation: typeof deserted | null = deserted;
    await page.route('**/api/squads/status', route => route.fulfill({ json: { operation } }));
    // 분대 상태를 다시 묻게 한다.
    const ask = async (next: typeof operation, text: string) => {
      operation = next;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect(page.locator('#squad-text')).toHaveText(text);
    };
    // 호출명, 주된 버튼, 방 코드 참가의 자리다.
    const places = () => page.evaluate(() => ['callsign', 'create', 'join'].map(id => document.getElementById(id)!.getBoundingClientRect().top));
    await page.goto('/');
    for (const size of [{ width: 844, height: 390 }, { width: 740, height: 320 }, { width: 568, height: 320 }, { width: 533, height: 320 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
      const name = `${size.width}x${size.height}`;
      await page.setViewportSize(size);
      await ask(deserted, '분대 작전 12:34 · 접속한 대원 없음');
      await expect(page.locator('#squad-rejoin'), name).toBeVisible();
      // 글은 머리글 크기(12px)라 그것만으로는 누르기 어렵다. 가운데에서 위아래로 이 버튼이 받는 높이를 잰다(PR #48 11차 리뷰).
      const measured = await page.evaluate(() => {
        const button = document.getElementById('squad-rejoin')!, area = button.getBoundingClientRect(), panel = document.querySelector('.loadout-panel')!;
        const x = area.left + area.width / 2, y = area.top + area.height / 2;
        const takes = (offset: number) => { const hit = document.elementFromPoint(x, y + offset); return hit !== null && button.contains(hit); };
        let up = 0, down = 0;
        while (takes(-up - 1)) up++;
        while (takes(down + 1)) down++;
        return { height: up + down + 1, overflows: innerWidth > innerHeight && (panel.scrollHeight > panel.clientHeight + 1 || panel.scrollWidth > panel.clientWidth + 1) };
      });
      expect(measured.height, name).toBeGreaterThanOrEqual(40);
      expect(measured.overflows, name).toBe(false);
      // 이 버튼이 생기고 사라져도 아래의 버튼들은 그 자리다. 움직였을 때는 마침 그 순간의 누름이 다른 것에 떨어졌다(PR #48 16차 리뷰 5).
      const before = await places();
      await ask({ ...deserted, players: 2, present: 2, fighting: 1 }, '분대 작전 12:34 · 2/4명 · 전투 1');
      await expect(page.locator('#squad-rejoin'), name).toBeHidden();
      expect(await places(), name).toEqual(before);
      await ask(null, '내 분대 · 진행 중인 작전 없음');
      expect(await places(), name).toEqual(before);
      // 새 분대를 한 번 눌러 확인을 물을 때 옆 버튼의 글이 꺾이지 않는다. 긴 확인 문구가 옆 버튼까지 줄였다(16차 리뷰 4).
      const tools = () => page.evaluate(() => [...document.querySelectorAll('.touch-entry-tools button')].map(button => Math.round(button.getBoundingClientRect().height)));
      const calm = await tools();
      await page.locator('#new-squad').tap();
      await expect(page.locator('#new-squad'), name).toHaveText('확인?');
      expect(await tools(), name).toEqual(calm);
      // 확인을 마저 누르면 두 줄을 쓰는 긴 안내가 뜬다. 그래도 그 자리다. 첫 누름에서 0.7초 안의 누름은 확인으로 치지 않는다.
      await page.waitForTimeout(800);
      await page.locator('#new-squad').tap();
      await expect(page.locator('#squad-text'), name).toHaveText('새 분대를 만들었습니다 · 작전을 시작하고 링크를 나누세요');
      expect(await places(), name).toEqual(before);
      await page.goto('about:blank');
      await page.goto('/');
    }
  } finally { await context.close(); }
});

test('on a phone the squad line fits the lobby header, and the result card with the next operation fits a short screen', async ({ browser, baseURL }) => {
  const host = await browser.newContext();
  const phone = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  try {
    const alpha = await host.newPage();
    await alpha.goto(quietRoom);
    await enterSquad(alpha, 'Alpha');
    await deployAtCamp(alpha);
    const secret = (await secretOf(alpha))!;
    const page = await phone.newPage();
    // 작전을 실제로 끝내지 않고 스냅샷을 작전 종료로 바꾸고, 분대원이 다음 작전을 시작했다는 알림을 넣어 화면에 넘긴다.
    let ending = false;
    let told = false;
    await page.routeWebSocket(/\/ws$/, ws => {
      const server = ws.connectToServer();
      server.onMessage(message => {
        if (ending && typeof message === 'string') {
          const data = JSON.parse(message);
          if (data.type === 'snapshot') message = JSON.stringify({ ...data, phase: 'ended', result: 'success' });
          ws.send(message);
          if (!told) { told = true; ws.send(JSON.stringify({ type: 'next', room: 'ZZZZZ2' })); }
          return;
        }
        ws.send(message);
      });
    });
    await page.goto(linkOf(baseURL, secret));
    await expect(page.locator('body')).toHaveClass(/\btouch\b/);
    // PC와 달리 호출명에 커서를 두지 않는다. 자판이 로비를 덮는다.
    await expect(page.getByLabel('호출명')).not.toBeFocused();
    // 터치 로비의 분대 줄은 머리글 자리를 쓰고 한 줄이다. 로비가 휴대폰 가로 화면 한 장에 들어간다.
    await expect(page.locator('#squad-text')).toHaveText(/^분대 작전 \d\d:\d\d · 1\/4명 · 전투 1$/);
    await expect(page.locator('#new-squad')).toHaveText('새 분대');
    for (const size of [{ width: 844, height: 390 }, { width: 740, height: 320 }, { width: 568, height: 320 }, { width: 533, height: 320 }]) {
      const name = `${size.width}x${size.height}`;
      await page.setViewportSize(size);
      const layout = await page.evaluate(() => {
        const panel = document.querySelector('.loadout-panel')!;
        const lines = (element: Element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
        };
        const tools = [...document.querySelectorAll('.touch-entry-tools button')].filter(button => !(button as HTMLElement).hidden).map(button => Math.round(button.getBoundingClientRect().top));
        return {
          page: document.documentElement.scrollHeight > innerHeight || document.documentElement.scrollWidth > innerWidth,
          panel: panel.scrollHeight > panel.clientHeight + 1 || panel.scrollWidth > panel.clientWidth + 1,
          squadLines: lines(document.getElementById('squad-text')!),
          toolRows: new Set(tools).size,
        };
      });
      expect(layout, name).toEqual({ page: false, panel: false, squadLines: 1, toolRows: 1 });
      for (const target of [page.locator('#squad-text'), page.locator('#create'), page.locator('#new-squad'), page.locator('#lobby-full'), page.locator('.touch-gear label').last()]) {
        await expect(target, name).toBeInViewport({ ratio: 1 });
      }
    }
    await page.screenshot({ path: 'test-results/argus-squad-lobby.png' });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.locator('#create').tap();
    await expect(page.locator('#deploy-panel')).toBeVisible();
    await page.evaluate(() => document.fullscreenElement ? document.exitFullscreen() : undefined);
    ending = true;
    await expect(page.locator('#result-next')).toHaveText('분대원이 다음 작전을 시작했습니다 · 방 ZZZZZ2');
    // 카드가 막 떴을 때는 버튼이 누름을 받지 않는다(0.8초).
    await expect(page.locator('#result')).not.toHaveClass(/\bheld\b/);
    // 높이 320px 휴대폰 가로 화면에서도 알림 줄과 두 버튼이 든 카드 전체가 화면 안에 있고, 두 버튼의 가운데를 누르면 그 버튼이 받는다.
    for (const size of [{ width: 844, height: 390 }, { width: 740, height: 320 }, { width: 568, height: 320 }, { width: 533, height: 320 }]) {
      const name = `${size.width}x${size.height}`;
      await page.setViewportSize(size);
      await expect(page.locator('.result-card'), name).toBeInViewport({ ratio: 1 });
      // 로비로 가는 글 버튼도 손가락으로 누를 만한 높이이고 다음 작전 버튼과 떨어져 있다. 16px 높이로 2px 아래에 있었을 때는 장비를 바꾸려다
      // 다음 작전에 들어가기 쉬웠다(PR #48 11차 리뷰).
      const buttons = await page.evaluate(() => {
        const again = document.getElementById('again')!.getBoundingClientRect(), lobby = document.getElementById('result-lobby')!.getBoundingClientRect();
        return { height: lobby.height, apart: Math.max(lobby.left - again.right, lobby.top - again.bottom) };
      });
      expect(buttons.height, name).toBeGreaterThanOrEqual(44);
      expect(buttons.apart, name).toBeGreaterThanOrEqual(8);
      const onTop = await page.evaluate(() => ['again', 'result-lobby'].map(id => {
        const button = document.getElementById(id)!;
        const area = button.getBoundingClientRect();
        const hit = document.elementFromPoint(area.left + area.width / 2, area.top + area.height / 2);
        return hit !== null && button.contains(hit);
      }));
      expect(onTop, name).toEqual([true, true]);
    }
    await page.screenshot({ path: 'test-results/argus-squad-result.png' });
    await page.locator('#result-lobby').tap();
    await expect(page.locator('#lobby')).toBeVisible();
  } finally { await host.close(); await phone.close(); }
});
