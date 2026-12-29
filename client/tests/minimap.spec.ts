import { test, expect, type Browser, type CDPSession, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { affinityColors, bodyColor, colors, extractionRadius, team } from '../src/palette';
import type { Snapshot } from '../src/types';
import { quietRoom } from './rooms';
import { relay } from './wire';

// 미니맵이다(2026-11-09 사용자 결정). 맵 전체를 북쪽이 위인 채로 줄여 그린다. 그리는 것은 분대가 본 칸의 지형과 지금 시야, 대원, 본 목표
// (캠프·시설·보급 상자·탈출 지점), 지금 보이는 적, 메인 화면이 보고 있는 범위다. 자리는 PC는 지도 오른쪽 위(경과 시간 아래),
// 터치 화면은 메뉴 버튼 줄 아래 왼쪽이다.

declare global {
  interface Window {
    testWorld: { update(snapshot: Snapshot): void; draw(dt: number): void; reset(): void; overview: boolean; menuOpen: boolean };
  }
}

const phone = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true };
type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
const apart = (a: Box, b: Box) => a.right <= b.left + .5 || b.right <= a.left + .5 || a.bottom <= b.top + .5 || b.bottom <= a.top + .5;

// 실제 World에 미니맵을 붙인 임시 페이지다. 앱의 style.css를 불러 미니맵 크기를 실제 규칙(PC 넓은 창: 최대 200×160px)으로 정한다.
let server: ViteDevServer;
let url: string;

test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    // 실행한 폴더와 관계없이 client 폴더를 root로 둔다. 저장소 루트에서 -c client/playwright.config.ts로 돌리면 /src를 찾지 못했다.
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { host: '127.0.0.1', port: 0 },
    plugins: [{
      name: 'minimap-test-page',
      configureServer(devServer) {
        devServer.middlewares.use('/__minimap_test', (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end(`<!doctype html><html><head><link rel="stylesheet" href="/src/style.css"></head><body style="margin:0">
            <div id="host" style="width:1000px;height:800px"></div>
            <canvas id="minimap" class="minimap" hidden></canvas>
            <script type="module">
              import { World } from '/src/world.ts';
              import { Minimap } from '/src/minimap.ts';
              const world = new World();
              await world.init(document.getElementById('host'));
              world.app.ticker.stop();
              world.minimap = new Minimap(document.getElementById('minimap'));
              window.testWorld = world;
            </script>
          </body></html>`);
        });
      },
    }],
  });
  await server.listen();
  url = server.resolvedUrls!.local[0] + '__minimap_test';
});

test.afterAll(async () => {
  await server.close();
});

// 40×30칸(1920×1440) 맵이다. (10,10)은 부술 수 있는 벽, (12,10)은 부술 수 없는 벽이고, x가 30 이상인 칸은 분대가 아직 보지 못했다.
// 지금 시야는 나와 캠프 둘레의 네모(x 200~700, y 300~930) 하나다. 두 벽은 그 안에 있고, 동료와 적, 다른 목표는 밖에 있다.
function snapshot(): Snapshot {
  const walls = new Uint8Array(40 * 30);
  walls[10 * 40 + 10] = 1;
  walls[10 * 40 + 12] = 2;
  for (let y = 0; y < 30; y++) for (let x = 30; x < 40; x++) walls[y * 40 + x] = 3;
  const player = (id: string, x: number, y: number, state: 'alive' | 'waiting', seat: number) => ({
    id, name: id, x, y, rawX: x * 4096, rawY: y * 4096, slots: ['strike', 'parry', 'grab', 'strike'] as Snapshot['players'][number]['slots'],
    state, seat, connected: true, hasDeployed: true, aim: 0, hp: 6, maxHp: 6, mana: 12, maxMana: 24, busy: 0, actions: [], deploy: 0,
    kills: 0, deaths: 0, ack: 0, landingX: x, landingY: y,
  });
  const enemy = (id: number, kind: 'grunt' | 'breaker', x: number, y: number, tiers: number[]) => ({
    id, kind, name: kind, x, y, rawX: x * 4096, rawY: y * 4096, hp: 1, maxHp: 1, radius: 16, tiers, action: null,
  });
  return {
    type: 'snapshot', version: 6, room: 'ROOM01', you: 'pilot', now: 10, elapsed: 5, phase: 'active', result: null,
    walls: Buffer.from(walls).toString('base64'), mapRevision: 0, seats: 4, squadKills: 0,
    extraction: { x: 1080, y: 1130, progress: 0, duration: 20, unlocked: false },
    map: { width: 1920, height: 1440, cell: 48, columns: 40, rows: 30, campX: 300, campY: 730 },
    rules: { deploy: 5, speed: 180, playerRadius: 13, guardHalfAngle: Math.PI / 3, maxAuraSeconds: 1, skills: [] },
    players: [player('pilot', 400, 730, 'alive', 1), player('mate', 1500, 300, 'alive', 2), player('waiting', 700, 250, 'waiting', 0)],
    enemies: [enemy(901, 'grunt', 1000, 1000, [1, 1, 1]), enemy(902, 'breaker', 600, 1200, [2, 1, 1])],
    facilities: [{ id: 1, x: 900, y: 400, hp: 3, maxHp: 3 }, { id: 2, x: 1200, y: 820, hp: 0, maxHp: 3 }],
    supplies: [
      { id: 1, x: 500, y: 1100, kind: 'objective', objective: true, collected: false, uses: 1, cooldown: 0 },
      { id: 2, x: 800, y: 200, kind: 'field', objective: false, collected: false, uses: 2, cooldown: 0 },
      { id: 3, x: 1000, y: 200, kind: 'field', objective: false, collected: false, uses: 0, cooldown: 0 },
    ],
    effects: [], sight: [[200, 300, 700, 300, 700, 930, 200, 930]], notices: [],
  };
}

// 미니맵 캔버스에서 월드 좌표 자리의 화소를 읽는다. 투명한 화소는 알파가 0이다(상자 바탕은 CSS가 칠한다).
const pixels = (page: Page, points: number[][]) => page.evaluate(points => {
  const canvas = document.getElementById('minimap') as HTMLCanvasElement;
  const context = canvas.getContext('2d')!;
  const sx = canvas.width / 1920, sy = canvas.height / 1440;
  return points.map(([x, y]) => [...context.getImageData(Math.floor(x * sx), Math.floor(y * sy), 1, 1).data]);
}, points);
const rgba = (color: number) => [color >> 16, (color >> 8) & 255, color & 255, 255];
// 둥근 도형의 가장자리처럼 섞인 화소는 색 거리로 본다.
const near = (actual: number[], color: number, tolerance = 60) => {
  const [r, g, b] = rgba(color);
  return actual[3] > 0 && Math.hypot(actual[0] - r, actual[1] - g, actual[2] - b) <= tolerance;
};
// 반투명하게 칠한 색이 아래 화소 위에 섞인 색이다.
const blend = (color: number, under: number[], alpha: number) => {
  const [r, g, b] = rgba(color);
  return (Math.round(r * alpha + under[0] * (1 - alpha)) << 16) | (Math.round(g * alpha + under[1] * (1 - alpha)) << 8) | Math.round(b * alpha + under[2] * (1 - alpha));
};

