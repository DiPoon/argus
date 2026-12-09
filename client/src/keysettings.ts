import {
  actionOf, assign, clearAt, copyBindings, defaultBindings, inputLabel, keyInput, mouseButtonOf, mouseInput, parseBindings, refusal, sameBindings,
  historyShortcut, type Action, type Bindings, type LayoutMap,
} from './keys';

// 키 설정 화면과 저장이다(이슈 #44). 키보드·마우스로 하는 PC 화면에만 연다. 터치 화면은 버튼으로 조작하므로 여는 버튼이 없다(main.ts).
// 설정은 이 브라우저의 localStorage(argus-keys)에 둔다. 기본값과 같으면 지운다. 그러면 바꾸지 않은 사람에게는 늘 기본값이 쓰인다.
// 읽거나 쓸 수 없는 창(저장소를 막은 창)에서는 기본값으로 시작하고 이번 방문에만 바꾼다.
// 화면의 키 버튼(동작마다 둘)은 "키 상자"라 부른다. "칸"은 장비 칸(1번 칸~4번 칸)과 맵의 칸에만 쓴다(PR #45 리뷰 7).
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
// Firefox는 Shift를 누른 채 우클릭하면 페이지에 contextmenu를 보내지 않고 브라우저 메뉴를 띄운다(dom.event.contextmenu.shift_suppresses_event,
// 2026-12-02 Playwright의 세 엔진으로 잼: Chromium·WebKit은 Shift가 있어도 보냈다). 페이지가 막을 수 없으므로 Shift와 우클릭을 함께 붙이면
// 설정 화면에 알린다(PR #45 리뷰 4). 다른 브라우저에서는 알리지 않는다.
const firefox = /Firefox\//.test(navigator.userAgent);
const shiftCodes = ['ShiftLeft', 'ShiftRight'];

function readSaved() {
  try { return localStorage.getItem(storageKey); } catch { return null; }
}

export class KeySettings {
  bindings: Bindings;
  // 키를 고르는 중인 키 상자다. 그동안 받은 다음 키(또는 그 상자 위에서 누른 마우스 버튼)를 그 자리에 붙인다.
  capturing: { action: Action; index: number; cell: HTMLButtonElement } | undefined;
  // 설정이나 키 이름이 바뀌었다(main.ts가 키를 보여 주는 곳을 다시 쓴다).
  onChange = () => {};
  // 설정 화면을 열기 직전이다(main.ts가 누르고 있던 입력을 비운다).
  onOpen = () => {};
  onClose = () => {};
  private layout: LayoutMap | undefined;
  private readonly dialog: HTMLDialogElement;
  private readonly cells: HTMLButtonElement[] = [];
  // 방금 키를 붙였다. 그 키를 누른 동작이 키 상자의 click으로 이어지면(Space를 뗄 때, 마우스 버튼을 뗄 때) 고르기가 다시 시작되므로, 그 click은
  // 어느 상자의 것이든 삼킨다. 포커스가 다른 상자에 남는 브라우저에서는 그 상자에서 click이 난다(리뷰 1). 삼키는 것은 붙인 입력(swallowRelease)을
  // 뗄 때까지다. 뗀 동작의 click은 같은 차례에 바로 이어 오므로, 뗀 뒤 한 차례(setTimeout 0) 뒤에 푼다. 다음 keydown·mousedown이 와도 푼다.
  // 다음 누름이 올 때까지 두었을 때는 keydown·mousedown 없이 click만 보내는 누름(화면 읽기 프로그램)이 한 번 삼켜졌다(PR #45 셋째 리뷰 6).
  private swallowClick = false;
  private swallowRelease = '';
  private swallowTurn = 0;
  // 고르는 중에 누른 Shift다. Shift+Tab으로 고르기를 그만두려는 사람에게 Shift가 먼저 붙지 않도록, 다른 키 없이 Shift를 뗐을 때 붙인다(리뷰 8).
  private pendingShift = false;
  // 고르는 중에 누르기 시작한 휠 클릭·옆 버튼이다. 그 누름이 고르기를 끝내도(상자 밖을 누름) 뗄 때의 기본 동작까지 막는다(리뷰 2).
  private readonly guarded = new Set<number>();

