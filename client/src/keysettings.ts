import {
  actionOf, assign, clearAt, copyBindings, defaultBindings, inputLabel, keyInput, mouseButtonOf, mouseInput, parseBindings, refusal, sameBindings,
  type Action, type Bindings, type LayoutMap,
} from './keys';

// 키 설정 화면과 저장이다(이슈 #44). 키보드·마우스로 하는 PC 화면에만 연다. 터치 화면은 버튼으로 조작하므로 여는 버튼이 없다(main.ts).
// 설정은 이 브라우저의 localStorage(argus-keys)에 둔다. 기본값과 같으면 지운다. 그러면 바꾸지 않은 사람에게는 늘 기본값이 쓰인다.
// 읽거나 쓸 수 없는 창(저장소를 막은 창)에서는 기본값으로 시작하고 이번 방문에만 바꾼다.
const storageKey = 'argus-keys';

// 설정 화면에 보이는 동작 이름이다. 기술 칸은 칸 번호와 그 칸에 드는 기술의 종류다. 대시는 4번 자유 칸에만 든다.
const actionNames: Record<Action, string> = {
  slot1: '1번 칸', slot2: '2번 칸', slot3: '3번 칸', slot4: '4번 칸',
  up: '위로 걷기', down: '아래로 걷기', left: '왼쪽으로 걷기', right: '오른쪽으로 걷기', map: '전체 지도',
};
const actionNotes: Partial<Record<Action, string>> = { slot1: '타격', slot2: '방어', slot3: '잡기', slot4: '자유 · 대시는 이 칸' };
const groups: { title: string; actions: Action[] }[] = [
  { title: '기술', actions: ['slot1', 'slot2', 'slot3', 'slot4'] },
  { title: '이동', actions: ['up', 'down', 'left', 'right'] },
  { title: '지도', actions: ['map'] },
];
const places = ['첫째', '둘째'];

function readSaved() {
  try { return localStorage.getItem(storageKey); } catch { return null; }
}

export class KeySettings {
  bindings: Bindings;
  // 키를 고르는 중인 칸이다. 그동안 받은 다음 키(또는 그 칸 위에서 누른 마우스 버튼)를 그 칸에 붙인다.
  capturing: { action: Action; index: number; cell: HTMLButtonElement } | undefined;
  // 설정이나 키 이름이 바뀌었다(main.ts가 키를 보여 주는 곳을 다시 쓴다).
  onChange = () => {};
  // 설정 화면을 열기 직전이다(main.ts가 누르고 있던 입력을 비운다).
  onOpen = () => {};
  onClose = () => {};
  private layout: LayoutMap | undefined;
  private readonly dialog: HTMLDialogElement;
  private readonly cells: HTMLButtonElement[] = [];
  // 방금 키를 붙인 칸이다. 그 키를 누른 동작이 칸의 click으로 이어져(Space를 뗄 때, 마우스 버튼을 뗄 때) 다시 고르기를 시작하지 않게 한다.
  private justAssigned: HTMLButtonElement | undefined;
  // 고르는 중에 누른 Esc다. 그 Esc로 설정 화면이 닫히지 않게 뒤따르는 cancel을 막는다. keydown마다 처음에 되돌린다.
  private escapeHandled = false;