test.describe('drawing', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(url);
    await page.waitForFunction(() => window.testWorld !== undefined);
  });

  test('the minimap draws the seen terrain, the squad, the seen objectives, the visible enemies and the screen area, and leaves unseen tiles empty', async ({ page }) => {
    await page.evaluate(state => { window.testWorld.update(state); window.testWorld.draw(1 / 60); }, snapshot());
    await expect(page.locator('#minimap')).toBeVisible();
    // 지형: 칸 가운데를 읽는다. 빈 땅, 부술 수 있는 벽, 부술 수 없는 벽은 서로 다른 색이고, 보지 못한 칸은 비어 있다.
    const [floor, breakable, solid, unseen] = await pixels(page, [[5.5 * 48, 5.5 * 48], [10.5 * 48, 10.5 * 48], [12.5 * 48, 10.5 * 48], [35.5 * 48, 15.5 * 48]]);
    expect(unseen[3], '보지 못한 칸').toBe(0);
    expect(floor[3]).toBe(255);
    expect(new Set([floor, breakable, solid].map(color => color.join()))).toHaveProperty('size', 3);
    // 벽은 빈 땅보다 밝고, 부술 수 없는 벽은 메인 화면처럼 부술 수 있는 벽보다 어둡다.
    const light = (color: number[]) => color[0] + color[1] + color[2];
    expect(light(breakable)).toBeGreaterThan(light(solid));
    expect(light(solid)).toBeGreaterThan(light(floor));
    // 지금 시야 안의 땅은 시야 밖의 본 땅보다 한 단계 밝다(2026-11-11 사용자 결정). 시야 밖의 본 땅은 그대로라, 지금 보이지 않는 곳이
    // 지켜보는 곳처럼 읽히지 않는다. 벽은 시야 위에 그려 시야 안에서도 제 색이다(위의 두 벽이 시야 안에 있다).
    const [watched, alsoSeen] = await pixels(page, [[250, 580], [25.5 * 48, 5.5 * 48]]);
    expect(watched[3]).toBe(255);
    expect(light(watched), `시야 안의 땅 ${watched}`).toBeGreaterThan(light(floor) + 30);
    expect(light(watched)).toBeLessThan(light(breakable));
    expect(alsoSeen, '시야 밖의 본 땅').toEqual(floor);
    // 대원은 투입 자리 번호의 대원 색이고(이슈 #47), 대기 중인 대원은 그리지 않는다(메인 화면과 같다).
    const [me, mate, waiting] = await pixels(page, [[400, 730], [1500, 300], [700, 250]]);
    expect(me, '나').toEqual(rgba(team[0]));
    expect(mate, '동료').toEqual(rgba(team[1]));
    expect(waiting, '대기 중인 대원 자리').toEqual(floor);
    // 대원 점에는 밝은 고리를 두르고 적 점에는 두르지 않는다(2026-11-11 사용자 결정). 4번 대원의 색이 병사의 몸 색과 비슷해, 고리가
    // 없으면 대원이 적으로 보인다. 고리 자리(대원은 가운데에서 3.5px, 나는 4.3px)의 화소를 읽는다. 동료는 보지 못한 칸 위에 있어 바탕이 비어 있다.
    const dot = await page.evaluate(() => 1920 / (document.getElementById('minimap') as HTMLCanvasElement).width);
    const [myRing, mateRing, gruntEdge] = await pixels(page, [[400 + 4.3 * dot, 730], [1500 + 3.5 * dot, 300], [1000 + 3.5 * dot, 1000]]);
    expect(Math.min(myRing[0], myRing[1], myRing[2]), `내 고리 ${myRing}`).toBeGreaterThan(200);
    // 동료의 고리는 1px 굵기라 가장자리가 옅게 섞인다. 바탕이 비어 있으므로 흰색이 조금이라도 칠해졌는지 본다.
    expect(Math.min(mateRing[0], mateRing[1], mateRing[2]) > 200 && mateRing[3] > 40, `동료의 고리 ${mateRing}`).toBe(true);
    expect(gruntEdge, '병사 점 둘레에는 고리가 없다').toEqual(floor);
    // 보이는 적은 메인 화면과 같은 몸 색이다. 병사는 병사 색, 분쇄자는 타격 2티어라 타격 빨강이다.
    const [grunt, breaker] = await pixels(page, [[1000, 1000], [600, 1200]]);
    expect(grunt, '병사').toEqual(rgba(bodyColor([1, 1, 1])));
    expect(breaker, '분쇄자').toEqual(rgba(affinityColors.strike));
    // 목표: 남은 시설은 빨강, 부순 시설은 회색, 부목표 보급은 금색, 일반 보급은 청록이다. 다 쓴 상자는 그리지 않는다.
    const [facility, destroyed, objective, field, usedUp] = await pixels(page, [[900, 400], [1200, 820], [500, 1100], [800, 200], [1000, 200]]);
    expect(near(facility, colors.red), `시설 ${facility}`).toBe(true);
    expect(near(destroyed, colors.spent), `부순 시설 ${destroyed}`).toBe(true);
    expect(objective, '부목표 보급').toEqual(rgba(colors.gold));
    expect(field, '일반 보급').toEqual(rgba(colors.teal));
    expect(usedUp, '다 쓴 상자 자리').toEqual(floor);
    // 캠프(네모 테두리)와 탈출 지점(고리)은 청록이다. 테두리 위의 화소를 읽는다. 탈출 지점은 열리기 전이라 고리를 70%로 옅게 그린다.
    const scale = await page.evaluate(() => (document.getElementById('minimap') as HTMLCanvasElement).width / 1920);
    const [camp, extraction] = await pixels(page, [[300 + 3.5 / scale, 730], [1080 + Math.max(extractionRadius, 4 / scale), 1130]]);
    expect(near(camp, colors.teal), `캠프 ${camp}`).toBe(true);
    expect(near(extraction, blend(colors.teal, floor, .7), 25), `탈출 지점 ${extraction}`).toBe(true);
    // 화면 범위: 카메라는 나(400, 730)를 가운데 두고 1000×800px 화면을 0.95배로 본다. 위 테두리(월드 y 310 안팎)는 그 자리의 땅(시야 안)보다 밝다.
    const [edge] = await pixels(page, [[576, 310]]);
    expect(light(edge), `화면 범위 테두리 ${edge}`).toBeGreaterThan(light(watched) + 40);
  });

  test('the minimap redraws the terrain when the squad sees new tiles or a wall breaks', async ({ page }) => {
    const state = snapshot();
    await page.evaluate(state => { window.testWorld.update(state); window.testWorld.draw(1 / 60); }, state);
    // 시야 밖의 본 땅(5,5)과 시야 안의 땅(250, 580)의 색이다.
    const [floor, watched] = await pixels(page, [[5.5 * 48, 5.5 * 48], [250, 580]]);
    // 새 칸을 보고(35,15) 벽이 부서지면(10,10) 판 번호가 바뀐다. 새로 본 칸은 시야 밖이고, 부서진 벽 자리는 시야 안이다.
    const walls = Uint8Array.from(Buffer.from(state.walls, 'base64'));
    walls[15 * 40 + 35] = 0;
    walls[10 * 40 + 10] = 0;
    const next = { ...state, walls: Buffer.from(walls).toString('base64'), mapRevision: 1, now: 10.1 };
    await page.evaluate(state => { window.testWorld.update(state); window.testWorld.draw(1 / 60); }, next);
    expect(await pixels(page, [[35.5 * 48, 15.5 * 48], [10.5 * 48, 10.5 * 48]])).toEqual([floor, watched]);
  });

  test('the minimap hides while the whole map is on the screen and shows again', async ({ page }) => {
    const state = snapshot();
    const shown = (change: (state: Snapshot) => void, overview = false, menuOpen = false) => page.evaluate(({ state, overview, menuOpen }) => {
      window.testWorld.overview = overview;
      window.testWorld.menuOpen = menuOpen;
      window.testWorld.update(state);
      window.testWorld.draw(1 / 60);
      return { minimap: !document.getElementById('minimap')!.hidden, bodyClass: document.body.classList.contains('minimap-on') };
    }, { state: (() => { const copy = structuredClone(state); change(copy); return copy; })(), overview, menuOpen });
    // 메인 화면이 맵 전체를 보이는 동안(M 키·지도 버튼, 투입 전, 작전이 끝난 뒤)에는 미니맵이 필요 없다.
    expect(await shown(() => { }, true), '전체 지도 보기').toEqual({ minimap: false, bodyClass: false });
    expect(await shown(() => { }), '싸우는 중').toEqual({ minimap: true, bodyClass: true });
    expect(await shown(copy => { copy.players[0].state = 'waiting'; copy.now = 10.2; }), '투입 전').toEqual({ minimap: false, bodyClass: false });
    expect(await shown(copy => { copy.now = 10.3; }), '다시 싸우는 중').toEqual({ minimap: true, bodyClass: true });
    expect(await shown(copy => { copy.phase = 'ended'; copy.now = 10.4; }), '작전 종료').toEqual({ minimap: false, bodyClass: false });
    // 터치 화면의 서랍이 열린 동안에도 숨는다. 숨는 때는 이 한 곳(World)에서 정하고 CSS로 따로 숨기지 않는다. 그래서 minimap-on은
    // 늘 "미니맵이 화면에 있다"는 뜻이다.
    expect(await shown(copy => { copy.now = 10.5; }, false, true), '서랍이 열림').toEqual({ minimap: false, bodyClass: false });
    expect(await shown(copy => { copy.now = 10.6; }), '서랍을 닫음').toEqual({ minimap: true, bodyClass: true });
  });

  test('a minimap measured while it is off the screen is measured again instead of keeping a one-pixel picture', async ({ page }) => {
    // 상자가 화면에 없는 동안(크기 0) 잰 값을 굳히면, 다시 보였을 때 1×1 그림이 상자만큼 늘어나 한 덩어리 색으로 뭉개진다.
    // 예전에는 서랍을 연 채 착지하면 그랬다. 화면에 없으면 재지 않고, 다시 그릴 때 잰다.
    const sizes = await page.evaluate(state => {
      const canvas = document.getElementById('minimap') as HTMLCanvasElement;
      window.testWorld.update(state);
      window.testWorld.draw(1 / 60);
      const first = [canvas.width, canvas.height], firstBox = [canvas.clientWidth, canvas.clientHeight];
      // 다른 방(다른 맵 비율)으로 바뀌어 다시 재야 하는 때에, 상자가 다른 이유로 화면에 없다.
      canvas.style.display = 'none';
      const wide = { ...state, room: 'ROOM02', map: { ...state.map, columns: 60, rows: 30, width: 2880, height: 1440 }, walls: btoa(String.fromCharCode(...new Uint8Array(60 * 30))) };
      window.testWorld.update(wide);
      window.testWorld.draw(1 / 60);
      const hidden = [canvas.width, canvas.height];
      canvas.style.display = '';
      window.testWorld.draw(1 / 60);
      return { first, firstBox, hidden, shown: [canvas.width, canvas.height], box: [canvas.clientWidth, canvas.clientHeight] };
    }, snapshot());
    expect(sizes.first).toEqual(sizes.firstBox);
    // 화면에 없는 동안에는 그림 크기를 바꾸지 않는다.
    expect(sizes.hidden).toEqual(sizes.first);
    // 다시 보이면 새 맵 비율(2:1)의 상자에 맞춘다.
    expect(sizes.shown).toEqual(sizes.box);
    expect(sizes.shown).toEqual([198, 99]);
  });

  test('leaving a room clears the map and the minimap so the next room does not start with the last one', async ({ page }) => {
    // 방을 나가면 World.reset이 지난 방의 스냅샷과 그림을 비운다. 다음 방의 첫 스냅샷이 오기 전에 그려도 지난 방이 나오지 않는다.
    const state = snapshot();
    await page.evaluate(state => { window.testWorld.update(state); window.testWorld.draw(1 / 60); }, state);
    await expect(page.locator('#minimap')).toBeVisible();
    const after = await page.evaluate(() => {
      window.testWorld.reset();
      // 다음 작전에서 ticker가 다시 돌 때다. 새 방의 스냅샷은 아직 오지 않았다.
      window.testWorld.draw(1 / 60);
      const main = document.querySelector<HTMLCanvasElement>('#host canvas')!;
      const context = main.getContext('2d')!;
      const data = context.getImageData(0, 0, main.width, main.height).data;
      const colors = new Set<string>();
      for (let i = 0; i < data.length; i += 4 * 97) colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
      return { minimap: !document.getElementById('minimap')!.hidden, bodyClass: document.body.classList.contains('minimap-on'), colors: [...colors] };
    });
    expect(after.minimap, '미니맵').toBe(false);
    expect(after.bodyClass).toBe(false);
    // 메인 화면에는 바탕색(#10191b)만 남는다.
    expect(after.colors, '메인 화면').toEqual(['16,25,27']);
    // 새 방의 스냅샷이 오면 그 방을 그린다.
    await page.evaluate(state => { window.testWorld.update({ ...state, room: 'ROOM02' }); window.testWorld.draw(1 / 60); }, state);
    await expect(page.locator('#minimap')).toBeVisible();
    expect((await pixels(page, [[5.5 * 48, 5.5 * 48]]))[0][3]).toBe(255);
  });

  test('the minimap keeps the proportions of the map inside the size the page allows', async ({ page }) => {
    // 맵 크기는 작전마다 다르다(가로 50~70칸, 세로 38~52칸). 상자는 최대 크기(PC 넓은 창은 200×160px) 안에서 맵의 비율을 따른다.
    // 크기는 CSS가 정하고 JS는 비율(--minimap-ratio)만 알린다. 상자 폭은 테두리(1px씩)를 포함하고, 테두리 안쪽이 맵과 같은
    // 비율이다. 캔버스의 화소 수는 테두리 안쪽의 크기와 같다(이 브라우저의 화소 밀도는 1).
    const fit = (columns: number, rows: number) => page.evaluate(({ state, columns, rows }) => {
      state.map = { ...state.map, columns, rows, width: columns * 48, height: rows * 48 };
      state.walls = btoa(String.fromCharCode(...new Uint8Array(columns * rows)));
      state.room = `ROOM-${columns}x${rows}`;
      window.testWorld.update(state);
      window.testWorld.draw(1 / 60);
      const canvas = document.getElementById('minimap') as HTMLCanvasElement;
      return { width: canvas.clientWidth, height: canvas.clientHeight, buffer: [canvas.width, canvas.height], ratio: document.body.style.getPropertyValue('--minimap-ratio') };
    }, { state: snapshot(), columns, rows });
    expect(await fit(70, 38)).toEqual({ width: 198, height: 107, buffer: [198, 107], ratio: '1.8421' });
    expect(await fit(50, 52)).toEqual({ width: 152, height: 158, buffer: [152, 158], ratio: '0.9615' });
  });
});

