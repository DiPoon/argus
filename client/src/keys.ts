// 키보드·마우스로 하는 대원의 키 설정이다(이슈 #44, 2026-12-01 사용자 결정). 사람마다 다르게 쓰고 싶어 하므로 바꿀 수 있게 하고,
// 기본값은 예전에 코드에 박혀 있던 키 그대로 둔다. 화면 쪽 설정이다. 서버가 받는 것은 지금처럼 칸 번호뿐이다.
// 이 파일은 화면을 만지지 않는 계산(기본값, 맞바꾸기, 저장 값 읽기, 키 이름)만 둔다. 설정 화면과 저장은 keysettings.ts, 입력에 쓰는 곳은 main.ts다.

// 바꿀 수 있는 동작이다. 기술 칸 넷에 이동 넷과 전체 지도를 더했다. 같은 화면에서 같은 방식으로 다루고, 자판 배열이 다른 사람(AZERTY 등)은
// 이동 키도 옮겨야 한다. 키는 기술이 아니라 칸에 붙는다. 대시는 넷째 칸에만 들어가므로 넷째 칸의 키가 곧 대시의 키다.
export type Action = 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'up' | 'down' | 'left' | 'right' | 'map';
export const actions: Action[] = ['slot1', 'slot2', 'slot3', 'slot4', 'up', 'down', 'left', 'right', 'map'];
// 한 동작에 붙일 수 있는 입력의 수다(예전처럼 둘). 자리마다 값이 있고, 빈 자리는 ''다. 설정 화면이 자리마다 키 상자 하나를 보인다.
export const inputsPerAction = 2;
export type Bindings = Record<Action, string[]>;

// 입력의 이름이다. 키는 KeyboardEvent.code(자판의 자리)이고, 마우스 버튼은 Mouse와 event.button 번호(0 좌, 1 가운데, 2 우, 3·4 옆)다.
// 두 Shift는 하나의 Shift로 친다. "Shift로 대시"를 고른 사람이 어느 쪽 Shift를 눌러도 되게 한다.
export const defaultBindings: Bindings = {
  slot1: ['Mouse0', 'Digit1'], slot2: ['Mouse2', 'Digit2'], slot3: ['Space', 'Digit3'], slot4: ['KeyQ', 'Digit4'],
  up: ['KeyW', 'ArrowUp'], down: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  map: ['KeyM', ''],
};
export const copyBindings = (bindings: Bindings): Bindings =>
  Object.fromEntries(actions.map(action => [action, [...bindings[action]]])) as Bindings;

export const keyInput = (code: string) => code === 'ShiftLeft' || code === 'ShiftRight' ? 'Shift' : code;
export const mouseInput = (button: number) => `Mouse${button}`;
// 마우스 버튼 입력이면 그 버튼 번호, 아니면 -1이다.
export const mouseButtonOf = (input: string) => /^Mouse[0-4]$/.test(input) ? Number(input.slice(5)) : -1;
// 키 입력 하나에 해당하는 KeyboardEvent.code들이다.
export const codesOf = (input: string) => input === 'Shift' ? ['ShiftLeft', 'ShiftRight'] : [input];

// 기술 칸의 번호다(1~4). 기술 칸이 아니면 0이다.
export const slotOf = (action: Action | undefined) => action === 'slot1' ? 1 : action === 'slot2' ? 2 : action === 'slot3' ? 3 : action === 'slot4' ? 4 : 0;
export const slotAction = (slot: number): Action => actions[slot - 1];
// 그 입력을 붙인 동작이다. 한 입력은 한 동작에만 붙는다(assign이 맞바꾼다).
export function actionOf(bindings: Bindings, input: string): Action | undefined {
  if (!input) return undefined;
  return actions.find(action => bindings[action].includes(input));
}

