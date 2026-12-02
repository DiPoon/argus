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
export type LayoutMap = { get(code: string): string | undefined };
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
export function inputLabel(input: string, layout?: LayoutMap): string {
  if (named[input]) return named[input];
  if (/^Numpad[0-9]$/.test(input)) return `Num ${input.slice(6)}`;
  // 자판의 글자는 한 글자일 때만 쓴다. 빈 글자나 공백이면 자리 이름으로 보인다.
  const typed = layout?.get(input);
  if (typed && [...typed].length === 1 && typed.trim()) return typed.toLocaleUpperCase();
  if (/^Key[A-Z]$/.test(input)) return input.slice(3);
  if (/^Digit[0-9]$/.test(input)) return input.slice(5);
  return positions[input] ?? input;
}
