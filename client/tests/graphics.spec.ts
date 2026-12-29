import { expect, test, type Page, type Route } from '@playwright/test';
import type { Snapshot } from '../src/types';
import { quietRoom } from './rooms';

// 그래픽을 준비하지 못한 때(이슈 #76, main.ts의 prepareWorld·showOperation). 그리기 파일을 받지 못한 것과 그래픽 장치를 쓸 수 없는 것을 갈라 알리고,
// 다시 누르면 같은 대원으로 들어간다. Chromium은 가져오지 못한 파일을 페이지가 살아 있는 동안 기억하므로 다시 누르면 화면이 스스로 새로 고친다.
const offline = '그래픽 파일을 받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요. 계속되면 페이지를 새로 고쳐 주세요.';
const refresh = '그래픽 파일을 받지 못했습니다. 페이지를 새로 고친 뒤 다시 눌러 주세요.';
const waiting = '그래픽 파일을 아직 받지 못했습니다 · 계속되면 페이지를 새로 고쳐 주세요';
const device = '그래픽 초기화에 실패했습니다. 브라우저의 하드웨어 가속을 확인해 주세요.';
// 처음에 가져오는 렌더러와, 렌더러를 받은 뒤에야 가져오는 파일이다.
const renderer = /\/assets\/\w+Renderer-.*\.js/, late = /\/assets\/browserAll-.*\.js/;

async function observe(page: Page) {
  const seen = { loads: 0, entered: [] as { room: string; id: string }[], snapshot: undefined as Snapshot | undefined, errors: [] as string[] };
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) seen.loads += 1; });
  // WebKit은 새로 고치며 그만둔 파일 요청도 페이지의 오류로 알린다.
  page.on('pageerror', error => { if (!/\/assets\/.*due to access control checks/.test(error.message)) seen.errors.push(error.message); });
  page.on('websocket', ws => ws.on('framereceived', frame => { const data = JSON.parse(frame.payload.toString()); if (data.type === 'snapshot') seen.snapshot = data; }));
  // 참가의 답은 화면에 넘기기 전에 읽는다. 받은 뒤에 읽으면 화면이 곧바로 새로 고칠 때 답의 본문이 사라져 읽지 못한다.
  await page.route(/\/api\/(squads\/enter|rooms|rooms\/\w+\/join)$/, async route => {
    const response = await route.fetch();
    if (response.ok()) seen.entered.push(await response.json());
    await route.fulfill({ response });
  });
  return seen;
}
// 그리기 파일의 요청을 how가 정하는 대로 다룬다. 화면이 다시 받아 보는 요청(fetch)과 브라우저가 가져오는 요청을 가를 수 있다.
async function files(page: Page, which: RegExp, how: (route: Route, again: boolean) => Promise<void> | void) {
  await page.route(which, route => how(route, route.request().resourceType() === 'fetch'));
}
async function playing(page: Page, me: Awaited<ReturnType<typeof observe>>) {
  await expect(page.locator('#connection')).toContainText('분대 연결됨');
  await expect(page.locator('#canvas-host canvas')).toHaveCount(1);
  await expect(page.locator('#operation')).toBeVisible();
  await expect.poll(() => me.snapshot?.you).toBe(me.entered.at(-1)!.id);
  // 새 대원이 늘지 않았다.
  expect(me.snapshot!.players).toHaveLength(1);
  expect(me.errors).toEqual([]);
}

for (const [name, which] of [['the renderer', renderer], ['a later file', late]] as const) {
  test(`when the network drops while ${name} is loading, the lobby says so, and pressing again once it is back opens the operation as the same member`, async ({ page }) => {
    const me = await observe(page);
    let down = true;
    await files(page, which, route => down ? route.abort('connectionfailed') : route.continue());
    await page.goto(quietRoom);
    await page.locator('#create').click();
    await expect(page.locator('#lobby-error')).toHaveText(offline);
    await expect(page.locator('#lobby-error')).toBeVisible();
    await expect(page.locator('#operation')).toBeHidden();
    // 망이 아직 끊겨 있으면 다시 눌러도 새로 고치지 않고 같은 글로 알린다. 새로 고치면 화면까지 잃는다.
    await page.locator('#create').click();
    await expect(page.locator('#operation')).toBeHidden();
    await expect(page.locator('#lobby-error')).toHaveText(offline);
    expect(me.loads).toBe(1);
    down = false;
    await page.locator('#create').click();
    // 스스로 새로 고친 탭에서도 나왔던 대원으로 돌아왔다고 알린다.
    await expect(page.locator('#toast')).toContainText('나갔던 대원으로 돌아왔습니다');
    await playing(page, me);
    // 누를 때마다 서버가 돌려준 대원이 같다.
    expect(new Set(me.entered.map(entry => entry.id)).size).toBe(1);
  });
}

