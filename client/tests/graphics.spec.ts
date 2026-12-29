import { expect, test, type Page, type Route } from '@playwright/test';
import type { Snapshot } from '../src/types';
import { quietRoom } from './rooms';

// 그래픽을 준비하지 못한 때(이슈 #76, main.ts의 prepareWorld·showOperation). 그리기 파일을 받지 못한 것과 그래픽 장치를 쓸 수 없는 것을 갈라 알리고,
// 다시 누르면 같은 대원으로 들어간다. Chromium은 가져오지 못한 파일을 페이지가 살아 있는 동안 기억하므로 다시 누르면 화면이 스스로 새로 고친다.
const offline = '그래픽 파일을 받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.';
const refresh = '그래픽 파일을 받지 못했습니다. 페이지를 새로 고친 뒤 다시 눌러 주세요.';
const device = '그래픽 초기화에 실패했습니다. 브라우저의 하드웨어 가속을 확인해 주세요.';
// 처음에 가져오는 렌더러와, 렌더러를 받은 뒤에야 가져오는 파일이다.
const renderer = /\/assets\/\w+Renderer-.*\.js/, late = /\/assets\/browserAll-.*\.js/;

function observe(page: Page) {
  const seen = { loads: 0, entered: [] as { room: string; id: string }[], snapshot: undefined as Snapshot | undefined, errors: [] as string[] };
  page.on('request', request => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) seen.loads += 1; });
  page.on('pageerror', error => seen.errors.push(error.message));
  page.on('response', async response => {
    if (/\/api\/(squads\/enter|rooms|rooms\/\w+\/join)$/.test(response.url()) && response.ok()) seen.entered.push(await response.json());
  });
  page.on('websocket', ws => ws.on('framereceived', frame => { const data = JSON.parse(frame.payload.toString()); if (data.type === 'snapshot') seen.snapshot = data; }));
  return seen;
}
// 그리기 파일의 요청을 how가 정하는 대로 다룬다. 화면이 다시 받아 보는 요청(fetch)과 브라우저가 가져오는 요청을 가를 수 있다.
async function files(page: Page, which: RegExp, how: (route: Route, again: boolean) => Promise<void> | void) {
  await page.route(which, route => how(route, route.request().resourceType() === 'fetch'));
}
async function playing(page: Page, me: ReturnType<typeof observe>) {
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
    const me = observe(page);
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
    await playing(page, me);
    // 누를 때마다 서버가 돌려준 대원이 같다.
    expect(new Set(me.entered.map(entry => entry.id)).size).toBe(1);
  });
}

test('when the network is back right after the files failed, the operation opens by itself, even with another room\'s invite in the address', async ({ page }) => {
  const me = observe(page);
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
  const me = observe(page);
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
  const me = observe(page);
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

test('a tab that cannot keep its member says to refresh instead of reopening the page by itself', async ({ page }) => {
  const me = observe(page);
  await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => { throw new DOMException('denied', 'SecurityError'); } }));
  await files(page, renderer, (route, again) => again ? route.continue() : route.abort('connectionfailed'));
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#lobby-error')).toHaveText(refresh);
  await expect(page.locator('#operation')).toBeHidden();
  expect(me.loads).toBe(1);
});

test('leaving while the files are being tried again stays in the lobby, and the next press opens the operation', async ({ page }) => {
  const me = observe(page);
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
  const me = observe(page);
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
