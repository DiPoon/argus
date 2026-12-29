import { test, expect, type Page } from '@playwright/test';
import {
  actionOf, assign, clearAt, codesOf, defaultBindings, historyShortcut, inputLabel, keyInput, parseBindings, refusal, sendsMetaKeyups, withRo, type Action, type Bindings,
} from '../src/keys';
import type { Player, Snapshot } from '../src/types';
import { quietRoom } from './rooms';
import { relay } from './wire';

// 키 설정(이슈 #44)이다. 앞의 일곱 검사는 keys.ts의 계산만 보므로 브라우저 없이 돈다. 나머지는 이슈의 장면을 실제 화면과 서버로 본다.

// 키 설정 전에는 코드에 박혀 있던 키다. 기본값은 이것과 같아야 한다(이슈 #44 "기본 키를 바꾸지 않는다").
const builtIn: Record<Action, string[]> = {
  slot1: ['Mouse0', 'Digit1'], slot2: ['Mouse2', 'Digit2'], slot3: ['Space', 'Digit3'], slot4: ['KeyQ', 'Digit4'],
  up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'], map: ['KeyM', ''],
};

test('the default keys are the ones that were built in, and every one of them can be chosen', () => {
  expect(defaultBindings).toEqual(builtIn);
  expect(parseBindings(null)).toEqual(builtIn);
  for (const inputs of Object.values(builtIn)) for (const input of inputs) if (input) expect(refusal(input), input).toBeUndefined();
  // 기본값의 이름은 예전 화면의 글과 같다(기술 막대 "좌클릭 / 1" 등).
  expect(Object.values(builtIn).flat().filter(Boolean).map(input => inputLabel(input)))
    .toEqual(['좌클릭', '1', '우클릭', '2', 'Space', '3', 'Q', '4', 'W', '↑', 'S', '↓', 'A', '←', 'D', '→', 'M']);
});

test('a key already used by another action swaps places with the old key, and a cleared place stays empty', () => {
  // 비어 있던 키를 고르면 그 자리의 키만 바뀐다. 밀려난 Q는 어느 동작에도 없다.
  let bindings = assign(defaultBindings, 'slot4', 0, 'Shift');
  expect(bindings.slot4).toEqual(['Shift', 'Digit4']);
  expect(actionOf(bindings, 'KeyQ')).toBeUndefined();
  // 다른 동작의 키를 고르면 두 자리를 맞바꾼다. W를 넷째 칸에 붙이면 위로 걷기에는 넷째 칸에 있던 Shift가 간다.
  bindings = assign(bindings, 'slot4', 0, 'KeyW');
  expect(bindings.slot4).toEqual(['KeyW', 'Digit4']);
  expect(bindings.up).toEqual(['Shift', 'ArrowUp']);
  // 같은 동작의 다른 자리에 있는 키를 고르면 그 동작 안에서 자리만 바꾼다.
  expect(assign(defaultBindings, 'slot1', 0, 'Digit1').slot1).toEqual(['Digit1', 'Mouse0']);
  // 빈 자리와 맞바꾸면 옮겨 간 쪽이 빈다. 지도의 둘째 자리(빈 자리)에 우클릭을 붙이면 2번 칸의 첫째 자리가 빈다.
  bindings = assign(defaultBindings, 'map', 1, 'Mouse2');
  expect(bindings.map).toEqual(['KeyM', 'Mouse2']);
  expect(bindings.slot2).toEqual(['', 'Digit2']);
  expect(clearAt(defaultBindings, 'slot4', 1).slot4).toEqual(['KeyQ', '']);
  // 원래 값은 바꾸지 않는다.
  expect(defaultBindings).toEqual(builtIn);
});

test('saved keys that are malformed, refused or used twice fall back to the defaults, and actions missing from them take the free defaults', () => {
  const saved = (bindings: Partial<Record<Action, unknown>>) => JSON.stringify(bindings);
  const shifted = assign(defaultBindings, 'slot4', 0, 'Shift');
  expect(parseBindings(JSON.stringify(shifted))).toEqual(shifted);
  for (const broken of ['{', '[]', '"KeyQ"', 'null', saved({ ...shifted, slot4: ['Shift'] }), saved({ ...shifted, slot4: ['Shift', 4] }),
    saved({ ...shifted, slot4: ['ControlLeft', 'Digit4'] }), saved({ ...shifted, slot4: ['Shift', 'Shift'] }), saved({ ...shifted, slot1: ['Shift', 'Digit1'] })]) {
    expect(parseBindings(broken), broken).toEqual(builtIn);
  }
  // 나중에 더한 동작처럼 저장한 값에 없는 동작은 기본값을 쓴다. 그 기본값의 키를 다른 동작에 이미 붙였으면 그 자리는 빈다.
  const { map: _map, ...withoutMap } = assign(defaultBindings, 'slot4', 0, 'KeyM');
  expect(parseBindings(saved(withoutMap)).map).toEqual(['', '']);
  expect(parseBindings(saved(withoutMap)).slot4).toEqual(['KeyM', 'Digit4']);
});

test('keys that the browser or the system takes are refused with a reason, and the two Shift keys are one key', () => {
  // 지금 탭의 주소를 옮기는 단축키(뒤로·앞으로 가기)다. 키 설정 화면이 열린 동안 막는다(PR #45 넷째 리뷰 1). 다른 조합(Ctrl+←, Alt+E, Cmd+R)은 아니다.
  const shortcut = (code: string, altKey: boolean, metaKey: boolean) => historyShortcut({ code, altKey, metaKey });
  expect([shortcut('ArrowLeft', true, false), shortcut('ArrowRight', true, false), shortcut('ArrowLeft', false, true), shortcut('ArrowRight', false, true),
    shortcut('BracketLeft', false, true), shortcut('BracketRight', false, true), shortcut('Home', true, false)]).toEqual([true, true, true, true, true, true, true]);
  expect([shortcut('ArrowLeft', false, false), shortcut('ArrowUp', true, false), shortcut('BracketLeft', true, false), shortcut('KeyE', true, false),
    shortcut('KeyR', false, true), shortcut('Home', false, true)]).toEqual([false, false, false, false, false, false]);
  // NumLock을 끈 숫자판 4·6·7은 code가 Numpad4·6·7인 채 key가 ArrowLeft·ArrowRight·Home이다. 브라우저는 방향키·Home으로 받아 단축키가 된다(다섯째 리뷰 1).
  // NumLock을 켠 숫자판 4(key 4)는 아니다.
  const numpad = (code: string, key: string, altKey: boolean, metaKey: boolean) => historyShortcut({ code, key, altKey, metaKey });
  expect([numpad('Numpad4', 'ArrowLeft', true, false), numpad('Numpad6', 'ArrowRight', false, true), numpad('Numpad7', 'Home', true, false),
    numpad('Numpad4', '4', true, false)]).toEqual([true, true, true, false]);
  // macOS의 홈 페이지(Cmd+Shift+H, 자판이 다르면 H가 다른 자리)와 리눅스 Firefox의 뒤로·앞으로(Ctrl+[·])다(여섯째 리뷰 2). Cmd+H(앱 숨기기),
  // Ctrl+Shift+H(방문 기록), Cmd+Shift+[(탭 바꾸기)는 지금 탭의 주소를 옮기지 않는다.
  const combo = (code: string, key: string, held: string) => historyShortcut({ code, key, altKey: held.includes('alt'), metaKey: held.includes('meta'), ctrlKey: held.includes('ctrl'), shiftKey: held.includes('shift') });
  expect([combo('KeyH', 'h', 'meta shift'), combo('KeyJ', 'H', 'meta shift'), combo('BracketLeft', '[', 'ctrl'), combo('BracketRight', ']', 'ctrl')]).toEqual([true, true, true, true]);
  expect([combo('KeyH', 'h', 'meta'), combo('KeyH', 'H', 'shift'), combo('KeyH', 'H', 'ctrl shift'), combo('BracketLeft', '{', 'meta shift'), combo('BracketLeft', '[', '')])
    .toEqual([false, false, false, false, false]);
  for (const [code, reason] of [['Escape', 'Esc'], ['Delete', 'Delete'], ['Backspace', 'Backspace'], ['Tab', 'Tab'], ['F5', '기능 키'], ['F12', '기능 키'], ['ControlLeft', 'Ctrl'],
    ['AltRight', 'Alt'], ['MetaLeft', 'Windows 키'], ['CapsLock', '켜고 끄는'], ['NumLock', '켜고 끄는'], ['Lang1', '입력기'], ['HangulMode', '입력기'],
    ['PrintScreen', '운영체제'], ['ContextMenu', '운영체제'], ['BrowserBack', '고를 수 없습니다'], ['MediaPlayPause', '고를 수 없습니다'], ['', '고를 수 없습니다']]) {
    expect(refusal(keyInput(code)), code).toContain(reason);
  }
  for (const code of ['KeyQ', 'Digit0', 'Numpad5', 'NumpadEnter', 'ArrowLeft', 'Space', 'ShiftLeft', 'ShiftRight', 'Enter', 'Insert', 'Home', 'End',
    'PageUp', 'PageDown', 'Semicolon', 'IntlBackslash']) {
    expect(refusal(keyInput(code)), code).toBeUndefined();
  }
  for (let button = 0; button < 5; button++) expect(refusal(`Mouse${button}`)).toBeUndefined();
  expect(refusal('Mouse5')).toBeDefined();
  expect(keyInput('ShiftLeft')).toBe('Shift');
  expect(keyInput('ShiftRight')).toBe('Shift');
  expect(codesOf('Shift')).toEqual(['ShiftLeft', 'ShiftRight']);
});

test('key names follow the keyboard layout where the browser tells it, and fall back to the key position elsewhere', () => {
  // 브라우저가 자판의 글자를 알려 주지 않으면(Firefox·Safari) 미국 자판 자리의 이름이다.
  expect(['KeyQ', 'KeyW', 'Digit1', 'Semicolon', 'Numpad1', 'NumpadEnter', 'Mouse1', 'Mouse3', 'Mouse4', 'PageDown', 'ArrowUp', 'Shift'].map(input => inputLabel(input)))
    .toEqual(['Q', 'W', '1', ';', 'Num 1', 'Num Enter', '휠 클릭', '마우스4', '마우스5', 'PgDn', '↑', 'Shift']);
  // ISO 자판(유럽)의 왼쪽 Shift 옆 키(IntlBackslash)는 Backslash와 다른 이름이다. 둘 다 \로 보이면 가릴 수 없었다(PR #45 리뷰 6).
  expect(['IntlBackslash', 'Backslash'].map(input => inputLabel(input))).toEqual(['<>', '\\']);
  // AZERTY 자판이면 그 자판의 글자다(KeyQ는 A, KeyW는 Z, Digit1은 &). 글쇠가 아닌 키는 정해 둔 이름 그대로다.
  const azerty = new Map([['KeyQ', 'a'], ['KeyW', 'z'], ['Digit1', '&'], ['Semicolon', 'm'], ['Space', ' ']]);
  expect(['KeyQ', 'KeyW', 'Digit1', 'Semicolon', 'Space', 'Mouse0'].map(input => inputLabel(input, azerty))).toEqual(['A', 'Z', '&', 'M', 'Space', '좌클릭']);
  // 대문자는 로케일을 타지 않고, 대문자가 한 글자가 아니면 원래 글자다. 독일 자판의 ß가 SS로, 터키어 환경의 i가 İ로 보이지 않는다(PR #45 재리뷰 5).
  // 키캡처럼 ü는 Ü다.
  const german = new Map([['Minus', 'ß'], ['KeyI', 'i'], ['BracketLeft', 'ü']]);
  expect(['Minus', 'KeyI', 'BracketLeft'].map(input => inputLabel(input, german))).toEqual(['ß', 'I', 'Ü']);
  // 두 키가 같은 이름이 되지 않는다. 대문자가 다른 키와 같아지는 글자는 두 키 모두 자판이 준 글자 그대로다(PR #45 셋째 리뷰 2). 그리스어 자판의
  // ς(W 자리)·σ(S 자리)가 둘 다 Σ로, 터키어 Q 자판의 ı(I 자리)·i(작은따옴표 자리)가 둘 다 I로 보였다. 같은 자판의 다른 글자는 대문자다.
  const greek = new Map([['KeyW', 'ς'], ['KeyS', 'σ'], ['KeyA', 'α'], ['KeyD', 'δ']]);
  expect(['KeyW', 'KeyS', 'KeyA', 'KeyD'].map(input => inputLabel(input, greek))).toEqual(['ς', 'σ', 'Α', 'Δ']);
  const turkish = new Map([['KeyI', 'ı'], ['Quote', 'i'], ['KeyE', 'e'], ['Semicolon', 'ş']]);
  expect(['KeyI', 'Quote', 'KeyE', 'Semicolon'].map(input => inputLabel(input, turkish))).toEqual(['ı', 'i', 'E', 'Ş']);
  const russian = new Map([['KeyQ', 'й'], ['BracketLeft', 'х'], ['Backquote', 'ё']]);
  expect(['KeyQ', 'BracketLeft', 'Backquote'].map(input => inputLabel(input, russian))).toEqual(['Й', 'Х', 'Ё']);
  // 자판의 두 자리가 똑같은 글자를 주면 자리 이름이다. ISO 키보드에 미국 자판을 쓰면 IntlBackslash도 \를 주어 Backslash와 둘 다 \로 보였다(다섯째 리뷰 4).
  const isoUs = new Map([['IntlBackslash', '\\'], ['Backslash', '\\'], ['KeyA', 'a']]);
  expect(['IntlBackslash', 'Backslash', 'KeyA'].map(input => inputLabel(input, isoUs))).toEqual(['<>', '\\', 'A']);
  // 숫자 줄의 글자는 키캡에도 소문자라 그대로다. AZERTY의 숫자 줄이 É·È·Ç·À로 보였다(셋째 리뷰 2).
  const french = new Map([['Digit2', 'é'], ['Digit7', 'è'], ['Digit9', 'ç'], ['Digit0', 'à'], ['KeyQ', 'a']]);
  expect(['Digit2', 'Digit7', 'Digit9', 'Digit0', 'KeyQ'].map(input => inputLabel(input, french))).toEqual(['é', 'è', 'ç', 'à', 'A']);
});

test('key names take 로 or 으로 by the sound they end with', () => {
  // 받침이 없거나 ㄹ이면 "로", 그 밖의 받침이면 "으로"다(PR #45 재리뷰 4). "로"로 박아 두었을 때 "우클릭로", "키 없음로"가 됐다.
  expect(['좌클릭', '우클릭', '휠 클릭', '키 없음', '마우스4', 'Space', 'Shift', 'Enter', 'Home', 'PgDn', 'E', 'L', 'M', 'N', 'R', '1', '3', '0', 'Num 6', 'Num 7', '↑']
    .map(withRo)).toEqual(['좌클릭으로', '우클릭으로', '휠 클릭으로', '키 없음으로', '마우스4로', 'Space로', 'Shift로', 'Enter로', 'Home으로', 'PgDn으로', 'E로', 'L로', 'M으로',
      'N으로', 'R로', '1로', '3으로', '0으로', 'Num 6으로', 'Num 7로', '↑로']);
  // 여러 이름을 이은 글은 마지막 이름으로 고른다(첫 방문 화면의 "좌클릭·E·N으로 받아칩니다").
  expect(['좌클릭·E·N', '좌클릭·우클릭·Space', 'Num .', 'Num Enter'].map(withRo)).toEqual(['좌클릭·E·N으로', '좌클릭·우클릭·Space로', 'Num .으로', 'Num Enter로']);
  // /(Slash 키)는 키 이름이다. "슬래시로"다. 구분자로 나눴을 때 그 앞 이름(우클릭)으로 골라 "우클릭·/으로"가 됐다(PR #45 셋째 리뷰 7).
  expect(['/', '좌클릭·우클릭·/', 'Num /'].map(withRo)).toEqual(['/로', '좌클릭·우클릭·/로', 'Num /로']);
  // ¥(일본 자판의 IntlYen)는 "엔"이라 "으로"다(넷째 리뷰 5).
  expect(['¥', '좌클릭·우클릭·¥'].map(withRo)).toEqual(['¥으로', '좌클릭·우클릭·¥으로']);
  // ;·:는 "세미콜론"·"콜론"이라 "으로"다(다섯째 리뷰 5).
  expect([';', ':', '좌클릭·우클릭·;'].map(withRo)).toEqual([';으로', ':으로', '좌클릭·우클릭·;으로']);
});