test('when the network is back right after the files failed, the operation opens by itself, even with another room\'s invite in the address', async ({ page }) => {
  const me = await observe(page);
  let down = true;
  await files(page, renderer, (route, again) => { if (again) down = false; return down ? route.abort('connectionfailed') : route.continue(); });
  // 초대를 두고 새 작전을 시작한 사람이다. 주소의 초대는 첫 스냅샷에서야 빠지므로, 새로 고친 탭이 그 초대의 로비를 보이면 들어가던 방을 잃는다.
  await page.goto(`${quietRoom}&room=ABCDEF`);
  await page.locator('#create').click();
  await playing(page, me);
  expect(me.loads).toBe(2);
  expect(me.entered).toHaveLength(1);
  expect(new URL(page.url()).searchParams.has('room')).toBe(false);
  // 스스로 새로 고쳤다는 표시는 남지 않는다.
  expect(await page.evaluate(() => sessionStorage.getItem('argus-reopened'))).toBeNull();
});

test('files that are gone from a redeployed server are looked for again on a fresh page', async ({ page }) => {
  const me = await observe(page);
  // 새 판에서는 파일 이름이 모두 바뀐다. 처음 연 화면만 옛 이름의 스크립트와 옛 이름의 그리기 파일을 쓰게 한다. 옛 이름은 서버가 404로 답한다.
  await page.route(url => url.pathname === '/', async route => {
    // 새로 고친 화면은 서버의 것 그대로 둔다. 가운데서 만들어 준 문서에서는 Chromium의 WebSocket이 서버에 닿지 않았다.
    if (me.loads > 1) return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace(/index-[\w-]+\.js/, 'index-old.js?$&') });
  });
  await page.route(/index-old\.js/, async route => {
    const response = await route.fetch({ url: new URL(new URL(route.request().url()).search.slice(1), route.request().url()).href });
    await route.fulfill({ response, body: (await response.text()).replace(/(\w+Renderer)-[\w-]+\.js/g, '$1-old.js') });
  });
  const gone = page.waitForResponse(response => /Renderer-old\.js/.test(response.url()) && response.status() === 404);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await gone;
  await playing(page, me);
  expect(me.loads).toBe(2);
});

test('files that keep failing to load reopen the page once per press, not over and over', async ({ page }) => {
  const me = await observe(page);
  await files(page, renderer, (route, again) => again ? route.continue() : route.abort('connectionfailed'));
  await page.goto(quietRoom);
  for (const loads of [2, 3]) {
    await page.locator('#create').click();
    await expect.poll(() => me.loads).toBe(loads);
    await expect(page.locator('#lobby-error')).toHaveText(offline);
    await expect(page.locator('#operation')).toBeHidden();
    await page.waitForTimeout(500);
    expect(me.loads).toBe(loads);
  }
});

for (const broken of ['all of the storage', 'only the reopening mark'] as const) test(`a tab that cannot keep ${broken} says to refresh instead of reopening the page by itself`, async ({ page }) => {
  const me = await observe(page);
  await page.addInitScript(all => {
    if (all) { Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => { throw new DOMException('denied', 'SecurityError'); } }); return; }
    const plain = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key === 'argus-reopened') throw new DOMException('full', 'QuotaExceededError'); plain.call(this, key, value); };
  }, broken === 'all of the storage');
  await files(page, renderer, (route, again) => again ? route.continue() : route.abort('connectionfailed'));
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#lobby-error')).toHaveText(refresh);
  await expect(page.locator('#operation')).toBeHidden();
  expect(me.loads).toBe(1);
});

test('when the files are asked for again and no answer comes, the lobby says so before the server gives the member up', async ({ page }) => {
  const me = await observe(page);
  let down = true;
  const used: (string | undefined)[] = [];
  await page.exposeFunction('usedCache', (cache?: string) => { used.push(cache); });
  await page.addInitScript(() => {
    const plain = window.fetch;
    window.fetch = (input, init) => { if (String(input).includes('/assets/')) void (window as unknown as { usedCache(cache?: string): void }).usedCache(init?.cache); return plain(input, init); };
  });
  await files(page, renderer, (route, again) => { if (!down) return route.continue(); if (!again) return route.abort('connectionfailed'); });
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#lobby-error')).toHaveText(offline, { timeout: 12000 });
  await expect(page.locator('#operation')).toBeHidden();
  // WebKit은 캐시를 거치지 않고 다시 받아야 실패를 잊는다. Playwright가 요청을 막으면 WebKit이 실패를 기억하지 않아, 부르는 방법으로 본다.
  expect(used.length).toBeGreaterThan(0);
  expect(new Set(used)).toEqual(new Set(['reload']));
  down = false;
  await page.locator('#create').click();
  await playing(page, me);
  expect(new Set(me.entered.map(entry => entry.id)).size).toBe(1);
});