// 그림의 화소 수다. 상자 크기는 소수 CSS px일 수 있고(맵 비율로 나눈 높이 등) 브라우저는 상자의 끝과 테두리를 화소 경계에 맞춘다.
// 그래서 정수로 반올림한 CSS 크기에 화소 밀도를 곱하면 브라우저가 실제로 쓰는 화소 수와 어긋나고, 그림 전체가 다시 표본화되어 번진다.
// 여러 맵 비율로 본다. 돌려주는 것은 그림의 화소 수, 브라우저가 알려 준 상자 안쪽의 실제 화소 수, 상자 안쪽의 CSS 크기다.
const mapSizes = [[70, 38], [64, 44], [60, 48], [56, 50], [50, 52]];
const pictureSizes = async (page: Page) => {
  await page.goto(url);
  await page.waitForFunction(() => window.testWorld !== undefined);
  const results = [];
  for (const [columns, rows] of mapSizes) {
    results.push(await page.evaluate(async ({ state, columns, rows }) => {
      state.map = { ...state.map, columns, rows, width: columns * 48, height: rows * 48 };
      state.walls = btoa(String.fromCharCode(...new Uint8Array(columns * rows)));
      state.room = `ROOM-${columns}x${rows}`;
      window.testWorld.update(state);
      window.testWorld.draw(1 / 60);
      // 브라우저가 상자의 실제 화소 수를 알려 줄 때까지(다음 프레임) 기다렸다가 다시 그린다.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.testWorld.draw(1 / 60);
      const canvas = document.getElementById('minimap') as HTMLCanvasElement;
      const device = await new Promise<number[]>(resolve => {
        const observer = new ResizeObserver(entries => {
          const box = entries[0].devicePixelContentBoxSize[0];
          observer.disconnect();
          resolve([box.inlineSize, box.blockSize]);
        });
        observer.observe(canvas, { box: 'device-pixel-content-box' });
      });
      const rect = canvas.getBoundingClientRect(), style = getComputedStyle(canvas);
      const css = [rect.width - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth), rect.height - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth)];
      return { map: `${columns}x${rows}`, density: devicePixelRatio, picture: [canvas.width, canvas.height], device, css, rounded: [canvas.clientWidth, canvas.clientHeight] };
    }, { state: snapshot(), columns, rows }));
  }
  return results;
};

test('the minimap picture has exactly the pixels of its box on a screen with a fractional scale', async ({ playwright }) => {
  // Windows의 150%·125% 배율 같은 화면이다. 그림의 화소 수가 상자의 실제 화소 수와 같아야 번지지 않는다.
  // 검사 브라우저의 화소 밀도 흉내(deviceScaleFactor)는 브라우저가 알려 주는 실제 화소 수까지 바꾸지 못하므로, 배율을 실제로 준 브라우저를 따로 띄운다.
  let differs = 0;
  for (const scale of ['1.5', '1.25']) {
    const browser = await playwright.chromium.launch({ args: [`--force-device-scale-factor=${scale}`, '--window-size=1280,900', '--disable-webgl'] });
    try {
      const page = await browser.newPage({ viewport: null });
      for (const result of await pictureSizes(page)) {
        expect(result.density, '화소 밀도').toBe(Number(scale));
        expect(result.picture, `배율 ${scale}, 맵 ${result.map}`).toEqual(result.device);
        // 예전 방식(정수로 반올림한 CSS 크기 × 화소 밀도)이 실제 화소 수와 다른 경우를 센다.
        if (Math.round(result.rounded[0] * result.density) !== result.device[0] || Math.round(result.rounded[1] * result.density) !== result.device[1]) differs++;
      }
    } finally { await browser.close(); }
  }
  // 이 검사가 예전 방식을 잡아내려면 둘이 다른 경우가 있어야 한다.
  expect(differs, '예전 방식과 다른 경우').toBeGreaterThan(0);
});

test('the minimap picture uses a pixel density of at most two, like the main view', async ({ browser }) => {
  // 화소 밀도가 3인 휴대폰에서도 그림은 CSS 크기의 두 배까지만 만든다. 2~4px 점에서는 그보다 촘촘해도 보이지 않는다.
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 3 });
  try {
    for (const result of await pictureSizes(await context.newPage())) {
      expect(result.density).toBe(3);
      expect(result.picture, `맵 ${result.map}`).toEqual([Math.round(result.css[0] * 2), Math.round(result.css[1] * 2)]);
    }
  } finally { await context.close(); }
});

// 실제 서버로 작전을 시작해 캠프에 투입한다. 첫 스냅샷이 오기 전의 캠프 선택은 아무 일도 하지 않으므로 투입 버튼이 풀릴 때까지 누른다.
async function deployAtCamp(page: Page, tap: boolean) {
  const press = (locator: ReturnType<Page['locator']>) => tap ? locator.tap() : locator.click();
  await expect(async () => {
    await press(page.getByRole('button', { name: '캠프 선택' }));
    await expect(page.locator('#deploy')).toBeEnabled({ timeout: 500 });
  }).toPass();
  await press(page.locator('#deploy'));
}

// 스냅샷마다 안내를 하나씩 더해 알림을 계속 띄운다. 알림은 3.5초 뒤 저절로 사라지므로 새 안내로 살려 둔다. 안내는 실제로 가장 긴 두
// 문장(투입 거절, 연결 복구)을 번갈아 보내 넓고 여러 줄인 알림을 만든다.
async function keepNotice(page: Page) {
  let notice = 1_000_000;
  await page.routeWebSocket(/\/ws$/, ws => {
    const server = ws.connectToServer();
    server.onMessage(message => {
      if (typeof message === 'string') {
        const data = JSON.parse(message);
        const text = notice % 2 ? '아직 보지 못한 곳에는 투입할 수 없습니다.' : '연결을 복구하고 있습니다. 캐릭터와 임무는 계속 진행됩니다.';
        if (data.type === 'snapshot') message = JSON.stringify({ ...data, notices: [...data.notices, { id: notice++, at: data.now, text }] });
      }
      ws.send(message);
    });
  });
}

// 알림이 쓸 수 있는 폭이다. 알림은 글자만큼만 넓어지므로, 이 브라우저처럼 한글을 좁게 그리면 실제보다 좁게 잰다. 아주 긴 줄을 잠시
// 넣어 배치가 허락하는 최대 폭까지 넓힌 뒤 재고 되돌린다(휴대폰 크기 점검도 이렇게 잰다).
const toastRoom = (page: Page) => page.evaluate(() => {
  const toast = document.getElementById('toast')!;
  const saved = toast.innerHTML;
  toast.innerHTML = `<div>${'가'.repeat(200)}</div>`;
  const width = toast.getBoundingClientRect().width;
  toast.innerHTML = saved;
  return width;
});

// 알림이 가장 넓어졌을 때의 오른쪽 끝이다. toastRoom처럼 아주 긴 줄을 잠시 넣어 잰다.
const toastReach = (page: Page) => page.evaluate(() => {
  const toast = document.getElementById('toast')!;
  const saved = toast.innerHTML;
  toast.innerHTML = `<div>${'가'.repeat(200)}</div>`;
  const right = toast.getBoundingClientRect().right;
  toast.innerHTML = saved;
  return right;
});