test('only Chromium 160 or later is trusted to send keyups while Cmd is held, and anything unknown is not', () => {
  // 이슈 #49 총괄 지시문 보탬 3의 장면 9다. Chromium 소스에서 Cmd를 쥔 keyUp을 전달하는 코드가 보통 창에는 149부터, "앱으로 설치"한 창에는 160부터
  // 있다(2026-12-19, keys.ts). 두 창이 같은 판을 알리므로 160부터 믿는다.
  const chromium = (version?: string) => sendsMetaKeyups([{ brand: 'Not_A Brand', version: '8' }, { brand: 'Chromium', version }, { brand: 'Google Chrome', version }]);
  for (const version of ['160', '161', '200', '1000']) expect(chromium(version), version).toBe(true);
  for (const version of ['159', '158', '149', '148', '99', '9', '0']) expect(chromium(version), version).toBe(false);
  // 판을 알리지 않거나 읽을 수 없는 값이면 잊는 쪽이다.
  for (const version of [undefined, '', ' ', 'abc', '160abc', '160.0.8195.45', 'v160', '-160', '1e9', 'Infinity']) expect(chromium(version), String(version)).toBe(false);
  // Chromium의 판만 본다. 다른 이름의 큰 판은 근거가 아니다(Edge·Opera의 판은 Chromium의 판과 다르다).
  expect(sendsMetaKeyups([{ brand: 'Not_A Brand', version: '999' }, { brand: 'Chromium', version: '159' }, { brand: 'Opera', version: '170' }])).toBe(false);
  expect(sendsMetaKeyups([{ brand: 'Google Chrome', version: '170' }])).toBe(false);
  expect(sendsMetaKeyups([])).toBe(false);
  expect(sendsMetaKeyups(undefined)).toBe(false);
});

// 아래는 화면과 서버로 보는 검사다.

// 보낸 입력과 받은 스냅샷의 내 대원을 모은다.
function watch(page: Page) {
  const inputs: { held: number[]; pressed: number[]; moveX: number; moveY: number; at: number }[] = [];
  let snapshot: Snapshot | undefined;
  // 맵의 크기와 캠프 자리는 첫 스냅샷에만 온다.
  let map: Snapshot['map'] | undefined;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('websocket', ws => {
    ws.on('framesent', frame => {
      try { const data = JSON.parse(frame.payload.toString()); if (data.type === 'input') inputs.push({ ...data, at: Date.now() }); } catch { }
    });
    ws.on('framereceived', frame => {
      try { const data = JSON.parse(frame.payload.toString()); if (data.type === 'snapshot') { snapshot = data; map = data.map ?? map; } } catch { }
    });
  });
  return {
    inputs, errors,
    get state() { return snapshot; },
    get map() { return map; },
    get player(): Player | undefined { return snapshot?.players.find(p => p.id === snapshot?.you); },
    pressedCount: (slot: number) => inputs.reduce((sum, input) => sum + input.pressed.filter(pressed => pressed === slot).length, 0),
  };
}

const cell = (page: Page, action: Action, index: number) => page.locator(`.key-cell[data-action="${action}"][data-index="${index}"]`);
// 설정 화면에서 그 자리를 누르고 키를 누른다(Playwright의 키 이름, 예: Shift, KeyE).
async function rebind(page: Page, action: Action, index: number, key: string) {
  await cell(page, action, index).click();
  await expect(cell(page, action, index)).toHaveText('키를 누르세요');
  await page.keyboard.press(key);
  await expect(cell(page, action, index)).not.toHaveText('키를 누르세요');
}
async function openKeys(page: Page) {
  await page.locator('#key-settings').click();
  await expect(page.locator('#key-dialog')).toBeVisible();
}
async function closeKeys(page: Page) {
  await page.locator('#key-close').click();
  await expect(page.locator('#key-dialog')).toBeHidden();
}
// 키를 붙이고 뗀 뒤 click 무시를 푸는 타이머(keysettings.ts의 released, setTimeout 0)가 돌 때까지 기다린다. 같은 문서의 타이머는 때가 된 차례로 돌아, 더
// 늦은 타이머를 걸면 그 뒤다. 기다리지 않았을 때는 바쁜 CI에서 검사의 click이 타이머보다 먼저 닿아 무시됐다(2026-12-08 CI에서 한 번. 타이머를 일부러
// 늦추면 같은 모양으로 실패한다).
const afterRelease = (page: Page) => page.evaluate(() => new Promise<void>(resolve => { setTimeout(resolve, 50); }));
// 조용한 방에 투입하고 캠프 옆 보급 상자에서 마나를 채운다. 마우스는 지도 위 왼쪽에 둔다.
async function land(page: Page, player: () => Player | undefined, dash = false) {
  if (dash) await page.locator('label:has(input[name="free-slot"][value="dash"])').click();
  await page.getByRole('button', { name: '새 작전 시작' }).click();
  await expect.poll(() => player()?.state).toBe('waiting');
  await page.getByRole('button', { name: '캠프 선택' }).click();
  await page.locator('#deploy').click();
  await expect.poll(() => player()?.state, { timeout: 8000 }).toBe('alive');
  await page.keyboard.down('KeyD'); await page.keyboard.down('KeyS');
  await page.waitForTimeout(470);
  await page.keyboard.up('KeyD'); await page.keyboard.up('KeyS');
  await expect.poll(() => player()?.mana).toBe(24);
  const canvas = (await page.locator('#canvas-host canvas').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width * .05, canvas.y + canvas.height / 2);
}

test('a free slot moved to Shift dashes on Shift and not on Q, and walking with Shift held keeps walking and dashes once', async ({ page }) => {
  const me = watch(page);
  await page.goto(quietRoom);
  // 장면 1: 넷째 칸(대시)을 Shift로 바꾼다. 로비의 장비 칸도 바뀐 키를 적는다.
  await openKeys(page);
  await rebind(page, 'slot4', 0, 'Shift');
  await expect(cell(page, 'slot4', 0)).toHaveText('Shift');
  await expect(page.locator('#key-message')).toHaveText('4번 칸: Shift');
  await closeKeys(page);
  await expect(page.locator('.slot-keys[data-slot="4"]')).toHaveText('Shift 또는 4');
  await land(page, () => me.player, true);
  expect(me.player!.slots[3]).toBe('dash');
  await expect(page.locator('#skill-bar .skill-slot[data-slot="4"] kbd')).toHaveText('Shift / 4');
  // 붙은 키(Shift)만 기본 동작을 막는다. 아무 동작에도 없는 Q는 브라우저에 그대로 둔다(예전에도 붙은 키만 막았다).
  const prevented = (code: string, init: KeyboardEventInit = {}) => page.evaluate(([code, init]) => {
    const event = new KeyboardEvent('keydown', { ...init, code, cancelable: true });
    window.dispatchEvent(event);
    window.dispatchEvent(new KeyboardEvent('keyup', { code }));
    return event.defaultPrevented;
  }, [code, init] as const);
  expect(await prevented('KeyQ')).toBe(false);
  expect(await prevented('ShiftLeft', { shiftKey: true })).toBe(true);
  await expect.poll(() => me.player?.mana).toBe(23);
  // Ctrl·Cmd·Alt와 함께여도 같다. 붙은 키는 막고(Alt+←로 작전 화면을 떠나지 않는다), 옮겨서 이제 아무 동작에도 없는 Q와 처음부터 없는 [는 브라우저에
  // 둔다. 조합 키를 쥔 채 실제로 걷고 기술이 나가는지는 아래의 바꾸지 않은 브라우저 검사가 본다.
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    expect(await prevented('ArrowLeft', { [modifier]: true }), modifier).toBe(true);
    expect(await prevented('KeyQ', { [modifier]: true }), modifier).toBe(false);
    expect(await prevented('BracketLeft', { [modifier]: true }), modifier).toBe(false);
  }
  // Q는 아무 일도 하지 않는다.
  await page.keyboard.press('KeyQ');
  await page.waitForTimeout(400);
  expect(me.pressedCount(4)).toBe(1);
  expect(me.player!.mana).toBe(23);

  // 장면 2: Shift를 누른 채 W로 걷는다. Shift를 누르는 순간 대시가 한 번 나가고, 그 뒤로도 걸음이 끊기지 않는다.
  await page.keyboard.down('Shift');
  await expect.poll(() => me.player?.mana).toBe(22);
  await page.keyboard.down('KeyW');
  // 걷는 입력이 처음 나간 뒤부터 센다. W를 누르기 전에 보낸 입력이 늦게 기록될 수 있다(느린 기계에서 한 번 실패한 뒤 고침).
  await expect.poll(() => me.inputs.at(-1)?.moveY, { intervals: [20] }).toBe(-1);
  const walking = me.inputs.length;
  const startY = me.player!.y;
  // 쥐고 있는 Shift는 자동 반복으로 거듭 들어온다(Playwright는 이미 눌린 키를 다시 누르면 repeat=true로 보낸다). 새 누름이 아니다.
  for (let i = 0; i < 5; i++) { await page.waitForTimeout(150); await page.keyboard.down('Shift'); }
  await page.waitForTimeout(150);
  // 걷기 시작한 뒤 보낸 입력은 모두 위로 걷는다. 걷는 동안 Shift는 넷째 칸을 누르고 있는 것으로 실린다.
  // 0.9초면 입력이 27개쯤이다. 바쁜 브라우저는 보낼 차례를 건너뛰므로(pumpInput) 수는 넉넉히 본다.
  const sinceWalk = me.inputs.slice(walking);
  expect(sinceWalk.length).toBeGreaterThan(8);
  expect(sinceWalk.every(input => input.moveX === 0 && input.moveY === -1), JSON.stringify(sinceWalk.map(input => input.moveY))).toBe(true);
  expect(sinceWalk.every(input => input.held.includes(4))).toBe(true);
  await expect.poll(() => startY - me.player!.y).toBeGreaterThan(60);
  await page.keyboard.up('KeyW');
  await page.keyboard.up('Shift');
  await page.waitForTimeout(300);
  expect(me.pressedCount(4)).toBe(2);
  expect(me.player!.mana).toBe(22);
  // 두 Shift는 한 키다. 오른쪽 Shift로도 대시한다.
  await page.keyboard.press('ShiftRight');
  await expect.poll(() => me.player?.mana).toBe(21);
  expect(me.pressedCount(4)).toBe(3);
  // Windows는 두 Shift를 함께 쥐었다 떼면 먼저 뗀 쪽의 keyup을 보내지 않는다고 알려져 있다. 왼쪽을 누른 채 오른쪽을 누르고, 왼쪽부터 떼면
  // 오른쪽의 keyup(shiftKey 거짓)만 온다. 그때 둘 다 뗀 것으로 쳐서 넷째 칸이 눌린 채 남지 않는다(PR #45 재리뷰 1). Playwright는 이 차례를 만들지
  // 못해 이벤트를 직접 보낸다.
  await expect.poll(() => me.player?.busy).toBe(0);
  const key = (type: string, init: KeyboardEventInit) => page.evaluate(([type, init]) => { window.dispatchEvent(new KeyboardEvent(type, init)); }, [type, init] as const);
  // 두 keydown을 한 차례에 보낸다. 오른쪽은 왼쪽이 아직 보내지지 않은 동안의 겹친 누름이라 새 누름이 아니다(pressSlot).
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ShiftLeft', key: 'Shift', shiftKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ShiftRight', key: 'Shift', shiftKey: true }));
  });
  await expect.poll(() => me.player?.mana).toBe(20);
  await key('keyup', { code: 'ShiftRight', key: 'Shift', shiftKey: false });
  await expect.poll(() => me.inputs.at(-1)?.held).toEqual([]);
  expect(me.pressedCount(4)).toBe(4);
  // NumLock을 켠 Windows에서 Shift를 쥔 채 숫자판 키를 누르면, Windows가 그 앞뒤로 Shift를 뗐다 누른 것처럼 끼워 넣는다(숫자판 키는 방향으로 온다).
  // 끼워 넣은 Shift keydown은 새 누름이 아니다. 쥐고 있던 Shift라 대시가 한 번 더 나가지 않는다(재리뷰 1).
  await expect.poll(() => me.player?.busy).toBe(0);
  await key('keydown', { code: 'ShiftLeft', key: 'Shift', shiftKey: true });
  await expect.poll(() => me.player?.mana).toBe(19);
  await page.evaluate(() => {
    const send = (type: string, init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent(type, init));
    send('keyup', { code: 'ShiftLeft', key: 'Shift', shiftKey: false });
    send('keydown', { code: 'Numpad8', key: 'ArrowUp', modifierNumLock: true });
    send('keyup', { code: 'Numpad8', key: 'ArrowUp', modifierNumLock: true });
    send('keydown', { code: 'ShiftLeft', key: 'Shift', shiftKey: true });
  });
  await page.waitForTimeout(500);
  expect(me.pressedCount(4)).toBe(5);
  expect(me.player!.mana).toBe(19);
  await key('keyup', { code: 'ShiftLeft', key: 'Shift', shiftKey: false });
  await expect.poll(() => me.inputs.at(-1)?.held).toEqual([]);
  // 사람이 Shift를 숫자판 키보다 먼저 떼면 Windows는 숫자판 키를 뗄 때 Shift를 끼워 넣지 않는다. 숫자판 keydown 뒤에 온 Shift keyup이 기다리던 표시를
  // 지워, 숫자판 키를 뗀 뒤 곧바로 누른 Shift는 새 누름(대시)이다. 표시를 지우지 않았을 때는 무시되고 다시 눌러야 하는 키가 됐다(PR #45 다섯째 리뷰 3).
  await expect.poll(() => me.player?.busy).toBe(0);
  await key('keydown', { code: 'ShiftLeft', key: 'Shift', shiftKey: true });
  await expect.poll(() => me.player?.mana).toBe(18);
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.evaluate(() => {
    const send = (type: string, init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent(type, init));
    send('keyup', { code: 'ShiftLeft', key: 'Shift', shiftKey: false });
    send('keydown', { code: 'Numpad8', key: 'ArrowUp', modifierNumLock: true });
    send('keyup', { code: 'ShiftLeft', key: 'Shift', shiftKey: false });
    send('keyup', { code: 'Numpad8', key: 'ArrowUp', modifierNumLock: true });
    send('keydown', { code: 'ShiftLeft', key: 'Shift', shiftKey: true });
  });
  await expect.poll(() => me.player?.mana).toBe(17);
  expect(me.pressedCount(4)).toBe(7);
  await key('keyup', { code: 'ShiftLeft', key: 'Shift', shiftKey: false });
  // 끼워 넣은 Shift keydown은 숫자판 keyup에 바로 붙어 온다. 숫자판 키를 뗀 지 30ms가 지나 누른 Shift는 새 누름이다(다섯째 리뷰 3).
  await expect.poll(() => me.player?.busy).toBe(0);
  await key('keydown', { code: 'ShiftLeft', key: 'Shift', shiftKey: true });
  await expect.poll(() => me.player?.mana).toBe(16);
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.evaluate(async () => {
    const send = (type: string, init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent(type, init));
    send('keyup', { code: 'ShiftLeft', key: 'Shift', shiftKey: false });
    send('keydown', { code: 'Numpad8', key: 'ArrowUp', modifierNumLock: true });
    send('keyup', { code: 'Numpad8', key: 'ArrowUp', modifierNumLock: true });
    await new Promise(resolve => setTimeout(resolve, 80));
    send('keydown', { code: 'ShiftLeft', key: 'Shift', shiftKey: true });
  });
  await expect.poll(() => me.player?.mana).toBe(15);
  expect(me.pressedCount(4)).toBe(9);
  await key('keyup', { code: 'ShiftLeft', key: 'Shift', shiftKey: false });
  await expect.poll(() => me.inputs.at(-1)?.held).toEqual([]);
  expect(me.errors).toEqual([]);
});