// 답 없이 멈춘 요청이다. 처음 연 화면의 요청은 풀어 줄 때까지 답하지 않고, 그 뒤의 요청(다시 받기, 새로 고친 화면)은 back이 참이면 받는다.
async function stalled(page: Page, me: Awaited<ReturnType<typeof observe>>) {
  let free = () => { }, broken = false;
  // cut은 멈춘 요청과 그 뒤의 요청을 실패시킨다(back을 참으로 하기 전까지).
  const wire = { back: false, free: () => free(), cut: () => { broken = true; free(); } };
  const gate = new Promise<void>(resolve => { free = resolve; });
  await files(page, renderer, async (route, again) => {
    if (!again && me.loads < 2) await gate; else if (!wire.back && !broken) return;
    if (broken && !wire.back) { await route.abort('connectionfailed').catch(() => { /* 떠난 화면의 요청이다. */ }); return; }
    await route.continue().catch(() => { /* 새로 고친 화면이 버린 요청이다. */ });
  });
  return wire;
}

test("when the files never answer, the lobby says so once the member's place is gone, and pressing again does not wait for them", async ({ page }) => {
  test.setTimeout(120_000);
  const me = await observe(page);
  const wire = await stalled(page, me);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#operation')).toBeVisible();
  const from = Date.now();
  await expect(page.locator('#lobby-error')).toHaveText(offline, { timeout: 25_000 });
  await expect(page.locator('#operation')).toBeHidden();
  // 서버가 자리를 비우는 15초보다 일찍 포기하지 않는다(누른 뒤 재기 시작할 때까지의 틈을 뺀다).
  expect(Date.now() - from).toBeGreaterThan(14_500);
  // 아직 답이 없으면 다시 눌러도 같은 글로 끝난다.
  await page.locator('#create').click();
  await expect(page.locator('#operation')).toBeVisible();
  await expect(page.locator('#lobby-error')).toHaveText(offline, { timeout: 25_000 });
  await expect(page.locator('#operation')).toBeHidden();
  expect(me.loads).toBe(1);
  // 망이 돌아오면 멈춘 요청은 그대로여도 곧 들어간다.
  wire.back = true;
  await page.locator('#create').click();
  await expect(page.locator('#connection')).toContainText('분대 연결됨', { timeout: 6000 });
  await playing(page, me);
  expect(me.loads).toBe(2);
});

test('files that arrive slowly are waited for while the member still has its place', async ({ page }) => {
  const me = await observe(page);
  const wire = await stalled(page, me);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#operation')).toBeVisible();
  await page.waitForTimeout(11_000);
  await expect(page.locator('#operation')).toBeVisible();
  wire.free();
  await playing(page, me);
  expect([me.loads, me.entered.length]).toEqual([1, 1]);
});

// 한 번 접속한 대원의 새로 고친 화면에서 그리기 파일이 답 없이 멈춘다. WebKit은 같은 탭에서 받은 파일을 다시 청하지 않으므로, 탭의 저장소를 옮긴 새 탭이다.
async function reloadedMember(page: Page, enter = '#create') {
  const me = await observe(page);
  await page.goto(quietRoom);
  await page.locator(enter).click();
  await playing(page, me);
  const stored = await page.evaluate(() => ({ ...sessionStorage }));
  const fresh = await page.context().newPage();
  const seen = await observe(fresh);
  seen.entered.push(me.entered[0]);
  const wire = await stalled(fresh, seen);
  await page.close();
  // 처음 한 번만 넣는다. 새로 고칠 때마다 넣으면 화면이 참가 정보를 잃어도 검사가 통과한다.
  await fresh.addInitScript(values => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', 'yes');
    for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value);
  }, stored);
  // WebKit은 그리기 파일을 받을 때까지 load를 알리지 않는다.
  await fresh.goto(quietRoom, { waitUntil: 'commit' });
  await expect(fresh.locator('#toast')).toContainText(waiting, { timeout: 25_000 });
  await expect(fresh.locator('#operation')).toBeVisible();
  return { fresh, seen, wire };
}