// 알림 네 줄을 잠시 넣어 보이는 줄을 고른다. 쌓아 보이는 것은 셋까지다. 낮은 화면에서 여섯까지 기다리던 줄이, 화면이 높아져 스크립트가 줄이기 전에
// 모두 펼쳐지면 320×568에서 기술 버튼에 닿았다(PR #63의 CI). 한 줄만 보이는 화면에서는 보이는 줄 위에 줄 사이 여백이 없는지도 본다.
const toastLines = (page: Page) => page.evaluate(() => {
  const toast = document.getElementById('toast')!;
  const saved = toast.innerHTML;
  toast.innerHTML = '<div>첫째</div><div>둘째</div><div>셋째</div><div>넷째</div>';
  const shown = [...toast.children].filter(line => getComputedStyle(line).display !== 'none');
  const texts = shown.map(line => line.textContent);
  if (shown.length === 1 && getComputedStyle(shown[0]).marginTop !== '0px') texts.push(`위쪽 여백 ${getComputedStyle(shown[0]).marginTop}`);
  toast.innerHTML = saved;
  return texts;
});

// 알림이 화면 가운데의 대원과 이름표(위로 45px, 아래로 22px, 양옆 22px)를 덮는지 본다(이슈 #43). 카메라는 대원을 늘 화면 가운데에 둔다.
// 알림 하나와 셋이 밀린 때를 잠시 넣어, 알림의 아래 끝이 대원 자리의 위 끝을 얼마나 넘는지(over, 0 이하면 닿지 않음) 잰다. 옆으로 비켜난 것은
// 치지 않는다. 비키는 폭은 맵 비율에 달려 있다. 긴 안내가 몇 줄로 꺾이는지는 글꼴에 달려 있어, 줄을 직접 나눈 짧은 알림(twoRows, 가장 좁은 화면에서도
// 두 줄)도 둔다. 위쪽 줄과의 사이(gap)와 상자의 높이, 위쪽 줄과 대원 자리의 사이(room)도 함께 돌려준다.
const noticesOnPlayer = (page: Page) => page.evaluate(() => {
  const toast = document.getElementById('toast')!;
  const saved = [toast.hidden, toast.innerHTML] as const;
  const row = document.querySelector('.top-row')!.getBoundingClientRect();
  const playerTop = innerHeight / 2 - 45;
  const longest = ['작전 시작 · 보급 상자에서 마나를 채우고 시설 3곳을 파괴하세요', '연결을 복구하고 있습니다. 캐릭터와 임무는 계속 진행됩니다.', '아직 보지 못한 곳에는 투입할 수 없습니다.'];
  // 가장 긴 안내다. 호출명 16자인 대원이 싸우다 나갔고 구경하는 사람이 있을 때 서버가 보낸다(Match.SeatFreedNotice).
  const seat = '가나다라마바사아자차카타파하거너 작전에서 나감 · 구경 중인 대원이 투입할 수 있습니다';
  const at = (lines: string[]) => {
    toast.hidden = false;
    toast.innerHTML = lines.map(line => `<div>${line}</div>`).join('');
    const box = toast.getBoundingClientRect();
    return { gap: box.top - row.bottom, height: box.height, lineHeight: getComputedStyle(toast).lineHeight, over: box.bottom - playerTop };
  };
  const shown = { twoRows: at(['앞줄<br>뒷줄']), one: at(longest.slice(0, 1)), seat: at([seat]), three: at(longest) };
  toast.hidden = saved[0]; toast.innerHTML = saved[1];
  return { ...shown, room: playerTop - row.bottom };
});

// 화면의 상자들이다. 숨은 요소는 크기가 0이라 빼고 본다.
const boxes = (page: Page, selectors: string[]) => page.evaluate(selectors => selectors.flatMap(selector =>
  [...document.querySelectorAll<HTMLElement>(selector)].filter(element => element.getClientRects().length > 0).map(element => {
    const r = element.getBoundingClientRect();
    return { name: selector, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  })), selectors);

test('on a PC the minimap sits at the top right under the timers and keeps clear of the notices and the combat HUD', async ({ page }) => {
  await keepNotice(page);
  await page.goto('/');
  await page.getByRole('button', { name: '새 작전 시작' }).click();
  await deployAtCamp(page, false);
  await expect(page.locator('#combat-hud')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#minimap')).toBeVisible();
  await expect(page.locator('#toast')).toBeVisible();
  // 옆 패널이 있는 넓은 창부터, 옆 패널이 숨는 760px 이하, 화면을 크게 확대한 좁은 창까지 본다. 규칙이 바뀌는 폭의 양쪽이다.
  for (const width of [1440, 1101, 1100, 761, 760, 600, 441, 440, 360]) {
    await page.setViewportSize({ width, height: 800 });
    // 미니맵과 알림의 위 끝은 main.ts가 재는 경과 시간 상자의 아래 끝(--map-top)을 따른다. 그 값이 바뀌는 다음 프레임까지 기다린다.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const [minimap] = await boxes(page, ['#minimap']);
    const [field] = await boxes(page, ['#battlefield']);
    const [timers] = await boxes(page, ['.timers']);
    const others = await boxes(page, ['.timers', '.map-title', '#toast', '#combat-hud']);
    expect(minimap, `${width}px 미니맵`).toBeDefined();
    // 지도 안의 오른쪽 위다. 경과 시간 상자 아래에 있고, 오른쪽 끝을 경과 시간 상자와 맞춘다.
    expect(minimap.left >= field.left && minimap.right <= field.right + .5, `${width}px 지도 안`).toBe(true);
    expect(minimap.top, `${width}px 경과 시간 아래`).toBeGreaterThanOrEqual(timers.bottom);
    expect(Math.abs(minimap.right - timers.right), `${width}px 오른쪽 끝`).toBeLessThanOrEqual(1);
    for (const other of others) expect(apart(minimap, other), `${width}px 미니맵과 ${other.name}`).toBe(true);
    // 알림은 비켜 가도 쓸 수 있는 폭이 200px 이상이다. 옆 자리가 그보다 좁은 아주 좁은 창(440px 이하)에서는 미니맵 아래로 간다.
    expect(await toastRoom(page), `${width}px 알림 폭`).toBeGreaterThanOrEqual(200);
  }
  // M 키로 맵 전체를 보이는 동안에는 숨고, 다시 누르면 보인다.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('KeyM');
  await expect(page.locator('#minimap')).toBeHidden();
  await page.keyboard.press('KeyM');
  await expect(page.locator('#minimap')).toBeVisible();
});

// 메인 화면(Pixi 캔버스)에 그려진 색들이다. 듬성듬성 읽는다. 검사 브라우저는 WebGL을 꺼 두어 2D 캔버스다.
const mainColors = (page: Page) => page.evaluate(() => {
  const main = document.querySelector<HTMLCanvasElement>('#canvas-host canvas')!;
  const data = main.getContext('2d')!.getImageData(0, 0, main.width, main.height).data;
  const colors = new Set<string>();
  for (let i = 0; i < data.length; i += 4 * 97) colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
  return [...colors];
});

test('leaving an operation does not carry its map, minimap or waiting deploy button into the next one', async ({ page }) => {
  // 서버가 보내는 메시지를 붙잡아 둘 수 있게 웹소켓을 거친다. 붙잡은 동안에는 스냅샷도 투입 답도 오지 않는다. 풀면 차례대로 보낸다.
  let hold = false;
  let release = () => { };
  await page.routeWebSocket(/\/ws$/, ws => {
    const server = ws.connectToServer();
    const held: (string | Buffer)[] = [];
    server.onMessage(message => { if (hold) held.push(message); else ws.send(message); });
    release = () => { hold = false; for (const message of held.splice(0)) ws.send(message); };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '새 작전 시작' }).click();
  await deployAtCamp(page, false);
  await expect(page.locator('#combat-hud')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#minimap')).toBeVisible();
  const firstRoom = await page.locator('#room-code').innerText();
  expect(firstRoom).toMatch(/^[A-Z0-9]{6}$/);
  await expect(page.locator('#roster .member')).toHaveCount(1);
  // 살아 있는 채로 나가, 첫 스냅샷이 오지 않는 다음 작전에 들어간다(연결이 느린 휴대폰에서는 이 사이가 길다).
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  await expect(page.locator('#lobby')).toBeVisible();
  hold = true;
  await page.getByRole('button', { name: '새 작전 시작' }).click();
  await expect(page.locator('#operation')).toBeVisible();
  // 그리기가 몇 프레임 돌아도 지난 방은 보이지 않는다. 예전에는 지난 방의 마지막 스냅샷으로 지도와 미니맵을 다시 그렸다.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  await expect(page.locator('#minimap')).toBeHidden();
  expect(await page.evaluate(() => document.body.classList.contains('minimap-on'))).toBe(false);
  expect(await mainColors(page), '메인 화면에는 바탕색만').toEqual(['16,25,27']);
  // 지도 위의 체력·마나 상자와 투입 안내도 첫 스냅샷이 올 때까지 숨는다.
  await expect(page.locator('#combat-hud')).toBeHidden();
  await expect(page.locator('#deploy-panel')).toBeHidden();
  // 옆 패널과 지도 위쪽 줄의 글자도 지난 방의 것이 아니라 처음 값이다(초대 코드, 명단, 임무 수, 경과 시간).
  await expect(page.locator('#room-code')).toHaveText('------');
  expect(await page.evaluate(() => ['roster', 'facility-list', 'primary-count', 'team-count', 'elapsed', 'extract-progress'].map(id => {
    const element = document.getElementById(id)!;
    return id === 'extract-progress' ? element.style.width : element.innerHTML;
  }))).toEqual(['', '', '0/3', '1 / 4', '00:00', '0%']);
  // 스냅샷이 오면 새 방을 그린다.
  release();
  await expect(page.locator('#deploy-panel')).toBeVisible();
  await expect(page.locator('#room-code')).not.toHaveText('------');
  expect(await page.locator('#room-code').innerText()).not.toBe(firstRoom);
  await expect(async () => {
    await page.getByRole('button', { name: '캠프 선택' }).click();
    await expect(page.locator('#deploy')).toBeEnabled({ timeout: 500 });
  }).toPass();
  // 투입을 누르고 서버의 답이 오기 전에(망이 멈춤) 나간다.
  hold = true;
  await page.locator('#deploy').click();
  await expect(page.locator('#deploy')).toHaveText('투입 준비 중…');
  await expect(page.locator('#deploy')).toBeDisabled();
  await page.getByRole('button', { name: /작전에서 나가기/ }).click();
  // 이번에는 투입 안내가 보이는 채로 나갔다. 다음 작전의 첫 스냅샷이 오기 전에는 지난 방의 투입 안내("투입 준비 중…")도 보이지 않는다.
  await page.getByRole('button', { name: '새 작전 시작' }).click();
  await expect(page.locator('#operation')).toBeVisible();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  await expect(page.locator('#deploy-panel')).toBeHidden();
  release();
  await expect(page.locator('#deploy-panel')).toBeVisible();
  // 다음 작전에서는 투입 버튼이 잠겨 있지 않다. 예전에는 답을 기다리던 표시가 남아, 캠프를 골라도 "투입 준비 중…"인 채 눌리지 않았다.
  await expect(async () => {
    await page.getByRole('button', { name: '캠프 선택' }).click();
    await expect(page.locator('#deploy')).toBeEnabled({ timeout: 500 });
  }).toPass();
  await expect(page.locator('#deploy')).toHaveText('5초 후 투입 ↗');
  await page.locator('#deploy').click();
  await expect(page.locator('#combat-hud')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#minimap')).toBeVisible();
});

class Fingers {
  constructor(private readonly cdp: CDPSession) { }
  down(x: number, y: number) { return this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] }); }
  up(x: number, y: number) { return this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ id: 1, x, y }] }); }
}