test('a skill moved to another key keeps its aura while that key is held, and the key it replaced does nothing', async ({ page }) => {
  const me = watch(page);
  await page.goto(quietRoom);
  // 장면 4: 1번 칸(타격)의 좌클릭 자리를 F로 바꾼다.
  await openKeys(page);
  await rebind(page, 'slot1', 0, 'KeyF');
  await closeKeys(page);
  await land(page, () => me.player);
  const action = () => me.player?.actions.at(-1);
  await page.keyboard.down('KeyF');
  await expect.poll(() => action()?.phase, { intervals: [50] }).toBe('aura');
  const first = action()!.id;
  // 스냅샷의 서버 시각이 시작 0.3초 뒤에 닿을 때까지 기다린다(browser-tests.md "서버 시각이 걸린 값"). 기운이 이어지는 중이다.
  await expect.poll(() => (me.state?.now ?? 0) - action()!.startedAt, { intervals: [20] }).toBeGreaterThanOrEqual(.3);
  expect(action()!.id).toBe(first);
  expect(action()!.phase).toBe('aura');
  expect(action()!.held).toBe(true);
  expect(action()!.contactAt - action()!.startedAt).toBeGreaterThan(.25);
  await page.keyboard.up('KeyF');
  await expect.poll(() => me.player?.busy).toBe(0);
  expect(me.player!.mana).toBe(23);
  // 좌클릭은 이제 어느 동작에도 없다. 지도를 눌러도 타격이 나가지 않는다.
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(me.pressedCount(1)).toBe(1);
  expect(me.player!.mana).toBe(23);
  expect(me.errors).toEqual([]);
});

test('a moved key still down after its skill is over is spent by a click on the same slot, like the built-in keys', async ({ page }) => {
  // game.spec.ts의 "a key still down after its skill is over…"를 옮긴 키로 본다. 1번 칸의 둘째 키(1)를 F로 옮기고, F로 쓴 타격이 끝난 뒤에도
  // F를 쥐고 있다가 좌클릭한다. 좌클릭은 새 누름이고, F는 앞의 타격에 다 쓴 입력이 되어 좌클릭의 기운을 잇지 않는다.
  const me = watch(page);
  await page.goto(quietRoom);
  await openKeys(page);
  await rebind(page, 'slot1', 1, 'KeyF');
  await closeKeys(page);
  await land(page, () => me.player);
  await page.keyboard.down('KeyF');
  await expect.poll(() => me.player?.mana).toBe(23);
  await expect.poll(() => me.player?.actions.length, { timeout: 4000 }).toBe(0);
  await expect.poll(() => me.inputs.at(-1)?.held).toEqual([1]);
  const mark = me.inputs.length;
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  await expect.poll(() => me.player?.mana).toBe(22);
  expect(me.inputs.slice(mark).filter(input => input.pressed.length > 0).map(input => input.pressed)).toEqual([[1]]);
  // 좌클릭을 뗀 뒤로는 누르고 있는 칸이 없다. F를 누르고 있는 것으로 계속 치면 짧게 클릭한 타격의 기운을 F가 최대 시간까지 잇는다.
  await expect.poll(() => me.inputs.at(-1)?.held).toEqual([]);
  // F를 떼었다가 다시 누르면 다시 쓴다.
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.keyboard.up('KeyF');
  await page.keyboard.down('KeyF');
  await expect.poll(() => me.player?.mana).toBe(21);
  await page.keyboard.up('KeyF');
  expect(me.errors).toEqual([]);
});

test('a mouse button pressed on the map before landing does not cast after landing, and a left click picks the spot even while another button is held', async ({ page }) => {
  // 투입을 기다리는 동안(투입 중 5초) 지도에서 누른 기술 버튼은 누름이 아니다. 예전처럼 살아 있을 때 누른 버튼만 기술로 친다.
  // 누름으로 치면 착지한 뒤 첫 입력에 실려 나간다.
  const me = watch(page);
  await page.goto(quietRoom);
  await page.getByRole('button', { name: '새 작전 시작' }).click();
  await expect.poll(() => me.player?.state).toBe('waiting');
  const map = (await page.locator('#canvas-host canvas').boundingBox())!;
  // 다른 버튼(우클릭)을 쥔 채 누른 좌클릭은 pointerdown 대신 pointermove로 온다. 그것으로도 투입 위치를 고른다. 받지 않았을 때는 이동에 붙인 버튼을 쥔
  // 채 쓰러지면 지도에서 고를 수 없었다(PR #45 여섯째 리뷰 4). 투입을 기다리는 동안은 맵 전체가 캔버스 가운데에 보인다(World.draw).
  const field = me.map!;
  const zoom = Math.min((map.width - 70) / field.width, (map.height - 120) / field.height);
  const at = (x: number, y: number) => [map.x + map.width / 2 + (x - field.width / 2) * zoom, map.y + map.height / 2 + (y - field.height / 2) * zoom] as const;
  const camp = at(field.campX, field.campY), unseen = at(field.width * .75, field.height / 2);
  await expect(page.locator('#deploy')).toHaveText('위치 선택 필요');
  await page.mouse.move(...camp);
  await page.mouse.down({ button: 'right' });
  await page.mouse.down({ button: 'left' });
  await expect(page.locator('#deploy')).toHaveText('5초 후 투입 ↗');
  // 누른 채 끌어도 다시 고르지 않는다. 보지 못한 곳으로 끌면 알림이 뜨지 않고, 떼었다 거기서 누르면 뜬다. 뜨지 않은 것은 그때의 글을 한 번만 읽어
  // 본다. not.toContainText는 될 때까지 다시 봐서, 잘못 뜬 알림이 3.5초 뒤 사라지면 통과한다(변형 검사로 찾음).
  await page.mouse.move(...unseen);
  await page.waitForTimeout(300);
  expect(await page.locator('#toast').textContent()).not.toContain('아직 보지 못한 곳');
  await page.mouse.up({ button: 'left' });
  await page.mouse.down({ button: 'left' });
  await expect(page.locator('#toast')).toContainText('아직 보지 못한 곳');
  await page.mouse.up({ button: 'left' });
  await page.mouse.up({ button: 'right' });
  await page.getByRole('button', { name: '캠프 선택' }).click();
  await page.locator('#deploy').click();
  await expect.poll(() => me.player?.state).toBe('deploying');
  await page.mouse.click(map.x + map.width * .3, map.y + map.height / 2, { button: 'right' });
  await page.mouse.click(map.x + map.width * .3, map.y + map.height / 2, { button: 'left' });
  await expect.poll(() => me.player?.state, { timeout: 8000 }).toBe('alive');
  const landed = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(landed + 10);
  expect(me.inputs.filter(input => input.pressed.length > 0)).toEqual([]);
  expect(me.errors).toEqual([]);
});

test('a mouse button moved onto walking walks again when held through a fall and a new landing, and a held skill button has to be pressed again', async ({ page }) => {
  // 입력을 비운 뒤(창이 포커스를 잃음)와 키 설정 화면을 닫은 뒤도 본다(다섯째 리뷰 2).
  // 이동에 붙인 버튼은 키보드의 이동 키처럼 쥐고 있으면 다시 걷는다. 쓰러질 때 마우스 버튼을 모두 놓은 것으로 비웠을 때는 쥔 채 다시 투입해도
  // 걷지 않았다(PR #45 셋째 리뷰 5). 기술 칸의 버튼은 예전처럼 쓰러질 때 놓은 것이 되어, 다시 눌러야 한다.
  const wire = await relay(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(quietRoom);
  await openKeys(page);
  await cell(page, 'up', 0).click();
  await cell(page, 'up', 0).click({ button: 'middle' });
  await expect(cell(page, 'up', 0)).toHaveText('휠 클릭');
  await closeKeys(page);
  // 이동에 마우스 버튼이 있으면 첫 방문 화면은 "키보드·마우스(…)로 걷고"다. "키보드(휠 클릭 A S D)"는 휠 클릭이 키보드 키처럼 읽혔다(PR #45 넷째
  // 리뷰 4). 훈련을 마치지 않은 다른 탭(같은 브라우저라 키 설정은 같다)에서 본다.
  const fresh = await page.context().newPage();
  await fresh.addInitScript(() => localStorage.removeItem('argus-tutorial'));
  await fresh.goto('/');
  await expect(fresh.locator('#welcome')).toContainText('키보드·마우스(휠 클릭 A S D)로 걷고');
  await fresh.close();
  await land(page, () => wire.player);
  const map = await centerOf(page, '#canvas-host canvas');
  await page.mouse.move(map.x - 200, map.y);
  // 지도에서 휠 클릭(위로 걷기)과 좌클릭(1번 칸)을 쥔다.
  await page.mouse.down({ button: 'middle' });
  await page.mouse.down({ button: 'left' });
  await expect.poll(() => wire.inputs.at(-1)?.moveY).toBe(-1);
  await expect.poll(() => wire.inputs.at(-1)?.held).toEqual([1]);
  // 화면이 받는 스냅샷에서 쓰러진 것으로 바꾼다(서버에서는 살아 있다). 화면이 투입을 기다리는 것을 보인 뒤 되돌린다. 두 버튼은 그동안 쥐고 있다.
  wire.change = data => {
    const me = data.players.find(p => p.id === data.you)!;
    me.state = 'waiting';
    return data;
  };
  await expect(page.getByRole('button', { name: '캠프 선택' })).toBeVisible();
  const fallen = wire.inputs.length;
  wire.change = data => data;
  await expect.poll(() => wire.inputs.length).toBeGreaterThan(fallen + 6);
  // 다시 살아난 뒤의 첫 입력부터 본다. 휠 클릭을 쥔 채라 위로 걷고, 좌클릭은 놓은 것이라 1번 칸을 누르고 있는 것으로 보내지 않는다.
  const after = wire.inputs.slice(fallen);
  expect(after.map(input => input.moveY)).toEqual(after.map(() => -1));
  expect(after.map(input => input.held)).toEqual(after.map(() => []));
  // 입력을 비운 뒤(창이 포커스를 잃음)에도 쥔 이동 버튼은 다음 포인터 움직임에서 다시 걷는다. 키보드의 이동 키가 자동 반복으로 되살아나는 것과 같다.
  // 기준값으로만 받았을 때는 쥐고 있어도 서 있었다(PR #45 다섯째 리뷰 2). 기술 칸의 좌클릭은 다시 눌러야 한다.
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect.poll(() => wire.inputs.at(-1)?.moveY).toBe(0);
  // 창에 포커스가 없는 동안(다른 창을 쓰는 동안)에는 되살리지 않는다. 그 창에서 뗀 것은 오지 않아 계속 걷는다(일곱째 리뷰 2).
  await page.evaluate(() => { document.hasFocus = () => false; });
  await page.mouse.move(map.x - 195, map.y);
  await staysStill(wire);
  await page.evaluate(() => { document.hasFocus = () => true; });
  const blurred = wire.inputs.length;
  await page.mouse.move(map.x - 190, map.y);
  await expect.poll(() => wire.inputs.at(-1)?.moveY).toBe(-1);
  expect(wire.inputs.slice(blurred).map(input => input.held)).toEqual(wire.inputs.slice(blurred).map(() => []));
  // 키 설정 화면이 열린 동안에는 쥔 이동 버튼으로 걷지 않는다(열 때 입력을 비워 대원이 멈춘다). 닫은 뒤 움직이면 다시 걷는다.
  await page.locator('#key-settings').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#key-dialog')).toBeVisible();
  await expect.poll(() => wire.inputs.at(-1)?.moveY).toBe(0);
  const opened = wire.inputs.length;
  await page.mouse.move(map.x - 180, map.y);
  await page.mouse.move(map.x - 170, map.y);
  await page.waitForTimeout(400);
  const whileOpen = wire.inputs.slice(opened);
  expect(whileOpen.map(input => input.moveY)).toEqual(whileOpen.map(() => 0));
  await page.keyboard.press('Escape');
  await expect(page.locator('#key-dialog')).toBeHidden();
  await page.mouse.move(map.x - 160, map.y);
  await expect.poll(() => wire.inputs.at(-1)?.moveY).toBe(-1);
  await page.mouse.up({ button: 'left' });
  await page.mouse.up({ button: 'middle' });
  await expect.poll(() => wire.inputs.at(-1)?.moveY).toBe(0);
  // 입력을 비운 뒤 지도 밖(옆 패널)에서 새로 누른 이동 버튼은 되살리지 않는다. 지도 밖의 누름은 동작이 아니다. 누른 것을 적지 않았을 때는 이어진 움직임이
  // 비우기 전부터 쥔 것으로 보고 걸었다(PR #45 여섯째 리뷰 1). 비운 뒤 움직이지 않고 바로 누르도록 마우스를 먼저 버튼 위에 둔다.
  const side = await centerOf(page, '#copy-code');
  await page.mouse.move(side.x, side.y);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(side.x + 4, side.y);
  await staysStill(wire);
  await page.mouse.up({ button: 'middle' });
  // 열린 키 설정 화면에서 새로 누른 채 Esc로 닫아도 같다.
  await page.locator('#key-settings').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#key-dialog')).toBeVisible();
  const help = await centerOf(page, '.key-help');
  await page.mouse.move(help.x, help.y);
  await page.mouse.down({ button: 'middle' });
  await page.keyboard.press('Escape');
  await expect(page.locator('#key-dialog')).toBeHidden();
  await page.mouse.move(map.x - 150, map.y);
  await staysStill(wire);
  await page.mouse.up({ button: 'middle' });
  expect(errors).toEqual([]);
});

test('Shift moved onto walking walks again when it is still held after the input was cleared, as on a Mac where Shift does not repeat', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'CDP로 Shift 없이 움직인다');
  // 다른 이동 키는 입력을 비운 뒤(창이 포커스를 잃음)에도 자동 반복으로 되살아난다. macOS는 Shift의 keydown을 자동 반복하지 않아, 쥐고 있어도 다시
  // 걷지 않았다. 다른 키나 포인터 이벤트의 shiftKey로 되살린다(PR #45 여섯째 리뷰 3). Playwright도 쥔 키를 스스로 반복하지 않아 macOS와 같다.
  const wire = await relay(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(quietRoom);
  await openKeys(page);
  await rebind(page, 'up', 0, 'Shift');
  await closeKeys(page);
  await land(page, () => wire.player);
  const map = await centerOf(page, '#canvas-host canvas');
  const moveY = () => wire.inputs.at(-1)?.moveY;
  const blur = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect.poll(moveY).toBe(0);
  };
  await page.keyboard.down('Shift');
  await expect.poll(moveY).toBe(-1);
  // 포인터가 움직이거나 다른 키(아무 동작에도 없는 X)를 누르면 다시 걷는다.
  await blur();
  await page.mouse.move(map.x - 190, map.y);
  await expect.poll(moveY).toBe(-1);
  await blur();
  await page.keyboard.press('KeyX');
  await expect.poll(moveY).toBe(-1);
  // 입력란에 글을 쓰는 중, 창에 포커스가 없을 때, 키 설정 화면이 열린 동안의 Shift는 게임 키가 아니다.
  await blur();
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'probe';
    input.style.cssText = 'position:fixed;top:0;left:0';
    document.body.append(input);
    input.focus();
  });
  await page.mouse.move(map.x - 180, map.y);
  await staysStill(wire);
  await page.evaluate(() => document.getElementById('probe')!.remove());
  // 소리 크기 막대(#42)도 입력란(input)이지만 글을 적지 않는다. 막대에 포커스가 있어도 되살린다.
  await page.locator('#sound-volume-top').focus();
  await page.mouse.move(map.x - 175, map.y);
  await expect.poll(moveY).toBe(-1);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await blur();
  // 다른 창에 대문자를 쓰는 동안 마우스가 게임 화면 위를 지나는 장면이다(PR #45 일곱째 리뷰 2). 검사 브라우저는 늘 포커스가 있는 것으로 답해 바꿔 둔다.
  await page.evaluate(() => { document.hasFocus = () => false; });
  await page.mouse.move(map.x - 170, map.y);
  await staysStill(wire);
  await page.evaluate(() => { document.hasFocus = () => true; });
  await page.mouse.move(map.x - 160, map.y);
  await expect.poll(moveY).toBe(-1);
  // 다른 창에서 뗀 Shift의 keyup은 오지 않는다. Shift 없이 움직인 포인터로 뗀 것을 안다. 키 이벤트로만 알 때는 아무 키나 누를 때까지 걸었다(일곱째 리뷰 2).
  const cdp = await page.context().newCDPSession(page);
  const moveWithoutShift = (x: number) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: map.y, modifiers: 0 });
  await moveWithoutShift(map.x - 155);
  await expect.poll(moveY).toBe(0);
  await staysStill(wire);
  await openKeys(page);
  await page.mouse.move(map.x - 150, map.y);
  await staysStill(wire);
  await closeKeys(page);
  await page.mouse.move(map.x - 140, map.y);
  await expect.poll(moveY).toBe(-1);
  // 떼면 멈춘다.
  await page.keyboard.up('Shift');
  await expect.poll(moveY).toBe(0);
  await page.mouse.move(map.x - 130, map.y);
  await staysStill(wire);
  // 기술 칸에 붙인 Shift는 되살리지 않는다. 다른 기술 키처럼 떼었다 다시 눌러야 한다.
  await openKeys(page);
  await rebind(page, 'slot4', 0, 'Shift');
  await closeKeys(page);
  await page.keyboard.down('Shift');
  await expect.poll(() => wire.inputs.at(-1)?.held).toEqual([4]);
  // 기술 칸의 Shift는 예전처럼 키 이벤트로만 뗀다.
  const casting = wire.inputs.length;
  await moveWithoutShift(map.x - 125);
  await expect.poll(() => wire.inputs.length).toBeGreaterThan(casting + 5);
  expect(wire.inputs.at(-1)?.held).toEqual([4]);
  await blur();
  const blurred = wire.inputs.length;
  await page.mouse.move(map.x - 120, map.y);
  await expect.poll(() => wire.inputs.length).toBeGreaterThan(blurred + 8);
  expect(wire.inputs.slice(blurred).map(input => input.held)).toEqual(wire.inputs.slice(blurred).map(() => []));
  await page.keyboard.up('Shift');
  expect(errors).toEqual([]);
});