  constructor() {
    this.bindings = parseBindings(readSaved());
    this.dialog = document.createElement('dialog');
    this.dialog.id = 'key-dialog';
    this.dialog.className = 'key-dialog';
    this.dialog.setAttribute('aria-labelledby', 'key-dialog-title');
    this.dialog.innerHTML = `<div class="key-head"><h2 id="key-dialog-title">키 설정</h2><button type="button" id="key-close" class="text-button">닫기</button></div>
      <p class="key-help">바꿀 칸을 누르고 새 키를 누르세요. 마우스 버튼은 그 칸 위에서 누릅니다. 다른 동작에 쓰던 키를 고르면 두 동작의 키를 맞바꿉니다. 고르는 중에 Esc는 취소, Delete는 그 칸 비우기입니다.</p>
      <div class="key-table">${groups.map(group => `<div class="key-group">${group.title}</div>${group.actions.map(action => `<div class="key-row"><span class="key-name">${actionNames[action]}${actionNotes[action] ? ` <small>${actionNotes[action]}</small>` : ''}</span>${[0, 1].map(index => `<button type="button" class="key-cell" data-action="${action}" data-index="${index}"></button>`).join('')}</div>`).join('')}`).join('')}</div>
      <p id="key-message" class="key-message" role="status"></p>
      <div class="key-actions"><button type="button" id="key-reset" class="secondary">기본값으로 되돌리기</button></div>`;
    document.body.append(this.dialog);
    this.cells.push(...this.dialog.querySelectorAll<HTMLButtonElement>('.key-cell'));
    for (const cell of this.cells) {
      cell.addEventListener('click', () => {
        if (this.justAssigned === cell) { this.justAssigned = undefined; return; }
        this.startCapture(cell);
      });
    }
    this.dialog.querySelector('#key-close')!.addEventListener('click', () => this.close());
    this.dialog.querySelector('#key-reset')!.addEventListener('click', () => {
      this.stopCapture();
      this.set(copyBindings(defaultBindings));
      this.say('기본값으로 되돌렸습니다.');
    });
    this.dialog.addEventListener('keydown', event => this.keydown(event));
    // 고르는 중의 Esc는 고르기만 그만둔다. 설정 화면은 닫지 않는다(keydown이 막지만, 막은 keydown과 관계없이 cancel을 보내는 브라우저도 막는다).
    this.dialog.addEventListener('cancel', event => { if (this.capturing || this.escapeHandled) event.preventDefault(); this.escapeHandled = false; });
    this.dialog.addEventListener('close', () => { this.stopCapture(); this.onClose(); });
    this.dialog.addEventListener('mousedown', event => this.mousedown(event));
    // 칸 위의 우클릭은 메뉴 대신 우클릭으로 고른다.
    this.dialog.addEventListener('contextmenu', event => { if ((event.target as Element).closest('.key-cell')) event.preventDefault(); });
    // 옆 버튼(뒤로·앞으로)은 브라우저가 페이지를 떠나는 데 쓰고, 가운데 버튼은 자동 스크롤과 링크 새 탭에 쓴다. 고르는 중이거나 그 버튼을
    // 동작에 붙였으면 기본 동작을 막는다. 붙이지 않은 사람에게는 예전과 같다. Chromium은 옆 버튼을 뗄 때 뒤로 가고 mouseup이나 pointerup에서
    // 막아야 남는다(2026-12-02 CDP로 잼. mousedown·auxclick만 막으면 떠났다). Firefox는 판마다 달라, 새 판은 mouseup·auxclick에서 막는다고
    // 알려져 있다(버그질라 2073171). 그래서 넷 모두에서 막는다.
    for (const type of ['mousedown', 'mouseup', 'pointerup', 'auxclick'] as const) {
      window.addEventListener(type, event => {
        if (event.button !== 1 && event.button !== 3 && event.button !== 4) return;
        if (this.capturing || actionOf(this.bindings, mouseInput(event.button))) event.preventDefault();
      }, { capture: true });
    }
    // 다른 탭에서 바꾼 설정을 따른다.
    window.addEventListener('storage', event => {
      if (event.key !== storageKey && event.key !== null) return;
      this.bindings = parseBindings(readSaved());
      this.render();
      this.onChange();
    });
    this.render();
    void this.readLayout();
  }

  get isOpen() { return this.dialog.open; }
  label(input: string) { return inputLabel(input, this.layout); }
  // 그 동작에 붙은 입력의 이름들이다(빈 자리는 뺀다).
  labels(action: Action) { return this.bindings[action].filter(Boolean).map(input => this.label(input)); }
  actionOf(input: string) { return actionOf(this.bindings, input); }

  open() {
    if (this.dialog.open) return;
    this.onOpen();
    this.say('');
    void this.readLayout();
    this.dialog.showModal();
    this.cells[0].focus();
  }
  close() {
    if (this.dialog.open) this.dialog.close();
  }

