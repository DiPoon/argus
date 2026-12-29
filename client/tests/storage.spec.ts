import { expect, test, type Page } from '@playwright/test';
import type { Snapshot } from '../src/types';
import { quietRoom } from './rooms';

// 탭 저장소(sessionStorage)를 쓸 수 없는 탭에서도 작전에 들어가고 나온다(이슈 #70, src/tabstore.ts).
// 저장소에 닿는 것만으로 예외가 나는 브라우저, 값이 null인 브라우저(Firefox의 dom.storage.enabled=false), 용량이 차 쓰기만 실패하는 탭을 가른다.
const blocked = {
  throws: () => Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => { throw new DOMException('denied', 'SecurityError'); } }),
  null: () => Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => null }),
};
// 이 탭의 저장소를 실제로 꽉 채운다. 한 글자도 더 들어가지 않는다.
const fill = (page: Page) => page.evaluate(() => {
  let size = 1 << 23, index = 0;
  while (size >= 1) {
    try { sessionStorage.setItem(`fill-${index}`, 'x'.repeat(size)); index += 1; } catch { size = Math.floor(size / 2); }
  }
  // 열쇠의 길이도 용량에 든다. 짧은 열쇠로 남은 몇 글자까지 채운다.
  for (let i = 0; i < 100; i++) try { sessionStorage.setItem(String.fromCharCode(200 + i), ''); } catch { break; }
  try { sessionStorage.setItem('argus-guest', '{}'); } catch (error) { return (error as DOMException).name; }
  return '쓰기가 됨';
});

function observe(page: Page) {
  const seen = { errors: [] as string[], entries: 0, hellos: [] as string[], snapshot: undefined as Snapshot | undefined };
  page.on('pageerror', error => seen.errors.push(error.message));
  page.on('request', request => { if (/\/api\/(squads\/enter|rooms|rooms\/\w+\/join)$/.test(request.url())) seen.entries += 1; });
  page.on('websocket', ws => {
    ws.on('framesent', frame => { const data = JSON.parse(frame.payload.toString()); if (data.type === 'hello') seen.hellos.push(data.room); });
    ws.on('framereceived', frame => { const data = JSON.parse(frame.payload.toString()); if (data.type === 'snapshot') seen.snapshot = data; });
  });
  return seen;
}
const notice = '참가 정보를 저장하지 못했습니다 · 새로 고치면 이 대원으로 돌아오지 못합니다';

for (const mode of ['throws', 'null', 'full'] as const) {
  test(`a tab whose session storage ${mode === 'throws' ? 'cannot be touched' : mode === 'null' ? 'is null' : 'is full'} still enters once, plays, leaves and goes back to the same member`, async ({ page }) => {
    const me = observe(page);
    if (mode !== 'full') await page.addInitScript(blocked[mode]);
    await page.goto(quietRoom);
    if (mode === 'full') expect(await fill(page)).toBe('QuotaExceededError');
    await page.locator('#create').click();
    // 한 번 눌러 작전이 열리고, 새로 고치면 돌아오지 못한다는 것을 알린다.
    await expect(page.locator('#toast')).toContainText(notice);
    await expect.poll(() => me.snapshot?.players.length).toBe(1);
    const first = { room: me.snapshot!.room, id: me.snapshot!.you };
    expect([me.entries, me.hellos]).toEqual([1, [first.room]]);
    await page.locator('#camp').click();
    await page.locator('#deploy').click();
    await expect.poll(() => me.snapshot?.players[0].state, { timeout: 10000 }).toBe('alive');
    // 나가면 로비로 돌아오고 연결도 정리된다. 방 코드로 다시 들어가면 새 대원이 아니라 나왔던 대원이다(저장소가 될 때와 같다).
    await page.locator('#leave').click();
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#connection')).toContainText('투입 대기');
    me.snapshot = undefined;
    await page.locator('#room-input').fill(first.room);
    await page.locator('#join').click();
    await expect.poll(() => me.snapshot?.you).toBe(first.id);
    expect(me.snapshot!.room).toBe(first.room);
    expect(me.snapshot!.players.map(player => player.id)).toEqual([first.id]);
    await expect(page.locator('#toast')).toContainText('나갔던 대원으로 돌아왔습니다');
    // 새로 고치면 알린 대로 로비다. 오류 없이 다시 시작할 수 있다.
    await page.reload();
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#create')).toBeEnabled();
    expect(me.errors).toEqual([]);
  });
}

test('a tab that cannot write drops the older saved entry, so a reload never goes back to the room before', async ({ page, browser }) => {
  const me = observe(page);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect.poll(() => me.snapshot?.room).toBeTruthy();
  const old = me.snapshot!.room;
  const context = await browser.newContext();
  try {
    const host = await context.newPage(), other = observe(host);
    await host.goto(quietRoom);
    await host.locator('#create').click();
    await expect.poll(() => other.snapshot?.room).toBeTruthy();
    const next = other.snapshot!.room;
    expect(next).not.toBe(old);
    // 있던 방의 복구 정보를 둔 채 다른 방의 초대 링크를 연다. 그 뒤로 이 탭은 쓰기만 되지 않는다.
    await page.addInitScript(() => {
      const plain = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (this === sessionStorage) throw new DOMException('full', 'QuotaExceededError');
        plain.call(this, key, value);
      };
    });
    await page.goto(`${quietRoom}&room=${next}`);
    await page.locator('#join').click();
    await expect.poll(() => me.snapshot?.room).toBe(next);
    await page.goto(quietRoom);
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#operation')).toBeHidden();
    expect(me.errors).toEqual([]);
  } finally { await context.close(); }
});

test('a tab that can save says nothing about saving, and a reload goes back to the same member', async ({ page }) => {
  const me = observe(page);
  await page.goto(quietRoom);
  await page.locator('#create').click();
  await expect(page.locator('#toast')).toContainText('합류');
  expect(await page.locator('#toast').textContent()).not.toContain('저장하지 못했습니다');
  await expect.poll(() => me.snapshot?.you).toBeTruthy();
  const id = me.snapshot!.you;
  me.snapshot = undefined;
  await page.reload();
  await expect.poll(() => me.snapshot?.you).toBe(id);
  expect([me.entries, me.errors]).toEqual([1, []]);
});