async function phonePage(browser: Browser) {
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  await keepNotice(page);
  // 적이 없는 조용한 방에서 잰다. 아래 검사는 착지한 뒤 15초쯤 걸리는데, 생성 작전에서는 캠프에 선 대원이 그 안에 쓰러질 수 있다.
  // 혼자인 대원이 쓰러지면 작전이 끝나 미니맵이 숨는다. 2026-11-16에 시드 300개로 재니 착지 뒤 12초 안에 14판, 15초 안에 78판에서
  // 쓰러졌고, 생성 작전에서 돌리던 이 검사가 실제로 그렇게 한 번 실패했다.
  await page.goto(quietRoom);
  await page.getByRole('button', { name: '새 작전 시작' }).tap();
  // 터치 화면에서 작전을 시작하면 전체 화면이 켜진다. 전체 화면에서는 화면 크기를 바꿀 수 없으므로 끈다.
  await page.waitForFunction(() => document.fullscreenElement !== null);
  await page.evaluate(() => document.exitFullscreen());
  await deployAtCamp(page, true);
  await expect(page.locator('#touch-controls')).toBeVisible({ timeout: 8000 });
  return { context, page };
}

test('on a phone the minimap sits at the left under the top row, keeps clear of the notices and the skill buttons and lets the joystick start on it', async ({ browser }) => {
  const { context, page } = await phonePage(browser);
  try {
    await expect(page.locator('#minimap')).toBeVisible();
    await expect(page.locator('#toast')).toBeVisible();
    const fingers = new Fingers(await context.newCDPSession(page));
    // 조용한 방의 맵은 늘 40×30칸(비율 1.33)이다. 생성 작전의 맵은 가로 50~70칸, 세로 38~52칸이라 비율이 0.96에서 1.84까지고,
    // 미니맵의 폭이 그 비율을 따른다. 그래서 가장 좁은 맵과 가장 넓은 맵의 비율을 덮어써서도 잰다. minimap.ts가 body의 인라인 값으로
    // 알리는 비율(--minimap-ratio)을 !important로 덮는다. 그림은 찌그러지지만 상자의 크기와 자리는 그 비율의 방과 같다.
    // 생성 작전에서 돌릴 때는 방마다 다른 비율을 우연히 봤다. 이제는 양 끝을 늘 본다.
    const ratios: [string, number | undefined][] = [['40×30칸', undefined], ['50×52칸', 50 / 52], ['70×38칸', 70 / 38]];
    // 가로 화면(넓은 것부터 높이 320px까지)과 세로 화면이다. 크기를 바꾸자마자 잰다. 자리와 크기는 CSS가 정하므로 프레임을 기다리지 않는다.
    // 짧은 화면(가로세로가 같거나 세로가 조금 긴 분할 화면·작은 창 360×360·390×400, 폭 400px 미만의 가로 화면 360×340·320×300)과
    // 세로 태블릿(600×900)도 본다(PR #40 리뷰 1·3·5). 문턱 양옆(높이 520·521px)도 둔다. 없으면 문턱을 몇 px 옮겨도
    // 통과했다(PR #40 재리뷰).
    for (const [map, ratio] of ratios) for (const [width, height] of [[844, 390], [740, 360], [667, 375], [640, 360], [658, 320], [640, 320], [601, 320], [568, 320], [533, 320], [520, 300], [480, 320], [404, 360], [403, 360], [400, 360], [360, 340], [320, 300], [390, 844], [390, 664], [390, 521], [390, 520], [390, 400], [360, 360], [320, 568], [320, 533], [600, 900]]) {
      await page.evaluate(ratio => {
        document.getElementById('test-ratio')?.remove();
        if (ratio === null) return;
        const style = document.createElement('style');
        style.id = 'test-ratio';
        style.textContent = `body { --minimap-ratio:${ratio.toFixed(4)} !important }`;
        document.head.append(style);
      }, ratio ?? null);
      await page.setViewportSize({ width, height });
      const [minimap] = await boxes(page, ['#minimap']);
      const [row] = await boxes(page, ['.top-row']);
      const [toast] = await boxes(page, ['#toast']);
      const skills = await boxes(page, ['.touch-skill']);
      const others = await boxes(page, ['.touch-top', '.combat-hud', '.map-top']);
      expect(minimap, `${map} ${width}×${height} 미니맵`).toBeDefined();
      // 테두리(1px씩)를 뺀 그림 칸이 그 비율이다. 덮어쓴 비율이 실제로 상자에 닿았는지도 이것으로 안다.
      expect(Math.abs((minimap.width - 2) / (minimap.height - 2) - (ratio ?? 40 / 30)), `${map} ${width}×${height} 미니맵의 비율`).toBeLessThan(.02);
      // 메뉴 버튼 줄 아래의 왼쪽이고 화면 안이다. 왼쪽 끝은 메뉴 버튼 줄과 같다.
      expect(minimap.top, `${map} ${width}×${height} 위쪽 줄 아래`).toBeGreaterThanOrEqual(row.bottom);
      expect(minimap.left >= 0 && minimap.right <= width && minimap.bottom <= height, `${map} ${width}×${height} 화면 안`).toBe(true);
      expect(Math.abs(minimap.left - row.left), `${map} ${width}×${height} 왼쪽 끝`).toBeLessThanOrEqual(1);
      for (const other of [...others, ...skills]) expect(apart(minimap, other), `${map} ${width}×${height} 미니맵과 ${other.name}`).toBe(true);
      // 알림은 어느 크기에서도 기술 버튼을 덮지 않는다. 가로 화면은 미니맵과 기술 버튼 무리 사이에 둔다. 폭 600px 이하(좁은 가로 화면과
      // 세로 화면)는 미니맵 옆에 자리가 없어 알림이 미니맵을 잠시 덮는다. 그때는 알림이 미니맵 위에 그려진다.
      for (const skill of skills) expect(apart(toast, skill), `${map} ${width}×${height} 알림과 기술 버튼`).toBe(true);
      // 알림이 쓸 수 있는 폭은 크기마다 정해진다. 위쪽 줄 묶음의 폭(화면 − 16)에서 미니맵 쪽(폭 600px 초과)과 기술 버튼 쪽(가로 화면이나
      // 높이 520px 이하에서 188px)을 빼고, 420px까지다. 하한만 보면 나중에 비우는 폭이 늘어도 잡지 못한다(PR #40 리뷰 4).
      const short = width > height || height <= 520;
      // 높이 350px 이하에서는 미니맵 옆을 비우더라도 280px은 남긴다. 가로로 긴 맵의 601×320에서는 212px뿐이라 가장 긴 안내가 세 줄로 꺾여 대원에
      // 걸쳤다(이슈 #65).
      const beside = width > 600 ? Math.min(minimap.width + 8, height <= 350 ? width - 16 - 188 - 280 : Infinity) : 0;
      const room = Math.min(420, width - 16 - beside - (short ? 188 : 0));
      expect(Math.abs(await toastRoom(page) - room), `${map} ${width}×${height} 알림 폭 ${room}`).toBeLessThanOrEqual(1);
      // 가로 화면과 높이 520px 이하의 화면에서는 알림이 아무리 넓어져도 기술 버튼 무리의 왼쪽에서 끝난다. 폭 600px 이하에서 알림이 미니맵을
      // 덮을 때도 기술 버튼 쪽은 그대로 비운다. 위의 겹침 확인만으로는 알림이 버튼보다 위에 있을 때 버튼 쪽으로 넘어온 것을 잡지 못한다.
      // 예전에는 폭 521px 이상만 비워 폭 520px 이하의 가로 화면에서(이슈 #27), 방향으로만 가려 짧은 세로 화면(360×360·390×400)에서(PR #40
      // 리뷰 1) 알림이 기술 버튼의 위쪽을 덮었다.
      if (short) expect(await toastReach(page), `${map} ${width}×${height} 알림의 오른쪽 끝`).toBeLessThanOrEqual(Math.min(...skills.map(skill => skill.left)) + .5);
      // 높이 520px 이하의 화면은 가장 앞 알림 한 줄만 보인다(뒤의 줄은 차례로 보인다, 아래 검사). 셋이 쌓이면 대원을 덮고(이슈 #43), 좁은
      // 화면에서는 기둥으로 꺾여 화면 아래를 넘었다(PR #40 리뷰 3). 그 밖에는 셋을 모두 보인다.
      const low = height <= 520;
      expect(await toastLines(page), `${map} ${width}×${height} 보이는 알림 줄`).toEqual(low ? ['첫째'] : ['첫째', '둘째', '셋째']);
      const notices = await noticesOnPlayer(page);
      if (low) {
        // 위쪽 줄과의 사이 2px, 두 줄이 34px이다. 글꼴이 달라도 같다. 정한 줄 높이를 따로 보는 것은, 기본 검사 글꼴이 정하지 않아도 마침 14px이라서다.
        expect(notices.twoRows.lineHeight, `${map} ${width}×${height} 알림의 줄 높이`).toBe('14px');
        expect(Math.abs(notices.twoRows.gap - 2), `${map} ${width}×${height} 위쪽 줄과 알림의 사이`).toBeLessThan(.5);
        expect(Math.abs(notices.twoRows.height - 34), `${map} ${width}×${height} 두 줄 알림의 높이`).toBeLessThan(.5);
      } else {
        expect(Math.abs(notices.twoRows.gap - 6), `${map} ${width}×${height} 위쪽 줄과 알림의 사이`).toBeLessThan(.5);
      }
      // 낮은 화면과 가로 화면의 알림은 하나든 셋이 밀렸든 대원 위에서 끝난다. 위쪽 줄과 대원 자리의 사이가 알림 두 줄(36px)보다 좁은 화면은 들어갈 자리가 없어
      // 위의 자리와 높이만 본다. 위쪽 줄이 두 줄로 꺾이는 화면(CI 실행기 글꼴의 533×320, 두 글꼴의 480×320, 폭 404px 이하)과 520×300이다.
      // 가장 긴 안내(seat)는 폭 600px을 넘는 화면에서 본다. 그보다 좁은 화면의 자리는 이 이슈(#65)가 바꾸지 않았다.
      // 폭 533px을 넘는 가로 화면은 어느 글꼴에서도 자리가 있어야 하므로, 자리가 없다고 말없이 지나가지 않게 그것부터 본다.
      if (width > height || low) {
        if (width > 533) expect(notices.room, `${map} ${width}×${height} 위쪽 줄과 대원의 사이`).toBeGreaterThanOrEqual(36);
        if (notices.room >= 36) expect(Math.max(notices.twoRows.over, notices.one.over, notices.three.over, width > 600 ? notices.seat.over : 0), `${map} ${width}×${height} 알림이 대원을 덮은 높이`).toBeLessThanOrEqual(0);
      }
      // 비킬지는 화면 폭으로 정한다. 미니맵 폭이 맵 비율(방마다 다름)에 따라 달라, 가로로 긴 맵이면 폭 600px 이하에서 옆 자리가 150px 안팎이다.
      const shifted = await page.locator('#toast').evaluate(toast => parseFloat(getComputedStyle(toast).marginLeft) > 0);
      expect(shifted, `${map} ${width}×${height} 알림이 미니맵 옆으로 비킴`).toBe(width > 600);
      // 280px을 남기느라 미니맵 쪽을 덜 비운 화면은 긴 알림이 미니맵의 오른쪽을 잠시 덮는다. 폭은 위에서 보았다.
      if (width > 600 && beside === minimap.width + 8) expect(apart(minimap, toast), `${map} ${width}×${height} 미니맵과 알림`).toBe(true);
      else expect(await page.evaluate(() => [getComputedStyle(document.getElementById('toast')!).zIndex, getComputedStyle(document.getElementById('minimap')!).zIndex])).toEqual(['1', '0']);
      // 미니맵은 누름을 받지 않는다. 조이스틱 자리(왼쪽 아래)와 겹치는 곳을 누르면 조이스틱이 생긴다. 세로 화면처럼 겹치지 않으면
      // 누를 곳이 없으므로 계산값만 본다.
      expect(await page.locator('#minimap').evaluate(element => getComputedStyle(element).pointerEvents)).toBe('none');
      // 조이스틱은 이 방의 실제 비율에서만 눌러 본다. 덮어쓴 비율에서는 위의 자리만 잰다.
      if (ratio !== undefined) continue;
      const [stick] = await boxes(page, ['#touch-move']);
      const shared = { left: Math.max(minimap.left, stick.left), top: Math.max(minimap.top, stick.top), right: Math.min(minimap.right, stick.right), bottom: Math.min(minimap.bottom, stick.bottom) };
      if (shared.right - shared.left > 4 && shared.bottom - shared.top > 4) {
        const x = (shared.left + shared.right) / 2, y = (shared.top + shared.bottom) / 2;
        const opacity = () => page.locator('#minimap').evaluate(element => getComputedStyle(element).opacity);
        await fingers.down(x, y);
        await expect(page.locator('#touch-base'), `${map} ${width}×${height} 조이스틱`).toBeVisible();
        // 미니맵은 조이스틱보다 위에 그려진다. 겹치는 동안에는 미니맵이 옅어져 받침과 손잡이가 비쳐 보인다(2026-11-11 사용자 결정).
        // toBeVisible은 다른 요소에 가려진 것을 잡지 못하므로 미니맵의 투명도를 본다.
        await expect(page.locator('body'), `${map} ${width}×${height} 겹침 표시`).toHaveClass(/stick-on-minimap/);
        await expect.poll(opacity, `${map} ${width}×${height} 미니맵이 옅어짐`).toBe('0.3');
        await fingers.up(x, y);
        await expect(page.locator('#touch-base')).toBeHidden();
        await expect(page.locator('body')).not.toHaveClass(/stick-on-minimap/);
        await expect.poll(opacity, `${map} ${width}×${height} 미니맵이 돌아옴`).toBe('1');
      }
      // 미니맵에서 먼 곳(조이스틱 자리의 왼쪽 아래)에서 쓰는 조이스틱은 미니맵을 옅게 하지 않는다. 받침과 손잡이는 누른 자리에서 80px까지 간다.
      const far = { x: stick.left + 40, y: stick.bottom - 30 };
      if (far.y - 80 > minimap.bottom || far.x - 80 > minimap.right) {
        await fingers.down(far.x, far.y);
        await expect(page.locator('#touch-base'), `${map} ${width}×${height} 먼 조이스틱`).toBeVisible();
        await expect(page.locator('body')).not.toHaveClass(/stick-on-minimap/);
        await fingers.up(far.x, far.y);
        await expect(page.locator('#touch-base')).toBeHidden();
      }
    }
    await page.evaluate(() => document.getElementById('test-ratio')?.remove());
    // 가로 화면에서는 미니맵이 조이스틱 자리와 겹친다. 위의 누름 확인이 적어도 한 번은 돈다.
    await page.setViewportSize(phone.viewport);
    const [minimap] = await boxes(page, ['#minimap']);
    const [stick] = await boxes(page, ['#touch-move']);
    expect(apart(minimap, stick), '가로 화면에서 미니맵과 조이스틱 자리가 겹침').toBe(false);
    // 미니맵은 위쪽 줄 묶음 안이라 서랍보다 위에 그려진다. 서랍을 연 동안에는 숨고, 닫으면 다시 보인다.
    // 숨기는 것은 CSS가 아니라 World다. 그래서 minimap-on도 함께 빠진다(이 클래스는 늘 "미니맵이 화면에 있다"는 뜻이다).
    await page.getByRole('button', { name: '☰ 메뉴' }).tap();
    await expect(page.locator('.sidebar')).toBeVisible();
    await expect(page.locator('#minimap')).toBeHidden();
    expect(await page.evaluate(() => [document.getElementById('minimap')!.hidden, document.body.classList.contains('minimap-on')])).toEqual([true, false]);
    // 그동안 알림은 미니맵 쪽은 비키지 않고, 기술 버튼 쪽은 그대로 비운다(이 폭에서는 기술 버튼이 서랍 옆에 모두 보인다). 예전에는 둘 다 0이라
    // 높이 320px 안팎의 화면에서 알림이 기술 버튼의 위쪽에 걸쳤다(이슈 #27). 서랍은 위쪽 줄과 알림 아래에서 시작하므로 알림 자리가 바뀌면
    // 서랍 높이도 바뀐다.
    expect(await page.locator('#toast').evaluate(toast => [getComputedStyle(toast).marginLeft, getComputedStyle(toast).marginRight])).toEqual(['0px', '188px']);
    await page.getByRole('button', { name: '☰ 메뉴' }).tap();
    await expect(page.locator('#minimap')).toBeVisible();
    // 지도 버튼으로 맵 전체를 보이는 동안에는 숨고, 다시 누르면 보인다.
    await page.getByRole('button', { name: '지도' }).tap();
    await expect(page.locator('#minimap')).toBeHidden();
    await page.getByRole('button', { name: '지도' }).tap();
    await expect(page.locator('#minimap')).toBeVisible();
    // 미니맵이 숨은 동안(지도 보기, 서랍)에도 가로 화면의 알림은 기술 버튼을 덮지 않는다. 예전에는 미니맵이 보일 때만 비켜,
    // 533·568×320에서 기술 버튼의 위쪽에 5px 걸쳤다(이슈 #27). 알림이 아무리 넓어져도 보이는 기술 버튼의 왼쪽에서 끝나는지 본다.
    // 폭 412px 이하에서는 서랍(폭 min(300px, 85vw))이 2·4번 칸을 다 덮는다. 그때는 오른쪽 끝의 1·3번 칸(104px)만 비운다. 덮인 칸까지 비우면
    // 알림만 좁아져 키가 커지고 서랍이 짧아졌다(PR #40 리뷰 2).
    for (const [width, height] of [[844, 390], [568, 320], [533, 320], [480, 320], [413, 360], [412, 360], [400, 360]]) {
      await page.setViewportSize({ width, height });
      for (const [state, button] of [['지도 보기', '지도'], ['서랍', '☰ 메뉴']]) {
        await page.getByRole('button', { name: button }).tap();
        await expect(page.locator('#minimap'), `${width}×${height} ${state}`).toBeHidden();
        const [toast] = await boxes(page, ['#toast']);
        const skills = await boxes(page, ['.touch-skill']);
        // 서랍 밑에 다 들어간 칸은 보이지 않는다. 그 밖의 칸이 보이는 칸이다.
        const [drawer] = state === '서랍' ? await boxes(page, ['.sidebar']) : [undefined];
        const shown = skills.filter(skill => !drawer || skill.right > drawer.right + .5);
        // 폭 412px 이하에서는 2·4번 칸이 서랍 밑에 다 들어간다. 413px에서는 4번 칸이 1px 보여 기술 버튼 무리를 그대로 비운다.
        if (state === '서랍' && width <= 412) expect(shown, `${width}×${height} ${state}: 보이는 기술 버튼`).toHaveLength(2);
        if (state !== '서랍' || width > 413) expect(shown, `${width}×${height} ${state}: 보이는 기술 버튼`).toHaveLength(4);
        expect(await page.locator('#toast').evaluate(toast => getComputedStyle(toast).marginRight), `${width}×${height} ${state}: 기술 버튼 쪽 여백`)
          .toBe(shown.length === 2 ? '104px' : '188px');
        for (const skill of shown) expect(apart(toast, skill), `${width}×${height} ${state}: 알림과 기술 버튼`).toBe(true);
        expect(await toastReach(page), `${width}×${height} ${state}: 알림의 오른쪽 끝`).toBeLessThanOrEqual(Math.min(...shown.map(skill => skill.left)) + .5);
        await page.getByRole('button', { name: button }).tap();
        await expect(page.locator('#minimap'), `${width}×${height} ${state} 닫음`).toBeVisible();
      }
    }
  } finally { await context.close(); }
});