test('a member who had already connected and refreshed on a slow network is told what to do, and gets in when the files arrive', async ({ page }) => {
  const { fresh, seen, wire } = await reloadedMember(page);
  // 알림은 사라졌다가 다시 뜬다. 빈 화면에 말없이 두지 않는다.
  await expect(fresh.locator('#toast')).not.toContainText(waiting);
  await expect(fresh.locator('#toast')).toContainText(waiting, { timeout: 12_000 });
  await expect(fresh.locator('#operation')).toBeVisible();
  wire.free();
  await playing(fresh, seen);
  expect(seen.loads).toBe(1);
});

test('a member who had already connected gets in by refreshing again, as told, once the network is back', async ({ page }) => {
  const { fresh, seen, wire } = await reloadedMember(page);
  wire.back = true;
  await fresh.reload({ waitUntil: 'commit' });
  await playing(fresh, seen);
  expect(seen.loads).toBe(2);
});

// WebKit은 새로 고치기 시작하면 가져오던 파일을 끊고 실패로 알려, 새 화면의 답을 기다리는 동안 옛 화면이 로비로 간다(iOS의 Safari에는 beforeunload가 없어
// 떠나는 중인지도 알 수 없다). 다른 엔진은 그러지 않으므로 새 화면의 답을 붙잡아 두고 파일을 직접 끊는다.
for (const [name, enter] of [['an operation', '#create'], ['the training', '#lobby-tutorial']] as const) {
  test(`${name} that fell back to the lobby while the page was being refreshed is opened by the new page`, async ({ page }) => {
    const { fresh, seen, wire } = await reloadedMember(page, enter);
    let answer = () => { };
    const held = new Promise<void>(resolve => { answer = resolve; });
    await fresh.route(url => url.pathname === '/', async route => { await held; await route.continue(); });
    // Chromium은 넘어가는 중인 화면을 읽지 못하므로, 떠나는 화면이 로비로 간 것을 스스로 알리게 한다.
    const left = fresh.waitForEvent('console', message => message.text() === 'back in the lobby');
    await fresh.evaluate(() => {
      const operation = document.querySelector('#operation') as HTMLElement;
      new MutationObserver(() => { if (operation.hidden) console.log('back in the lobby'); }).observe(operation, { attributes: true });
      setTimeout(() => location.reload(), 0);
    });
    await expect.poll(() => seen.loads).toBe(2);
    wire.cut();
    // 떠나는 화면이 로비로 갔다. 이때 참가 정보를 치운다.
    await left;
    wire.back = true;
    answer();
    await playing(fresh, seen);
    await expect(fresh.locator('body')).toHaveClass(enter === '#create' ? /^(?!.*tutorial)/ : /tutorial/);
  });
}

test('after the notice, refreshing goes back to the training, but not once a new squad was chosen', async ({ page }) => {
  const { fresh, seen, wire } = await reloadedMember(page, '#lobby-tutorial');
  wire.cut();
  await expect(fresh.locator('#lobby-error')).toHaveText(offline);
  const other = await fresh.context().newPage();
  const stored = await fresh.evaluate(() => ({ ...sessionStorage }));
  wire.back = true;
  await fresh.reload({ waitUntil: 'commit' });
  await playing(fresh, seen);
  await expect(fresh.locator('body')).toHaveClass(/tutorial/);
  // 같은 저장소의 탭이 로비에서 분대를 바꾼 뒤에는 새로 고쳐도 로비다. 분대 링크를 연 것과 같다.
  await other.route('**/ws', route => route.abort());
  await other.goto(quietRoom);
  await other.evaluate(values => { for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, value); }, stored);
  await other.evaluate(() => { location.hash = '#squad=' + 'A'.repeat(22); });
  await expect.poll(() => other.evaluate(() => sessionStorage.getItem('argus-failed'))).toBeNull();
  await other.reload();
  await expect(other.locator('#lobby')).toBeVisible();
  await expect(other.locator('#operation')).toBeHidden();
  // "새 분대"(두 번 눌러 만든다)도 같다.
  await other.evaluate(value => sessionStorage.setItem('argus-failed', value), stored['argus-failed']);
  await other.locator('#new-squad').click();
  await other.waitForTimeout(900);
  await other.locator('#new-squad').click();
  await expect.poll(() => other.evaluate(() => sessionStorage.getItem('argus-failed'))).toBeNull();
});