// 그 뒤로 보낸 입력 여덟 남짓이 모두 제자리인지 본다.
async function staysStill(wire: { inputs: { moveX: number; moveY: number }[] }) {
  const from = wire.inputs.length;
  await expect.poll(() => wire.inputs.length).toBeGreaterThan(from + 8);
  const sent = wire.inputs.slice(from);
  expect(sent.map(input => [input.moveX, input.moveY])).toEqual(sent.map(() => [0, 0]));
}

// CDP로 누르는 옆 버튼(뒤로, event.button 3)이다. Playwright의 마우스는 좌·우·가운데만 누른다. 그래서 이 검사는 Chromium에서만 돈다(CI와 같다).
async function backButton(page: Page, x: number, y: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'back', buttons: 8, clickCount: 1 });
  await page.waitForTimeout(150);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'back', buttons: 0, clickCount: 1 });
  await cdp.detach();
}
const centerOf = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test('moved movement keys walk, and mouse buttons moved onto the map cast and open the map, with the side button kept from leaving the page', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'CDP로 옆 버튼을 누른다');
  const me = watch(page);
  // 대조: 옆 버튼을 붙이지 않았으면 예전처럼 브라우저가 뒤로 간다(이 검사의 옆 버튼이 실제로 페이지를 떠나게 할 수 있다는 것을 본다).
  await page.goto('/health');
  await page.goto(quietRoom);
  await expect(page.locator('#lobby')).toBeVisible();
  await backButton(page, 200, 300);
  await expect.poll(() => new URL(page.url()).pathname).toBe('/health');
  await page.goForward();
  await expect(page.locator('#lobby')).toBeVisible();
  // 위로 걷기를 I로, 2번 칸을 휠 클릭으로, 지도를 N과 우클릭으로, 1번 칸의 둘째 키(1)를 마우스4(옆 버튼)로 옮긴다.
  await openKeys(page);
  await rebind(page, 'up', 0, 'KeyI');
  await cell(page, 'slot2', 0).click();
  await cell(page, 'slot2', 0).click({ button: 'middle' });
  await expect(cell(page, 'slot2', 0)).toHaveText('휠 클릭');
  await rebind(page, 'map', 0, 'KeyN');
  await cell(page, 'map', 1).click();
  await cell(page, 'map', 1).click({ button: 'right' });
  await expect(cell(page, 'map', 1)).toHaveText('우클릭');
  // 고르는 중에 상자 밖에서 옆 버튼을 눌러도 페이지를 떠나지 않는다. 그 누름은 고르기를 그만두게 할 뿐이다. 이때 마우스4는 아직 어느 동작에도
  // 없으므로, 막는 까닭은 "고르는 중에 누르기 시작했다"뿐이다(PR #45 리뷰 2).
  await cell(page, 'slot3', 1).click();
  const help = await centerOf(page, '.key-help');
  await backButton(page, help.x, help.y);
  await page.waitForTimeout(300);
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(cell(page, 'slot3', 1)).toHaveText('3');
  await cell(page, 'slot1', 1).click();
  const side = await centerOf(page, '.key-cell[data-action="slot1"][data-index="1"]');
  await backButton(page, side.x, side.y);
  await expect(cell(page, 'slot1', 1)).toHaveText('마우스4');
  // 고르는 데 쓴 옆 버튼은 페이지를 떠나게 하지 않았다.
  expect(new URL(page.url()).pathname).toBe('/');
  await closeKeys(page);
  await land(page, () => me.player);
  const map = await centerOf(page, '#canvas-host canvas');

  // I로 위로 걷는다. W는 이제 아무 일도 하지 않는다. W는 자리가 아니라 누르는 동안 보낸 입력으로 본다. 착지 뒤 보급 상자로 걸은
  // 마지막 입력이 아직 반영되는 중이면 자리가 몇씩 움직여, 자리로 견줬을 때 CI에서 한 번 실패했다(아래로 4.2).
  const beforeW = me.inputs.length;
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(300);
  await page.keyboard.up('KeyW');
  const duringW = me.inputs.slice(beforeW);
  expect(duringW.length).toBeGreaterThan(3);
  expect(duringW.every(input => input.moveX === 0 && input.moveY === 0), JSON.stringify(duringW.map(input => input.moveY))).toBe(true);
  const y = me.player!.y;
  await page.keyboard.down('KeyI');
  await expect.poll(() => y - me.player!.y).toBeGreaterThan(30);
  await page.keyboard.up('KeyI');
  // 지도에서 휠 클릭하면 2번 칸(받아치기)이 나간다.
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.mouse.click(map.x - 200, map.y, { button: 'middle' });
  await expect.poll(() => me.pressedCount(2)).toBe(1);
  await expect.poll(() => me.player?.mana).toBe(23);
  // 우클릭과 N은 전체 지도를 켜고 끈다. M은 이제 아무 일도 하지 않는다.
  await page.mouse.click(map.x - 200, map.y, { button: 'right' });
  await expect(page.locator('#minimap')).toBeHidden();
  await page.keyboard.press('KeyN');
  await expect(page.locator('#minimap')).toBeVisible();
  await page.keyboard.press('KeyM');
  await page.waitForTimeout(300);
  await expect(page.locator('#minimap')).toBeVisible();
  expect(me.pressedCount(2)).toBe(1);
  // 지도에서 옆 버튼을 누르면 1번 칸(타격)이 나가고, 페이지는 떠나지 않는다.
  await expect.poll(() => me.player?.busy).toBe(0);
  await backButton(page, map.x - 200, map.y);
  await expect.poll(() => me.pressedCount(1)).toBe(1);
  await expect.poll(() => me.player?.mana).toBe(22);
  await page.waitForTimeout(500);
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.locator('#combat-hud')).toBeVisible();
  // 1번 키는 옆 버튼에 자리를 내주어 아무 일도 하지 않는다.
  await page.keyboard.press('Digit1');
  await page.waitForTimeout(400);
  expect(me.pressedCount(1)).toBe(1);
  expect(me.errors).toEqual([]);
});