  // 그 사람 자판의 글자를 읽는다(Chromium만 있다. 안전한 주소에서만 된다). 자판을 바꿨을 수 있어 설정 화면을 열 때마다 다시 읽는다.
  private async readLayout() {
    const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<LayoutMap> } }).keyboard;
    if (!keyboard?.getLayoutMap) return;
    try { this.layout = await keyboard.getLayoutMap(); } catch { return; }
    this.render();
    this.onChange();
  }

  private set(bindings: Bindings) {
    this.bindings = bindings;
    try {
      if (sameBindings(bindings, defaultBindings)) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, JSON.stringify(bindings));
    } catch { /* 적지 못해도 이번 방문에는 바꾼 키를 쓴다. */ }
    this.render();
    this.onChange();
  }

  private render() {
    for (const cell of this.cells) {
      const action = cell.dataset.action as Action, index = Number(cell.dataset.index);
      const input = this.bindings[action][index];
      const capturing = this.capturing?.cell === cell;
      cell.classList.toggle('capturing', capturing);
      cell.classList.toggle('unset', !input);
      cell.textContent = capturing ? '키를 누르세요' : input ? this.label(input) : '없음';
      cell.setAttribute('aria-label', `${actionNames[action]} ${places[index]} 키: ${capturing ? '키를 누르세요' : input ? this.label(input) : '없음'}`);
    }
  }

  private say(text: string, refused = false) {
    const message = this.dialog.querySelector<HTMLElement>('#key-message')!;
    message.textContent = text;
    message.classList.toggle('refused', refused);
  }

  private startCapture(cell: HTMLButtonElement) {
    this.capturing = { action: cell.dataset.action as Action, index: Number(cell.dataset.index), cell };
    this.say('');
    this.render();
  }
  private stopCapture() {
    if (!this.capturing) return;
    this.capturing = undefined;
    this.render();
  }

  // 고르는 칸에 입력을 붙인다. 다른 동작에서 옮겨 온 입력이면 그 동작에는 이 칸에 있던 입력이 간다(맞바꿈).
  private choose(input: string) {
    const target = this.capturing;
    if (!target) return;
    const reason = refusal(input);
    if (reason) { this.say(reason, true); return; }
    const before = this.bindings;
    const from = actionOf(before, input);
    const old = before[target.action][target.index];
    this.capturing = undefined;
    this.justAssigned = target.cell;
    this.set(assign(before, target.action, target.index, input));
    const moved = from && from !== target.action ? ` · ${actionNames[from]}: ${old ? this.label(old) : '없음'}(맞바꿈)` : '';
    this.say(`${actionNames[target.action]}: ${this.label(input)}${moved}`);
  }

  private keydown(event: KeyboardEvent) {
    this.escapeHandled = false;
    const target = this.capturing;
    if (!target) {
      // 붙인 키를 쥐고 있으면 자동 반복이 칸을 다시 눌러(Enter) 고르기가 다시 시작된다. 자동 반복은 칸에서 막는다.
      if (event.repeat && (event.target as Element).closest('.key-cell')) event.preventDefault();
      else this.justAssigned = undefined;
      return;
    }
    this.justAssigned = undefined;
    // 고르는 중에는 키의 기본 동작(버튼 누르기, 스크롤, F5 새로 고침 등)을 막는다. Tab만은 그대로 두어 포커스가 옮겨 가고 고르기를 그만둔다.
    if (event.code === 'Tab') { this.stopCapture(); return; }
    event.preventDefault();
    if (event.repeat) return;
    if (event.code === 'Escape') { this.escapeHandled = true; this.stopCapture(); this.say(''); return; }
    if (event.code === 'Delete') {
      this.capturing = undefined;
      this.justAssigned = target.cell;
      this.set(clearAt(this.bindings, target.action, target.index));
      this.say(`${actionNames[target.action]} ${places[target.index]} 키를 비웠습니다.`);
      return;
    }
    this.choose(keyInput(event.code));
  }

  // 고르는 중에 그 칸 위에서 누른 마우스 버튼을 붙인다. 다른 곳을 누르면 고르기를 그만두고 그 누름은 그대로 둔다(닫기, 기본값 버튼).
  private mousedown(event: MouseEvent) {
    const target = this.capturing;
    if (!target) { this.justAssigned = undefined; return; }
    if (!target.cell.contains(event.target as Node)) { this.stopCapture(); this.justAssigned = undefined; return; }
    event.preventDefault();
    this.justAssigned = undefined;
    if (mouseButtonOf(mouseInput(event.button)) < 0) { this.say('이 마우스 버튼은 고를 수 없습니다.', true); return; }
    this.choose(mouseInput(event.button));
  }
}