test('refreshing a stalled first entry by hand does not count as having connected, so the lobby notice comes as soon', async ({ page }) => {
  const me = await observe(page);
  await stalled(page, me);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#operation')).toBeVisible();
  await page.waitForTimeout(3000);
  await page.reload({ waitUntil: 'commit' });
  await expect(page.locator('#operation')).toBeVisible();
  await expect(page.locator('#lobby-error')).toHaveText(offline, { timeout: 25_000 });
  await expect(page.locator('#operation')).toBeHidden();
  expect(me.loads).toBe(2);
});

test('leaving a stalled operation before the notice and pressing again does not wait for the stalled files either', async ({ page }) => {
  const me = await observe(page);
  const wire = await stalled(page, me);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#operation')).toBeVisible();
  await page.waitForTimeout(6000);
  await page.locator('#leave').click();
  wire.back = true;
  await page.locator('#create').click();
  await expect(page.locator('#connection')).toContainText('분대 연결됨', { timeout: 6000 });
  await playing(page, me);
  expect(me.loads).toBe(2);
});

test('files that arrive after giving up leave the player in the lobby and are used by the next press', async ({ page }) => {
  const me = await observe(page);
  let sockets = 0;
  page.on('websocket', () => { sockets += 1; });
  const wire = await stalled(page, me);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#lobby-error')).toHaveText(offline, { timeout: 25_000 });
  wire.free();
  await expect(page.locator('#canvas-host canvas')).toHaveCount(1);
  await page.waitForTimeout(500);
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(page.locator('#operation')).toBeHidden();
  expect(sockets).toBe(0);
  await page.locator('#create').click();
  await playing(page, me);
  expect([me.loads, sockets]).toEqual([1, 1]);
});

test('the notice of going back to the room the tab was in survives reopening the page', async ({ page }) => {
  const me = await observe(page);
  // 있던 방의 대원은 화면을 거치지 않고 만든다. 화면으로 들어갔다 오면 WebKit은 그때 받은 그리기 파일을 다시 청하지 않아 실패하지 않는다.
  const member = await (await page.request.post('/api/rooms', { data: { name: 'Back', layout: 'quiet' } })).json() as { room: string; id: string };
  me.entered.push(member);
  await page.goto(quietRoom);
  await page.evaluate(guest => sessionStorage.setItem('argus-guest', JSON.stringify(guest)), member);
  let down = true;
  await files(page, renderer, (route, again) => { if (again) down = false; return down ? route.abort('connectionfailed') : route.continue(); });
  me.loads = 0;
  await page.goto(`${quietRoom}&room=ABCDEF`);
  await page.locator('#join').click();
  await expect.poll(() => me.loads).toBe(2);
  await expect(page.locator('#toast')).toContainText('ABCDEF 방에는 들어갈 수 없어 있던 방으로 돌아왔습니다');
  await playing(page, me);
});

test('leaving while the files are being tried again stays in the lobby, and the next press opens the operation', async ({ page }) => {
  const me = await observe(page);
  let release = () => { }, asked = false, down = true;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await files(page, renderer, async (route, again) => {
    if (!again) return down ? route.abort('connectionfailed') : route.continue();
    asked = true;
    await gate;
    await route.continue();
  });
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect.poll(() => asked).toBe(true);
  await page.locator('#leave').click();
  await expect(page.locator('#lobby')).toBeVisible();
  down = false;
  release();
  await page.waitForTimeout(700);
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(page.locator('#lobby-error')).toHaveText('');
  expect(me.loads).toBe(1);
  await page.locator('#create').click();
  await playing(page, me);
});

test('a graphics device that cannot be used says so, and joining again is the same member', async ({ page }) => {
  const me = await observe(page);
  await page.addInitScript(() => {
    const plain = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof plain;
    Object.assign(window, { repair: () => { HTMLCanvasElement.prototype.getContext = plain; } });
  });
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#lobby-error')).toHaveText(device);
  await expect(page.locator('#operation')).toBeHidden();
  expect(me.loads).toBe(1);
  await page.evaluate(() => (window as unknown as { repair(): void }).repair());
  // 방 코드로 다시 참가해도 새 대원이 아니라 서버에 있는 그 대원이다.
  await page.locator('#room-input').fill(me.entered[0].room);
  await page.locator('#join').click();
  await playing(page, me);
  expect(me.entered.map(entry => entry.id)).toEqual([me.entered[0].id, me.entered[0].id]);
  expect(me.loads).toBe(1);
});