test('every place that shows keys shows the keys as moved, including the welcome screen and the training guide', async ({ page }) => {
  const wire = await relay(page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await openKeys(page);
  await rebind(page, 'slot2', 0, 'KeyE');
  await rebind(page, 'slot4', 0, 'Shift');
  await rebind(page, 'up', 0, 'KeyI');
  // 받침이 있는 이름(N, M)으로 끝나게 해 조사 "으로"를 본다(PR #45 재리뷰 4). M을 쓰던 지도는 D와 맞바뀐다.
  await rebind(page, 'slot3', 0, 'KeyN');
  await rebind(page, 'right', 0, 'KeyM');
  await closeKeys(page);
  // 로비의 장비 칸이다. 칸마다 그 칸의 키를 적는다.
  await expect(page.locator('.slot-keys')).toHaveText(['좌클릭 또는 1', 'E 또는 2', 'N 또는 3', 'Shift 또는 4']);
  // 첫 방문 화면이다. 훈련을 마치지 않은 다른 탭(같은 브라우저라 키 설정은 같다)에서 본다.
  const fresh = await page.context().newPage();
  await fresh.addInitScript(() => localStorage.removeItem('argus-tutorial'));
  await fresh.goto('/');
  await expect(fresh.locator('#welcome')).toBeVisible();
  await expect(fresh.locator('#welcome')).toContainText('키보드(IASM)로 걷고, 좌클릭·E·N으로 받아칩니다.');
  await fresh.close();

  // 훈련장의 안내와 기술 막대, 지도 아래 조작 안내다.
  await page.locator('#lobby-tutorial').click();
  await expect.poll(() => wire.player?.state).toBe('waiting');
  await page.getByRole('button', { name: '캠프 선택' }).click();
  await page.locator('#deploy').click();
  await expect.poll(() => wire.player?.state, { timeout: 8000 }).toBe('alive');
  const guide = page.locator('#tutorial-guide');
  await expect(guide).toContainText('IASM으로 걷습니다');
  await expect(page.locator('#skill-bar kbd')).toHaveText(['좌클릭 / 1', 'E / 2', 'N / 3', 'Shift / 4']);
  await expect(page.locator('#controls')).toHaveText('IASM 이동 · 좌클릭 타격 · E 받아치기 · N 잡기 · Shift 자유 슬롯 · D 지도');
  // 화면 읽기 프로그램에 읽어 줄 글(#tutorial-live)은 키 이름을 글자 그대로 읽는다. 걷는 키는 조작 안내처럼 moveText로 쓴다. 오른쪽으로 걷기를
  // '(Quote. escape하면 &#39;)로 옮겨 본다. 받아치기 단계의 키 이름은 아래에서 본다.
  const live = page.locator('#tutorial-live');
  await expect(live).toContainText('IASM으로 걷습니다');
  await openKeys(page);
  await rebind(page, 'right', 0, 'Quote');
  await closeKeys(page);
  await expect(guide).toContainText("IAS'로 걷습니다");
  await expect(live).toContainText("IAS'로 걷습니다");
  // 한 글자가 아닌 이름이 있으면 읽어 줄 글은 이름 사이를 띄운다. 안내 상자의 <kbd>를 지운 글을 그대로 읽으면 "Num 8AS'로"처럼 붙었다(넷째 리뷰 3).
  await openKeys(page);
  await rebind(page, 'up', 0, 'Numpad8');
  await closeKeys(page);
  await expect(guide).toContainText("Num 8AS'로 걷습니다");
  await expect(live).toContainText("Num 8 A S '로 걷습니다");
  // 받아치기 단계의 안내는 예고한 손을 이기는 내 칸과 그 키를 알린다. 화면이 받는 스냅샷에 마나와, 타격을 예고하는 병사를 곁에 넣는다.
  wire.change = data => {
    const me = data.players.find(p => p.id === data.you)!;
    me.mana = 5;
    const x = me.x + 60;
    data.enemies = [{ id: 9000, kind: 'grunt', name: '병사', radius: 16, x, y: me.y, rawX: Math.round(x * 4096), rawY: me.rawY, hp: 1, maxHp: 1, tiers: [1, 0, 0],
      action: { id: 9001, skill: 'strike', kind: 'strike', slot: 0, tier: 1, phase: 'telegraph', aim: Math.PI, startedAt: data.now, contactAt: data.now + 2,
        activeUntil: data.now + 2.2, endsAt: data.now + 2.5, range: 60, halfWidth: 30, target: data.you } }];
    return data;
  };
  await expect(guide).toContainText('타격 예고 → 받아치기 E / 2');
  // 받아치기 단계의 읽어 줄 글은 안내 HTML에서 태그를 지우고 엔티티를 글자로 되돌린 글이다. 2번 칸의 둘째 키를 '로 옮긴다(오른쪽으로 걷기의 '와
  // 맞바뀐다). 태그만 지웠을 때는 '를 "&#39;"로, AZERTY의 &를 "&amp;"로 읽었다(PR #45 셋째 리뷰 3).
  await openKeys(page);
  await rebind(page, 'slot2', 1, 'Quote');
  await closeKeys(page);
  await expect(guide).toContainText("타격 예고 → 받아치기 E / '");
  await expect(live).toContainText("받아치기 E / '");
  expect(errors).toEqual([]);
});

test('moved keys stay after a reload and in a new tab, go back to the defaults on reset, and a browser that never changed them keeps the built-in keys', async ({ page, browser }) => {
  await page.goto('/');
  await openKeys(page);
  await rebind(page, 'slot4', 0, 'Shift');
  await closeKeys(page);
  // 장면 5: 새로 고쳐도, 새 탭에서도 바꾼 키다. 이 브라우저의 localStorage에 둔다.
  await page.reload();
  await expect(page.locator('.slot-keys[data-slot="4"]')).toHaveText('Shift 또는 4');
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('argus-keys')))!).slot4).toEqual(['Shift', 'Digit4']);
  const other = await page.context().newPage();
  await other.goto('/');
  await expect(other.locator('.slot-keys[data-slot="4"]')).toHaveText('Shift 또는 4');
  // 장면 6: 기본값으로 되돌린다. 저장해 둔 값을 지워, 바꾸지 않은 사람과 같아진다. 열어 둔 다른 탭도 따라간다.
  await openKeys(page);
  await rebind(page, 'up', 1, 'KeyK');
  await page.locator('#key-reset').click();
  await expect(page.locator('#key-message')).toHaveText('기본값으로 되돌렸습니다.');
  await expect(page.locator('.key-cell')).toHaveText(['좌클릭', '1', '우클릭', '2', 'Space', '3', 'Q', '4', 'W', '↑', 'S', '↓', 'A', '←', 'D', '→', 'M', '없음']);
  await closeKeys(page);
  expect(await page.evaluate(() => localStorage.getItem('argus-keys'))).toBeNull();
  await expect(page.locator('.slot-keys[data-slot="4"]')).toHaveText('Q 또는 4');
  await expect(other.locator('.slot-keys[data-slot="4"]')).toHaveText('Q 또는 4');
  await other.close();

  // 설정을 바꾸지 않은 브라우저는 예전과 같은 글을 보고 예전 키로 조작한다.
  const context = await browser.newContext();
  const fresh = await context.newPage();
  try {
    const me = watch(fresh);
    await fresh.goto(quietRoom);
    expect(await fresh.evaluate(() => localStorage.getItem('argus-keys'))).toBeNull();
    await expect(fresh.locator('.slot-keys')).toHaveText(['좌클릭 또는 1', '우클릭 또는 2', 'Space 또는 3', 'Q 또는 4']);
    // 종류 칸 이름표의 번호는 칸 번호라 키 모양(kbd)이 아니라 글이다. 1번 키를 옮겨도 누를 키처럼 보이지 않는다(PR #45 리뷰 5).
    await expect(fresh.locator('.kind-slot legend strong')).toHaveText(['1번 타격 칸', '2번 방어 칸', '3번 잡기 칸']);
    await expect(fresh.locator('#lobby kbd')).toHaveCount(0);
    await land(fresh, () => me.player);
    await expect(fresh.locator('#skill-bar kbd')).toHaveText(['좌클릭 / 1', '우클릭 / 2', 'Space / 3', 'Q / 4']);
    await expect(fresh.locator('#controls')).toHaveText('WASD 이동 · 좌클릭 타격 · 우클릭 받아치기 · Space 잡기 · Q 자유 슬롯 · M 지도');
    await fresh.keyboard.press('KeyQ');
    await expect.poll(() => me.player?.mana).toBe(23);
    expect(me.pressedCount(4)).toBe(1);
    // 지도 보기(M)도 그대로다.
    await fresh.keyboard.press('KeyM');
    await expect(fresh.locator('#minimap')).toBeHidden();
    await fresh.keyboard.press('KeyM');
    await expect(fresh.locator('#minimap')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('the screen names keys by the keyboard layout the browser reports', async ({ page }) => {
  // AZERTY 자판을 흉내 낸다(navigator.keyboard.getLayoutMap). 자리는 같고(KeyQ·KeyW…) 이름만 그 자판의 글자다.
  await page.addInitScript(() => {
    const layout = new Map([['KeyQ', 'a'], ['KeyW', 'z'], ['KeyA', 'q'], ['KeyS', 's'], ['KeyD', 'd'], ['Digit1', '&'], ['Digit4', "'"]]);
    Object.defineProperty(Navigator.prototype, 'keyboard', { configurable: true, get: () => ({ getLayoutMap: async () => layout }) });
    localStorage.removeItem('argus-tutorial');
  });
  await page.goto('/');
  await expect(page.locator('#welcome')).toContainText('키보드(ZQSD)로 걷고');
  await page.locator('#tutorial-skip').click();
  await expect(page.locator('.slot-keys')).toHaveText(['좌클릭 또는 &', '우클릭 또는 2', 'Space 또는 3', "A 또는 '"]);
  await openKeys(page);
  await expect(cell(page, 'up', 0)).toHaveText('Z');
  await expect(cell(page, 'left', 0)).toHaveText('Q');
});

test('the touch screen has no key settings', async ({ browser }) => {
  // 장면 7: 터치 화면은 버튼으로 조작한다. 여는 버튼이 없고, 로비의 장비 칸에도 키를 적지 않는다.
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.goto('/');
    await expect(page.locator('body')).toHaveClass(/touch/);
    await expect(page.locator('#lobby')).toBeVisible();
    await expect(page.locator('#key-settings')).toHaveCount(0);
    await expect(page.locator('.slot-keys')).toHaveCount(0);
    await expect(page.locator('#key-dialog')).toBeHidden();
  } finally {
    await context.close();
  }
});

test('the settings screen swaps keys, refuses browser keys, clears with Delete or Backspace, cancels with Esc and takes mouse buttons over the place', async ({ page }) => {
  await page.goto('/');
  await openKeys(page);
  // 화면이 열린 동안 지금 탭의 주소를 옮기는 단축키(Alt+←)는 막는다. 다른 조합 키는 브라우저에 둔다(PR #45 넷째 리뷰 1).
  for (const [code, expected] of [['ArrowLeft', true], ['KeyD', false]] as const) {
    expect(await page.evaluate(code => {
      const event = new KeyboardEvent('keydown', { code, key: code, altKey: true, cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }, code), code).toBe(expected);
  }
  // 쥐고 있는 키의 자동 반복이다(Playwright는 이미 눌린 키를 다시 누르면 repeat=true로 보낸다). Tab을 누르고 있으면 키 상자를 차례로 지나고, ↓를 누르고
  // 있으면 계속 스크롤된다. 키 상자의 자동 반복을 모두 막았을 때는 한 번만 움직였다(PR #45 아홉째 리뷰 1).
  await page.evaluate(() => {
    const log: string[] = [];
    Object.assign(window, { repeats: log });
    window.addEventListener('keydown', event => { if (event.repeat) log.push(`${event.code} ${event.defaultPrevented ? '막음' : '둠'}`); });
  });
  const lastRepeat = () => page.evaluate(() => (window as unknown as { repeats: string[] }).repeats.at(-1));
  await cell(page, 'slot1', 0).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.down('Tab');
  await page.keyboard.up('Tab');
  await expect(cell(page, 'slot2', 1)).toBeFocused();
  const holdDown = async () => { for (let i = 0; i < 2; i++) await page.keyboard.down('ArrowDown'); };
  await holdDown();
  await page.keyboard.up('ArrowDown');
  expect(await lastRepeat()).toBe('ArrowDown 둠');
  // 방금 붙인 키를 쥐고 있는 동안은 막는다. 막지 않으면 ↓를 붙이며 조금 길게 누를 때 설정 화면이 스크롤된다. 떼고 다시 누르면 스크롤된다.
  await cell(page, 'down', 1).click();
  await holdDown();
  expect(await lastRepeat()).toBe('ArrowDown 막음');
  await page.keyboard.up('ArrowDown');
  await expect(cell(page, 'down', 1)).toHaveText('↓');
  await holdDown();
  await page.keyboard.up('ArrowDown');
  expect(await lastRepeat()).toBe('ArrowDown 둠');
  // Space를 붙이고 쥐고 있다 떼도 그 상자가 다시 눌리지 않는다.
  await cell(page, 'slot3', 0).click();
  for (let i = 0; i < 3; i++) await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await afterRelease(page);
  await expect(cell(page, 'slot3', 0)).toHaveText('Space');
  // 고르기를 그만둔 Esc를 쥐고 있어도 설정 화면은 닫히지 않는다.
  await cell(page, 'slot3', 0).click();
  for (let i = 0; i < 3; i++) await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await expect(cell(page, 'slot3', 0)).toHaveText('Space');
  await expect(page.locator('#key-dialog')).toBeVisible();
  // 다른 동작의 키를 고르면 맞바꾸고 그렇다고 알린다.
  await rebind(page, 'slot4', 0, 'KeyW');
  await expect(page.locator('#key-message')).toHaveText('4번 칸: W · 위로 걷기: Q(맞바꿈)');
  await expect(cell(page, 'up', 0)).toHaveText('Q');
  // 고를 수 없는 키는 까닭을 알리고 계속 기다린다.
  await cell(page, 'slot3', 1).click();
  for (const [key, reason] of [['ControlLeft', 'Ctrl'], ['AltLeft', 'Alt'], ['F5', '기능 키'], ['CapsLock', '켜고 끄는']]) {
    await page.keyboard.press(key);
    await expect(page.locator('#key-message')).toContainText(reason);
    await expect(page.locator('#key-message')).toHaveClass(/refused/);
    await expect(cell(page, 'slot3', 1)).toHaveText('키를 누르세요');
  }
  // Ctrl·Alt와 함께 누른 키는 붙이지 않고 계속 기다린다. 브라우저 단축키의 둘째 키가 붙어 말없이 맞바뀌지 않는다(PR #45 재리뷰 6).
  for (const combo of ['Control+KeyE', 'Alt+KeyE']) {
    await page.keyboard.press(combo);
    await expect(cell(page, 'slot3', 1)).toHaveText('키를 누르세요');
  }
  // 기록을 옮기는 단축키(Alt+←)도 붙이지 않되, 고르다가 페이지를 떠나지 않게 기본 동작을 막는다(PR #45 넷째 리뷰 1).
  // NumLock을 끈 숫자판 4(key가 ArrowLeft)도 같다(다섯째 리뷰 1).
  for (const [code, keyName] of [['ArrowLeft', 'ArrowLeft'], ['Numpad4', 'ArrowLeft']]) {
    expect(await page.evaluate(([code, keyName]) => {
      const event = new KeyboardEvent('keydown', { code, key: keyName, altKey: true, cancelable: true });
      window.dispatchEvent(event);
      window.dispatchEvent(new KeyboardEvent('keyup', { code, key: keyName }));
      return event.defaultPrevented;
    }, [code, keyName] as const), code).toBe(true);
  }
  await expect(cell(page, 'slot3', 1)).toHaveText('키를 누르세요');
  // Esc는 고르기만 그만둔다. 설정 화면은 열려 있고, 한 번 더 누르면 닫힌다.
  await page.keyboard.press('Escape');
  await expect(cell(page, 'slot3', 1)).toHaveText('3');
  await expect(page.locator('#key-dialog')).toBeVisible();
  // Tab도 고르기를 그만두고 다음 키 상자로 간다.
  await cell(page, 'slot3', 1).click();
  await page.keyboard.press('Tab');
  await expect(cell(page, 'slot3', 1)).toHaveText('3');
  await expect(cell(page, 'slot4', 0)).toBeFocused();
  // 고르는 중에 다른 키 상자를 누르면 앞의 것은 그만두고 누른 상자를 고른다. 누르는 순간 앞의 상자를 되돌리며 누른 상자의 글자까지 다시 썼을 때는 WebKit이
  // click을 보내지 않아 한 번 더 눌러야 했다(PR #45 여덟째 리뷰 1). 이 검사는 Chromium으로 돌므로, 누른 상자의 글자 노드가 그대로인지를 본다.
  await cell(page, 'slot3', 1).click();
  const textNode = await cell(page, 'up', 1).evaluateHandle(element => element.firstChild);
  await cell(page, 'up', 1).hover();
  await page.mouse.down();
  await expect(cell(page, 'slot3', 1)).toHaveText('3');
  expect(await cell(page, 'up', 1).evaluate((element, node) => element.firstChild === node, textNode), '누른 키 상자의 글자 노드').toBe(true);
  await page.mouse.up();
  await expect(cell(page, 'up', 1)).toHaveText('키를 누르세요');
  await page.keyboard.press('Escape');
  await expect(cell(page, 'up', 1)).toHaveText('↑');
  // Delete는 그 키 상자를 비운다.
  await cell(page, 'slot3', 1).click();
  await page.keyboard.press('Delete');
  await expect(cell(page, 'slot3', 1)).toHaveText('없음');
  await expect(page.locator('#key-message')).toHaveText('3번 칸 둘째 키를 비웠습니다.');
  // 마우스 버튼은 그 키 상자 위에서 누른다. 가운데 버튼은 휠 클릭이다. 우클릭은 메뉴 대신 우클릭이 된다.
  await cell(page, 'slot3', 1).click();
  await cell(page, 'slot3', 1).click({ button: 'middle' });
  await expect(cell(page, 'slot3', 1)).toHaveText('휠 클릭');
  await cell(page, 'map', 1).click();
  await cell(page, 'map', 1).click({ button: 'right' });
  await expect(cell(page, 'map', 1)).toHaveText('우클릭');
  await expect(cell(page, 'slot2', 0)).toHaveText('없음');
  // 붙인 버튼을 뗀 뒤에 click만 오는 누름(keydown·mousedown이 없다. 화면 읽기 프로그램의 누름)은 고르기를 시작한다. 다음 keydown·mousedown까지
  // 삼켰을 때는 키를 붙인 뒤 다른 상자를 처음 누를 때 아무 일도 없었다(PR #45 셋째 리뷰 6). 우클릭은 뗄 때 키 상자에 click이 오지 않아, 뗀 것
  // (mouseup)으로만 삼키기가 풀린다. 좌클릭은 뗄 때 오는 click을 삼키며 풀린다. 붙인 키를 뗀 뒤는 아래에서 본다.
  await afterRelease(page);
  await cell(page, 'down', 1).dispatchEvent('click');
  await expect(cell(page, 'down', 1)).toHaveText('키를 누르세요');
  await page.keyboard.press('Escape');
  await expect(cell(page, 'down', 1)).toHaveText('↓');
  // 다른 곳을 누르면 고르기를 그만두고 아무것도 바꾸지 않는다(그 누름을 좌클릭으로 고르지 않는다).
  await cell(page, 'slot3', 0).click();
  await page.locator('.key-help').click();
  await expect(cell(page, 'slot3', 0)).toHaveText('Space');
  await expect(page.locator('.key-cell.capturing')).toHaveCount(0);
  // 왼쪽 버튼도 그 키 상자 위에서 누르면 고른다. 고른 뒤의 클릭이 고르기를 다시 시작하지 않는다.
  await cell(page, 'slot2', 0).click();
  await cell(page, 'slot2', 0).click();
  await expect(cell(page, 'slot2', 0)).toHaveText('좌클릭');
  await expect(cell(page, 'slot1', 0)).toHaveText('없음');
  // 키 상자를 더블클릭하면 고르기를 시작할 뿐이다. 둘째 누름을 좌클릭으로 붙이지 않는다. 붙였을 때는 좌클릭을 쓰던 칸과 말없이 맞바뀌었다
  // (PR #45 셋째 리뷰 4).
  await cell(page, 'down', 0).dblclick();
  await expect(cell(page, 'down', 0)).toHaveText('키를 누르세요');
  await expect(cell(page, 'slot2', 0)).toHaveText('좌클릭');
  await page.keyboard.press('Escape');
  await expect(cell(page, 'down', 0)).toHaveText('S');
  // Enter로 키 상자를 열고 Space를 고른다. Space를 뗄 때 상자가 다시 눌리지 않는다.
  await cell(page, 'map', 0).focus();
  await page.keyboard.press('Enter');
  await expect(cell(page, 'map', 0)).toHaveText('키를 누르세요');
  await page.keyboard.press('Space');
  await expect(cell(page, 'map', 0)).toHaveText('Space');
  await page.waitForTimeout(200);
  await expect(cell(page, 'map', 0)).toHaveText('Space');
  // macOS 자판의 delete(⌫)는 code가 Backspace다. Backspace도 그 키 상자를 비운다(PR #45 리뷰 3).
  await cell(page, 'up', 1).click();
  await page.keyboard.press('Backspace');
  await expect(cell(page, 'up', 1)).toHaveText('없음');
  // 고르는 중의 Shift+Tab은 앞 상자로 돌아갈 뿐 Shift를 붙이지 않는다. Shift+E는 E다. Shift만 눌렀다 떼면 Shift다(rebind, PR #45 리뷰 8).
  await cell(page, 'slot2', 1).click();
  await page.keyboard.press('Shift+Tab');
  await expect(cell(page, 'slot2', 1)).toHaveText('2');
  await expect(cell(page, 'slot2', 0)).toBeFocused();
  await cell(page, 'slot2', 1).click();
  await page.keyboard.press('Shift+KeyE');
  await expect(cell(page, 'slot2', 1)).toHaveText('E');
  // 포커스가 고르는 상자에 없어도 키를 받는다. macOS Safari는 누른 버튼에 포커스를 주지 않고 포커스를 body로 비운다(PR #45 리뷰 1).
  // 고르기를 시작하면 그 상자에 포커스를 주고, 포커스를 빼도 키는 창에서 받는다. Chromium의 클릭은 버튼에 포커스를 주므로, 포커스를 바꾸지 않는
  // mousedown과 click 이벤트로 Safari의 누름을 흉내 낸다.
  await cell(page, 'slot1', 1).focus();
  await cell(page, 'down', 1).dispatchEvent('mousedown');
  await cell(page, 'down', 1).dispatchEvent('click');
  await expect(cell(page, 'down', 1)).toHaveText('키를 누르세요');
  await expect(cell(page, 'down', 1)).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press('KeyJ');
  await expect(cell(page, 'down', 1)).toHaveText('J');
  // 포커스가 다른 상자에 남은 채 키를 붙이면, 그 키를 누른 동작의 click이 다른 상자에서 날 수 있다. 그 click도 고르기를 새로 시작하지 않는다.
  // 브라우저는 Space를 뗄 때 그 키의 keyup에 이어 같은 차례에 click을 보낸다. 검사는 keyup에서 다른 상자를 눌러 그 차례를 만든다.
  await cell(page, 'left', 1).click();
  await cell(page, 'right', 1).focus();
  await page.evaluate(() => window.addEventListener('keyup', () => document.querySelector<HTMLElement>('.key-cell[data-action="right"][data-index="1"]')!.click(), { once: true }));
  await page.keyboard.press('KeyK');
  await expect(cell(page, 'left', 1)).toHaveText('K');
  await expect(page.locator('.key-cell.capturing')).toHaveCount(0);
  // 붙인 키를 뗀 뒤에 click만 오는 누름도 고르기를 시작한다(셋째 리뷰 6). 뗄 때 붙이는 Shift도 같다.
  await afterRelease(page);
  await cell(page, 'right', 1).dispatchEvent('click');
  await expect(cell(page, 'right', 1)).toHaveText('키를 누르세요');
  await page.keyboard.press('Shift');
  await expect(cell(page, 'right', 1)).toHaveText('Shift');
  await afterRelease(page);
  await cell(page, 'up', 1).dispatchEvent('click');
  await expect(cell(page, 'up', 1)).toHaveText('키를 누르세요');
  await page.keyboard.press('Escape');
  await expect(page.locator('.key-cell.capturing')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('#key-dialog')).toBeHidden();
  // 설정 화면을 연 Enter를 쥐고 있어도, 포커스를 받은 첫 키 상자가 눌리지 않는다.
  await page.locator('#key-settings').focus();
  await page.keyboard.down('Enter');
  await expect(page.locator('#key-dialog')).toBeVisible();
  await expect(cell(page, 'slot1', 0)).toBeFocused();
  for (let i = 0; i < 2; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.locator('#key-dialog')).toBeVisible();
  await expect(page.locator('.key-cell.capturing')).toHaveCount(0);
  // "닫기"를 누른 Enter를 쥐고 있어도 다시 열리지 않는다. 로비에서는 닫히며 포커스가 여는 버튼으로 돌아와, 그 버튼이 자동 반복에 눌렸다(PR #45 열째 리뷰 1).
  await page.locator('#key-close').focus();
  await page.keyboard.down('Enter');
  await expect(page.locator('#key-dialog')).toBeHidden();
  await expect(page.locator('#key-settings')).toBeFocused();
  for (let i = 0; i < 2; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.locator('#key-dialog')).toBeHidden();
  // 누르고 있는 Tab은 여는 버튼도 지나간다.
  await page.locator('#sound-volume-top').focus();
  await page.keyboard.down('Tab');
  await expect(page.locator('#key-settings')).toBeFocused();
  await page.keyboard.down('Tab');
  await expect(page.locator('#key-settings')).not.toBeFocused();
  await page.keyboard.up('Tab');
});

test('a Firefox player who puts Shift and the right button together is told that Firefox shows its menu on Shift+right click', async ({ browser }) => {
  // Firefox는 Shift를 누른 채 우클릭하면 페이지에 contextmenu를 보내지 않고 메뉴를 띄워 막을 수 없다(2026-12-02 잼, PR #45 리뷰 4).
  // 둘이 함께 붙어 있을 때 설정 화면이 알린다. Firefox의 브라우저 표시(userAgent)로 흉내 낸다. 다른 브라우저에서는 알리지 않는다.
  for (const [userAgent, shown] of [['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', true], [undefined, false]] as const) {
    const context = await browser.newContext(userAgent ? { userAgent } : {});
    const page = await context.newPage();
    try {
      await page.goto('/');
      await openKeys(page);
      await expect(page.locator('#key-note')).toBeHidden();
      await rebind(page, 'slot4', 0, 'Shift');
      if (shown) await expect(page.locator('#key-note')).toBeVisible();
      else await expect(page.locator('#key-note')).toBeHidden();
      // 우클릭을 다른 키로 바꾸면 알림이 사라진다.
      await rebind(page, 'slot2', 0, 'KeyR');
      await expect(page.locator('#key-note')).toBeHidden();
    } finally {
      await context.close();
    }
  }
});

test('opening the key settings in an operation stops the player, and keys pressed while it is open do not move or cast', async ({ page }) => {
  const me = watch(page);
  await page.goto(quietRoom);
  await land(page, () => me.player);
  await page.keyboard.down('KeyD');
  await expect.poll(() => me.inputs.at(-1)?.moveX).toBe(1);
  // 걷는 중에 연다. 누르고 있던 키를 비우고 멈춤을 보낸다.
  await openKeys(page);
  await expect.poll(() => me.inputs.at(-1)?.moveX).toBe(0);
  // 열린 동안 누른 키는 게임으로 가지 않는다. 자리가 아니라 그동안 보낸 입력으로 본다(멈춤 입력이 서버에 닿기 전의 자리는 흔들린다).
  const opened = me.inputs.length, mana = me.player!.mana;
  await page.keyboard.up('KeyD');
  await page.keyboard.down('KeyA');
  await page.keyboard.press('Digit1');
  await page.waitForTimeout(400);
  await page.keyboard.up('KeyA');
  const whileOpen = me.inputs.slice(opened);
  expect(whileOpen.length).toBeGreaterThan(3);
  expect(whileOpen.every(input => input.moveX === 0 && input.moveY === 0 && input.pressed.length === 0 && input.held.length === 0)).toBe(true);
  expect(me.player!.mana).toBe(mana);
  // 닫으면 다시 조작한다. 여는 버튼에 포커스가 남지 않아, Enter나 Space가 설정을 다시 열지 않는다.
  await closeKeys(page);
  await expect(page.locator('#key-settings')).not.toBeFocused();
  await page.keyboard.press('Space');
  await expect.poll(() => me.player?.mana).toBe(mana - 1);
  await expect(page.locator('#key-dialog')).toBeHidden();
  // 포커스가 버튼에 있으면 Enter는 그 버튼을 누른다. Enter를 1번 칸에 붙여도 막지 않는다. 막으면 Space(기본값)와 함께 키보드로 버튼을 누를 길이
  // 없었다(PR #45 재리뷰 3). 포커스가 버튼에 없으면 Enter는 붙은 기술이다.
  await openKeys(page);
  await rebind(page, 'slot1', 1, 'Enter');
  await closeKeys(page);
  await expect.poll(() => me.player?.busy).toBe(0);
  const casts = me.pressedCount(1);
  await page.locator('#key-settings').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#key-dialog')).toBeVisible();
  await closeKeys(page);
  await page.waitForTimeout(300);
  expect(me.pressedCount(1)).toBe(casts);
  await page.keyboard.press('Enter');
  await expect.poll(() => me.pressedCount(1)).toBe(casts + 1);
  // 마우스로 누른 옆 패널 버튼에는 포커스가 남지 않는다. 남으면 그 뒤의 Enter가 기술 대신 그 버튼(초대 링크 복사, 버그 제보)을 되풀이했다
  // (PR #45 셋째 리뷰 1).
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.locator('#copy-code').click();
  await expect(page.locator('#copy-code')).not.toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => me.pressedCount(1)).toBe(casts + 2);
  // 키보드로 간 버튼에는 남는다. Enter를 붙이지 않은 사람에게는 마우스로 눌러도 예전처럼 남는다(invite.spec.ts의 복사 검사가 본다).
  await page.locator('#copy-code').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await expect(page.locator('#copy-code')).toBeFocused();
  expect(me.pressedCount(1)).toBe(casts + 2);
  expect(me.errors).toEqual([]);
});

test('a key moved onto a skill still moves the sound slider while the slider is focused, and dragging it with a walking mouse button held drops the focus', async ({ page }) => {
  // 소리 크기 막대(#42)에 포커스가 있으면 방향키·Home·End·PageUp·PageDown은 막대의 키다. 그 키를 동작에 붙인 사람에게도 같다(이슈 #44의 "함께 볼 것").
  // 막대가 쓰지 않는 키(옮긴 이동 키, 기술 키)는 막대에 포커스가 있어도 대원의 키다.
  const me = watch(page);
  await page.goto(quietRoom);
  await openKeys(page);
  await rebind(page, 'slot1', 1, 'Home');
  await rebind(page, 'up', 0, 'KeyI');
  await cell(page, 'up', 1).click();
  await cell(page, 'up', 1).click({ button: 'middle' });
  await expect(cell(page, 'up', 1)).toHaveText('휠 클릭');
  await closeKeys(page);
  await land(page, () => me.player);
  const slider = page.locator('#sound-volume-top');
  await slider.focus();
  await expect(slider).not.toHaveValue('0');
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue('0');
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveValue('5');
  expect(me.pressedCount(1)).toBe(0);
  await page.keyboard.down('KeyI');
  await expect.poll(() => me.inputs.at(-1)?.moveY).toBe(-1);
  await page.keyboard.up('KeyI');
  await page.keyboard.press('Digit2');
  await expect.poll(() => me.pressedCount(2)).toBe(1);
  // 막대에서 포커스를 빼면 Home은 1번 칸이고 막대는 그대로다.
  await slider.blur();
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.keyboard.press('Home');
  await expect.poll(() => me.pressedCount(1)).toBe(1);
  await expect(slider).toHaveValue('5');
  // 이동에 붙인 마우스 버튼(휠 클릭)을 쥐고 걸으면서 막대를 끈다. 겹쳐 누르면 pointerdown·pointerup이 오지 않아, 놓아도 포커스가 막대에 남고 방향키가 걷지
  // 않고 크기를 바꿨다(PR #45 여덟째 리뷰 2). 놓으면 휠 클릭을 쥔 채여도 포커스가 빠지고 →는 걷는다.
  const map = await centerOf(page, '#canvas-host canvas');
  await page.mouse.move(map.x, map.y);
  await page.mouse.down({ button: 'middle' });
  await expect.poll(() => me.inputs.at(-1)?.moveY).toBe(-1);
  const bar = await centerOf(page, '#sound-volume-top');
  await page.mouse.move(bar.x, bar.y);
  await page.mouse.down();
  await expect(slider).toBeFocused();
  await page.mouse.move(bar.x + 15, bar.y, { steps: 3 });
  await page.mouse.up();
  await expect(slider).not.toBeFocused();
  const dragged = await slider.inputValue();
  await page.keyboard.down('ArrowRight');
  await expect.poll(() => me.inputs.at(-1)?.moveX).toBeGreaterThan(0);
  expect(me.inputs.at(-1)?.moveY).toBeLessThan(0);
  await page.keyboard.up('ArrowRight');
  await page.mouse.up({ button: 'middle' });
  await expect(slider).toHaveValue(dragged);
  expect(me.errors).toEqual([]);
});

test('a browser that never changed the keys still walks and casts while Alt, Ctrl or Cmd is held', async ({ page }) => {
  // 이슈 #44 장면 5: 키를 바꾸지 않은 사람에게는 지금과 똑같다. 기본 키는 조합 키와 함께여도 기본 동작을 막고 게임 키로 친다. 재리뷰 2에서 브라우저에
  // 넘겼을 때는 엄지가 Alt에 걸린 채 D로 피하면 서 있고 주소창으로 갔다(PR #45 일곱째 리뷰 1). 키 설정이 없던 master(4ba306e)의 화면에서도 통과한다
  // (2026-12-08에 돌려 봄). 그래서 이 검사는 키 설정 화면을 쓰지 않는다.
  const me = watch(page);
  await page.goto(quietRoom);
  await land(page, () => me.player);
  await page.evaluate(() => {
    const log: string[] = [];
    Object.assign(window, { log });
    window.addEventListener('keydown', event => log.push(`${event.code}:${event.defaultPrevented}`));
  });
  const log = () => page.evaluate(() => (window as unknown as { log: string[] }).log);
  let casts = 0;
  for (const held of ['Alt', 'Control', 'Meta']) {
    await page.keyboard.down(held);
    for (const [code, x, y] of [['KeyD', 1, 0], ['KeyA', -1, 0], ['KeyS', 0, 1], ['KeyW', 0, -1], ['ArrowRight', 1, 0], ['ArrowLeft', -1, 0], ['ArrowDown', 0, 1], ['ArrowUp', 0, -1]] as const) {
      await page.keyboard.down(code);
      await expect.poll(() => [me.inputs.at(-1)?.moveX, me.inputs.at(-1)?.moveY], { message: `${held}+${code}` }).toEqual([x, y]);
      await page.keyboard.up(code);
    }
    await expect.poll(() => me.player?.busy).toBe(0);
    casts += 1;
    await page.keyboard.press('Digit1');
    await expect.poll(() => me.pressedCount(1), { message: `${held}+1` }).toBe(casts);
    await page.keyboard.press('KeyM');
    await expect(page.locator('#minimap')).toBeHidden();
    await page.keyboard.press('KeyM');
    await expect(page.locator('#minimap')).toBeVisible();
    await page.keyboard.up(held);
  }
  // 누른 게임 키의 기본 동작은 모두 막혔다. 아무 동작에도 없는 E는 브라우저에 둔다.
  const pressed = (await log()).filter(entry => !/^(Alt|Control|Meta)/.test(entry));
  expect(pressed.length).toBe(33);
  expect(pressed.filter(entry => entry.endsWith(':false'))).toEqual([]);
  await page.keyboard.press('Control+KeyE');
  expect((await log()).at(-1)).toBe('KeyE:false');
  expect(me.errors).toEqual([]);
});

// macOS의 Safari처럼, Cmd를 쥐고 있는 동안 뗀 키(조합 키가 아닌 키)의 keyup을 페이지에 보내지 않는다(이슈 #49). 2026-12-11 macOS 실행기의 Safari 27에
// 운영체제 수준으로 키를 넣어 잰 차례를 흉내 낸 것이다(검증 기록). 조합 키(Shift·Ctrl·Alt·Cmd)를 뗀 것은 Cmd를 쥐고 있어도 와서 그대로 보낸다. 화면의
// 스크립트보다 먼저 창의 capture 단계에 걸어 화면의 keyup이 받지 못하게 한다. 화면이 Cmd를 떼며 잊을지는 Chromium의 판으로 정하므로(main.ts의
// metaKeyupsArrive), 그것을 알리는 값(navigator.userAgentData)도 검사 브라우저의 판에 기대지 않게 바꾼다. 판을 주지 않으면 값을 지워 Chromium이 아닌
// 브라우저로, 판을 주면 그 판의 Chromium으로 보이게 한다.
const macKeyups = (chromium?: string) => {
  const data = chromium === undefined ? undefined : { brands: [{ brand: 'Chromium', version: chromium }, { brand: 'Google Chrome', version: chromium }] };
  Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => data, configurable: true });
  window.addEventListener('keyup', event => {
    if (event.metaKey && !/^(Shift|Control|Alt|Meta|OS)(Left|Right)$/.test(event.code)) event.stopImmediatePropagation();
  }, { capture: true });
};