// 고를 수 있는 입력이다. 글쇠(글자·숫자·기호), 숫자판, 방향키, Space·Shift·Enter, 편집 키 다섯(Insert·Home·End·PageUp·PageDown), 마우스 버튼
// 다섯이다. Delete와 Backspace는 설정 화면에서 키 상자를 비우는 키라 막는다(macOS 자판의 delete가 Backspace다, PR #45 리뷰 3). 나머지는 브라우저나 운영체제가 쓰는 키라
// 막는다(refusal). 막는 키를 목록으로 정하면 처음 보는 키(미디어 키, 브라우저 키 BrowserBack 등)가 빠지므로 고를 수 있는 쪽을 적는다.
const selectable = /^(Key[A-Z]|Digit[0-9]|Numpad([0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter|Equal|Comma)|Arrow(Up|Down|Left|Right)|Space|Shift|Enter|Insert|Home|End|PageUp|PageDown|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash|IntlRo|IntlYen|Mouse[0-4])$/;
// 고를 수 없는 입력이면 그 까닭(설정 화면에 보이는 글), 고를 수 있으면 undefined다.
export function refusal(input: string): string | undefined {
  if (selectable.test(input)) return undefined;
  if (input === 'Escape') return 'Esc는 키 고르기를 그만두는 키라 고를 수 없습니다.';
  if (input === 'Delete' || input === 'Backspace') return 'Delete와 Backspace는 키 고르기에서 키 상자를 비우는 키라 고를 수 없습니다.';
  if (input === 'Tab') return 'Tab은 화면의 버튼 사이를 옮겨 다니는 키라 고를 수 없습니다.';
  if (/^F\d+$/.test(input)) return '기능 키(F1~F12)는 브라우저가 씁니다. F5 새로 고침, F11 전체 화면, F12 개발자 도구 등입니다.';
  if (/^Control/.test(input)) return 'Ctrl은 고를 수 없습니다. Ctrl을 누른 채 W를 누르면 브라우저가 탭을 닫고, 페이지가 막을 수 없습니다.';
  if (/^Alt/.test(input)) return 'Alt는 고를 수 없습니다. 눌렀다 떼면 브라우저 메뉴로 포커스가 가고, 오른쪽 Alt는 한/영 키로 쓰입니다.';
  if (/^(Meta|OS)/.test(input)) return 'Windows 키와 Command 키는 운영체제가 씁니다.';
  if (/^(CapsLock|NumLock|ScrollLock)$/.test(input)) return '켜고 끄는 키는 누르고 있는지 알 수 없어 고를 수 없습니다.';
  if (/^(Lang\d|KanaMode|Convert|NonConvert|HangulMode|Hanja)$/.test(input)) return '한/영·한자 같은 입력기 키는 고를 수 없습니다.';
  if (/^(PrintScreen|Pause|ContextMenu)$/.test(input)) return '운영체제나 브라우저가 쓰는 키라 고를 수 없습니다.';
  return '이 키는 고를 수 없습니다.';
}

// 동작의 한 자리에 입력을 붙인다. 그 입력을 이미 다른 동작(또는 같은 동작의 다른 자리)에 쓰고 있었으면 두 자리의 입력을 맞바꾼다.
// 그 자리에 있던 입력이 옮겨 가므로, 고른 키가 사라지는 동작이 없다(맞바꿀 입력이 빈 자리였으면 그 동작의 그 자리가 빈다).
export function assign(bindings: Bindings, action: Action, index: number, input: string): Bindings {
  const next = copyBindings(bindings);
  const old = next[action][index];
  if (old === input) return next;
  for (const other of actions) {
    for (let i = 0; i < inputsPerAction; i++) if (next[other][i] === input) next[other][i] = old;
  }
  next[action][index] = input;
  return next;
}
export function clearAt(bindings: Bindings, action: Action, index: number): Bindings {
  const next = copyBindings(bindings);
  next[action][index] = '';
  return next;
}
export const sameBindings = (a: Bindings, b: Bindings) => actions.every(action => a[action].every((input, index) => b[action][index] === input));

// 저장해 둔 설정(JSON)을 읽는다. 모양이 틀리거나 고를 수 없는 입력, 두 동작에 붙은 입력이 있으면 통째로 기본값을 쓴다(손으로 고친 값이나
// 다른 판이 남긴 값). 저장한 값에 없는 동작(나중에 더한 동작)은 기본값을 쓰되, 이미 다른 동작에 붙은 입력은 비운다.
export function parseBindings(saved: string | null): Bindings {
  if (!saved) return copyBindings(defaultBindings);
  let value: unknown;
  try { value = JSON.parse(saved); } catch { return copyBindings(defaultBindings); }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return copyBindings(defaultBindings);
  const record = value as Record<string, unknown>;
  const next = {} as Bindings;
  const used = new Set<string>();
  for (const action of actions) {
    const inputs = record[action];
    if (inputs === undefined) continue;
    if (!Array.isArray(inputs) || inputs.length !== inputsPerAction) return copyBindings(defaultBindings);
    for (const input of inputs) {
      if (typeof input !== 'string' || (input !== '' && (refusal(input) !== undefined || used.has(input)))) return copyBindings(defaultBindings);
      if (input) used.add(input);
    }
    next[action] = [...inputs] as string[];
  }
  for (const action of actions) {
    if (next[action]) continue;
    next[action] = defaultBindings[action].map(input => used.has(input) ? '' : input);
    for (const input of next[action]) if (input) used.add(input);
  }
  return next;
}

// 입력의 이름이다. 글쇠는 그 사람 자판의 글자로 보인다(layout: navigator.keyboard.getLayoutMap()의 결과, KeyboardEvent.code → 글자).
// AZERTY 자판이면 KeyQ가 A로, KeyW가 Z로 보인다. 그 함수가 없는 브라우저(Firefox·Safari)나 안전하지 않은 주소(사설 주소의 http)에서는
// 자리 이름(미국 자판의 글자)으로 보인다. 글쇠가 아닌 키는 정해 둔 이름이다.
export type LayoutMap = { get(code: string): string | undefined; forEach(callback: (typed: string, code: string) => void): void };
const named: Record<string, string> = {
  Mouse0: '좌클릭', Mouse1: '휠 클릭', Mouse2: '우클릭', Mouse3: '마우스4', Mouse4: '마우스5',
  Space: 'Space', Shift: 'Shift', Enter: 'Enter', Insert: 'Insert', Home: 'Home', End: 'End',
  PageUp: 'PgUp', PageDown: 'PgDn', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  NumpadAdd: 'Num +', NumpadSubtract: 'Num -', NumpadMultiply: 'Num *', NumpadDivide: 'Num /', NumpadDecimal: 'Num .', NumpadEnter: 'Num Enter',
  NumpadEqual: 'Num =', NumpadComma: 'Num ,',
};
// IntlBackslash는 ISO 자판(유럽)에서 왼쪽 Shift 옆의 키다. 미국 자판에는 없고 독일·프랑스 자판의 글자가 <>라 그렇게 보인다. \로 보이면 Backslash와
// 가릴 수 없었다(PR #45 리뷰 6).
const positions: Record<string, string> = {
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`',
  Comma: ',', Period: '.', Slash: '/', IntlBackslash: '<>', IntlRo: 'Ro', IntlYen: '¥',
};
// 자판이 준 글자를 키캡처럼 대문자로 보인다. 대문자는 로케일을 타지 않게 바꾼다(터키어 환경에서 미국 자판의 i가 İ가 되지 않게, PR #45 재리뷰 5).
// 그대로 두는 글자: 숫자 줄의 글자(AZERTY의 é·è·ç·à)는 키캡에도 소문자다. 대문자가 한 글자가 아니면(독일 자판의 ß가 SS) 원래 글자다.
// 그 자판의 다른 키와 대문자가 같아지는 글자(그리스어 자판의 ς·σ가 둘 다 Σ, 터키어 Q 자판의 ı·i가 둘 다 I)는 두 키 모두 자판이 준 글자 그대로
// 둔다. 두 키가 같은 이름이면 다른 동작에 붙였을 때 가릴 수 없다(셋째 리뷰 2). 터키어 키캡은 ı 자리가 I, i 자리가 İ라, 한쪽만 I로 바꾸면 다른
// 키를 가리킨다. 그리스어·러시아어·독일어 자판의 다른 글자(Σ, Й, Ü)는 키캡처럼 대문자다.
function keycap(input: string, typed: string, layout: LayoutMap) {
  if (/^Digit[0-9]$/.test(input)) return typed;
  const upper = typed.toUpperCase();
  if ([...upper].length !== 1) return typed;
  let shared = false;
  layout.forEach((other, code) => {
    if (code !== input && other !== typed && other.toUpperCase() === upper) shared = true;
  });
  return shared ? typed : upper;
}
// 자판의 다른 자리가 이 글자를 똑같이 주는지다.
function sharedByAnother(input: string, typed: string, layout: LayoutMap) {
  let shared = false;
  layout.forEach((other, code) => {
    if (code !== input && other === typed) shared = true;
  });
  return shared;
}
export function inputLabel(input: string, layout?: LayoutMap): string {
  if (named[input]) return named[input];
  if (/^Numpad[0-9]$/.test(input)) return `Num ${input.slice(6)}`;
  // 자판의 글자는 한 글자일 때만 쓴다. 빈 글자나 공백이면 자리 이름으로 보인다. 자판의 다른 자리가 똑같은 글자를 주면 두 키를 가릴 수 없으므로
  // 자리 이름을 쓴다. ISO 키보드에 미국 자판을 쓰면 왼쪽 Shift 옆 키(IntlBackslash)도 \를 주어, Backslash와 둘 다 \로 보였다(다섯째 리뷰 4).
  const typed = layout?.get(input);
  if (layout && typed && [...typed].length === 1 && typed.trim() && !sharedByAnother(input, typed, layout)) return keycap(input, typed, layout);
  if (/^Key[A-Z]$/.test(input)) return input.slice(3);
  if (/^Digit[0-9]$/.test(input)) return input.slice(5);
  return positions[input] ?? input;
}

// 지금 탭을 다른 주소로 옮기는 브라우저 단축키(뒤로·앞으로 가기, 홈 페이지)다. 키 설정 화면이 열린 동안에만 쓴다. 그 화면은 조합 키를 막지 않고
// 브라우저에 넘기지만(Ctrl+R 등), 이것만은 막아 키를 고르다 작전 화면을 떠나지 않게 한다(PR #45 넷째 리뷰 1). 작전 중에는 붙은 키를 조합 키와 함께여도
// 모두 막으므로 쓰지 않는다(main.ts의 keydown).
// Chrome·Safari의 공식 단축키 목록과 Firefox에 든 단축키 정의(browser.xhtml)에 있는 것 모두다(2026-12-07 대조).
// - 뒤로·앞으로: Alt+←·→(Windows·리눅스), Cmd+←·→(macOS Chrome), Cmd+[·](macOS), Ctrl+[·](리눅스 Firefox). Shift를 더한 Cmd+Shift+[·]는 탭 바꾸기다.
// - 홈 페이지: Alt+Home(Windows·리눅스), Cmd+Shift+H(macOS Chrome·Safari, 여섯째 리뷰 2).
// code와 함께 key(그 자판의 글자)도 본다. NumLock을 끈 숫자판 4·6·7은 code가 Numpad4·6·7인 채 key가 ArrowLeft·ArrowRight·Home으로 오고, 브라우저는
// 방향키·Home과 같은 키로 받아 단축키가 된다(다섯째 리뷰 1). [·]·H는 자판마다 자리가 다르다. 검사가 code만으로도 부를 수 있게 나머지는 선택 인자다.
export function historyShortcut(event: { code: string; key?: string; altKey: boolean; metaKey: boolean; ctrlKey?: boolean; shiftKey?: boolean }): boolean {
  const is = (...names: string[]) => names.includes(event.code) || names.includes(event.key ?? '');
  if ((event.altKey || event.metaKey) && is('ArrowLeft', 'ArrowRight')) return true;
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && is('BracketLeft', 'BracketRight', '[', ']')) return true;
  if (event.metaKey && event.shiftKey && is('KeyH', 'h', 'H')) return true;
  return event.altKey && is('Home');
}

// 브라우저가 Cmd(Meta)를 쥔 동안 뗀 키의 keyup도 페이지에 보내는지다(이슈 #49). 참이면 main.ts는 Cmd를 떼도 쥔 키를 잊지 않는다.
// brands는 Chromium 계열만, 안전한 주소(https·localhost)에서만 주는 navigator.userAgentData.brands다. 모르면 거짓, 곧 잊는 쪽이다. 눌린 채 남는 것이
// 멈칫하는 것보다 나쁘다.
// 경계는 Chromium 160이다. Chromium 소스를 읽어 정했다(2026-12-19, 총괄 지시문 보탬 3). macOS는 Cmd를 쥔 keyUp을 앱이 따로 창에 전달하지 않으면 삼킨다.
// - 보통 창(BrowserCrApplication): 전달하는 코드가 148.0.7778.216에는 없고 149.0.7827.54에 있다(kForwardCmdKeyUpEventsToWindow, 기본 켬, 문제가 생기면
//   끄는 스위치. 그때는 chrome/browser/chrome_browser_application_mac.mm).
// - "앱으로 설치"한 창(AppShimApplication, 다른 프로세스): 159.0.8154.115에는 없고 160.0.8195.0에 있다. 커밋 df734d62ce(2026-11-11)가 그 코드를 두 창의
//   공통 부모(CrApplication, components/remote_cocoa/app_shim/cr_application.mm)로 옮겼다.
// 두 창이 같은 판을 알려 판만으로는 갈리지 않으므로, 어느 창이든 오는 160부터 믿는다. 대신 149~159의 보통 탭은 keyup이 오는데도 잊는다.
// 소스를 읽은 것은 위에 적은 판들뿐이고, 그 사이는 이어진다고 본 것이다.
// 실제로 잰 것은 Chrome 158의 보통 창뿐이고(2026-12-11 macOS 26.7.2 실행기, keyup이 옴), 다른 판과 Edge 같은 다른 Chromium 계열은 재지 않았다.
// 경계를 두 번 잘못 잡았다(PR #56). "Chromium"이기만 하면 믿었을 때는 148이, 149부터 믿었을 때는 149~159의 설치한 창이 빠졌다.
const metaKeyupChromium = 160;
export function sendsMetaKeyups(brands: readonly { brand: string; version?: string }[] | undefined): boolean {
  const version = brands?.find(entry => entry.brand === 'Chromium')?.version ?? '';
  return /^\d+$/.test(version) && Number(version) >= metaKeyupChromium;
}

// 키 이름 뒤에 붙는 조사 "로/으로"다. 이름을 읽은 소리의 끝 받침으로 고른다. 받침이 없거나 ㄹ이면 "로", 그 밖의 받침이면 "으로"다
// (좌클릭으로, 키 없음으로, Space로, M으로, 3으로). "로"로 박아 두었을 때 "우클릭로", "키 없음로"가 됐다(PR #45 재리뷰 4).
// 글자로 끝나지 않는 이름(기호, 화살표)은 "로"로 둔다. 읽는 소리가 받침으로 끝나는 기호(., ¥는 "엔", ;·:는 "세미콜론"·"콜론")는 roWords에 둔다
// (¥는 넷째 리뷰 5, ;·:는 다섯째 리뷰 5).
// 여러 이름을 이은 글("좌클릭·E·N")도 받으므로 마지막 낱말을 본다. 낱말은 ·와 빈칸으로만 나눈다. /는 키 이름(Slash 키, 슬래시로)이라,
// 구분자로 두었을 때 "/"를 지우고 그 앞 이름으로 골라 "우클릭·/으로"가 됐다(셋째 리뷰 7).
const roWords: Record<string, string> = { Home: '으로', PgUp: '으로', PgDn: '으로', '.': '으로', '¥': '으로', ';': '으로', ':': '으로' };
export function ro(text: string): string {
  const label = text.split(/[·\s]/).filter(Boolean).at(-1) ?? text;
  if (roWords[label]) return roWords[label];
  const last = [...label].at(-1) ?? '';
  const code = last.charCodeAt(0);
  // 한글 음절은 받침 번호로 고른다(0은 받침 없음, 8은 ㄹ).
  if (code >= 0xac00 && code <= 0xd7a3) {
    const final = (code - 0xac00) % 28;
    return final === 0 || final === 8 ? '로' : '으로';
  }
  // 숫자는 영·삼·육만 받침이 ㄹ이 아니다(일·칠·팔은 ㄹ).
  if (/[036]/.test(last)) return '으로';
  // 로마자 한 글자는 엠·엔만 받침이 ㄹ이 아니다(엘·알은 ㄹ). 여러 글자로 된 이름(Space, Shift, Enter, End, Insert)은 모두 "로"다.
  if (label.length === 1 && /[MN]/i.test(label)) return '으로';
  return '로';
}
export const withRo = (label: string) => label + ro(label);