test('a narrow phone shows notices that came together one after another, each for its own time', async ({ browser }) => {
  // 높이 520px 이하의 화면은 기술 버튼이 보이는 동안 알림을 한 줄씩 보인다. 같은 스냅샷에 온 안내 둘 가운데 앞의 것이 먼저 보이고, 그것이
  // 끝난 뒤 뒤의 것이 3.5초 동안 보인다. 예전에는 가장 새 줄만 보여 앞의 안내가 한 번도 보이지 않고 함께 끝났다(PR #40 재리뷰 가).
  const context = await browser.newContext({ viewport: { width: 400, height: 360 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    const wire = await relay(page);
    await page.goto(quietRoom);
    await page.locator('#create').tap();
    await page.evaluate(() => document.fullscreenElement ? document.exitFullscreen() : undefined);
    await deployAtCamp(page, true);
    await expect(page.locator('body')).toHaveClass(/skills-on/, { timeout: 15000 });
    // 착지 때의 작전 시작 알림이 사라진 뒤에 넣는다.
    await expect(page.locator('#toast')).toBeHidden({ timeout: 10000 });
    let sent = false;
    wire.change = data => {
      if (sent) return data;
      sent = true;
      return { ...data, notices: [...data.notices, { id: 2_000_000, at: data.now, text: '앞의 안내' }, { id: 2_000_001, at: data.now, text: '뒤의 안내' }] };
    };
    const shown = () => page.locator('#toast').evaluate(toast => [...toast.children].filter(line => getComputedStyle(line).display !== 'none').map(line => line.textContent));
    await expect.poll(shown).toEqual(['앞의 안내']);
    const first = Date.now();
    await expect.poll(shown, { timeout: 6000, intervals: [50] }).toEqual(['뒤의 안내']);
    // 앞의 안내는 3.5초 동안 보였다. 뒤의 안내도 그때부터 3.5초 동안 보인다.
    expect(Date.now() - first).toBeGreaterThan(2800);
    const second = Date.now();
    await expect(page.locator('#toast')).toBeHidden({ timeout: 6000 });
    expect(Date.now() - second).toBeGreaterThan(2800);

    // 차례를 기다리는 줄을 같은 글로 다시 띄워도 끝나는 때를 앞당기지 않는다. 안내 하나가 보이는 동안 서랍의 초대 링크 복사를 거듭 누르면
    // 두 번째 누름은 같은 글이라 줄을 늘리지 않고 시간만 늘린다. 앞당기면 복사 알림이 앞 안내가 끝난 뒤 잠깐만 보이고 사라진다.
    sent = false;
    wire.change = data => {
      if (sent) return data;
      sent = true;
      return { ...data, notices: [...data.notices, { id: 2_000_002, at: data.now, text: '다음 안내' }] };
    };
    await expect.poll(shown).toEqual(['다음 안내']);
    await page.locator('#touch-menu').tap();
    await page.locator('#copy-code').tap();
    await page.locator('#copy-code').tap();
    await expect.poll(() => page.locator('#toast div').count()).toBe(2);
    await expect.poll(shown, { timeout: 6000, intervals: [50] }).not.toEqual(['다음 안내']);
    const copied = Date.now();
    await expect(page.locator('#toast')).toBeHidden({ timeout: 6000 });
    expect(Date.now() - copied).toBeGreaterThan(2800);
  } finally { await context.close(); }
});

test('a landscape phone shows waiting notices in turn and gives each its full time when the screen changes', async ({ browser }) => {
  // 이슈 #43: 가로로 든 휴대폰도 알림을 한 줄씩 보인다. 줄의 시간은 보이는 동안에만 준다.
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  try {
    const wire = await relay(page);
    await page.goto(quietRoom);
    await page.locator('#create').tap();
    await page.waitForFunction(() => document.fullscreenElement !== null);
    await page.evaluate(() => document.exitFullscreen());
    await deployAtCamp(page, true);
    await expect(page.locator('body')).toHaveClass(/skills-on/, { timeout: 15000 });
    await expect(page.locator('#toast')).toBeHidden({ timeout: 10000 });
    let id = 3_000_000, down = false;
    const waiting: string[] = [];
    wire.change = data => ({
      ...data,
      notices: [...data.notices, ...waiting.splice(0).map(text => ({ id: id++, at: data.now, text }))],
      players: down ? data.players.map(player => player.id === data.you ? { ...player, state: 'waiting' as const } : player) : data.players,
    });
    const shown = () => page.locator('#toast').evaluate(toast => toast.hidden ? [] : [...toast.children].filter(line => getComputedStyle(line).display !== 'none').map(line => line.textContent));
    const next = (lines: string[]) => expect.poll(shown, { timeout: 6000, intervals: [50] }).toEqual(lines);
    // 함께 온 것은 차례로 보인다. 여섯까지 기다리고, 넘치면 보이던 줄('하나')이 아니라 그다음 줄('둘')이 빠진다. 세 줄까지만 두었을 때는 '하나'가
    // 곧바로 사라졌다.
    // 알림 없이 1.5초를 둔 뒤에 넣는다. 비어 있던 시간을 새 줄이 이미 보인 시간으로 치면 '하나'가 그만큼 일찍 끝난다.
    await page.waitForTimeout(1500);
    waiting.push('하나', '둘', '셋');
    await next(['하나']);
    const first = Date.now();
    waiting.push('넷', '다섯', '여섯', '일곱');
    await expect.poll(() => page.locator('#toast div').count()).toBe(6);
    expect(await shown()).toEqual(['하나']);
    await next(['셋']);
    expect(Date.now() - first).toBeGreaterThan(2800);
    await next(['넷']);
    // 한 줄씩 보이다 쓰러지면 남은 줄이 셋까지 함께 보이고, 함께 3.5초 뒤에 끝난다. 끝나는 때를 차례로 정해 두었을 때는 마지막 줄이 10초 넘게 남았다.
    // 쓰러진 때부터 잰다. 세 줄이 보인 뒤부터 재면, 쓰러질 때 다시 맞추지 않아 세 줄이 3.5초 늦게 펼쳐져도 통과했다(이슈 #67).
    down = true;
    const fallen = Date.now();
    await next(['다섯', '여섯', '일곱']);
    await expect(page.locator('#toast')).toBeHidden({ timeout: 6000 });
    expect(Date.now() - fallen).toBeLessThan(5000);
    // 쓰러져 있는 동안 쌓인 셋은 착지하면 하나씩 차례로 보인다. 착지할 때 다시 맞추지 않으면 가려진 두 줄의 시간도 함께 흘러, 첫 줄이 끝난 뒤
    // 잠깐만 보이고 함께 사라진다(이슈 #67).
    waiting.push('쌓임 하나', '쌓임 둘', '쌓임 셋');
    await next(['쌓임 하나', '쌓임 둘', '쌓임 셋']);
    down = false;
    await expect(page.locator('body')).toHaveClass(/skills-on/);
    await next(['쌓임 하나']);
    await next(['쌓임 둘']);
    const landed = Date.now();
    await next(['쌓임 셋']);
    expect(Date.now() - landed).toBeGreaterThan(1500);
    const third = Date.now();
    await expect(page.locator('#toast')).toBeHidden({ timeout: 6000 });
    expect(Date.now() - third).toBeGreaterThan(1500);
    // 문턱(높이 520px)보다 1px 높은 화면은 함께 온 둘을 쌓아 보이고 함께 끝낸다. 스타일과 스크립트의 문턱이 어긋나면 여기나 아래가 깨진다.
    await page.setViewportSize({ width: 390, height: 521 });
    waiting.push('위', '아래');
    await next(['위', '아래']);
    const stacked = Date.now();
    await expect(page.locator('#toast')).toBeHidden({ timeout: 6000 });
    expect(Date.now() - stacked).toBeLessThan(5000);
    // 쌓아 보던 두 줄은 화면이 문턱까지 낮아지면 한 줄씩 보인다. 가려진 줄도 남은 시간만큼 마저 보인다.
    waiting.push('앞', '뒤');
    await next(['앞', '뒤']);
    await page.setViewportSize({ width: 390, height: 520 });
    await next(['앞']);
    await next(['뒤']);
    const turned = Date.now();
    await expect(page.locator('#toast')).toBeHidden({ timeout: 6000 });
    expect(Date.now() - turned).toBeGreaterThan(1500);
  } finally { await context.close(); }
});

test('turning the phone while the connection is silent still shows stacked notices in turn, and waiting ones together', async ({ browser }) => {
  // 이슈 #65: 스냅샷이 오지 않는 동안(연결이 끊김) 화면을 돌리면 updateUi가 아니라 미디어 조건의 change가 알림 방식을 맞춘다. 예전에는 창의
  // resize로 들었는데, WebKit과 Firefox는 그 안에서 matches가 아직 돌리기 전 값이라 바로잡히지 않았다. Chromium은 새 값이라 예전 코드로도
  // 통과하므로, 두 엔진의 차례를 흉내 낸다. 세 엔진에서 실제로 잰 것은 docs/verification.md에 있다.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    // resize 안에서 읽은 matches는 돌리기 전 값이고, change가 올 때 새 값이 된다.
    await page.addInitScript(() => {
      const read = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, 'matches')!.get!;
      const query = matchMedia('(max-height:520px)');
      let old = read.call(query) as boolean, resizing = false;
      window.addEventListener('resize', () => { resizing = true; }, { capture: true });
      query.addEventListener('change', () => { resizing = false; old = read.call(query); });
      Object.defineProperty(MediaQueryList.prototype, 'matches', { get(this: MediaQueryList) { return resizing && this.media === query.media ? old : read.call(this); } });
    });
    const wire = await relay(page);
    await page.goto(quietRoom);
    await page.locator('#create').tap();
    await page.waitForFunction(() => document.fullscreenElement !== null);
    await page.evaluate(() => document.exitFullscreen());
    await deployAtCamp(page, true);
    await expect(page.locator('body')).toHaveClass(/skills-on/, { timeout: 15000 });
    await expect(page.locator('#toast')).toBeHidden({ timeout: 10000 });
    const shown = () => page.locator('#toast').evaluate(toast => toast.hidden ? [] : [...toast.children].filter(line => getComputedStyle(line).display !== 'none').map(line => line.textContent));
    const next = (lines: string[]) => expect.poll(shown, { timeout: 6000, intervals: [50] }).toEqual(lines);
    let id = 4_000_000;
    // 안내 셋을 넣고, 그 스냅샷 뒤로는 화면에 넘기지 않고 붙잡아 둔다. 알림 방식을 맞출 스냅샷이 오지 않는다.
    const pushThenSilence = (texts: string[]) => {
      wire.change = data => {
        if (texts.length === 0) return data;
        queueMicrotask(() => { wire.holding = true; });
        return { ...data, notices: [...data.notices, ...texts.splice(0).map(text => ({ id: id++, at: data.now, text }))] };
      };
    };
    // 세로 → 가로: 셋이 쌓여 있다가 하나씩 차례로 보인다.
    pushThenSilence(['하나', '둘', '셋']);
    await next(['하나', '둘', '셋']);
    await page.setViewportSize({ width: 844, height: 390 });
    await next(['하나']);
    await next(['둘']);
    const second = Date.now();
    await next(['셋']);
    expect(Date.now() - second, '둘째 줄이 보인 시간').toBeGreaterThan(1500);
    const third = Date.now();
    await next([]);
    expect(Date.now() - third, '셋째 줄이 보인 시간').toBeGreaterThan(1500);
    // 가로 → 세로: 하나씩 기다리던 셋이 함께 보이고, 돌린 때부터 3.5초쯤에 모두 끝난다.
    wire.release();
    await next([]);
    pushThenSilence(['넷', '다섯', '여섯']);
    await next(['넷']);
    await page.setViewportSize({ width: 390, height: 844 });
    const turned = Date.now();
    await next(['넷', '다섯', '여섯']);
    await next([]);
    expect(Date.now() - turned, '기다리던 줄이 남은 시간').toBeLessThan(5000);
  } finally { await context.close(); }
});