// 그 판의 Chromium이라고 알리고 keyup은 그대로 보내는 브라우저다.
const asChromium = (version: string) => {
  const data = { brands: [{ brand: 'Chromium', version }, { brand: 'Google Chrome', version }] };
  Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => data, configurable: true });
};

// 화면이 보는 Chromium의 판이다. 흉내가 먹었는지 본다. 검사 브라우저(153)도 160보다 낮아, 흉내가 깨져도 잊는 장면들은 그대로 통과한다.
const chromiumSeen = (page: Page) => page.evaluate(() =>
  (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands.find(entry => entry.brand === 'Chromium')?.version ?? null);

test('in a browser not known to send keyups while Cmd is held, keys let go while Cmd is held, whose keyup Safari on a Mac never sends, are let go when Cmd is let go, and keys still held need a repeat or a new press', async ({ page }) => {
  // 이슈 #49. Cmd를 떼면 조합 키가 아닌 키는 창을 다녀온 뒤와 같다. 쥐고 있지 않은 키는 눌려 있지 않고, 아직 쥔 이동 키는 자동 반복이 오면 다시 걷고,
  // 아직 쥔 기술 키는 떼었다 다시 눌러야 한다. 그러는 동안 기술이 새로 나가지 않는다. Cmd를 쥔 채 걷고 기술을 쓰는 것은 그대로다(이슈 #44 장면 5).
  // Chromium이 아닌 브라우저(Safari, 재지 못한 Firefox, 알 수 없는 브라우저)의 장면이다(총괄 지시문 보탬의 장면 7).
  await page.addInitScript(macKeyups);
  const me = watch(page);
  await page.goto(quietRoom);
  expect(await chromiumSeen(page)).toBe(null);
  // 이동 키는 기본 키(W)와 바꾼 키(↑ 자리를 I로)로 본다.
  await openKeys(page);
  await rebind(page, 'up', 1, 'KeyI');
  await closeKeys(page);
  await land(page, () => me.player);
  const moveY = () => me.inputs.at(-1)?.moveY;
  const held = () => me.inputs.at(-1)?.held;
  // 뗀 것을 알 수 없는 동안(Cmd를 쥐고 있는 동안)은 그 키가 눌린 채다(남는 한계). 흉내가 keyup을 정말 삼켰는지도 이것으로 본다.
  const keeps = async (value: (input: (typeof me.inputs)[number]) => unknown, expected: unknown) => {
    const from = me.inputs.length;
    await expect.poll(() => me.inputs.length).toBeGreaterThan(from + 5);
    expect(me.inputs.slice(from).map(value)).toEqual(me.inputs.slice(from).map(() => expected));
  };
  const keepsWalking = () => keeps(input => input.moveY, -1);
  // 오른쪽 Cmd(MetaRight)로도 본다.
  for (const [code, cmd] of [['KeyW', 'Meta'], ['KeyI', 'MetaRight']]) {
    // 장면 1(스친 Cmd): 걷다가 Cmd를 누르고, 이동 키를 떼고(keyup이 오지 않음), Cmd를 뗀다. 대원이 멈춘다.
    await page.keyboard.down(code);
    await expect.poll(moveY, { message: code }).toBe(-1);
    await page.keyboard.down(cmd);
    await page.keyboard.up(code);
    await keepsWalking();
    await page.keyboard.up(cmd);
    await expect.poll(moveY, { message: code }).toBe(0);
    await staysStill(me);
    // 장면 2(Cmd를 쥔 채 누른 키): Cmd를 쥔 채 이동 키를 눌렀다 떼고(keyup이 오지 않음), Cmd를 뗀다. 대원이 멈춘다.
    await page.keyboard.down(cmd);
    await page.keyboard.down(code);
    await expect.poll(moveY, { message: code }).toBe(-1);
    await page.keyboard.up(code);
    await keepsWalking();
    await page.keyboard.up(cmd);
    await expect.poll(moveY, { message: code }).toBe(0);
    await staysStill(me);
  }
  // 예전 Firefox는 Cmd의 code를 OSLeft, key를 OS로 보냈다. 그 Cmd를 뗀 것도 같다(Playwright는 그 이름으로 보내지 못해 keyup만 직접 보낸다).
  await page.keyboard.down('Meta');
  await page.keyboard.down('KeyW');
  await expect.poll(moveY).toBe(-1);
  await page.keyboard.up('KeyW');
  await keepsWalking();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'OSLeft', key: 'OS' })));
  await expect.poll(moveY).toBe(0);
  await staysStill(me);
  await page.keyboard.up('Meta');
  // code가 비어 자리를 모르는 Cmd(key Meta) keyup도 같다(원격 데스크톱 같은 입력. 모르면 잊는 쪽).
  await page.keyboard.down('Meta');
  await page.keyboard.down('KeyW');
  await expect.poll(moveY).toBe(-1);
  await page.keyboard.up('KeyW');
  await keepsWalking();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: '', key: 'Meta' })));
  await expect.poll(moveY).toBe(0);
  await staysStill(me);
  await page.keyboard.up('Meta');

  // 장면 3(기술 키): 기운을 잇는 타격(1)으로 같은 차례를 밟는다. Cmd를 떼면 그 칸은 누르고 있는 것이 아니고, 기운은 최대 시간(1초)까지 이어지지 않고 그때
  // 장판이 나간다. 그 사이 기술은 새로 나가지 않는다.
  const strike = () => me.player?.actions.filter(action => action.slot === 1).at(-1);
  // 기운이 이어진 길이를 누른 때부터 Cmd를 뗀 때까지의 시간과 견준다. 서버도 그만큼 뒤에 뗀 것을 받는다(누름과 뗌이 같은 길로 간다). 느린 기계에서
  // 그 사이가 최대 시간에 가까우면 고친 코드도 최대 시간까지 이으므로 견주지 않는다.
  const auraEnds = async (id: number, pressedAt: number, releasedAt: number) => {
    await expect.poll(() => me.player?.actions.find(action => action.id === id)?.held).toBe(false);
    const action = me.player!.actions.find(action => action.id === id)!;
    if ((releasedAt - pressedAt) / 1000 < .7) expect(action.contactAt - action.startedAt).toBeLessThan(.95);
  };
  let casts = me.pressedCount(1);
  // Cmd보다 먼저 누른 기술 키.
  const firstAt = Date.now();
  await page.keyboard.down('Digit1');
  casts += 1;
  await expect.poll(() => strike()?.held).toBe(true);
  const first = strike()!.id;
  await page.keyboard.down('Meta');
  await page.keyboard.up('Digit1');
  await keeps(input => input.held, [1]);
  const firstReleased = Date.now();
  await page.keyboard.up('Meta');
  await expect.poll(held).toEqual([]);
  await auraEnds(first, firstAt, firstReleased);
  expect(me.pressedCount(1)).toBe(casts);
  // Cmd를 쥔 채 누른 기술 키. 누르면 나간다(Cmd를 쥔 채 쓰는 기술).
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.keyboard.down('Meta');
  const secondAt = Date.now();
  await page.keyboard.down('Digit1');
  casts += 1;
  await expect.poll(() => me.pressedCount(1)).toBe(casts);
  await expect.poll(() => strike()?.held).toBe(true);
  const second = strike()!.id;
  expect(second).not.toBe(first);
  await page.keyboard.up('Digit1');
  await keeps(input => input.held, [1]);
  const secondReleased = Date.now();
  await page.keyboard.up('Meta');
  await expect.poll(held).toEqual([]);
  await auraEnds(second, secondAt, secondReleased);
  expect(me.pressedCount(1)).toBe(casts);

  // 장면 4(아직 쥔 키): 이동 키를 쥔 채 Cmd만 눌렀다 뗀다. 멈췄다가 자동 반복이 오면 다시 걷는다(Playwright는 쥔 키를 다시 누르면 repeat=true로
  // 보내고 스스로 반복하지는 않는다).
  await page.keyboard.down('KeyW');
  await expect.poll(moveY).toBe(-1);
  await page.keyboard.press('Meta');
  await expect.poll(moveY).toBe(0);
  await staysStill(me);
  await page.keyboard.down('KeyW');
  await expect.poll(moveY).toBe(-1);
  await page.keyboard.up('KeyW');
  await expect.poll(moveY).toBe(0);
  // 기술 키를 쥔 채였다면 자동 반복이 와도 기술이 나가지 않고 누르고 있는 것도 아니다. 떼었다 다시 누르면 나간다.
  await expect.poll(() => me.player?.busy).toBe(0);
  const thirdAt = Date.now();
  await page.keyboard.down('Digit1');
  casts += 1;
  await expect.poll(() => strike()?.held).toBe(true);
  const third = strike()!.id;
  const thirdReleased = Date.now();
  await page.keyboard.press('Meta');
  await expect.poll(held).toEqual([]);
  await auraEnds(third, thirdAt, thirdReleased);
  await expect.poll(() => me.player?.busy).toBe(0);
  for (let i = 0; i < 3; i++) await page.keyboard.down('Digit1');
  const repeated = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(repeated + 8);
  expect(me.inputs.slice(repeated).map(input => input.held)).toEqual(me.inputs.slice(repeated).map(() => []));
  expect(me.pressedCount(1)).toBe(casts);
  await page.keyboard.up('Digit1');
  await page.keyboard.down('Digit1');
  casts += 1;
  await expect.poll(() => me.pressedCount(1)).toBe(casts);
  await expect.poll(held).toEqual([1]);
  // 기술이 끝난 뒤에도 쥐고 있던 기술 키다. 그 칸을 누르고 있는 것이 서버에서 뜻이 없어진 뒤라, 잊는 과정에서 누름을 만들면 그대로 새 시전이 된다.
  // 기운을 잇는 동안에는 겹쳐 누름으로 걸러져 드러나지 않는다. 새 타격이 스냅샷에 보인 뒤에 끝나기를 기다린다. 보이기 전의 스냅샷은 앞 기술이 끝난
  // 뒤라 busy가 이미 0이어서, 그것을 믿고 Cmd를 누르면 새 타격의 기운 중이었다(대조가 한 번 그렇게 실패함).
  await expect.poll(() => { const now = strike(); return now !== undefined && now.id !== third; }).toBe(true);
  await expect.poll(() => me.player?.busy, { timeout: 6000 }).toBe(0);
  await page.keyboard.press('Meta');
  await expect.poll(held).toEqual([]);
  const after = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(after + 8);
  expect(me.pressedCount(1)).toBe(casts);
  expect(me.player!.busy).toBe(0);
  await page.keyboard.up('Digit1');

  // 장면 5: Cmd가 아닌 조합 키(Shift·Alt·Ctrl)를 눌렀다 떼도 쥔 이동 키는 그대로다. Cmd를 뗄 때만 잊는다. 넓혀 잊으면 엄지가 Alt에 걸렸다 떨어질
  // 때마다 멈춘다.
  await page.keyboard.down('KeyW');
  await expect.poll(moveY).toBe(-1);
  for (const modifier of ['Shift', 'Alt', 'Control']) await page.keyboard.press(modifier);
  // 리눅스 xkb 기본 배치에서는 Shift를 쥔 채 누른 Alt가 key Meta(code AltLeft)로 올 수 있다. Cmd는 code로 가리고 code가 빈 key Meta만 key로 보므로 이것은 잊지 않는다
  // (Playwright는 그 짝으로 보내지 못해 keyup만 직접 보낸다).
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'AltLeft', key: 'Meta', shiftKey: true })));
  await keepsWalking();
  await page.keyboard.up('KeyW');
  await expect.poll(moveY).toBe(0);
  // 마우스로 쥔 것은 Cmd와 상관없다. 지도에서 좌클릭(1번 칸)을 쥔 채 Cmd를 눌렀다 떼도 그 칸을 누르고 있다.
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.mouse.down();
  casts += 1;
  await expect.poll(() => me.pressedCount(1)).toBe(casts);
  await expect.poll(held).toEqual([1]);
  await page.keyboard.press('Meta');
  const clicked = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(clicked + 8);
  expect(me.inputs.slice(clicked).map(input => input.held)).toEqual(me.inputs.slice(clicked).map(() => [1]));
  await page.mouse.up();
  await expect.poll(held).toEqual([]);
  // Shift를 이동이나 기술 칸에 붙인 사람이 Shift를 쥔 채 Cmd를 눌렀다 떼도 Shift는 쥔 그대로다. 조합 키를 뗀 것은 Cmd를 쥐고 있어도 온다.
  await openKeys(page);
  await rebind(page, 'down', 1, 'Shift');
  await closeKeys(page);
  await page.keyboard.down('Shift');
  await expect.poll(moveY).toBe(1);
  await page.keyboard.press('Meta');
  const shifted = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(shifted + 8);
  expect(me.inputs.slice(shifted).map(input => input.moveY)).toEqual(me.inputs.slice(shifted).map(() => 1));
  await page.keyboard.up('Shift');
  await expect.poll(moveY).toBe(0);
  await openKeys(page);
  await rebind(page, 'slot3', 1, 'Shift');
  await closeKeys(page);
  await expect.poll(() => me.player?.busy).toBe(0);
  const blocks = me.pressedCount(3);
  await page.keyboard.down('Shift');
  await expect.poll(() => me.pressedCount(3)).toBe(blocks + 1);
  await expect.poll(held).toEqual([3]);
  await page.keyboard.press('Meta');
  const blocking = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(blocking + 8);
  expect(me.inputs.slice(blocking).map(input => input.held)).toEqual(me.inputs.slice(blocking).map(() => [3]));
  await page.keyboard.up('Shift');
  await expect.poll(held).toEqual([]);
  expect(me.pressedCount(3)).toBe(blocks + 1);
  expect(me.errors).toEqual([]);
});