  constructor() {
    this.bindings = parseBindings(readSaved());
    this.dialog = document.createElement('dialog');
    this.dialog.id = 'key-dialog';
    this.dialog.className = 'key-dialog';
    this.dialog.setAttribute('aria-labelledby', 'key-dialog-title');
    this.dialog.innerHTML = `<div class="key-head"><h2 id="key-dialog-title">키 설정</h2><button type="button" id="key-close" class="text-button">닫기</button></div>
      <p class="key-help">바꿀 키 상자를 누르고 새 키를 누르세요. 마우스 버튼은 그 상자 위에서 누릅니다. 다른 동작에 쓰던 키를 고르면 두 동작의 키를 맞바꿉니다. 고르는 중에 Esc는 취소, Delete나 Backspace(맥의 delete)는 그 상자 비우기입니다.</p>
      <p id="key-note" class="key-message refused" hidden>Firefox에서는 Shift를 누른 채 우클릭하면 브라우저 메뉴가 뜹니다. 페이지가 막을 수 없으니 둘을 함께 쓰려면 하나를 다른 키로 옮기세요.</p>
      <div class="key-table">${groups.map(group => `<div class="key-group">${group.title}</div>${group.actions.map(action => `<div class="key-row"><span class="key-name">${actionNames[action]}${actionNotes[action] ? ` <small>${actionNotes[action]}</small>` : ''}</span>${[0, 1].map(index => `<button type="button" class="key-cell" data-action="${action}" data-index="${index}"></button>`).join('')}</div>`).join('')}`).join('')}</div>
      <div class="key-foot"><p id="key-message" class="key-message" role="status"></p><button type="button" id="key-reset" class="secondary">기본값으로 되돌리기</button></div>`;
    document.body.append(this.dialog);
    this.cells.push(...this.dialog.querySelectorAll<HTMLButtonElement>('.key-cell'));
    for (const cell of this.cells) {
      cell.addEventListener('click', () => {
        if (this.swallowClick) { this.swallowClick = false; return; }
        this.startCapture(cell);
      });
    }
    this.dialog.querySelector('#key-close')!.addEventListener('click', () => this.close());
    this.dialog.querySelector('#key-reset')!.addEventListener('click', () => {
      this.stopCapture();
      this.set(copyBindings(defaultBindings));
      this.say('기본값으로 되돌렸습니다.');
    });
    // 키는 포커스가 어디 있든 받는다. macOS Safari(와 macOS Firefox)는 누른 버튼에 포커스를 주지 않고 포커스를 body로 비우므로, dialog에서만
    // 받으면 마우스로 고르기를 시작한 뒤의 키가 오지 않았다(리뷰 1). 열린 동안 창의 capture 단계에서 받는다.
    window.addEventListener('keydown', event => { if (this.dialog.open) this.keydown(event); }, { capture: true });
    window.addEventListener('keyup', event => { if (this.dialog.open) this.keyup(event); }, { capture: true });
    this.dialog.addEventListener('close', () => { this.stopCapture(); this.onClose(); });
    this.dialog.addEventListener('mousedown', event => this.mousedown(event));
    // 붙인 마우스 버튼을 뗐다. 설정 화면 밖에서 떼도 받도록 창에서 받는다.
    window.addEventListener('mouseup', event => { if (this.dialog.open) this.released(mouseInput(event.button)); }, { capture: true });
    // 키 상자 위의 우클릭은 메뉴 대신 우클릭으로 고른다.
    this.dialog.addEventListener('contextmenu', event => { if ((event.target as Element).closest('.key-cell')) event.preventDefault(); });
    // 옆 버튼(뒤로·앞으로)은 브라우저가 페이지를 떠나는 데 쓰고, 가운데 버튼은 자동 스크롤과 링크 새 탭에 쓴다. 고르는 중에 누르기 시작했거나
    // 그 버튼을 동작에 붙였으면 기본 동작을 막는다. 붙이지 않은 사람에게는 예전과 같다. Chromium은 옆 버튼을 뗄 때 뒤로 가고 mouseup이나
    // pointerup에서 막아야 남는다(2026-12-02 CDP로 잼. mousedown·auxclick만 막으면 떠났다). Firefox는 판마다 달라, 새 판은 mouseup·auxclick에서
    // 막는다고 알려져 있다(버그질라 2073171). 그래서 넷 모두에서 막는다. 고르는 중의 누름은 상자 밖이면 mousedown이 고르기를 끝내므로, 고르는
    // 중이었는지를 누를 때 적어 두고(guarded) 뗄 때까지 막는다. auxclick이 마지막이다.
    for (const type of ['mousedown', 'mouseup', 'pointerup', 'auxclick'] as const) {
      window.addEventListener(type, event => {
        const button = event.button;
        if (button !== 1 && button !== 3 && button !== 4) return;
        if (type === 'mousedown') {
          if (this.capturing) this.guarded.add(button);
          else this.guarded.delete(button);
        }
        if (this.guarded.has(button) || this.capturing || actionOf(this.bindings, mouseInput(button))) event.preventDefault();
        if (type === 'auxclick') this.guarded.delete(button);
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
      const text = capturing ? '키를 누르세요' : input ? this.label(input) : '없음';
      // 글자가 바뀔 때만 쓴다. 같은 글자를 다시 써도 글자 노드가 바뀌고, WebKit은 누른 글자 노드가 뗄 때 문서에 없으면 click을 보내지 않는다(이슈 #52와
      // 같은 성질). 고르는 중에 다른 키 상자를 누르면 그 mousedown이 고르기를 끝내며 여기로 와, 누른 상자의 click이 사라졌다(PR #45 여덟째 리뷰 1).
      if (cell.textContent !== text) cell.textContent = text;
      cell.setAttribute('aria-label', `${actionNames[action]} ${places[index]} 키: ${text}`);
    }
    this.dialog.querySelector<HTMLElement>('#key-note')!.hidden = !(firefox && this.actionOf('Shift') && this.actionOf(mouseInput(2)));
  }

  private say(text: string, refused = false) {
    const message = this.dialog.querySelector<HTMLElement>('#key-message')!;
    message.textContent = text;
    message.classList.toggle('refused', refused);
  }

  // 고르기를 시작한 상자에 포커스를 준다. 누른 버튼에 포커스를 주지 않는 브라우저(macOS Safari)에서도 포커스가 고르는 상자에 있게 한다(리뷰 1).
  private startCapture(cell: HTMLButtonElement) {
    this.capturing = { action: cell.dataset.action as Action, index: Number(cell.dataset.index), cell };
    this.pendingShift = false;
    cell.focus();
    this.say('');
    this.render();
  }
  private stopCapture() {
    this.pendingShift = false;
    if (!this.capturing) return;
    this.capturing = undefined;
    this.render();
  }

  // 고르는 상자에 입력을 붙인다. 다른 동작에서 옮겨 온 입력이면 그 동작에는 이 자리에 있던 입력이 간다(맞바꿈).
  private choose(input: string) {
    const target = this.capturing;
    if (!target) return;
    const reason = refusal(input);
    if (reason) { this.say(reason, true); return; }
    const before = this.bindings;
    const from = actionOf(before, input);
    const old = before[target.action][target.index];
    this.capturing = undefined;
    this.pendingShift = false;
    this.swallowUntilReleased(input);
    this.set(assign(before, target.action, target.index, input));
    const moved = from && from !== target.action ? ` · ${actionNames[from]}: ${old ? this.label(old) : '없음'}(맞바꿈)` : '';
    this.say(`${actionNames[target.action]}: ${this.label(input)}${moved}`);
  }

  private keydown(event: KeyboardEvent) {
    // 지금 탭의 주소를 옮기는 단축키(Alt+← 등)는 화면이 열린 동안 막는다. 작전 중에 키를 고르다 페이지를 떠나지 않게 한다(넷째 리뷰 1).
    if (historyShortcut(event)) event.preventDefault();
    const target = this.capturing;
    if (!target) {
      // 키 상자에서 두 가지 자동 반복을 막는다. 하나는 방금 붙이고 아직 떼지 않은 키다(Space면 뗄 때의 click을 계속 삼켜야 하고, ↓면 설정 화면이
      // 스크롤된다). 다른 하나는 상자를 누르는 Enter와 화면을 닫는 Esc다(설정 화면을 연 Enter, 고르기를 그만둔 Esc를 쥐고 있을 때). 다른 키의
      // 자동 반복은 그대로 둔다. 모두 막았을 때는 Tab이나 ↓를 누르고 있어도 한 번만 움직였다(PR #45 아홉째 리뷰 1).
      const chosen = this.swallowClick && keyInput(event.code) === this.swallowRelease;
      const stops = chosen || ['Enter', 'NumpadEnter', 'Escape'].includes(event.code);
      if (event.repeat && stops && event.target instanceof Element && event.target.closest('.key-cell')) event.preventDefault();
      else this.swallowClick = false;
      return;
    }
    this.swallowClick = false;
    // 고르는 중에는 키의 기본 동작(버튼 누르기, 스크롤, F5 새로 고침 등)을 막는다. Tab만은 그대로 두어 포커스가 옮겨 가고 고르기를 그만둔다.
    // Esc의 keydown을 막으면 설정 화면도 닫히지 않는다(Chromium·Firefox·WebKit에서 잼, 2026-12-02. Esc를 거듭 눌러도 같다).
    if (event.code === 'Tab') { this.stopCapture(); return; }
    // Ctrl·Alt·Cmd와 함께 누른 키는 브라우저 단축키다. 붙이지도 막지도 않고 계속 기다린다. Ctrl+R의 R이 그 자리에 붙어, R을 쓰던 동작과 말없이
    // 맞바뀌었다(PR #45 재리뷰 6). Ctrl·Alt·Cmd 자체를 누르면 아래에서 고를 수 없는 까닭을 알린다.
    if (!/^(Control|Alt|Meta|OS)/.test(event.code) && (event.ctrlKey || event.altKey || event.metaKey)) { this.pendingShift = false; return; }
    event.preventDefault();
    if (event.repeat) return;
    // Shift는 뗄 때 붙인다(keyup). 그 사이에 다른 키가 오면 Shift는 붙이지 않는다(Shift+Tab, Shift+E는 Tab·E).
    if (shiftCodes.includes(event.code)) { this.pendingShift = true; return; }
    this.pendingShift = false;
    if (event.code === 'Escape') { this.stopCapture(); this.say(''); return; }
    // Delete와 Backspace는 그 상자를 비운다. macOS 자판의 delete(⌫)는 code가 Backspace라, Delete만 받으면 맥에서는 비우려다 Backspace가 붙었다(리뷰 3).
    if (event.code === 'Delete' || event.code === 'Backspace') {
      this.capturing = undefined;
      this.swallowUntilReleased(keyInput(event.code));
      this.set(clearAt(this.bindings, target.action, target.index));
      this.say(`${actionNames[target.action]} ${places[target.index]} 키를 비웠습니다.`);
      return;
    }
    this.choose(keyInput(event.code));
  }

  private keyup(event: KeyboardEvent) {
    this.released(keyInput(event.code));
    if (!this.capturing || !this.pendingShift || !shiftCodes.includes(event.code)) return;
    event.preventDefault();
    this.choose('Shift');
    // Shift는 뗄 때 붙였으므로 이어지는 click이 없다.
    this.released('Shift');
  }

  // 붙인 입력을 뗄 때까지 키 상자의 click을 삼킨다(swallowClick).
  private swallowUntilReleased(input: string) {
    this.swallowClick = true;
    this.swallowRelease = input;
    this.swallowTurn += 1;
  }
  // 그 입력을 뗐다. 붙인 입력이면 이어지는 click(같은 차례에 온다)이 지난 뒤에 삼키기를 푼다. 그 사이 다른 입력을 붙였으면 두고 간다.
  private released(input: string) {
    if (!this.swallowClick || input !== this.swallowRelease) return;
    const turn = this.swallowTurn;
    setTimeout(() => { if (this.swallowTurn === turn) this.swallowClick = false; }, 0);
  }

  // 고르는 중에 그 상자 위에서 누른 마우스 버튼을 붙인다. 다른 곳을 누르면 고르기를 그만두고 그 누름은 그대로 둔다(닫기, 기본값 버튼).
  private mousedown(event: MouseEvent) {
    const target = this.capturing;
    this.swallowClick = false;
    if (!target) return;
    if (!target.cell.contains(event.target as Node)) { this.stopCapture(); return; }
    event.preventDefault();
    // 고르기를 시작한 클릭에 이어 누른 좌클릭(더블클릭의 둘째 누름)은 붙이지 않는다. 버릇처럼 키 상자를 더블클릭하면 좌클릭이 그 자리에 붙어 1번 칸과
    // 맞바뀌었다(PR #45 셋째 리뷰 4). 좌클릭을 고르려면 잠시 뒤 한 번 더 누른다. 그 누름의 click은 고르기를 다시 시작할 뿐이다.
    if (event.button === 0 && event.detail > 1) return;
    this.pendingShift = false;
    if (mouseButtonOf(mouseInput(event.button)) < 0) { this.say('이 마우스 버튼은 고를 수 없습니다.', true); return; }
    this.choose(mouseInput(event.button));
  }
}