test('leaving a room drops its notices so the next room shows only its own', async ({ browser }) => {
  // 이슈 #66: 알림은 로비에서 작전 화면과 함께 숨을 뿐이라, 곧 다른 방에 들어가면 지난 방의 알림이 그 방의 일처럼 보였다.
  const context = await browser.newContext(phone);
  const page = await context.newPage();
  try {
    const wire = await relay(page);
    await page.goto(quietRoom);
    await page.locator('#create').tap();
    await deployAtCamp(page, true);
    await expect(page.locator('body')).toHaveClass(/skills-on/, { timeout: 15000 });
    // 밀려 있는 줄까지 넷을 넣는다.
    let id = 5_000_000;
    const old = ['지난 가', '지난 나', '지난 다', '지난 라'], texts = [...old];
    wire.change = data => ({ ...data, notices: [...data.notices, ...texts.splice(0).map(text => ({ id: id++, at: data.now, text }))] });
    await expect.poll(() => page.locator('#toast').textContent()).toContain('지난 라');
    // 화면이 그린 알림을 바뀔 때마다 적어, 저절로 사라지기 전에 한 번이라도 다시 보였는지 본다.
    await page.locator('#touch-menu').tap();
    await page.locator('#leave').tap();
    await expect(page.locator('#lobby')).toBeVisible();
    // 나간 순간 줄이 비었는지 한 번만 읽는다. 느린 기계에서 새 방에 들어가는 데 3.5초를 넘기면, 비우지 않아도 저절로 사라져 아래의 확인을 지난다.
    expect(await page.locator('#toast div').allTextContents(), '나간 뒤에 남은 알림').toEqual([]);
    const left = Date.now();
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { seenNotices: string[] }).seenNotices = seen;
      const look = () => { for (const line of document.querySelectorAll('#toast:not([hidden]) div')) if (line.getClientRects().length > 0) seen.push(line.textContent!); requestAnimationFrame(look); };
      look();
    });
    await page.locator('#create').tap();
    // 새 방의 합류 안내가 보인다. 그때까지, 그리고 그때 지난 방의 글은 한 번도 보이지 않는다.
    await expect.poll(() => page.locator('#toast').textContent(), { intervals: [50] }).toContain('합류');
    const entered = Date.now() - left;
    const seen = await page.evaluate(() => [...new Set((window as unknown as { seenNotices: string[] }).seenNotices)]);
    expect(seen.filter(text => old.includes(text)), `나간 지 ${entered}ms 뒤의 새 방`).toEqual([]);
  } finally { await context.close(); }
});