test('in Chromium 160 or later, which sends keyups while Cmd is held, letting go of Cmd alone keeps held keys walking and keeping their aura', async ({ page, browserName }) => {
  // 총괄 지시문 보탬의 장면 6(경계는 보탬 3). Chromium 160은 어느 창에서나 Cmd를 쥔 동안 뗀 키의 keyup을 보내므로 화면은 Cmd를 떼도 키를 잊지 않는다.
  // 잊으면 쥔 채 Cmd만 눌렀다 뗀 이동 키가 자동 반복이 올 때까지 멈추고, 쥔 기술 키의 기운이 끊긴다. 검사 브라우저는 keyup을 그대로 보내므로
  // 판만 흉내 낸다(지금은 153이다).
  const me = watch(page);
  // 흉내 낸 값이 실제 Chromium이 주는 값과 같은 모양인지(이름과 숫자로만 된 판) 먼저 본다.
  // 그 값은 보안 문맥(https, localhost)에서만 준다. 다른 PC에서 http로 연 주소에서 검사를 돌리면 없는 것이 맞다(이슈 #72).
  if (browserName === 'chromium') {
    await page.goto(quietRoom);
    if (await page.evaluate(() => isSecureContext)) expect(await chromiumSeen(page)).toMatch(/^\d+$/);
    else expect(await chromiumSeen(page)).toBe(null);
  }
  await page.addInitScript(asChromium, '160');
  await page.goto(quietRoom);
  expect(await chromiumSeen(page)).toBe('160');
  await land(page, () => me.player);
  const moveY = () => me.inputs.at(-1)?.moveY;
  const held = () => me.inputs.at(-1)?.held;
  // 이동 키를 쥔 채 Cmd만 눌렀다 뗀다. 누르기 전부터 보낸 입력이 모두 걷는다(자동 반복을 기다리지 않는다. Playwright는 스스로 반복하지 않는다).
  await page.keyboard.down('KeyW');
  await expect.poll(moveY).toBe(-1);
  const walking = me.inputs.length;
  await page.keyboard.press('Meta');
  await page.keyboard.press('MetaRight');
  await expect.poll(() => me.inputs.length).toBeGreaterThan(walking + 10);
  expect(me.inputs.slice(walking).map(input => input.moveY)).toEqual(me.inputs.slice(walking).map(() => -1));
  await page.keyboard.up('KeyW');
  await expect.poll(moveY).toBe(0);
  // 기술 키를 쥐고 기운을 잇는 중에 Cmd만 눌렀다 뗀다. 기운이 끝나지 않고 그 키는 여전히 누르고 있는 키다.
  const strike = () => me.player?.actions.filter(action => action.slot === 1).at(-1);
  const casts = me.pressedCount(1);
  const pressedAt = Date.now();
  await page.keyboard.down('Digit1');
  await expect.poll(() => strike()?.held).toBe(true);
  const aura = strike()!.id;
  const holding = me.inputs.length;
  await page.keyboard.press('Meta');
  await expect.poll(() => me.inputs.length).toBeGreaterThan(holding + 5);
  expect(me.inputs.slice(holding).map(input => input.held)).toEqual(me.inputs.slice(holding).map(() => [1]));
  // 기운은 최대 1초다. 느린 기계에서 여기까지 그만큼 걸렸으면 기운이 스스로 끝났을 수 있어 스냅샷의 기운은 견주지 않는다(보낸 입력의 held는 늘 본다).
  if (Date.now() - pressedAt < 700) {
    expect(strike()?.id).toBe(aura);
    expect(strike()?.held).toBe(true);
  }
  expect(me.pressedCount(1)).toBe(casts + 1);
  await page.keyboard.up('Digit1');
  await expect.poll(held).toEqual([]);
  // Cmd를 쥔 채 뗀 키는 keyup이 와서 그때 멈춘다(Cmd를 떼기 전에).
  await page.keyboard.down('Meta');
  await page.keyboard.down('KeyW');
  await expect.poll(moveY).toBe(-1);
  await page.keyboard.up('KeyW');
  await expect.poll(moveY).toBe(0);
  await staysStill(me);
  await page.keyboard.up('Meta');
  expect(me.errors).toEqual([]);
});

test('in Chromium 159, whose installed app window does not send keyups while Cmd is held, keys let go while Cmd is held are let go when Cmd is let go', async ({ page }) => {
  // 총괄 지시문 보탬 2·3의 장면 8. Mac의 Chrome 159에서 "앱으로 설치"한 창은, 소스를 보면 Safari처럼 keyup을 전달하지 않는다(2026-12-19, 실제 Mac에서는
  // 재지 않음. 148은 보통 창도 그렇다). 잊지 않으면 손을 모두 뗀 뒤에도 걷고 1번 칸을 누르고 있다.
  await page.addInitScript(macKeyups, '159');
  const me = watch(page);
  await page.goto(quietRoom);
  expect(await chromiumSeen(page)).toBe('159');
  await land(page, () => me.player);
  const last = () => { const input = me.inputs.at(-1); return input && [input.moveY, input.held]; };
  const released = async () => {
    await expect.poll(last).toEqual([0, []]);
    const from = me.inputs.length;
    await expect.poll(() => me.inputs.length).toBeGreaterThan(from + 8);
    expect(me.inputs.slice(from).map(input => [input.moveY, input.held])).toEqual(me.inputs.slice(from).map(() => [0, []]));
  };
  // Cmd보다 먼저 누른 W와 1을 Cmd를 쥔 채 뗀다. Cmd를 쥔 동안은 뗀 것을 알 길이 없어 그대로다(흉내가 keyup을 삼켰는지도 이것으로 본다).
  await page.keyboard.down('KeyW');
  await page.keyboard.down('Digit1');
  await expect.poll(last).toEqual([-1, [1]]);
  await page.keyboard.down('Meta');
  await page.keyboard.up('KeyW');
  await page.keyboard.up('Digit1');
  const swallowed = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(swallowed + 5);
  expect(last()).toEqual([-1, [1]]);
  await page.keyboard.up('Meta');
  await released();
  // Cmd를 쥔 채 눌렀다 뗀다.
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.keyboard.down('Meta');
  await page.keyboard.down('KeyW');
  await page.keyboard.down('Digit1');
  await expect.poll(last).toEqual([-1, [1]]);
  await page.keyboard.up('KeyW');
  await page.keyboard.up('Digit1');
  await page.keyboard.up('Meta');
  await released();
  expect(me.pressedCount(1)).toBe(2);
  expect(me.errors).toEqual([]);
});