test('on a phone the minimap is drawn at its size after landing with the drawer open', async ({ browser }) => {
  // 휴대폰(화소 밀도 3)에서 투입을 누르고 5초를 기다리는 동안 ☰ 서랍을 열고, 연 채로 착지한다(착지는 서랍을 닫지 않는다).
  // 예전에는 서랍이 CSS로만 미니맵을 숨겨, 착지하는 순간 숨은 상자를 0으로 재고 3×1 그림을 굳혔다. 서랍을 닫으면 그 그림이 상자만큼
  // 늘어나 한 덩어리 색으로 보였다.
  const context = await browser.newContext({ ...phone, deviceScaleFactor: 3 });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await page.getByRole('button', { name: '새 작전 시작' }).tap();
    await page.waitForFunction(() => document.fullscreenElement !== null);
    await page.evaluate(() => document.exitFullscreen());
    await deployAtCamp(page, true);
    await page.getByRole('button', { name: '☰ 메뉴' }).tap();
    await expect(page.locator('.sidebar')).toBeVisible();
    // 착지하면 터치 조작이 켜진다(서랍 밑이다).
    await expect.poll(() => page.evaluate(() => !document.getElementById('touch-controls')!.hidden), { timeout: 8000 }).toBe(true);
    // 서랍이 열린 동안에는 착지한 뒤에도 미니맵이 숨어 있다.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.evaluate(() => [document.getElementById('minimap')!.hidden, document.body.classList.contains('minimap-on')])).toEqual([true, false]);
    await page.getByRole('button', { name: '☰ 메뉴' }).tap();
    await expect(page.locator('#minimap')).toBeVisible();
    // 그림의 화소 수가 상자에 맞는다(화소 밀도는 2까지 쓴다).
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const size = await page.locator('#minimap').evaluate(element => {
      const canvas = element as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      return { picture: [canvas.width, canvas.height], css: [rect.width - 2, rect.height - 2] };
    });
    expect(size.picture).toEqual([Math.round(size.css[0] * 2), Math.round(size.css[1] * 2)]);
    expect(size.picture[0]).toBeGreaterThan(200);
  } finally { await context.close(); }
});