test('in a tab of Chromium 159, which does send keyups while Cmd is held, held keys are still forgotten when Cmd is let go, until a repeat or a new press', async ({ page }) => {
  // 총괄 지시문 보탬 3의 장면 12이고, 받아들인 대가다. Chromium 149~159의 보통 탭은 keyup을 보내지만 설치한 창과 판이 같아 가릴 수 없으므로 잊는다.
  await page.addInitScript(asChromium, '159');
  const me = watch(page);
  await page.goto(quietRoom);
  expect(await chromiumSeen(page)).toBe('159');
  await land(page, () => me.player);
  const last = () => { const input = me.inputs.at(-1); return input && [input.moveY, input.held]; };
  // W를 쥔 채 Cmd만 눌렀다 뗀다. 멈췄다가 자동 반복이 오면 다시 걷는다.
  await page.keyboard.down('KeyW');
  await expect.poll(last).toEqual([-1, []]);
  await page.keyboard.press('Meta');
  await expect.poll(last).toEqual([0, []]);
  await staysStill(me);
  await page.keyboard.down('KeyW');
  await expect.poll(last).toEqual([-1, []]);
  await page.keyboard.up('KeyW');
  await expect.poll(last).toEqual([0, []]);
  // 쥔 기술 키도 누르고 있는 것이 아니게 된다(그래서 기운이 끝나는 것은 첫째 검사의 장면 3이 본다). 떼었다 다시 누르면 나간다.
  const strike = () => me.player?.actions.filter(action => action.slot === 1).at(-1);
  await page.keyboard.down('Digit1');
  await expect.poll(() => strike()?.held).toBe(true);
  await page.keyboard.press('Meta');
  await expect.poll(last).toEqual([0, []]);
  await page.keyboard.down('Digit1');
  await staysStill(me);
  expect(last()).toEqual([0, []]);
  expect(me.pressedCount(1)).toBe(1);
  await page.keyboard.up('Digit1');
  await expect.poll(() => me.player?.busy).toBe(0);
  await page.keyboard.press('Digit1');
  await expect.poll(() => me.pressedCount(1)).toBe(2);
  // Cmd를 쥔 채 뗀 키는 keyup이 와서 Cmd를 떼기 전에 멈춘다.
  await page.keyboard.down('Meta');
  await page.keyboard.down('KeyW');
  await expect.poll(last).toEqual([-1, []]);
  await page.keyboard.up('KeyW');
  await expect.poll(last).toEqual([0, []]);
  await page.keyboard.up('Meta');
  expect(me.errors).toEqual([]);
});

test('a key forgotten when Cmd is let go keeps its repeats away from the sound slider while it is still held, and a new press goes to the slider', async ({ page }) => {
  // 총괄 지시문 보탬 2의 장면 10·11. 막대에 포커스가 있을 때 방향키는 막대의 키지만, 게임이 이미 쥐고 있던 키의 자동 반복은 대원의 키다(PR #42 리뷰
  // db998fb, sound.spec.ts). Cmd를 떼며 그 키를 잊자 자동 반복이 막대로 가서 크기가 20 오르고 대원이 멈췄다(PR #56 리뷰, WebKit·Firefox).
  await page.addInitScript(macKeyups);
  const me = watch(page);
  await page.goto(quietRoom);
  expect(await chromiumSeen(page)).toBe(null);
  // 막대가 받는 다른 키(Home·PageUp)를 동작에 붙인 사람에게도 같다.
  await openKeys(page);
  await rebind(page, 'slot1', 1, 'Home');
  await rebind(page, 'up', 1, 'PageUp');
  await closeKeys(page);
  await land(page, () => me.player);
  const slider = page.locator('#sound-volume-top');
  await slider.fill('50');
  await slider.blur();
  const bar = await centerOf(page, '#sound-volume-top');
  const last = () => { const input = me.inputs.at(-1); return input && [input.moveX, input.moveY, input.held]; };
  // 막대를 마우스로 잡는다(놓지 않는 동안 포커스가 막대에 있다).
  const grab = async () => {
    await page.mouse.move(bar.x, bar.y);
    await page.mouse.down();
    await expect(slider).toBeFocused();
    return await slider.inputValue();
  };
  for (const [key, walking] of [['ArrowRight', [1, 0, []]], ['PageUp', [0, -1, []]]] as const) {
    await page.keyboard.down(key);
    await expect.poll(last, { message: key }).toEqual(walking);
    const volume = await grab();
    await page.keyboard.press('Meta');
    await expect.poll(last, { message: key }).toEqual([0, 0, []]);
    // 아직 쥔 키의 자동 반복이다(Playwright는 쥔 키를 다시 누르면 repeat=true로 보낸다). 크기는 그대로이고 다시 걷는다.
    for (let i = 0; i < 4; i++) await page.keyboard.down(key);
    await expect.poll(last, { message: key }).toEqual(walking);
    await expect(slider).toHaveValue(volume);
    await page.keyboard.up(key);
    await expect.poll(last, { message: key }).toEqual([0, 0, []]);
    // 떼었다 새로 누르면 막대의 키다. 그 누름의 자동 반복도 막대로 간다.
    await page.keyboard.down(key);
    await expect(slider, key).not.toHaveValue(volume);
    const once = await slider.inputValue();
    await page.keyboard.down(key);
    await expect(slider, key).not.toHaveValue(once);
    await page.keyboard.up(key);
    await staysStill(me);
    await page.mouse.up();
    await slider.fill('50');
    await slider.blur();
  }
  // 기술 칸에 붙인 Home이다. 자동 반복이 와도 크기는 그대로이고, 기술이 새로 나가지도 누르고 있는 것이 되지도 않는다(다시 눌러야 하는 키다).
  await page.keyboard.down('Home');
  await expect.poll(last).toEqual([0, 0, [1]]);
  const casts = me.pressedCount(1);
  const volume = await grab();
  await page.keyboard.press('Meta');
  await expect.poll(last).toEqual([0, 0, []]);
  for (let i = 0; i < 4; i++) await page.keyboard.down('Home');
  await staysStill(me);
  expect(last()).toEqual([0, 0, []]);
  expect(me.pressedCount(1)).toBe(casts);
  await expect(slider).toHaveValue(volume);
  await page.keyboard.up('Home');
  await page.mouse.up();
  // Cmd를 쥔 채 실제로 뗀 →다(keyup이 오지 않음). 잊은 키로 남아 있어도, 막대에서 새로 누른 →는 자동 반복까지 막대의 키다.
  await page.keyboard.down('ArrowRight');
  await expect.poll(last).toEqual([1, 0, []]);
  await page.keyboard.down('Meta');
  await page.keyboard.up('ArrowRight');
  await page.keyboard.up('Meta');
  await expect.poll(last).toEqual([0, 0, []]);
  await slider.fill('50');
  await slider.focus();
  await page.keyboard.down('ArrowRight');
  await expect(slider).toHaveValue('55');
  for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowRight');
  await expect(slider).toHaveValue('70');
  await staysStill(me);
  await page.keyboard.up('ArrowRight');
  await slider.blur();
  // 다른 까닭으로 입력을 비우면 잊은 키의 기억도 남지 않는다. 창을 다녀온 뒤의 자동 반복은 이 기능 전과 같이 막대로 간다.
  await page.keyboard.down('ArrowRight');
  await expect.poll(last).toEqual([1, 0, []]);
  await slider.focus();
  await page.keyboard.press('Meta');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.keyboard.down('ArrowRight');
  await expect(slider).toHaveValue('75');
  await page.keyboard.up('ArrowRight');
  expect(me.errors).toEqual([]);
});

test('a finger holding the stick and a skill button keeps holding them when Cmd on an attached keyboard is let go', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'CDP로 손가락을 누른다');
  // 이슈 #49 장면 5의 터치 화면 쪽이다. 손가락은 뗀 것을 늘 알므로 Cmd를 떼도 비우지 않는다(키보드를 붙인 태블릿).
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.addInitScript(macKeyups);
  const me = watch(page);
  await page.goto(quietRoom);
  await page.getByRole('button', { name: '새 작전 시작' }).tap();
  await expect(async () => {
    await page.getByRole('button', { name: '캠프 선택' }).tap();
    await expect(page.locator('#deploy')).toBeEnabled({ timeout: 500 });
  }).toPass();
  await page.locator('#deploy').tap();
  await expect.poll(() => me.player?.state, { timeout: 8000 }).toBe('alive');
  const cdp = await context.newCDPSession(page);
  const stick = (await page.locator('#touch-move').boundingBox())!;
  const button = (await page.locator('.touch-skill[data-slot="1"]').boundingBox())!;
  const at = { x: stick.x + stick.width * .45, y: stick.y + stick.height * .6 };
  const press = { x: button.x + button.width / 2, y: button.y + button.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 0, ...at }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 0, x: at.x, y: at.y - 50 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 0, x: at.x, y: at.y - 50 }, { id: 1, ...press }] });
  await expect.poll(() => me.inputs.at(-1)?.held).toEqual([1]);
  await expect.poll(() => me.inputs.at(-1)?.moveY).toBe(-1);
  await page.keyboard.press('Meta');
  const from = me.inputs.length;
  await expect.poll(() => me.inputs.length).toBeGreaterThan(from + 8);
  const sent = me.inputs.slice(from);
  expect(sent.map(input => [input.held, input.moveY])).toEqual(sent.map(() => [[1], -1]));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ id: 1, ...press }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ id: 0, x: at.x, y: at.y - 50 }] });
  await expect.poll(() => me.inputs.at(-1)?.held).toEqual([]);
  expect(me.errors).toEqual([]);
  await context.close();
});

// 키 이름이 긴 설정에서 기술 막대와 설정 화면의 글이 상자 안에 들어가는지 본다. 이름 하나는 한 줄이고(.key-label), 칸이 좁으면 두 이름 사이에서만
// 꺾인다. 한글 글꼴과 CI 실행기 글꼴로도 돌려 본다(FONTS=ko·ci, 검증 기록).
const longest: Bindings = {
  slot1: ['NumpadEnter', 'NumpadDecimal'], slot2: ['Mouse1', 'Mouse4'], slot3: ['PageDown', 'Insert'], slot4: ['Shift', 'Mouse3'],
  up: ['NumpadMultiply', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'], map: ['KeyM', 'NumpadSubtract'],
};
// 고른 요소마다 글자가 한 줄이고 상자(boxSelector로 찾는 가장 가까운 조상, 자기 자신일 수 있다) 안에 있는지 본다. 어긋난 것을 글로 돌려준다.
const outside = (page: Page, selector: string, boxSelector: string) => page.evaluate(([selector, boxSelector]) => {
  const bad: string[] = [];
  for (const element of document.querySelectorAll<HTMLElement>(selector)) {
    const box = element.closest(boxSelector)!.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
    const lines = new Set(rects.map(rect => Math.round(rect.top))).size;
    if (lines !== 1) bad.push(`${element.textContent} ${lines}줄`);
    for (const rect of rects) {
      if (rect.left < box.left - .5 || rect.right > box.right + .5) bad.push(`${element.textContent} 밖 ${rect.left}~${rect.right} / ${box.left}~${box.right}`);
    }
  }
  return bad;
}, [selector, boxSelector] as const);

test('long key names stay inside the skill bar, the top bar and the settings screen, down to a 320px window', async ({ page }) => {
  const me = watch(page);
  await page.addInitScript(saved => localStorage.setItem('argus-keys', saved), JSON.stringify(longest));
  await page.goto(quietRoom);
  await land(page, () => me.player);
  await expect(page.locator('#skill-bar kbd').first()).toHaveText('Num Enter / Num .');
  for (const width of [1440, 1100, 901, 900, 761, 760, 441, 440, 381, 380, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await outside(page, '#skill-bar .key-label', '.skill-slot'), `${width}px 기술 막대`).toEqual([]);
    // 키 이름은 kbd의 글자 그대로다(전투 HUD의 설명 글 규칙인 블록·10px을 받지 않는다). 칸이 넓은 창에서는 두 이름이 한 줄에 든다.
    expect(await page.evaluate(() => [...document.querySelectorAll('#skill-bar .key-label')].every(label => {
      const style = getComputedStyle(label), kbd = getComputedStyle(label.closest('kbd')!);
      return style.display === 'inline' && style.fontSize === kbd.fontSize;
    })), `${width}px 키 이름의 글자`).toBe(true);
    if (width >= 1100) expect(await outside(page, '#skill-bar .skill-slot[data-slot="4"] kbd', '.skill-slot'), `${width}px Shift / 마우스4`).toEqual([]);
    // 위쪽 줄의 이름, 소리(#42), 여는 버튼, 연결 상태는 차례대로 떨어져 있고 모두 한 줄이다. 소리 버튼이 들어오자 폭 761px 언저리와 340px 아래에서
    // 소리 버튼이 두세 줄로 꺾였다(2026-12-08).
    const top = await page.evaluate(() => {
      const box = (id: string) => document.querySelector(id)!.getBoundingClientRect();
      const brand = box('.brand'), sound = box('.sound-top'), toggle = box('#sound-toggle'), open = box('#key-settings'), connection = box('#connection');
      return { inside: brand.left >= 0 && connection.right <= innerWidth, apart: brand.right + 4 <= sound.left && sound.right <= open.left && open.right <= connection.left,
        oneLine: toggle.height < 30 && open.height < 30 && connection.height < 20, scroll: document.documentElement.scrollWidth <= innerWidth };
    });
    expect(top, `${width}px 위쪽 줄`).toEqual({ inside: true, apart: true, oneLine: true, scroll: true });
  }
  for (const [width, height] of [[1440, 960], [760, 700], [360, 640], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await openKeys(page);
    expect(await outside(page, '.key-cell', '.key-cell'), `${width}px 설정 화면`).toEqual([]);
    // 고르는 중의 글("키를 누르세요")도 키 상자 안에 한 줄로 들어간다.
    await cell(page, 'slot1', 0).click();
    expect(await outside(page, '.key-cell.capturing', '.key-cell'), `${width}px 고르는 키 상자`).toEqual([]);
    await page.keyboard.press('Escape');
    const dialog = await page.evaluate(() => {
      const box = document.querySelector('#key-dialog')!.getBoundingClientRect();
      const names = [...document.querySelectorAll<HTMLElement>('.key-name')].every(name => name.scrollWidth <= name.clientWidth + 1);
      return { inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight, names };
    });
    expect(dialog, `${width}px 설정 화면`).toEqual({ inside: true, names: true });
    await closeKeys(page);
  }
  expect(me.errors).toEqual([]);
});

// 그 요소가 다른 것에 가리지 않고 화면에 보이는지다. toBeVisible·toHaveText는 스크롤 아래에 숨었거나 다른 요소에 덮여도 통과한다.
const uncovered = (page: Page, selector: string) => page.evaluate(selector => {
  const element = document.querySelector(selector)!;
  const box = element.getBoundingClientRect();
  return [[.5, .5], [.02, .1], [.98, .9]].every(([x, y]) => {
    const hit = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y);
    return hit !== null && element.contains(hit);
  });
}, selector);

test('in a low window the settings screen keeps its message and reset button in sight, and never hides the focused key box under them', async ({ page }) => {
  // 높이 593px은 1920×1080 노트북을 배율 150%로 쓸 때쯤이다. 알림 줄이 스크롤 아래로 숨어, 고를 수 없는 까닭과 맞바꿈 알림이 보이지 않았다(PR #45 일곱째 리뷰 3).
  await page.goto('/');
  for (const [width, height] of [[1280, 593], [1280, 420], [320, 480]]) {
    const size = `${width}×${height}`;
    await page.setViewportSize({ width, height });
    await openKeys(page);
    await cell(page, 'slot4', 0).click();
    await page.keyboard.press('F5');
    await expect(page.locator('#key-message')).toContainText('기능 키');
    expect(await uncovered(page, '#key-message'), `${size} 까닭`).toBe(true);
    expect(await uncovered(page, '#key-reset'), `${size} 되돌리기`).toBe(true);
    await page.keyboard.press('Escape');
    // 위에서부터 차례로 포커스를 옮겨도(Tab) 그 키 상자가 아래에 붙은 줄에 가리지 않는다.
    for (const action of Object.keys(defaultBindings) as Action[]) {
      for (const index of [0, 1]) {
        await cell(page, action, index).focus();
        expect(await uncovered(page, `.key-cell[data-action="${action}"][data-index="${index}"]`), `${size} ${action} ${index}`).toBe(true);
      }
    }
    await closeKeys(page);
  }
});
