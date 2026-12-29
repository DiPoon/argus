import './style.css';
import { slotMask, tickMilliseconds } from './movement';
import { World } from './world';
import { Minimap } from './minimap';
import { handIcon } from './rps';
import { Sound } from './sound';
import { Heard, snapshotCues, type Cue } from './cues';
import { freeSkills, kindOfSkill, kindSlots, touchSkills } from './loadout';
import { copiedNotices, inviteLink, linkReach, normalizeRoomCode, readInvite, squadCopiedNotices, withoutInvite } from './invite';
import { codesOf, keyInput, mouseButtonOf, mouseInput, ro, sendsMetaKeyups, slotAction, slotOf, withRo, type Action } from './keys';
import { KeySettings } from './keysettings';
import { newSquadSecret, readSquadLink, rememberSquad, rememberedSquad, squadKey, squadLink, withoutSquadLink } from './squad';
import { readTab, removeTab, writeTab } from './tabstore';
import { affinityNames, applyWallChanges, skillNames, type Affinity, type Guest, type Player, type Snapshot, type SnapshotWire, type Skill, type SquadOperation, type SquadStatus } from './types';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const time = (seconds: number) => `${Math.floor(Math.max(0, seconds) / 60).toString().padStart(2, '0')}:${Math.floor(Math.max(0, seconds) % 60).toString().padStart(2, '0')}`;
// 키 설정이다(이슈 #44, keys.ts·keysettings.ts). 키를 보여 주는 곳(기술 막대, 로비의 장비 칸, 첫 방문 화면, 훈련 안내, 지도 아래 조작 안내)은
// 모두 여기서 키 이름을 받아, 바꾼 키가 그대로 보인다. 설정이나 키 이름이 바뀌면 showKeys가 다시 쓴다.
const keySettings = new KeySettings();
// 그 동작의 키 이름이다. 둘이면 구분자로 잇는다. 하나도 없으면 "키 없음"이다. 이름 하나는 줄을 바꾸지 않는다(기술 막대에서 둘 사이에서만 꺾인다).
const keysOf = (action: Action, joiner = ' / ') => {
  const labels = keySettings.labels(action);
  return labels.length ? labels.map(label => `<span class="key-label">${escape(label)}</span>`).join(joiner) : '키 없음';
};
const slotKeys = (slot: number, joiner?: string) => keysOf(slotAction(slot), joiner);
// 그 동작의 첫째 키 이름이다(글자 그대로, HTML이 아니다).
const firstKey = (action: Action) => keySettings.labels(action)[0] ?? '키 없음';
// 걷는 키다. 위·왼쪽·아래·오른쪽의 첫째 키를 차례로 쓴다(기본값이면 W·A·S·D).
const moveActions = ['up', 'left', 'down', 'right'] as const;
const isMove = (action: Action | undefined) => action !== undefined && (moveActions as readonly Action[]).includes(action);
// 걷는 키를 이어 쓴 글이다. 다 한 글자면 붙여 쓰고(WASD), 아니면 사이를 띄운다.
const moveText = () => {
  const labels = moveActions.map(firstKey);
  return labels.join(labels.every(label => [...label].length === 1) ? '' : ' ');
};
const skillNotes: Record<Skill, string> = {
  strike: '앞쪽 좁은 범위', parry: '앞쪽 방어 후 반격', grab: '앞쪽 한 명',
  spin: '둘레 모두 · 조준 없음', spinblock: '둘레 모두 · 조준 없음', spingrab: '둘레 모두 · 조준 없음',
  dash: '걷던 쪽으로 빠르게 · 가는 동안 안 맞음',
};
// 자유 칸은 아무 종류의 기술이나 고르므로 기술마다 그 종류의 손 그림을 상성 색으로 붙인다(hand). 종류 칸은 이름표에 붙인다.
// 상성이 없는 기술(대시)의 선택지에는 plain을 붙인다. 터치 로비는 기술 설명을 숨기는데(모두 "둘레 모두 · 조준 없음"이라 위의 한 줄로 대신한다),
// 이 선택지만은 한 줄을 다 쓰며 이름 옆에 설명을 보인다.
const skillChoice = (name: string, skill: Skill, checked: boolean, hand = false) => {
  const kind = kindOfSkill(skill);
  const mark = hand ? `<span class="skill-${kind}">${handIcon(kind)}</span>` : '';
  return `<label${kind === 'none' ? ' class="plain"' : ''}><input type="radio" name="${name}" value="${skill}" ${checked ? 'checked' : ''}/><span><b>${mark}${skillNames[skill]}</b><small>${skillNotes[skill]}</small></span></label>`;
};
// 기술 칸(터치 기술 버튼, PC 기술 막대)의 손 그림이다. 칸은 처음에 한 번 만들고, 손 그림은 종류가 바뀔 때만 다시 그린다.
// 작전 중에는 장비가 바뀌지 않는데 updateUi는 스냅샷마다 불린다.
const showHand = (holder: HTMLElement, kind: Affinity) => {
  if (holder.dataset.kind === kind) return;
  holder.dataset.kind = kind;
  holder.innerHTML = handIcon(kind);
};
const chosenSkill = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)!.value;
// 손가락으로 조작하는 기기다. 작전 화면에 이동 조이스틱과 기술 버튼을 띄운다. 주소에 ?touch를 붙이면 PC에서도 띄운다.
const touchMode = matchMedia('(pointer: coarse)').matches || new URLSearchParams(location.search).has('touch');
document.body.classList.toggle('touch', touchMode);
// 터치 화면에서는 마우스가 아닌 포인터(손가락·펜)를 손가락처럼 다룬다. 지도에서 기술을 내지 않고 조준에도 쓰지 않는다.
// PC 화면에는 터치 조작이 없으므로, 터치스크린 노트북의 손가락은 마우스 구실을 한다.
const fingerLike = (event: PointerEvent) => touchMode && event.pointerType !== 'mouse';
// 터치 기기의 로비에서는 조준하지 않아도 되는 기술(둘레 기술과 대시, loadout.ts의 touchSkills)만 고른다.
// 손가락으로는 조준하면서 기술을 쓰기 어렵다(2026-11-03 휴대폰 시험).
// 화면에서 고를 수 있는 기술만 줄인다. 서버는 어느 기기에서 온 참가든 같은 규칙(Rules.ValidSlots)으로 받는다.
const offered = (skills: Skill[]) => touchMode ? skills.filter(skill => touchSkills.includes(skill)) : skills;
// 명단에 보이는 장비다. 종류 칸은 기본 기술과 다르게 고른 것만 적고, 자유 칸은 늘 적는다.
const loadoutText = (slots: Skill[]) => [
  ...slots.slice(0, 3).filter((skill, index) => skill !== kindSlots[index].skills[0]).map(skill => skillNames[skill]),
  `자유 ${skillNames[slots[3]]}`,
].join(' · ');

// 장비 칸 고르기다. PC 로비와 터치 로비가 같은 입력(이름 slot-1~3, free-slot)을 쓴다.
// 터치 로비의 종류 칸은 고를 기술이 하나뿐이라 처음부터 골라 둔다. 칸 이름표의 "1번"은 칸 번호다. 예전에는 키 모양(kbd)으로 1을 적었는데,
// 1번 키를 다른 칸으로 옮기면 그 키캡이 누를 키처럼 보였다(PR #45 리뷰 5). 자유 칸("4번 자유 칸")처럼 글로 쓴다.
// PC 로비는 칸마다 그 칸의 키를 적는다(.slot-keys, 바꾼 키가 보이도록 showKeys가 쓴다). 터치 화면은 버튼으로 조작하므로 적지 않는다.
const slotKeysMark = (slot: number) => touchMode ? '' : ` · <span class="slot-keys" data-slot="${slot}"></span>`;
const loadoutFields = `${kindSlots.map((slot, index) => `<fieldset class="equipment-options kind-slot skill-${slot.kind}"><legend class="field-label"><strong>${index + 1}번 ${handIcon(slot.kind)}${slot.title}</strong><span>${slot.beats}${slotKeysMark(index + 1)}</span></legend>
        ${offered(slot.skills).map((skill, choice) => skillChoice(`slot-${index + 1}`, skill, choice === 0)).join('')}
      </fieldset>`).join('')}
      <fieldset class="equipment-options primary-weapons"><legend class="field-label">4번 자유 칸 <span>${touchMode ? '둘레 기술 하나 더나 대시' : `아무 기술이나 하나 더${slotKeysMark(4)}`}</span></legend>
        ${offered(freeSkills).map((skill, choice) => skillChoice('free-slot', skill, choice === 0, true)).join('')}
      </fieldset>`;
// 초대 링크로 들어온 로비(#lobby.invited)는 같은 요소로 그 방의 참가를 앞세운다(showInvite). 참가 버튼이 주된 버튼이 되어 위로 오고
// 새 작전 시작은 그 아래로 간다. 자리는 showInvite가 DOM 차례로 바꾼다. if-invited는 초대받았을 때만, unless-invited는 평소에만 보이는 글이다.
const desktopLobby = `  <main id="lobby" class="lobby">
    <section class="briefing">
      <div class="eyebrow"><span class="dash"></span> OPERATION 001</div>
      <h1>침묵의<br><span>전초기지.</span></h1>
      <p class="lead">적의 예고를 읽고, 이기는 기술로 받아치세요.<br>타격 · 방어 · 잡기. 예고 안에서 누르면 그 순간 이깁니다.</p>
      <div class="brief-map" aria-hidden="true">
        <svg viewBox="0 0 540 240"><defs><pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#2a3738" stroke-width="1"/></pattern></defs>
          <rect width="540" height="240" fill="url(#grid)"/><path d="M210 40h235v55m0 45v60H210v-70m0-45V40 M290 90h45v30 M355 150h40" stroke="#75827a" stroke-width="10" fill="none"/>
          <path d="M70 130h175l35-40 90 65-45 45" stroke="#cfe78b" stroke-width="1.5" stroke-dasharray="5 6" fill="none"/>
          <circle cx="70" cy="130" r="31" fill="#dfff80" fill-opacity=".06" stroke="#dfff80" stroke-opacity=".4"/><path d="M61 130h18m-9-9v18" stroke="#dfff80" stroke-width="2"/>
          <g fill="#1b2729" stroke="#ed8d74" stroke-width="2"><rect x="269" y="62" width="22" height="22"/><rect x="364" y="102" width="22" height="22"/><rect x="300" y="162" width="22" height="22"/></g>
          <text x="40" y="189" fill="#9cac9f" font-size="10" font-family="monospace">CAMP</text><text x="357" y="228" fill="#9cac9f" font-size="10" font-family="monospace">SECTOR / 07</text>
        </svg>
        <span class="map-caption">작전 개요도 <span>적 위치 정보 없음</span></span>
      </div>
      <div class="mission-steps"><div><b>01</b><span>적 시설 파괴</span></div><div><b>02</b><span>보급품 회수</span></div><div><b>03</b><span>탈출 지점 확보</span></div></div>
    </section>
    <section class="loadout-panel">
      <div class="eyebrow">DEPLOYMENT PREP</div><h2>분대에 합류하세요</h2><p class="muted"><span class="unless-invited unless-linked">혼자 시작해도, 작전 중 함께해도 됩니다.</span><span class="if-linked">분대 링크를 열었습니다. 장비를 고르고 아래에서 작전에 들어가세요. 호출명을 적고 Enter를 눌러도 됩니다.</span><span class="if-invited"><b class="invite-code"></b> 방에 초대받았습니다. 장비를 고르고 아래에서 참가하세요. 호출명을 적고 Enter를 눌러도 됩니다.</span></p>
      <p id="squad-status" class="squad-status" hidden><span id="squad-text"></span><button id="squad-rejoin" type="button" class="text-button" hidden>남은 작전에 참가 ↗</button></p>
      <p id="link-error" class="error link-error" role="alert"></p>
      <label class="field-label" for="callsign">호출명 <span>가입 없이 게스트로 참가</span></label>
      <input id="callsign" maxlength="16" autocomplete="nickname" placeholder="대원 이름" value="대원" />
      ${loadoutFields}
      <p class="combat-intro">투입 마나 <b>0</b> · 보급 상자에서 충전 · 기술마다 마나 <b>1</b><br>자연 회복 없음. 빗나가도 마나를 소비합니다.<br>둘레 기술은 조준 없이 둘레 모두에 닿습니다. 기술은 한 번에 하나씩 사용합니다.</p>
      <div class="entry-actions">
        <button id="create" class="primary">새 작전 시작 <span>↗</span></button>
        <div class="or"><span></span><b class="unless-invited">초대받았다면</b><b class="if-invited">또는</b><span></span></div>
        <div class="join-row"><input id="room-input" aria-label="방 코드" placeholder="6자리 방 코드" maxlength="6" autocomplete="off"/><button id="join" class="secondary">참가</button></div>
      </div>
      <p id="lobby-error" class="error" role="alert"></p>
      <p class="entry-note"><span>◌</span> 투입 준비 5초 · 아군 피해 없음 · 전원 사망 시 실패</p>
      <p class="tutorial-entry"><button id="lobby-tutorial" type="button" class="text-button">처음이라면 훈련부터 ↗</button><button id="new-squad" type="button" class="text-button" hidden>새 분대 만들기</button></p>
    </section>
    <footer class="lobby-footer"><span>4명까지 함께하는 협동 전투</span><span>PC 브라우저 · 키보드 + 마우스</span></footer>
  </main>`;
// 터치 기기의 로비다. 휴대폰 가로 화면 한 장에 들어오도록 왼쪽에 참가, 오른쪽에 장비 칸만 둔다. 입력의 id는 PC 로비와 같다.
// 장비 칸 위의 한 줄이 둘레 기술을 고르는 까닭을 알린다. 대시의 설명은 그 선택지 옆에 보인다.
const touchLobby = `<main id="lobby" class="lobby touch-lobby">
    <section class="loadout-panel">
      <div class="touch-entry">
        <div id="squad-status" class="eyebrow squad-status"><span id="squad-text">ARGUS · 협동 전투</span><button id="squad-rejoin" type="button" class="text-button" hidden>남은 작전에 참가 ↗</button></div>
        <label class="field-label" for="callsign">호출명 <span>게스트로 참가</span></label>
        <input id="callsign" maxlength="16" autocomplete="nickname" placeholder="대원 이름" value="대원" />
        <button id="create" class="primary">새 작전 시작 <span>↗</span></button>
        <div class="join-row"><input id="room-input" aria-label="방 코드" placeholder="방 코드" maxlength="6" autocomplete="off"/><button id="join" class="secondary">참가</button></div>
        <p id="lobby-error" class="error" role="alert"></p>
        <div class="touch-entry-tools"><button id="lobby-tutorial" type="button" class="touch-button">훈련</button><button id="new-squad" type="button" class="touch-button" hidden>새 분대</button><button id="lobby-full" type="button" class="touch-button">전체 화면</button></div>
      </div>
      <div class="touch-gear"><p class="touch-gear-note">휴대폰에서는 조준 없이 둘레 모두에 닿는 <b>둘레 기술</b>을 씁니다. 버튼만 누르면 됩니다.</p>${loadoutFields}
        <p class="combat-intro touch-intro">투입 마나 <b>0</b> · 보급 상자에서 충전 · 기술마다 마나 <b>1</b> · 자연 회복 없음<br>투입 준비 5초 · 아군 피해 없음 · 전원 사망 시 실패</p></div>
    </section>
  </main>`;
// 처음 온 사람을 맞는 화면이다(이슈 #36, 2026-11-24 사용자 결정: 첫 방문이면 로비 대신 이 화면, 초대 링크로 온 사람만 예외).
// 이 브라우저에서 훈련을 시작했거나 건너뛴 적이 없으면 로비 자리에 보인다(tutorialDone). 훈련은 서버의 튜토리얼 방(layout "tutorial")이다.
// 조작 안내는 기기에 맞춘다. 손가락 기기(touchMode)면 조이스틱과 버튼, 아니면 키보드와 마우스다.
const welcome = `<main id="welcome" class="welcome" hidden>
    <section class="welcome-card">
      <div class="eyebrow">ARGUS · 처음 오셨나요?</div>
      <h2>훈련부터 해 보세요</h2>
      <p>적이 가위바위보처럼 손을 예고합니다. 예고 안에서 이기는 손을 누르면 그 순간 쓰러집니다.</p>
      <p class="welcome-rps">${(['strike', 'block', 'channel'] as const).map(kind => `<span class="skill-${kind}">${handIcon(kind)}${affinityNames[kind]}</span>`).join(' &lt; ')} &lt; <span class="skill-strike">${handIcon('strike')}타격</span></p>
      <p>${touchMode ? '화면 왼쪽 아래를 끌어 걷고, 오른쪽 아래의 버튼으로 받아칩니다.' : '<span id="welcome-device">키보드</span>(<span id="welcome-move"></span>)로 걷고, <span id="welcome-skills"></span> 받아칩니다.'} 2분 남짓한 훈련에서 이동, 보급, 세 손, 탈출을 익힙니다.</p>
      <div class="welcome-actions"><button id="tutorial-start" class="primary">훈련 시작 <span>↗</span></button><button id="tutorial-skip" class="secondary">건너뛰고 로비로</button></div>
      <p id="welcome-error" class="error" role="alert"></p>
    </section>
  </main>`;
// 투입 위치를 고르는 동작이다. 터치 기기에서는 손가락으로 누른다.
const pick = touchMode ? '누르세요' : '클릭하세요';
// FIELD NOTES에 적은 피해 값(부분 대응 1·1, 비김 2·1)은 합의한 규칙(docs/combat.md)의 값이다.
// 서버는 부분 대응 피해 값을 보내지 않으므로, 규칙을 바꾸면 이 문구도 함께 고친다.
// 지도 위쪽의 메뉴 버튼·체력과 마나·경과 시간(.top-row)과 그 아래 알림을 .top-stack으로 묶는다. PC에서는 묶음이 없는 것처럼
// 각자 제자리에 그리고, 터치 화면에서는 한 줄에 차례로 이어 붙인다(style.css의 터치 조작 절).
$('app').innerHTML = `
  <header class="topbar">
    <a class="brand" href="/" aria-label="ARGUS 홈"><span class="brand-mark">△</span> ARGUS <span class="version">COMBAT TEST / 02</span></a>
    <div class="top-right"><div class="sound-top"><button id="sound-toggle" type="button" class="sound-toggle" aria-pressed="true">소리 <span class="sound-state" aria-hidden="true">켬</span></button><input id="sound-volume-top" type="range" min="0" max="100" step="5" aria-label="소리 크기"></div>${touchMode ? '' : '<button id="key-settings" type="button" class="key-settings-open">키 설정</button>'}<span id="connection" class="connection"><i></i> 투입 대기</span><span class="build-tag">CO-OP PVE · 1–4</span></div>
  </header>
${touchMode ? touchLobby : desktopLobby}
${welcome}
  <main id="operation" class="operation" hidden>
    <aside class="sidebar">
      <div id="op-kicker" class="eyebrow">OPERATION 001</div><h2 id="op-title">침묵의 전초기지</h2>
      <button id="copy-code" class="room-code" title="누르면 초대 링크를 복사합니다. 받은 사람은 링크를 열고 참가만 누르면 됩니다."><span>초대 링크 복사</span><b id="room-code">------</b><span>⧉</span></button>
      <div class="side-section mission-section"><div class="section-label">MISSION <span id="mission-state">준비 중</span></div>
        <div class="objective"><span class="objective-icon primary-dot">◇</span><div><b>적 시설 파괴</b><small>구역 내 시설을 모두 무력화</small></div><strong id="primary-count">0/3</strong></div>
        <div id="facility-list" class="facility-list"></div>
        <div class="objective"><span class="objective-icon gold">◇</span><div><b>보급품 회수</b><small>부목표 · 가까이 가서 회수</small></div><strong id="secondary-count">0/2</strong></div>
        <div class="objective"><span class="objective-icon teal">↑</span><div><b>탈출 지점 확보</b><small id="extract-note">주목표 완료 후 활성화</small></div></div>
        <div class="progress"><i id="extract-progress"></i></div>
      </div>
      <div class="side-section"><div class="section-label">SQUAD <span id="team-count">1 / 4</span></div><div id="roster"></div></div>
      <div class="side-bottom"><div class="section-label">FIELD NOTES</div><p>밝은 구역은 분대의 공유 시야입니다. 어두운 곳에도 적이 있을 수 있습니다.</p><p class="combat-legend"><span class="skill-strike">타격</span>은 잡기를 이깁니다.<br><span class="skill-block">방어</span>는 타격을 이깁니다.<br><span class="skill-channel">잡기</span>는 방어를 이깁니다.</p><p>적의 예고 안에서 이기는 기술을 누르면 그 순간 처치합니다. 누르고 있으면 기운이 이어지고, 떼면 장판이 나갑니다. Ⅱ(대응 2)는 이기는 기운이 둘 겹쳐야 합니다. 동료와 함께 누르고 있으세요. 혼자 받아치면 나와 엘리트가 1씩, 같은 기술로 맞서면 나는 2, 엘리트는 1을 잃습니다.</p><div class="sound-controls"><button id="sound-side" type="button" class="text-button" aria-pressed="true">소리 <span class="sound-state" aria-hidden="true">켬</span></button><input id="sound-volume" type="range" min="0" max="100" step="5" aria-label="소리 크기"></div><button id="report" class="text-button">버그 제보 ↗</button><button id="leave" class="text-button">작전에서 나가기 ↗</button><form id="report-note" class="report-note" hidden><label for="report-text">무엇이 이상했나요? 비워 둬도 제보는 남았습니다.</label><input id="report-text" maxlength="200" autocomplete="off" placeholder="예: 적이 벽을 지나갔어요"><div class="report-actions"><button type="submit" class="secondary">덧붙이기</button><button type="button" id="report-close" class="text-button">닫기</button></div></form></div>
    </aside>
    <section id="battlefield" class="battlefield" aria-label="작전 지도">
      <div id="canvas-host" class="canvas-host"></div>
      <div class="top-stack"><div class="top-row">
        <div class="touch-top"><div class="touch-buttons"><button id="touch-menu" type="button" class="touch-button">☰ 메뉴</button><button id="touch-map" type="button" class="touch-button">지도</button><button id="touch-full" type="button" class="touch-button">전체 화면</button></div><span id="touch-mission" class="mission-mini"></span></div>
        <div id="combat-hud" class="combat-hud" hidden>
          <div class="vitals"><div><span id="my-name">대원</span><b id="hp">6</b><small id="max-hp">/ 6 HP</small><div class="health-bar"><i id="health-fill"></i></div></div>
          <div><span>마나</span><b id="mana">0</b><small id="max-mana">/ 24</small><div class="mana-bar"><i id="mana-fill"></i></div></div></div>
          <div class="skill-bar" id="skill-bar">${[1, 2, 3, 4].map(slot => `<div class="skill-slot" data-slot="${slot}"><kbd></kbd><b><span class="hand"></span><span class="name"></span></b><small></small><i></i></div>`).join('')}</div><p id="combat-status" aria-live="polite"></p>
        </div>
        <div class="map-top"><span class="map-title"><i></i><span id="view-label">전술 지도 / 투입 위치 선택</span></span><div class="timers"><span id="mission-mini" class="mission-mini"></span><span>경과 <b id="elapsed">00:00</b></span></div><span id="touch-extract" class="mission-mini touch-extract"></span></div>
        <canvas id="minimap" class="minimap" hidden aria-hidden="true"></canvas><div id="tutorial-guide" class="tutorial-guide" hidden></div>
      </div><div id="toast" class="toast" role="status" hidden></div></div><p id="tutorial-live" class="screen-reader" aria-live="polite"></p>
      <div id="deploy-panel" class="deploy-panel"><div><span class="eyebrow" id="deploy-kicker">READY TO DEPLOY</span><h3 id="deploy-title">투입할 위치를 선택하세요</h3><p id="deploy-description">분대가 본 곳의 빈 지면을 ${pick}. 선택 전에는 계속 대기합니다.</p></div><div class="deploy-actions"><button id="yield" class="secondary" hidden>자리 양보</button><button id="camp" class="secondary">캠프 선택</button><button id="deploy" class="primary" disabled>위치 선택 필요</button></div></div>
      <div id="touch-controls" class="touch-controls" hidden>
        <div id="touch-move" class="touch-move" aria-label="이동"><i id="touch-base" class="touch-base" hidden><b id="touch-knob" class="touch-knob"></b></i></div>
        ${[1, 2, 3, 4].map(slot => `<button type="button" class="touch-skill" data-slot="${slot}"><span class="hand"></span><b></b><small></small></button>`).join('')}
      </div>
      <div class="map-bottom"><span id="controls">클릭 위치 선택 · 캠프는 권장 투입 지점</span><span id="performance">공유 시야</span></div>
      <div id="result" class="result-overlay" hidden><div class="result-card"><span id="result-kicker" class="eyebrow">OPERATION COMPLETE</span><h2 id="result-title">작전 종료</h2><p id="result-description"></p><div id="result-stats"></div><p id="result-next" class="result-next" hidden></p><button id="again" class="primary">다음 작전 준비 <span>↗</span></button><button id="result-lobby" type="button" class="text-button" hidden>로비에서 장비 바꾸기 ↗</button></div></div>
    </section>
  </main>`;

// 방마다 바뀌는 HUD 글자의 처음 값이다. 방을 나갈 때 이 값으로 되돌린다(leave). 되돌리지 않으면 다음 방의 첫 스냅샷이 오기 전에
// 옆 패널과 지도 위쪽 줄이 지난 방의 초대 코드·명단·임무 수를 보인다. 처음 값을 따로 적어 두지 않고 방금 만든 화면에서 읽는다.
const firstTexts = new Map(['room-code', 'mission-state', 'primary-count', 'facility-list', 'secondary-count', 'extract-note', 'team-count', 'roster',
  'elapsed', 'view-label', 'controls', 'performance', 'op-kicker', 'op-title', 'result-kicker', 'again', 'result-next'].map(id => [id, $(id).innerHTML]));

// 터치 화면의 서랍과 작전 종료 카드는 지도 위쪽 줄과 알림 아래에서 시작한다. 그 높이는 화면 폭과 글자와 알림 수에 달려 있어 px로 정하지 않고 재서 쓴다.
if (touchMode) {
  const topStack = document.querySelector('.top-stack')!;
  new ResizeObserver(() => document.body.style.setProperty('--top-stack', `${topStack.getBoundingClientRect().bottom}px`)).observe(topStack);
} else {
  // PC 화면의 알림은 경과 시간 상자 아래에 둔다. 좁은 창에서는 상자 안에서 줄이 바뀌어 키가 달라지므로 아래 끝을 재서 쓴다(style.css의 .toast).
  const mapTop = document.querySelector<HTMLElement>('.map-top')!;
  new ResizeObserver(() => document.body.style.setProperty('--map-top', `${mapTop.offsetTop + mapTop.offsetHeight}px`)).observe(mapTop);
}

// 키를 보여 주는 곳을 지금 설정으로 다시 쓴다. 시작할 때 한 번, 설정이나 키 이름(자판의 글자)이 바뀔 때마다 부른다(keySettings.onChange).
// 지도 아래 조작 안내와 훈련 안내는 updateUi가 스냅샷마다 쓰므로 스냅샷이 있으면 updateUi를 부른다.
function showKeys() {
  for (const element of document.querySelectorAll<HTMLElement>('.skill-slot kbd')) element.innerHTML = slotKeys(Number(element.parentElement!.dataset.slot));
  for (const element of document.querySelectorAll<HTMLElement>('.slot-keys')) element.innerHTML = slotKeys(Number(element.dataset.slot), ' 또는 ');
  if (!touchMode) {
    $('welcome-move').textContent = moveText();
    // 이동에 마우스 버튼을 붙였으면 "키보드·마우스(…)"다. "키보드(휠 클릭 A S D)"는 휠 클릭이 키보드 키처럼 읽혔다(PR #45 넷째 리뷰 4).
    // 바꾸지 않은 사람에게는 예전 글("키보드(WASD)") 그대로다.
    const mouseMoves = moveActions.some(action => mouseButtonOf(keySettings.bindings[action].find(Boolean) ?? '') >= 0);
    $('welcome-device').textContent = mouseMoves ? '키보드·마우스' : '키보드';
    // 받아치는 키 셋 뒤의 조사는 마지막 키 이름의 받침으로 고른다(withRo, PR #45 재리뷰 4). "키보드(…)로"의 "로"는 키보드에 붙어 늘 "로"다.
    $('welcome-skills').textContent = withRo([1, 2, 3].map(slot => firstKey(slotAction(slot))).join('·'));
  }
  if (snapshot) updateUi();
}
// 키 설정은 PC 화면의 위쪽 줄에서 연다. 로비에서도 작전 중에도 보이므로 해 보면서 고칠 수 있다. 여는 동안은 누르고 있던 입력을 비운다
// (창이 포커스를 잃을 때와 같다. 대원은 멈춘다). 작전 중에 닫으면 여는 버튼에서 포커스를 뺀다. 남겨 두면 그 뒤의 Enter가 설정을 다시 연다.
keySettings.onChange = showKeys;
keySettings.onOpen = () => clearInput();
keySettings.onClose = () => { if (guest && document.activeElement instanceof HTMLElement) document.activeElement.blur(); };
if (!touchMode) {
  $('key-settings').addEventListener('click', () => keySettings.open());
  // 로비에서 "닫기"를 누른 Enter를 쥐고 있으면, 닫히며 이 버튼으로 돌아온 포커스에 자동 반복이 와서 설정 화면이 다시 열렸다(PR #45 열째 리뷰 1).
  // Enter만 막는다. 모두 막으면 누르고 있는 Tab이 이 버튼에서 멈춘다(아홉째 리뷰 1과 같다).
  $('key-settings').addEventListener('keydown', event => { if (event.repeat && event.key === 'Enter') event.preventDefault(); });
}

// 게임 소리다(이슈 #35). 무엇을 울릴지는 스냅샷으로 정하고(cues.ts, connect의 스냅샷 처리), 내가 누른 기술의 확인음은 서버가 쉬고 있을 때만 누른
// 순간에 내고 그 밖에는 서버가 알린 그 누름의 결과로 낸다(pressSound·settleQueuedPresses).
// 브라우저는 사용자의 누름 안에서만 소리를 켤 수 있어 첫 누름이나 키에서 켠다. 켬·끔과 크기는 PC는 위쪽 줄(로비에서도 보인다), 터치 화면은
// 위쪽 줄이 없어 ☰ 서랍(옆 패널)에 있다. PC 옆 패널에 두면 높이 900px 화면에서 버그 제보·작전에서 나가기가 아래로 밀려 스크롤해야 보였다.
const sound = new Sound();
// 손가락 누름의 pointerdown은 사용자 동작(activation)으로 치지 않는 브라우저가 있다(HTML 규격은 손가락이면 pointerup·touchend). 그래서 떼는 때와
// 클릭에서도 켠다(PR #42 리뷰 2). 이미 켜져 있으면 아무것도 하지 않는다.
// 키의 자동 반복은 건너뛴다. 소리 장치가 켜지지 못하는 환경(출력 장치가 없는 PC, 이 개발 환경의 Firefox)에서는 resume()이 끝나지 않아,
// 키를 쥐고 걷는 동안 반복마다 끝나지 않는 Promise가 쌓였다(PR #42 리뷰, 572ee03). 끝나지 않은 resume()이 있다고 다시 부르지 않으면 안 된다.
// 손가락의 pointerdown에서 부른 resume()은 사용자 동작이 아니라 끝나지 않으므로 뒤따르는 pointerup·touchend의 호출까지 빠진다.
for (const type of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const) {
  window.addEventListener(type, event => { if (!(event instanceof KeyboardEvent && event.repeat)) sound.unlock(); }, { capture: true });
}
// 버튼의 이름은 "소리"로 두고 켬·끔은 aria-pressed로 알린다. 보이는 "켬·끔"은 화면 읽기 프로그램에 읽히지 않는다. 이름까지 "소리 끔"으로 바꾸면
// "소리 끔, 누르지 않음"으로 읽혀 무엇이 꺼졌는지 헷갈렸다(PR #42 리뷰 7).
function showSound() {
  for (const id of ['sound-toggle', 'sound-side']) {
    $(id).querySelector('.sound-state')!.textContent = sound.enabled ? '켬' : '끔';
    $(id).setAttribute('aria-pressed', String(sound.enabled));
  }
  for (const id of ['sound-volume', 'sound-volume-top']) $<HTMLInputElement>(id).value = String(Math.round(sound.volume * 100));
}
for (const id of ['sound-toggle', 'sound-side']) $(id).addEventListener('click', () => { sound.setEnabled(!sound.enabled); showSound(); });
for (const id of ['sound-volume', 'sound-volume-top']) $(id).addEventListener('input', () => { sound.setVolume(Number($<HTMLInputElement>(id).value) / 100); showSound(); });
// 크기 막대를 포인터(마우스·손가락)로 만졌으면 놓을 때 막대에서 포커스를 뺀다. 그래서 방향키는 "막대에 포커스가 있으면 막대, 아니면 대원"
// 하나로 정한다(keydown). 마우스로 눌러도 포커스가 막대에 남아, 크기를 고친 뒤 방향키가 대원을 걷게 하지 않고 크기만 바꿨다(PR #42 재리뷰 가).
// 그 뒤 막대에 어떻게 왔는지(Tab·Option+Tab·창을 다녀옴)를 짐작해 가리던 때는 리뷰마다 빈틈이 나왔다(PR #42 리뷰 ee96b62·c1d5077·572ee03,
// 총괄 지시 2026-11-29). 놓는 것은 막대 밖에서 손을 떼도 받도록 창에서 듣는다. 누른 폼 요소에 포커스를 주지 않는 브라우저(macOS Safari)는
// 뺄 포커스가 없다.
// 마우스 버튼을 이미 쥔 채 누르면 pointerdown·pointerup이 오지 않으므로 mousedown·mouseup도 듣는다. 듣지 않았을 때는 이동에 붙인 버튼을 쥐고 걸으며
// 크기를 고치면 포커스가 막대에 남아, 그 뒤의 방향키가 걷지 않고 크기를 바꿨다(PR #45 여덟째 리뷰 2).
let sliderPointer = false;
for (const id of ['sound-volume', 'sound-volume-top']) {
  for (const type of ['pointerdown', 'mousedown'] as const) $(id).addEventListener(type, () => { sliderPointer = true; });
}
for (const type of ['pointerup', 'pointercancel', 'mouseup'] as const) {
  window.addEventListener(type, () => {
    if (!sliderPointer) return;
    sliderPointer = false;
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement && focused.type === 'range') focused.blur();
  }, { capture: true });
}
showSound();

let guest: Guest | undefined;
// 로비 입력(호출명과 장비)을 이 탭에 기억했다가 페이지를 다시 읽으면 되살린다. 복구 정보(argus-guest·argus-left)와 같은 탭별 저장소다.
// 다시 읽으면 로비 입력이 처음 값으로 돌아가는데, 그 값이 사람이 고른 값인 것처럼 쓰였다. 작전 중에 새로 고친 사람은 결과 화면의 다음 작전에 호출명
// "대원"과 기본 장비로 들어갔고(PR #48 11차 리뷰 2), 투입 전에 나와 로비를 새로 고친 사람은 돌아갈 때 자기 장비가 기본 장비로 덮였다(12차 리뷰 2).
// 내 대원의 값으로 맞추지 않고 입력을 기억하는 것은, 투입한 뒤에 다음 작전에 쓰려고 고쳐 둔 장비도 남기려는 것이다.
// 저장소를 쓸 수 없으면 처음 값이다. 터치 로비가 고르지 못하는 기술이면 그 칸은 처음 값이다.
const lobbyKey = 'argus-lobby';
const loadoutNames = ['slot-1', 'slot-2', 'slot-3', 'free-slot'];
function rememberLobby() {
  try { sessionStorage.setItem(lobbyKey, JSON.stringify({ name: $<HTMLInputElement>('callsign').value, slots: loadoutNames.map(chosenSkill) })); } catch { /* 기억하지 못하면 다시 읽을 때 처음 값이다. */ }
}
function recallLobby() {
  try {
    const kept = JSON.parse(sessionStorage.getItem(lobbyKey) ?? 'null') as { name?: unknown; slots?: unknown } | null;
    if (typeof kept?.name === 'string') $<HTMLInputElement>('callsign').value = kept.name;
    const slots: unknown[] = Array.isArray(kept?.slots) ? kept.slots : [];
    loadoutNames.forEach((name, index) => {
      for (const choice of document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)) if (choice.value === slots[index]) choice.checked = true;
    });
  } catch { /* 읽지 못하면 처음 값이다. */ }
}
recallLobby();
$('lobby').addEventListener('input', rememberLobby);

// 이 탭의 복구 정보다(탭별 저장소 tabstore.ts, 방에 들어갈 때 적고 나갈 때 지운다). 읽을 수 없는 글이면 지운다.
const guestKey = 'argus-guest';
function savedGuest(): Guest | undefined {
  try {
    const saved = readTab(guestKey);
    const value = saved ? JSON.parse(saved) as Guest : undefined;
    if (value?.room && value.token) return value;
  } catch { removeTab(guestKey); }
  return undefined;
}
// 진행 중인 작전에서 "작전에서 나가기"로 나온 이 탭의 대원이다(PR #48 리뷰 3). 끊긴 몸은 재접속 유예(서버 Rules.ReconnectSeconds, 120초) 동안
// 그 방에 남아 자리를 차지하므로, 같은 방에 다시 들어갈 때 새로 참가하지 않고 이 토큰으로 그 몸에 돌아간다(enter). 새로 참가하면 한 사람이 두 자리를
// 차지해, 넷이던 분대에서 장비를 바꾸러 나온 사람은 120초 동안 "가득 참"으로 자기 분대의 작전에 들어가지 못했다. 탭별 sessionStorage에 두고,
// 유예가 끝나기 조금 전까지만 쓴다. 그 뒤에는 몸이 빠져 토큰이 만료(1008)되므로 새로 참가한다.
// 분대 주소로 들어간 방이었으면 그때 쓴 분대 비밀(squad)도 함께 남긴다. 방 코드로 그 몸에 돌아가도 그 방이 분대의 방이라는 표시(squadRoom)를
// 되살린다. 남기지 않았을 때는 초대 링크 복사가 분대 주소 대신 방 코드 링크가 되고, 결과 화면이 다음 작전 시작 대신 로비로 갔다(PR #48 3차 리뷰 4).
const leftKey = 'argus-left';
// 서버의 재접속 유예(Rules.ReconnectSeconds, 120초)보다 10초 짧게 둔다. 서버는 이 값을 보내지 않으므로 유예를 바꾸면 함께 고친다(8차 리뷰 2).
const leftUsableMilliseconds = 110_000;
function leftEntry(): { guest: Guest; squad?: string } | undefined {
  try {
    const value = JSON.parse(readTab(leftKey) ?? 'null') as { guest?: Guest; squad?: unknown; at?: unknown } | null;
    if (value?.guest?.room && value.guest.token && typeof value.at === 'number' && Date.now() - value.at < leftUsableMilliseconds) {
      return { guest: value.guest, ...(typeof value.squad === 'string' ? { squad: value.squad } : {}) };
    }
  } catch { /* 아래에서 지운다. */ }
  removeTab(leftKey);
  return undefined;
}
const leftGuest = () => leftEntry()?.guest;
// 이 탭의 대원이 이미 있는 그 방의 참가 정보다(복구 정보가 가리키는 방, 방금 나온 방). 그 방에 들어갈 때는 새로 참가하지 않고 돌아간다.
function ownGuest(room: string): Guest | undefined {
  const saved = savedGuest();
  if (saved?.room === room) return saved;
  const left = leftGuest();
  return left?.room === room ? left : undefined;
}
// 초대 링크(주소의 ?room=방 코드)로 들어와 아직 쓰지 않은 초대의 방 코드다. 있는 동안 로비가 그 방의 참가를 앞세운다(showInvite).
// 그 방이든 다른 방이든 방의 첫 스냅샷을 받으면 다 쓴 것으로 치운다(connect).
let invitedRoom: string | undefined;
// 이 탭이 분대 주소로 연(또는 로비에 붙여 넣은) 분대다. 브라우저가 이 분대를 기억하는 동안, 방의 첫 스냅샷을 받을 때까지 PC 로비가 초대받은 로비처럼
// 호출명에서 Enter를 받는다. "초대 링크 복사"가 분대 주소가 되면서, 받은 사람이 이름을 적고 Enter로 들어가던 길이 없어졌었다(PR #48 15차 리뷰 2).
let linkedSquad: string | undefined;
// 튜토리얼(이슈 #36)이다. 이 브라우저에서 훈련을 시작했거나 건너뛰었으면 localStorage에 적어 두고, 그 뒤로는 첫 방문 화면 없이 로비를 보인다.
// 읽거나 쓸 수 없는 브라우저(저장소를 막은 창)는 마친 것으로 친다. 그런 창에서 들를 때마다 첫 방문 화면을 보이지 않는다. 로비의 훈련 버튼은 그대로 있다.
const tutorialDoneKey = 'argus-tutorial';
function tutorialDone() {
  try { return localStorage.getItem(tutorialDoneKey) === 'done'; } catch { return true; }
}
function markTutorialDone() {
  try { localStorage.setItem(tutorialDoneKey, 'done'); } catch { /* 적지 못해도 이번 방문은 로비로 간다. */ }
}
// 이 탭이 튜토리얼로 만든 방의 코드다. 그 방의 스냅샷이면 임무 HUD 대신 훈련 안내를 보인다. 서버는 방이 튜토리얼인지 보내지 않으므로
// 만든 탭이 기억한다(새로 고쳐도 이어지게 탭별 sessionStorage, 복구 정보 argus-guest와 같은 수명). 방 코드로 들어온 다른 사람에게는 평소 HUD다.
const tutorialRoomKey = 'argus-tutorial-room';
let tutorialRoom: string | undefined;
// 복구 정보로 돌아가는 방이 이 탭이 만든 훈련 방이면 기억한다. 처음 열 때와, 초대받은 방이 409라 있던 방으로 돌아갈 때 함께 쓴다.
// 409 길에서 정하지 않으면 훈련 방에 돌아가도 작전 화면(시설 0/3, 초대 링크)이 나왔다(PR #41 리뷰 3).
const rememberTutorialRoom = (room: string) => { tutorialRoom = readTab(tutorialRoomKey) === room ? room : undefined; };
// 분대 주소(이슈 #46)다. 로비가 이 브라우저가 기억하는 분대(squad.ts)의 지금 작전을 보이고, 주된 버튼이 "있으면 참가, 없으면 시작"이다.
// squadOp가 undefined면 아직 모른다(처음 열었거나 방에서 막 나왔다), null이면 진행 중인 작전이 없다.
let squadOp: SquadOperation | null | undefined;
// 분대 상태를 다시 묻는 타이머와, 겹친 물음 가운데 마지막 것만 쓰려는 순번이다.
let squadTimer = 0, squadAsk = 0;
// 로비가 보이는 동안 분대 상태를 다시 묻는 간격이다. 서버는 이 물음을 참가 제한과 따로 센다(주소당 1분에 참가 제한의 4배).
const squadPollMilliseconds = 5000;
// 분대 상태 요청을 기다리는 한도다. 다시 묻는 간격보다 짧게 두고, 느린 휴대폰 망의 첫 요청(연결과 암호화 협상)은 넉넉히 기다린다.
const squadAskMilliseconds = 4000;
// 이 탭이 분대 주소로 들어간 방과 그때 쓴 분대 비밀이다. 그 방의 초대 링크 복사는 분대 주소를, 결과 화면의 다음 작전은 그 분대의 다음 작전을 뜻한다.
// 방 코드로 들어간 방이면 없다. 새로 고쳐도 이어지게 탭별 sessionStorage에 둔다(복구 정보 argus-guest와 같은 수명).
const squadRoomKey = 'argus-squad-room';
let squadRoom: { room: string; squad: string } | undefined;
const rememberSquadRoom = (room: string) => {
  try {
    const value = JSON.parse(readTab(squadRoomKey) ?? 'null') as { room?: unknown; squad?: unknown } | null;
    squadRoom = value?.room === room && typeof value.squad === 'string' ? { room, squad: value.squad } : undefined;
  } catch { squadRoom = undefined; }
};
// 끝난 작전의 연결로 받은, 분대가 시작한 다음 작전의 방 코드다(서버의 next). 결과 화면의 버튼이 한 번 눌러 따라가게 한다.
let nextRoom: string | undefined;
// 나갔던 대원으로 돌아가는 중이다. 그 방의 첫 스냅샷에서 알리고 내린다.
let returned = false;
// 로비의 분대 줄에 잠깐 보이는 안내(받은 링크의 분대로 바꿨음, 새 분대를 만들었음)와 그 끝나는 때다.
let squadNote = '', squadNoteUntil = 0;
// 분대 줄에 안내를 보이는 시간이다.
const squadNoteMilliseconds = 6000;
// 분대 상태를 아직 모르는데 물음이 실패했다(제한, 서버 오류, 4초 시간 제한). 버튼은 풀되 "작전 없음"이라고 단정하지 않는다. 분대가 싸우는 중일 수
// 있고, 누르면 서버가 있으면 참가시킨다. 단정했을 때는 느린 망에서 링크를 처음 연 친구가 분대가 쉬고 있다고 읽었다(PR #48 8차 리뷰 3).
let squadAskFailed = false;
// 새 분대 만들기를 한 번 누른 뒤 다시 누르면 바꾸는 시한이다. 옛 주소로는 새 분대의 작전에 들어올 수 없으므로 한 번에 바꾸지 않는다.
let newSquadArmedUntil = 0;
// 새 분대의 확인을 받는 동안(4초)과, 그 앞에서 확인 문구를 읽을 틈(0.7초)이다. 틈 안에 온 누름은 확인으로 치지 않는다.
const newSquadArmMilliseconds = 4000, newSquadReadMilliseconds = 700;
// 새 분대를 만들었다고 버튼에 보이는 동안이다. PC에서는 이 버튼이 로비 맨 아래라, 누른 사람에게 위쪽 분대 줄의 안내가 보이지 않는다.
let newSquadMadeUntil = 0;
// 훈련 병사마다 예고한 손이다(적 id → 상성). 훈련 병사는 늘 같은 손만 내므로(서버의 EnemySpot.Drill), 한 번 본 손으로 예고하지 않는 동안에도 이길 손을 알린다.
const drillKinds = new Map<number, Affinity>();
// 훈련 중 지난 스냅샷의 hurtCount(내가 체력을 깎인 횟수, 서버가 셈)다. 늘면 지거나 비기면 체력을 잃는다고 알린다. 체력이 줄었는지로
// 짐작하지 않고 소리와 같은 서버의 사실을 쓴다(이슈 #51). 배치가 바뀌어 맞은 것과 상자가 채운 것이 스냅샷 한 장에 담겨도 맞다. 지금
// 훈련장에서는 그런 장면이 생기지 않는다(상자와 첫 병사가 떨어져 있음, 이슈 #62). 첫 스냅샷을 받기 전에는 비어 있다. 새로 고친 뒤 전에
// 맞은 횟수를 막 맞은 것으로 치지 않는다.
let tutorialHurts: number | undefined;
// 이번 훈련에서 마나를 한 번이라도 채웠는지다. 보급 단계의 안내를 처음 채울 때와 다 쓴 뒤로 나눈다.
let tutorialSupplied = false;
// 훈련 중 맞은 때부터 3.5초 동안 안내에 그 까닭을 보인다(performance.now 기준). 알림으로 띄우면 막 맞아 다음 예고를 봐야 할 때
// 알림이 대원을 덮었다(PR #41 리뷰 1).
let tutorialHurtUntil = 0;
let snapshot: Snapshot | undefined;
let socket: WebSocket | undefined;
let world: World | undefined;
let connecting = false;
// 분대 링크가 틀렸다는 안내의 자리다. PC 로비는 첫 화면에 보이는 분대 줄 아래이고, 한 장에 들어오는 터치 로비는 다른 오류와 같은 자리다.
// PC에서도 다른 오류의 자리(작전 버튼 아래)에 두었을 때는 1080p 이하의 첫 화면에 보이지 않았다(PR #48 14차 리뷰 1).
const linkError = document.getElementById('link-error') ?? $('lobby-error');
// 로비의 오류를 알린다. PC 로비의 안내는 작전 버튼 아래라 첫 화면에 없으므로 보이게 스크롤한다. 스크롤하지 않았을 때는 연결이 만료되어(1008) 로비에
// 온 사람이 까닭을 보지 못했다(PR #48 15차 리뷰 2, 16차 리뷰 7).
function showLobbyError(text: string) {
  $('lobby-error').textContent = text;
  $('lobby-error').scrollIntoView({ block: 'nearest' });
}
// 로비의 누름(마우스·손가락)을 받지 않는 동안이다. 들어가기의 답을 기다리는 동안과, 작전 화면에서 막 나온 0.4초다. 결과 화면의 버튼을 더블클릭하면
// 둘째 누름이 막 나타난 로비의 같은 자리(장비 선택지)에 떨어져, 장비가 말없이 바뀐 채 다음 작전에 들어갔다(PR #48 14차 리뷰 2).
// 로비를 inert로 두지 않는 것은, 그 안의 오류 안내(role="alert")가 읽히지 않을 수 있고 호출명에서 Enter를 눌렀다 실패하면 커서를 잃기 때문이다.
const lobbyHoldMilliseconds = 400;
let lobbyHeldUntil = 0;
function holdLobby() { $('lobby').classList.toggle('held', connecting || performance.now() < lobbyHeldUntil); }
// 결과 카드의 버튼이 누름을 받지 않는 동안이다. 카드가 막 떴을 때와, 다음 작전 버튼이 하는 일이 그 자리에서 바뀌었을 때(방 코드로 들어온 사람의
// 로비로 가기 → 분대원이 시작한 작전에 합류)의 0.8초다. 카드는 싸우던 손 밑에 뜬다. PC는 버튼이 대원 바로 아래라 타격하던 좌클릭이, 작은 휴대폰은
// 기술 버튼 자리라 연타하던 손가락이 버튼을 눌러, 결과를 보지 못한 채 분대의 새 작전이 시작됐다(PR #48 15차 리뷰 1).
// 막는 동안에도 누르고 있으면 아직 싸우던 손이라, 마지막 누름에서 0.4초 뒤까지 늘린다. 0.8초로 못 박았을 때는 0.91초의 클릭이 새 작전을 시작했다.
// 버튼을 누르려고 거듭 누르는 사람을 끝없이 막지 않게 2초까지만 늘린다.
const resultHoldMilliseconds = 800, resultSettleMilliseconds = 400, resultHoldLimitMilliseconds = 2000;
let resultHeldFrom = 0, resultHeldUntil = 0, resultTimer: number | undefined;
// 지금 보이는 결과 카드의 다음 작전 버튼이 하는 일이다. 아직 카드가 뜨지 않은 방이면 undefined다(leave가 비운다).
let resultAction: string | undefined;
function holdResult() {
  const left = resultHeldUntil - performance.now();
  $('result').classList.toggle('held', left > 0);
  window.clearTimeout(resultTimer);
  if (left > 0) resultTimer = window.setTimeout(holdResult, left + 10);
}
let reconnectTimer = 0;
// 지금 방의 연결이 끊긴 때(재접속을 기다리기 시작한 때)다. 그 방의 스냅샷을 다시 받으면 비운다. 나간 기록(argus-left)의 시각을 이때로 적는다.
// 서버의 재접속 유예는 연결이 끊긴 때부터 세므로, 재접속을 기다리다 나가기를 누른 때로 적으면 몸이 이미 빠진 뒤에도 돌아갈 몸이 있는 것으로 보여
// 가득 찬 작전이 가득 차지 않은 것처럼 보이고 누르면 409였다(PR #48 8차 리뷰 2). 브라우저가 끊긴 것을 모르는 동안(죽은 연결이 OPEN)은 알 수 없다.
let lostAt: number | undefined;
let sequence = 0;
let ping = 0;
const mouseButtons = new Set<number>();
// 마지막으로 띄운 안내의 순번이다. 0이면 이 방에서 아직 띄운 안내가 없다.
let lastNotice = 0;
// 내용을 덧붙일 버그 제보의 틱이다. 입력란을 닫으면 비운다.
let reportTick: number | null = null;
// 입력란의 글을 덧붙이기로 했는데 연결이 끊겨 보내지 못했다(이슈 #69). 입력란을 열어 둔 채 다시 연결되면 한 번 보낸다. 닫으면 보내지 않는다.
let noteWaits = false;
// 보냈지만 서버가 아직 답하지 않은 제보 내용이다. 답을 받기 전에 끊기면 닿았는지 알 수 없으므로 입력란에 되살려 다시 보낸다. 닿았던 것이면
// 서버가 두 번째를 거절한다(alreadyNotedText). at은 보낸 때다(performance.now).
let sentNote: { tick: number; text: string; at: number } | undefined;
// 서버가 이미 내용을 덧붙인 제보라고 거절할 때의 글이다(서버 RoomHost.ReportNote). 다시 보낸 글에 이 답이 오면 앞에 보낸 것이 닿은 것이다.
// 서버의 글자를 바꾸면 함께 고친다. game.spec이 두 파일의 글자가 같은지 본다.
const alreadyNotedText = '이미 내용을 덧붙인 제보입니다.';
let toastTimer = 0;
// 알림 줄마다 3.5초 동안 보이고 최대 세 줄까지 쌓인다(낮은 터치 화면은 한 줄씩, singleToast). 안내가 몰려 와도 앞의 것이 곧바로 지워지지 않는다.
// left는 그 줄을 앞으로 더 보일 밀리초다.
const toastLines: { text: string; left: number }[] = [];
// 투입 요청을 보내고 서버의 답(투입 중 상태나 오류 안내)을 기다리는 중이다. 그동안 투입 버튼을 막아 두 번 보내지 않는다.
let deployRequested = false;
// 자리 양보를 보내고 답(내 자리가 0이 된 스냅샷이나 오류)을 기다리는 중이다. 그동안 버튼을 숨겨 둘째 누름이 나가지 않게 한다.
// 더블클릭하면 첫 누름으로 양보가 됐는데 둘째 누름이 거절되어 실패 안내가 떴다(PR #53 2차 리뷰 3).
let yieldRequested = false;
// 자리가 났다는 서버 안내가 덧붙이는 글자다(서버 Match.SeatFreedSuffix). 이 글자가 든 안내가 왔으면 같은 일의 화면 알림을 띄우지 않는다.
// 서버의 글자를 바꾸면 함께 고친다. spectate.spec이 두 파일의 글자가 같은지 본다(PR #53 3차 리뷰 2).
const seatNoticeText = '구경 중인 대원이 투입할 수 있습니다';
const keys = new Set<string>();
let mouse = { x: 0, y: 0, known: false };
// 다시 눌러야 하는 키(staleKeys)는 누르고 있어도 누르고 있는 것으로 치지 않는다. 같은 슬롯의 다른 입력을
// 새로 눌렀다 떼었을 때 누르고 있던 키로 기운이 이어지지 않게 한다.
const keyHeld = (code: string) => keys.has(code) && !staleKeys.has(code);
// 동작에 붙은 입력(키·마우스 버튼, keys.ts)이 지금 눌려 있는지다. 마우스 버튼은 지도에서 누른 것만 친다(mouseButtons). 기술 칸의 키는
// 다시 눌러야 하는 키(staleKeys)를 빼고 본다(keyHeld). 이동은 키를 누르고 있기만 하면 된다.
function inputHeld(input: string, skill: boolean) {
  const button = mouseButtonOf(input);
  if (button >= 0) return mouseButtons.has(button);
  return codesOf(input).some(code => skill ? keyHeld(code) : keys.has(code));
}
const actionHeld = (action: Action, skill = false) => keySettings.bindings[action].some(input => input !== '' && inputHeld(input, skill));
// 터치 조작의 상태다. x·y는 조이스틱이 가리키는 이동 방향(길이 1), aim은 마지막으로 움직인 방향,
// pointers는 기술 버튼을 누르고 있는 손가락(포인터 id → 슬롯)이다. 한 버튼을 두 손가락으로 누르면 둘 다 떼어야 뗀 것이다.
const touch = { x: 0, y: 0, aim: 0, aimKnown: false, pointers: new Map<number, number>() };
const touchedSlots = () => new Set(touch.pointers.values());
function slotHeld(slot: number) {
  if (touchedSlots().has(slot)) return true;
  return actionHeld(slotAction(slot), true);
}
// 지금 누르고 있는 슬롯 전부다. 입력의 held로 그대로 보낸다. 어느 버튼의 기운을 잇고 어느 누름을 기다리게 할지는 서버가 정한다.
const heldSlots = () => [1, 2, 3, 4].filter(slotHeld);
// 그 키(KeyboardEvent.code)를 붙인 기술 칸이다. 기술 칸에 붙지 않은 키면 0이다.
const slotFromCode = (code: string) => slotOf(keySettings.actionOf(keyInput(code)));
// 마지막으로 입력을 보낸 뒤에 누른 슬롯들이다. 누른 차례대로 모아, 다음 입력의 pressed로 한 번 보낸다. 보내기 전에 떼었어도 보낸다.
// 입력은 1/30초마다 보내므로, 그 사이에 눌렀다 뗀 짧은 누름이나 브라우저가 잠깐 멈춘 사이의 누름이 빠지지 않게 한다(2026-11-05 휴대폰 시험).
// 한 자리에 적으면 그 사이에 거의 함께 누른 두 버튼 가운데 앞의 것이 덮여 사라진다(PR #28 리뷰 2번). 서버는 누른 차례대로 기술을 시작한다.
// 서버는 입력 하나에 누름을 여덟(Match.MaxPressesPerInput)까지 받는다. 넘치면 가장 오래된 것을 버린다.
const maxPressesPerInput = 8;
let pressedSinceSend: number[] = [];
// 슬롯마다, 그 슬롯의 누름을 마지막으로 실어 보낸 입력의 순번이다(슬롯 n은 n번째 자리). 보낸 적이 없으면 -1이다.
// 서버가 그 입력을 확인하기 전(내 ack가 이 순번보다 작을 때)의 스냅샷에는 그 누름이 어떻게 됐는지가 아직 없다.
const pressSequence = [-1, -1, -1, -1, -1];
// 그 슬롯을 누르고 있는 것이 서버에서 아직 뜻이 있는지다. 뜻이 있는 때는 둘이다. 그 슬롯으로 쓴 기술의 기운을 잇는 중이거나
// (떼면 장판이 나간다), 그 슬롯의 누름이 앞의 기술이 끝나기를 기다리는 중이다(떼면 누름이 버려진다). 둘 다 서버가 알려 준다
// (내 기술의 held, 스냅샷의 waiting). 아직 보내지 않았거나 서버가 확인하지 않은 누름은 어떻게 될지 모르므로 뜻이 있다고 본다.
// 장판이 나간 뒤에는 그 버튼을 계속 누르고 있어도 아무 일도 없다. 한 번 나간 장판은 기운으로 돌아가지 않고, 누르고 있다고
// 기술이 다시 나가지도 않는다.
function holdMatters(slot: number) {
  const player = me();
  if (pressedSinceSend.includes(slot) || pressSequence[slot] > (player?.ack ?? -1)) return true;
  return (player?.actions.some(action => action.slot === slot && action.held === true) ?? false) || (snapshot?.waiting?.includes(slot) ?? false);
}
// 그 슬롯을 누르고 있던 입력을 모두 다 쓴 입력으로 돌린다. 떼었다 다시 눌러야 그 슬롯을 누른 것이 된다.
function spendSlot(slot: number) {
  for (const code of keys) if (slotFromCode(code) === slot) staleKeys.add(code);
  for (const button of [...mouseButtons]) if (slotOf(keySettings.actionOf(mouseInput(button))) === slot) mouseButtons.delete(button);
  for (const [pointer, bound] of touch.pointers) if (bound === slot) touch.pointers.delete(pointer);
}
// 슬롯에 묶인 입력 하나(키·마우스 버튼·손가락)를 새로 눌렀다. 그 입력을 누르고 있는 것으로 적기 전에 부른다.
// 그 슬롯을 이미 다른 입력으로 누르고 있을 때가 문제다. 서버에게 슬롯은 버튼 하나라, 같은 슬롯의 새 누름을 "뗐다 다시 눌렀다"로 읽는다.
// - 누르고 있는 것이 아직 뜻이 있으면(holdMatters) 겹쳐 누른 것이다. 새 누름으로 보내지 않고, 이 입력도 그 슬롯을 함께 누르고
//   있는 것이 된다. 새 누름으로 보내면 서버가 누르고 있던 기운을 놓고 기술을 한 번 더 낸다. 1번 키를 누른 채 좌클릭을 겹쳐
//   눌렀다고 타격의 기운이 끊기면 안 된다. 하나를 떼어도 남은 입력이 누르고 있으면 누르고 있는 것이다.
// - 뜻이 없으면 누르고 있던 입력은 앞의 시전에 다 쓴 입력이다. 새 누름으로 보내고, 다 쓴 입력은 떼었다 다시 눌러야 하는 입력으로
//   돌린다. 타격이 끝난 뒤에도 1번 키를 누르고 있다가 좌클릭하면 타격이 나가야 한다(PR #28 재리뷰 다). 그 타격의 기운은 좌클릭을
//   누르고 있는 동안만 이어진다. 1번 키를 누르고 있는 것으로 계속 치면, 짧게 클릭한 타격의 기운을 그 키가 최대 시간까지 잇는다.
function pressSlot(slot: number) {
  if (slotHeld(slot)) {
    if (holdMatters(slot)) return;
    spendSlot(slot);
  }
  // 같은 입력 간격 안에 이미 누른 슬롯이면 서버에서 한 누름이다(결과도 그 순번의 것 하나). 앞의 누름이 소리를 맡는다. 넘친 누름을 버리기 전에
  // 본다. 버린 뒤에 보면 그 슬롯의 앞 누름이 빠져 있어 새 누름이 자리를 하나 더 만들고, 두 자리가 같은 결과로 확인음을 둘 냈다(PR #42 리뷰, fc340bd).
  const repeat = pressedSinceSend.includes(slot);
  pressedSinceSend.push(slot);
  // 넘쳐 버린 누름은 서버에 가지 않는다. 그 슬롯의 누름이 이 간격에 더 없으면 그 누름의 기다리는 자리도 지운다. 남기면 나중에 같은 슬롯을
  // 누를 때 그 누름의 순번을 가져가 확인음이 둘 났다(PR #42 리뷰, 54e1a01). 새 누름까지 쳐서 그 슬롯이 남으면 서버는 이 입력에서 그 슬롯을
  // 누른 것이므로, 앞 누름의 자리가 그대로 그 누름의 소리를 맡는다.
  if (pressedSinceSend.length > maxPressesPerInput) {
    const dropped = pressedSinceSend.shift()!;
    if (!pressedSinceSend.includes(dropped)) forgetUnsent(dropped);
  }
  // 소리를 고르다 예외가 나도 누름은 그대로 적는다. 부르는 곳은 이 함수가 끝난 뒤에 누르고 있는 버튼을 적으므로(keys·mouseButtons·
  // touch.pointers), 예외가 새면 버튼이 뗀 것으로 가서 기운이 곧바로 끊긴다(PR #42 리뷰, be47593).
  try { pressSound(slot, repeat); } catch { /* 이 누름의 소리만 빠진다. */ }
}
// 누른 기술의 확인음이다. 판정의 소리는 스냅샷의 효과로 따로 난다. 서버가 그 누름으로 기술을 시작하면 확인음, 버리면(마나가 모자람, 앞 기술이
// 끝나기 전에 뗌) 막힌 소리다. 서버는 작전 중 살아 있는 대원의 입력만 받으므로 그 밖에는 소리를 내지 않는다.
function pressSound(slot: number, repeat: boolean) {
  const player = me(), definition = snapshot?.rules.skills.find(skill => skill.id === player?.slots[slot - 1]);
  if (!player || !definition || player.state !== 'alive' || snapshot?.phase !== 'active') return;
  // 같은 입력 간격 안에 이미 누른 슬롯이면 앞의 누름이 소리를 맡는다(repeat, pressSlot이 넘친 누름을 버리기 전에 본다).
  if (repeat) return;
  const confirm = { kind: 'press', pan: 0, gain: 1, affinity: definition.kind } as const;
  const entry: QueuedPress = { slot, cue: confirm, heard: false };
  // 서버가 알린 마지막 상태(스냅샷)에서 쓰는 기술도 기다리는 누름도 없고, 앞의 누름을 실은 입력은 모두 확인됐고(ack), 이 입력 간격의 누름이 이것
  // 하나뿐이면 바로 낸다. 이 누름은 그 스냅샷보다 뒤에 서버에 닿으므로, 언제 닿든 서버는 닿은 첫 틱에 이 누름으로 기술을 시작하거나 마나가
  // 모자라 버린다. 결과가 닿는 틱에 달리지 않는다. 예외는 이어 누른 것이다. 보내기 전이나 서버의 같은 틱 전에 다른 슬롯을 누르고 이 슬롯을 또 톡
  // 누르면, 서버가 다시 누른 이 슬롯을 맨 뒤로 보내 앞의 다른 기술만 시작하고 이 누름은 버린다. 그때는 결과를 보고 막힌 소리로 바로잡는다
  // (settleQueuedPresses, PR #42 리뷰, 189c488).
  // 예측(World)으로 닿는 틱을 셈해 바로 냈을 때는, 입력이 예측보다 일찍 닿으면 앞 기술이 아직 끝나지 않아 짧게 누른 누름이 버려지는데 확인음이
  // 이미 났다(PR #42 리뷰 f6aa71e·dc88a8a·5dd28f0).
  // 바로 낸 누름도 자리를 둔다(heard). 다음 입력에 실린 같은 슬롯의 누름이 그 틱 전에 함께 닿으면(휴대폰에서 입력이 몰려 옴) 서버는 이 누름을
  // 대신하게(replaced) 하고 뒤 누름으로 기술을 시작한다. 기술은 한 번이므로 뒤 누름은 소리를 내지 않는다(settleQueuedPresses, PR #42 리뷰, fc340bd).
  // 연결이 열려 있지 않으면(재접속 중) 바로 내지 않는다. 그 누름은 보낼 때 정한다(sendControl).
  const idle = socket?.readyState === WebSocket.OPEN && player.actions.length === 0 && (snapshot?.waiting ?? []).length === 0 &&
    pressedSinceSend.length === 1 && pressSequence.every(seq => seq <= player.ack);
  // 바로 내는 것은 스냅샷의 마나가 충분할 때(확인음)뿐이다. 쉬는 동안 마나는 보급으로만 늘어 마나 때문에 버려지지는 않는다. 모자라 보여도 보급 상자가 막
  // 채웠을 수 있어(그 스냅샷이 오기 전 0.1초와 지연) 서버의 결과로 정한다(버려졌으면 막힌 소리가 한 스냅샷쯤 늦게 난다). 막힌 소리를 바로 냈을
  // 때는 착지 뒤 마나 0으로 상자에 들어서며 누른 기술이 나갔는데 막힌 소리만 났다(PR #42 리뷰, 6d8a19a).
  if (idle && player.mana >= definition.mana) {
    sound.play(confirm);
    entry.heard = true;
  }
  // 바로 내지 않은 누름은 서버가 그 누름을 처리한 결과로 정한다(settleQueuedPresses). 앞 기술 뒤에서 기다리는 동안 서버가 앞 기술을 일찍
  // 끝내거나(완벽 대응·끊김) 누름을 버리거나 같은 슬롯의 새 누름이 대신할 수 있어, 누른 순간에는 알 수 없다. 그 확인음은 기술이 시작한 뒤 0.1초쯤 늦다.
  queuedPresses.push(entry);
}
// 누른 순간에 결과를 알 수 없는 누름의 소리다(pressSound). 누른 차례대로 둔다. seq는 이 누름을 실은 입력의 순번이고, 그 입력을 보낸 자리에서
// 붙인다(sendInput). 서버가 알린 그 누름의 결과(수신자별 값 presses: 순번과 슬롯으로 가림)로 정한다. 시작했으면 확인음,
// 버려졌으면 막힌 소리, 같은 슬롯의 다른 누름이 대신했으면(replaced) 소리 없이 지운다. 대신한 누름의 결과로 소리가 난다. 슬롯마다 시작한 마지막
// 순번 하나로 정했을 때는 같은 슬롯을 거듭 누르면 앞 누름의 결과로 뒤 누름의 소리가 빠지거나 둘이 났다(PR #42 리뷰 dc88a8a·5dd28f0).
// 서버가 그 입력을 확인했는데(ack) 결과도 없고 그 슬롯이 기다리지도 않으면 결과가 1초 안에 오지 않은 것이라(스냅샷이 오래 끊김) 소리 없이 지운다.
// 누른 순간 확인음을 낸 누름(heard)은 시작했다고 알려도 소리를 더 내지 않는다. 버려졌으면 막힌 소리로 바로잡는다. 소리 없이 지웠을 때는 나가지 않은
// 기술이 나간 것처럼 들렸다(PR #42 리뷰, 189c488). 그 누름을 같은 슬롯의 뒤 누름이 대신했으면 확인음은 뒤 누름의 것이 되므로 heard를 넘긴다.
// 입력을 보낼 때마다(초당 30번) 본다. 방을 나가거나 쓰러지거나 작전이 끝나거나 연결이 닫히면 소리 없이 버린다.
const blocked = { kind: 'empty', pan: 0, gain: 1 } as const;
type QueuedPress = { slot: number; seq?: number; cue: Cue; heard: boolean };
const queuedPresses: QueuedPress[] = [];
// 보내지 못하고 버린 누름의 기다리는 자리를 지운다(slot을 주면 그 슬롯만). 순번(seq)이 붙은 자리는 이미 보낸 것이라 남긴다. 버린 누름은 서버에 닿지
// 않으므로 막힌 소리를 한 번 낸다. 쉬고 있어 누른 순간에 확인음을 낸 누름(heard)도 같다. 그 확인음을 바로잡는다. 바로 낸 누름만 소리 없이
// 지웠을 때는, 보내지 못한 같은 누름이 앞 기술이 있었는지에 따라 막힌 소리와 확인음으로 반대로 들렸다(PR #42 리뷰, 8c12dd8).
// 부르는 곳: 연결이 끊겨 입력을 보내지 못함(sendControl), 입력을 비움(clearInput: 포커스를 잃음·창이 숨음·연결이 닫힘·작전이 끝남), 넘친
// 누름(pressSlot). 작전이 끝났거나 살아 있지 않으면 서버가 누름을 받지 않으므로 소리를 내지 않는다(pressSound와 같은 조건). 작전이 끝나는
// 스냅샷 바로 앞(보내기 전 33ms 안)에 누른 누름이 여기에 든다.
function forgetUnsent(slot?: number) {
  let forgot = false;
  for (const queued of [...queuedPresses]) {
    if (slot !== undefined && queued.slot !== slot) continue;
    if (queued.seq !== undefined) continue;
    queuedPresses.splice(queuedPresses.indexOf(queued), 1);
    forgot = true;
  }
  if (forgot && snapshot?.phase === 'active' && me()?.state === 'alive') sound.play(blocked);
}
function settleQueuedPresses() {
  const player = me();
  if (!player || !snapshot) return;
  for (const queued of [...queuedPresses]) {
    if (queued.seq === undefined) continue;
    const outcome = snapshot.presses?.find(press => press.seq === queued.seq && press.slot === queued.slot);
    if (!outcome) {
      if (player.ack < queued.seq || (snapshot.waiting ?? []).includes(queued.slot)) continue;
    } else if (outcome.result === 'dropped') sound.play(blocked);
    else if (!queued.heard) {
      if (outcome.result === 'started') sound.play(queued.cue);
    } else if (outcome.result === 'replaced') {
      // 바로 낸 누름을 대신한 누름은 같은 슬롯에서 이 누름 다음에 누른 것이다(같은 입력의 거듭 누름은 자리를 만들지 않는다).
      const next = queuedPresses.slice(queuedPresses.indexOf(queued) + 1).find(other => other.slot === queued.slot);
      if (next) next.heard = true;
    }
    queuedPresses.splice(queuedPresses.indexOf(queued), 1);
  }
}
// 살아 있지 않을 때 누른 기술 키와, 살아 있는 상태를 벗어날 때 눌려 있던 기술 키다. 떼었다 다시 눌러야 기술이 나간다.
// 그대로 두면 투입을 기다리며 쥔 키가 착지 뒤 마나가 차는 순간부터 기술을 계속 낸다.
// 앞의 시전에 다 쓴 키도 여기에 든다(spendSlot). 같은 슬롯을 다른 입력으로 새로 눌렀을 때, 시전이 끝난 뒤에도 누르고 있던 키다.
const staleKeys = new Set<string>();
// Cmd를 떼며 잊은 키다(forgetKeysAfterMeta, 이슈 #49). 소리 크기 막대에 포커스가 있을 때, 게임이 이미 쥐고 있던 키의 자동 반복인지를 keys로 가리기
// 때문에 따로 적는다(keydown). 적지 않았을 때는 →로 걷다가 막대를 마우스로 잡은 채 Cmd를 눌렀다 떼면, 아직 쥔 →의 자동 반복이 막대로 가서 크기가 오르고
// 대원은 멈췄다(PR #56 리뷰, 2026-12-19). 실제로는 뗀 키도 여기에 들므로 자동 반복에만 쓰고, 새로 누르거나(자동 반복이 아닌 keydown) 떼면 지운다.
// 입력을 모두 비울 때(clearInput)도 지운다.
const forgottenKeys = new Set<string>();
// 사망 등으로 살아 있는 상태를 벗어날 때 부른다. 마우스는 syncButtons가 새로 눌린 버튼만 받으므로 비우기만 하면 된다.
// 기술 칸에 붙은 버튼만 비운다. 이동에 붙인 버튼은 키보드의 이동 키처럼 쥐고 있으면 다시 투입한 뒤에도 걷는다. 모두 비웠을 때는 쥔 버튼의 비트가
// pointerButtons에 남아 새 누름도 생기지 않아, 쥔 채 다시 투입하면 걷지 않았다(PR #45 셋째 리뷰 5).
function releaseSkills() {
  queuedPresses.length = 0;
  for (const button of [...mouseButtons]) {
    if (slotOf(keySettings.actionOf(mouseInput(button))) > 0) mouseButtons.delete(button);
  }
  pressedSinceSend = []; releaseTouchSkills();
  for (const code of keys) if (slotFromCode(code) > 0) staleKeys.add(code);
}
// 버튼을 겹쳐 누르거나 뗄 때 브라우저는 pointerdown·pointerup 대신 pointermove로만 알린다.
// 그래서 세 이벤트 모두에서 event.buttons(지금 눌린 버튼 비트)로 상태를 다시 맞춘다.
// 직전 이벤트와 비교해 새로 눌린 버튼만 누름으로 본다. 투입 클릭을 쥔 채 살아난 순간 타격이 나가지 않게 한다.
// 버튼은 다섯이다(event.button 0 좌, 1 가운데, 2 우, 3·4 옆). 키 설정으로 어느 동작에나 붙일 수 있다. event.buttons의 비트는 차례로 1, 4, 2, 8, 16이다.
const buttonBits = [1, 4, 2, 8, 16];
let pointerButtons = 0;
// 입력을 비운 뒤(창을 다녀왔을 때 등) 처음 받은 pointermove·pointerup의 버튼은 비우기 전부터 쥐고 있던 것이다.
// 새 누름으로 치지 않고 기준값으로만 받는다. 0으로 비우면 쥐고 있던 버튼이 돌아온 뒤 첫 움직임에서 새로 누른 것으로
// 보여 기술이 나간다. pointerdown은 아무 버튼도 누르지 않은 상태에서만 오므로(fresh) 그대로 새 누름으로 본다.
let pointerBaseline = false;
// onMap은 지도(캔버스)에서 받은 이벤트다. 새로 누르는 것은 지도에서만 받는다(투입 위치를 고르는 클릭은 빼고 부른다).
function syncButtons(buttons: number, onMap: boolean, fresh = false) {
  if (pointerBaseline) {
    // 키 설정 화면이 열린 동안은 기준값 받기를 미룬다. 열 때 입력을 비웠고(대원이 멈춘다), 닫은 뒤 처음 움직일 때 받는다. 열린 동안 받으면 아래에서
    // 쥔 이동 버튼이 되살아나 열린 화면 뒤에서 걷는다(키보드도 열린 동안의 키는 게임으로 가지 않는다). 열린 화면에서 새로 누른 것(fresh)은 미루지
    // 않는다. 그 누름은 앞의 버튼을 모두 뗐다는 뜻이라 되살릴 것이 없다. 미루면 누른 채 Esc로 닫았을 때 그 버튼으로 걸었다(여섯째 리뷰 1).
    // 창에 포커스가 없을 때도 미룬다. 다른 창을 쓰는 동안에도 게임 화면 위를 지나는 pointermove는 온다. 그때 되살리면 다른 창을 쓰는 동안 걷고, 그
    // 창에서 뗀 것은 오지 않아 계속 걷는다(일곱째 리뷰 2, Shift와 같다).
    if (!fresh && (keySettings.isOpen || !document.hasFocus())) return;
    pointerBaseline = false;
    if (!fresh) {
      pointerButtons = buttons;
      // 쥔 버튼 가운데 이동에 붙은 것은 다시 쥔 것으로 친다. 키보드의 이동 키가 자동 반복으로 되살아나 다시 걷는 것과 같다. 기준값으로만 받았을
      // 때는 연결이 끊겼다 이어지거나 창을 다녀온 뒤 쥐고 있어도 서 있었다(PR #45 다섯째 리뷰 2). 기술 칸·전체 지도의 버튼은 다시 눌러야 한다.
      for (const [button, bit] of buttonBits.entries()) {
        if ((buttons & bit) !== 0 && isMove(keySettings.actionOf(mouseInput(button)))) mouseButtons.add(button);
      }
      return;
    }
    pointerButtons = 0;
  }
  for (const [button, bit] of buttonBits.entries()) {
    const pressed = (buttons & bit) !== 0 && (pointerButtons & bit) === 0;
    if (pressed && onMap) pressButton(button);
    if ((buttons & bit) === 0) mouseButtons.delete(button);
  }
  pointerButtons = buttons;
}
// 지도에서 마우스 버튼을 새로 눌렀다. 붙은 동작이 기술 칸이면 살아 있을 때만 누름이고, 이동이면 누르고 있는 동안 걷고, 전체 지도면 켜고 끈다.
function pressButton(button: number) {
  const action = keySettings.actionOf(mouseInput(button));
  if (!action || mouseButtons.has(button)) return;
  if (action === 'map') { toggleOverview(); return; }
  const slot = slotOf(action);
  if (slot > 0) {
    if (me()?.state !== 'alive') return;
    pressSlot(slot);
  }
  mouseButtons.add(button);
}

function me(): Player | undefined { return snapshot?.players.find(p => p.id === snapshot?.you); }
// 명단 머리(SQUAD n / 4 · 구경 m)와 로비의 분대 줄이 같은 셈을 쓴다(이슈 #47). 자리 수를 넘는 사람이 구경하는 사람이다. 자리가 남은 동안은
// 자리 없는 사람 누구든 먼저 투입하면 자리를 가지므로 누가 구경할지는 아직 정해지지 않았다. 그래서 수만 센다. 넷 이하의 방은 예전과 같은 글이다.
// full은 자리가 모두 찼는지다. 그때 자리 없는 사람은 투입할 수 없다(명단에서 흐리게, 투입 버튼을 막음).
function seatCount(players: number, seated: number, seats: number) {
  return { seated, squad: Math.min(players, seats), watching: Math.max(0, players - seats), full: seated >= seats };
}
function send(value: object) {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(value));
  return true;
}
// 입력을 보내고, 서버가 확인할 때까지 화면 예측에 쓰도록 기록한다. 실제로 보낸 입력만 기록한다.
// held는 지금 누르고 있는 슬롯 전부, pressed는 지난 입력 뒤에 누른 슬롯을 누른 차례대로 적은 것이다(protocol v6).
function sendInput(x: number, y: number, aim: number, held: number[], pressed: number[] = []) {
  const seq = sequence++;
  if (!send({ type: 'input', seq, moveX: x, moveY: y, aim, held, pressed })) return false;
  // 보낸 누름의 순번은 보낸 자리에서 바로 적고, 그 누름의 기다리는 자리(queuedPresses)에도 붙인다. 이 순번이 자리와 서버의 결과를 잇는다
  // (settleQueuedPresses). 예측(recordInput)보다 먼저 한다. 뒤에서 순번을 짐작해 붙였을 때는, 예측이 예외를 내 그 차례가 건너뛰어지면 다음 입력의
  // 같은 슬롯 누름과 앞 자리가 같은 순번을 가져가 확인음이 둘 났다(PR #42 리뷰 8c12dd8·b19ae2f). 보내지 않은 자리는 모두 이 입력의 누름이다.
  // 넘쳐 버린 누름의 자리는 그 슬롯이 이 입력에 남을 때만 남아 있다(pressSlot).
  for (const slot of pressed) pressSequence[slot] = seq;
  for (const queued of queuedPresses) if (queued.seq === undefined && pressed.includes(queued.slot)) queued.seq = seq;
  world?.recordInput(seq, x, y, { aim, held: slotMask(held), pressed });
  return true;
}
function status(text: string, connected = false) { $('connection').innerHTML = `<i class="${connected ? 'online' : ''}"></i> ${escape(text)}`; }
// 알림을 한 줄씩 차례로 보이는 화면이다. style.css의 같은 조건(높이 520px 이하에서 기술 버튼이 보이는 동안)에서 가장 앞 줄만 보인다. 알림이 쌓이면
// 화면 가운데의 대원을 덮는다(이슈 #43). 조건을 바꾸면 style.css도 함께 고친다.
const singleToastScreen = matchMedia('(max-height:520px)');
const singleToast = () => touchMode && document.body.classList.contains('skills-on') && singleToastScreen.matches;
// 줄마다 남은 시간(left)은 보이는 동안에만 준다. 끝나는 시각을 정해 두면, 가려진 줄이 한 번도 보이지 않고 끝나거나(PR #40 재리뷰 가) 한 줄씩
// 기다리던 줄들이 쓰러지는 순간 함께 펼쳐져 3.5초보다 오래 남는다. 지난번에 그렸을 때 한 줄만 보였는지(toastSingle)로 어느 줄이 보였는지 안다.
const toastMilliseconds = 3500;
let toastSingle = false, toastDrawnAt = 0;
function toast(text: string, merge = true) {
  // 남은 시간을 먼저 맞춘 뒤에 더한다. 더하고 맞추면 새 줄도 지난번부터 보인 것으로 친다.
  passToastTime();
  const last = toastLines.at(-1);
  // 빈 곳을 여러 번 누르는 것처럼 같은 말을 거듭 띄우면 줄을 늘리지 않고 시간만 늘린다. 안내는 순번이 달라 따로 띄운다.
  if (merge && last?.text === text) last.left = toastMilliseconds;
  else toastLines.push({ text, left: toastMilliseconds });
  renderToast();
}
// 지난번에 그린 뒤로 보이던 줄의 남은 시간을 줄이고 다 보인 줄을 뺀다.
function passToastTime() {
  const now = performance.now(), passed = now - toastDrawnAt;
  toastDrawnAt = now;
  for (const line of toastSingle ? toastLines.slice(0, 1) : toastLines) line.left -= passed;
  for (let i = toastLines.length - 1; i >= 0; i--) if (toastLines[i].left <= 0) toastLines.splice(i, 1);
}
function renderToast() {
  passToastTime();
  toastSingle = singleToast();
  // 쌓아 보일 때는 세 줄까지고 오래된 줄부터 뺀다. 한 줄씩 보일 때는 기다리는 줄이 자리를 차지하지 않으므로 여섯까지 두고(스냅샷이 싣는 안내의 수),
  // 넘치면 보이는 줄이 아니라 그다음 줄부터 뺀다. 세 줄로 두면 넷째 알림이 올 때 막 보이기 시작한 줄이 사라졌다.
  const limit = toastSingle ? 6 : 3;
  if (toastLines.length > limit) toastLines.splice(toastSingle ? 1 : 0, toastLines.length - limit);
  const box = $('toast');
  box.replaceChildren(...toastLines.map(line => Object.assign(document.createElement('div'), { textContent: line.text })));
  box.hidden = toastLines.length === 0;
  window.clearTimeout(toastTimer);
  const shown = toastSingle ? toastLines.slice(0, 1) : toastLines;
  if (shown.length > 0) toastTimer = window.setTimeout(renderToast, Math.min(...shown.map(line => line.left)));
}
// 착지하거나 쓰러질 때, 화면을 돌릴 때 한 줄씩 보일지가 바뀌면 남은 시간을 새로 맞춘다. updateUi가 스냅샷마다 부르고, 미디어 조건의 change는
// 연결이 끊겨 스냅샷이 오지 않는 동안 화면을 돌린 때를 맡는다. 창의 resize로 듣지 않는다. WebKit과 Firefox는 resize 안에서 matches가 아직 돌리기
// 전 값이라, 바뀐 것이 없다고 보고 지나갔다(이슈 #65, 2026-12-24 Playwright의 세 엔진으로 잼).
function syncToast() { if (toastLines.length > 0 && singleToast() !== toastSingle) renderToast(); }
singleToastScreen.addEventListener('change', syncToast);
function clearInput() {
  keys.clear(); forgottenKeys.clear(); mouseButtons.clear(); pressedSinceSend = []; pointerBaseline = true;
  // 보내지 못하고 버린 누름(pressedSinceSend)의 기다리는 자리도 치우고 막힌 소리를 낸다(forgetUnsent). 남겨 두면 나중에 같은 슬롯을 누를 때
  // 그 누름의 순번을 가져가 소리를 한 번 더 냈다(PR #42 리뷰, dc88a8a).
  forgetUnsent();
  // 조이스틱과 기술 버튼을 쥔 손가락은 비우지 않는다. 포인터를 잡아 두므로 뗀 것은 늘 알 수 있다.
  // 비우면 움직이지 않는 손가락은 새 이벤트가 오지 않아 되살릴 길이 없다. 누르고 있던 이동 키는 자동 반복으로 되살아난다.
  // 누르고 있던 기술 키도 자동 반복으로 keys에 되살아나지만, 그런 키는 떼었다 다시 눌러야 하는 키로 둔다(keydown의 revived).
  if (world) world.control = { x: 0, y: 0, aim: world.control.aim };
  // 서버는 작전 중 살아 있는 대원의 입력만 받는다. 30Hz 입력과 같은 조건일 때만 멈춤 입력을 보낸다.
  // 누르고 있는 버튼은 그대로 알린다. 키와 마우스는 방금 비웠으므로 기술 버튼을 쥔 손가락만 남는다. 빈 것으로 보내면
  // 서버가 그 버튼을 뗀 것으로 적어, 손가락으로 잇던 기운이 이 입력 하나에 끝난다.
  if (me()?.state === 'alive' && snapshot?.phase === 'active') sendInput(0, 0, world?.control.aim ?? 0, heldSlots());
}

// 방을 만들 때 고를 검사용 맵이다. 주소의 ?layout=… 값이고, 없으면 서버가 생성 작전을 만든다.
const testLayout = new URLSearchParams(location.search).get('layout');

// 들어가기 요청의 답을 기다리는 시간이다. 기다리는 동안 로비가 누름을 받지 않으므로(holdLobby), 제한이 없으면 답이 오지 않을 때(망을 바꾸는
// 휴대폰의 반쯤 끊긴 연결) 안내도 없이 새로 고칠 때까지 막혔다(PR #48 16차 리뷰 3). 그만둔 요청이 서버에 닿아 새 대원이 생겼어도, 접속하지 않은
// 자리는 15초 뒤에 풀린다(서버 Rules.FirstConnectSeconds).
const enterMilliseconds = 10_000;

// code가 있으면 그 방에 참가하고, tutorial이면 튜토리얼 방을 만든다(코드는 받지 않는다). 둘 다 아니면 분대의 작전에 들어간다(이슈 #46).
// 분대의 작전이 있으면 참가하고 없으면 새로 시작한다. replace는 로비가 본, 아무도 없는 분대의 작전이다. 그 작전을 두고 새로 시작한다.
// squadSecret을 주면 브라우저가 기억하는 분대 대신 그 분대로 들어간다(결과 화면의 다음 작전. 이 탭이 그 방에 들어갈 때 쓴 분대다).
// fromResult면 결과 화면의 다음 작전이다. 로비처럼 분대의 지금 작전을 먼저 묻고, 모두 떠난 작전이면 그 작전을 두고 새로 시작한다(replace).
async function enter(code?: string, tutorial = false, replace?: string, squadSecret?: string, fromResult = false) {
  if (connecting) return;
  // 입력란에 친 코드도 초대 링크로 받은 코드와 같은 함수로 맞춘다(invite.ts). 서버가 쓰지 않는 글자(I·O·0·1)가 있으면 보내지 않는다.
  const inputCode = code === undefined ? undefined : normalizeRoomCode(code);
  if (code !== undefined && inputCode === undefined) { showLobbyError('방 코드 6자리를 확인해 주세요.'); return; }
  // 로비에서 시작하는 작전은 모두 이 브라우저가 기억하는 분대의 것이다. 기억하는 분대가 없으면 첫 시작에서 만든다.
  const squadEntry = inputCode === undefined && !tutorial;
  let squad = squadEntry ? squadSecret ?? rememberedSquad() : undefined;
  if (squadEntry && squad === undefined) { squad = newSquadSecret(); rememberSquad(squad); }
  // 누른 때 브라우저가 기억하던 분대다. 답을 기다리는 사이 분대가 바뀌었는지 가린다(아래).
  const rememberedAtPress = rememberedSquad();
  // 방을 만드는 동안에는 첫 방문 화면의 건너뛰기도 막는다. 누르면 로비가 보였다가 요청이 끝나는 순간 훈련 방이 열렸다(PR #41 리뷰 5).
  const entryButtons = ['create', 'join', 'tutorial-start', 'tutorial-skip', 'lobby-tutorial', 'squad-rejoin', 'new-squad'].map(id => $<HTMLButtonElement>(id));
  // 전체 화면은 누름 안에서만 켤 수 있으므로 서버의 답을 기다리기 전에 켠다.
  if (touchMode) enterFullscreen();
  connecting = true;
  holdLobby();
  $('lobby-error').textContent = linkError.textContent = $('welcome-error').textContent = '';
  for (const button of entryButtons) button.disabled = true;
  const abort = new AbortController();
  let limit: number | undefined;
  try {
    // 이 탭이 남겨 둔 대원(방금 나온 작전, 그 방에 있다가 분대 주소를 연 탭)의 토큰을 함께 보낸다. 들어가려는 방에 그 대원이 아직 있으면
    // 서버가 새로 참가시키지 않고 그 대원을 돌려준다(한 사람이 두 자리를 차지하지 않는다, 가득 찬 방이어도). 어느 방인지는 서버가 정한다.
    // 분대의 작전은 분대 잠금 안에서 정하므로, 로비가 본 몇 초 묵은 작전(squadOp)으로 클라이언트가 정하면 분대가 옮겨 간 뒤에도 옛 작전의
    // 몸으로 돌아갔다(PR #48 재리뷰 3). 방 코드로 돌아갈 때도 서버를 거친다. 서버가 그 대원의 나간 표시를 곧바로 지워, 접속하기 전에도
    // 그 작전이 모두 떠난 작전으로 보이지 않는다. 클라이언트가 곧바로 접속하면 그 사이에 다른 분대원의 바꾸기가 통과했다(PR #48 3차 리뷰 1).
    // 결과 화면의 다음 작전은 분대 상태를 보지 않고 들어가, 분대의 지금 작전이 모두 떠난 작전이면 떠난 몸만 선 지도에 혼자 들어갔고,
    // 떠난 몸으로 가득 찼으면 409였다. 로비라면 같은 상태에서 새 작전을 시작한다(PR #48 4차 리뷰 2). 답을 받지 못하면 예전처럼 그냥 들어간다.
    if (fromResult && squadEntry && replace === undefined) {
      const op = await askSquad(squad!);
      if (op && op.present === 0) replace = op.room;
    }
    // 방 코드로 들어갈 때도 방이 달라도 보낸다. 분대가 떠난 방의 코드면 서버가 분대의 지금 작전으로 옮기는데, 그 작전에 이 대원이 있을 수 있다(5차 리뷰 3).
    // 서버는 그 방의 토큰일 때만 쓴다. 훈련 방을 만들 때는 보내지 않는다.
    const left = leftEntry();
    const mine = left?.guest ?? savedGuest();
    const token = mine && !tutorial ? mine.token : undefined;
    limit = window.setTimeout(() => abort.abort(), enterMilliseconds);
    // 요청이 나가지 못했거나 답이 도중에 끊겼으면 우리 글로 알린다. 그대로 두면 브라우저마다 다른 영어 오류("Failed to fetch")가 보였다.
    const unreachable = (): never => { throw new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.'); };
    const response = await fetch(inputCode ? `/api/rooms/${inputCode}/join` : squadEntry ? '/api/squads/enter' : '/api/rooms', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
      body: JSON.stringify({
        // 분대 비밀은 주소(경로)가 아니라 본문으로 보낸다. 서버 로그와 프록시 기록에 주소가 남는다.
        ...(squadEntry ? { squad, ...(replace ? { replace } : {}) } : {}),
        ...(token ? { token } : {}),
        name: $<HTMLInputElement>('callsign').value || '대원',
        slots: loadoutNames.map(chosenSkill),
        // 튜토리얼은 서버 설정 없이 받는 훈련장(tutorial)이다.
        // 주소에 ?layout=…이 있으면 방을 만들 때 그 맵을 고른다. 서버가 설정으로 허락한 검사용 맵(handmade, quiet, brief)만 받고,
        // 운영 서버는 거절한다(HTTP 403). 조작을 보는 브라우저 검사가 적이 없는 방(quiet)을 이렇게 만든다.
        ...(tutorial ? { layout: 'tutorial' } : !inputCode && testLayout ? { layout: testLayout } : {}),
      }),
    }).catch(unreachable);
    if (!response.ok) {
      const message = await response.json().catch(() => null);
      // 초대받은 방에 들어갈 수 없다는 답이다(방이 없거나, 가득 찼거나, 끝났다). 초대를 치워 새 작전 시작이 다시 주된 버튼이 되게 한다.
      // 방 코드는 입력란에 남으므로 자리가 나면 다시 참가를 누를 수 있다. 장비 오류(400)나 참가 제한(429)은 다시 해 볼 수 있어 그대로 둔다.
      if (response.status === 409 && inputCode !== undefined && inputCode === invitedRoom) {
        showInvite();
        // 다른 방에 들어가 있던 탭이면 그 방으로 돌아간다. 이 탭은 링크를 열기 직전까지 그 방에 있었고, 그 대원은 끊긴 채 그 방에 서 있다.
        // 로비에 남기면 화면은 돌아갈 방이 없는 것처럼 보이는데, 새로 고치면 아무 조작 없이 그 방에 들어간다(PR #31 리뷰 5).
        const saved = savedGuest();
        if (saved && saved.room !== inputCode) {
          guest = saved;
          rememberTutorialRoom(saved.room);
          rememberSquadRoom(saved.room);
          toast(`${inputCode} 방에는 들어갈 수 없어 있던 방으로 돌아왔습니다.`);
          void openOperation(true);
          return;
        }
      }
      throw new Error(message?.error ?? '잠시 뒤 다시 참가해 주세요.');
    }
    guest = await response.json().catch(unreachable) as Guest;
    // 저장하지 못해도 작전은 연다. 서버에는 이미 대원이 있어, 여기서 멈추면 다시 누를 때마다 대원이 하나씩 늘었다(이슈 #70).
    if (!writeTab(guestKey, JSON.stringify(guest))) toast('참가 정보를 저장하지 못했습니다 · 새로 고치면 이 대원으로 돌아오지 못합니다');
    // 서버가 남겨 둔 그 대원을 돌려줬다. 방금 나온 작전의 몸이면 로비에서 고친 호출명은 쓰지 않고, 장비는 투입하기 전일 때만 쓴다.
    // 투입했는지는 첫 스냅샷에서 보고 그때 알린다(returned).
    // 서버는 돌려줄 때 토큰을 새로 내므로(옛 토큰의 늦은 HTTP 나가기가 다시 싸우는 대원을 떠난 것으로 적지 않게, 5차 리뷰 1) 대원 id로 가린다.
    const back = mine !== undefined && guest.room === mine.room && guest.id === mine.id;
    returned = back && left !== undefined;
    // 방 코드로 들어가려던 분대의 방을 분대가 이미 떠났으면 서버가 분대의 지금 작전에 넣는다(4차 리뷰 1). 다른 방에 든 것을 알린다.
    if (inputCode !== undefined && guest.room !== inputCode) toast(`분대가 옮겨 간 작전 ${guest.room}에 들어왔습니다`);
    // 들어갔다. 방금 나온 방의 대원으로 돌아갈 일은 이제 없다(돌아갔거나 다른 방이다). 훈련은 잠깐 들렀다 오는 방이라 남긴다. 지웠을 때는
    // 훈련에 다녀온 사람이 새 대원이 되어, 넷이던 작전이면 "가득 참"이었다(PR #48 16차 리뷰 2). 쓸 수 있는 시간은 leftEntry가 막는다.
    if (!tutorial) removeTab(leftKey);
    removeTab(failedKey);
    enteredAt = performance.now();
    // 훈련을 시작하면 마친 것으로 적는다. 중간에 나가거나 창을 닫아도 다음 방문은 로비다(로비의 훈련 버튼으로 다시 할 수 있다).
    // 이 탭이 있던 방으로 돌아갔으면 그 방이 훈련 방인지 이 탭의 기록대로 둔다.
    if (tutorial) { tutorialRoom = guest.room; markTutorialDone(); writeTab(tutorialRoomKey, guest.room); }
    else if (back) rememberTutorialRoom(guest.room);
    else { tutorialRoom = undefined; removeTab(tutorialRoomKey); }
    // 분대 주소로 들어간 방이면 그때 쓴 분대를 적는다. 방 코드로 들어간 방에서는 분대 주소를 복사하지 않는다(그 분대의 것이 아닐 수 있다).
    // 다만 분대 주소로 들어갔다 나온 몸에 방 코드로 돌아갔으면 그 분대의 방이다(나간 기록의 squad, 3차 리뷰 4). 있던 방으로 돌아갔으면 이 탭의 기록대로 둔다.
    if (squadEntry) squadRoom = { room: guest.room, squad: squad! };
    else if (back && left?.squad !== undefined) squadRoom = { room: guest.room, squad: left.squad };
    else if (back) rememberSquadRoom(guest.room);
    else squadRoom = undefined;
    if (squadRoom) writeTab(squadRoomKey, JSON.stringify(squadRoom)); else removeTab(squadRoomKey);
    squadNote = '';
    // 답을 기다리는 사이 분대가 바뀌었다(주소창에 붙여 넣은 링크, 다른 탭). 요청은 누른 때의 분대로 나갔으므로 이 작전은 그 분대의 것이고,
    // 초대 링크 복사와 결과 화면의 다음 작전도 그 분대를 쓴다. 로비에는 바꿨다는 안내가 떴으므로 작전 화면에서도 알린다. 알리지 않았을 때는
    // 바꿨다는 안내 뒤에 옛 분대의 작전에 말없이 들어갔다(PR #48 10차 리뷰 2). 작전 중에 링크를 붙여 넣었을 때와 같은 모양이다.
    if (squadEntry && rememberedSquad() !== rememberedAtPress) toast('들어가는 사이 분대가 바뀌었습니다 · 로비에서 시작하는 작전부터');
    // 초대는 여기서 치우지 않는다. 그 방의 첫 스냅샷을 받은 때 치운다(connect).
    // 그래픽 준비를 기다리지 않는다. 기다리면 그 사이에 나온 로비가 준비가 끝날 때까지 누름을 받지 않는다(connecting).
    void openOperation();
  } catch (error) {
    const text = abort.signal.aborted ? '서버가 답하지 않습니다. 다시 눌러 주세요.' : error instanceof Error ? error.message : '서버에 연결할 수 없습니다.';
    // 첫 방문 화면에서 누른 훈련이면 그 화면에 알린다. 로비는 숨어 있다.
    if (tutorial && !$('welcome').hidden) $('welcome-error').textContent = text; else showLobbyError(text);
    // 분대의 작전에 들어가지 못했으면(가득 참 등) 로비의 분대 줄을 새로 묻는다.
    if (squadEntry) void refreshSquad();
  } finally { window.clearTimeout(limit); connecting = false; holdLobby(); for (const button of entryButtons) button.disabled = false; renderSquad(); }
}

// 로비의 분대 줄과 주된 버튼을 지금 아는 분대 상태로 맞춘다. 분대 상태는 refreshSquad가 묻는다.
function renderSquad() {
  const secret = rememberedSquad();
  const op = secret === undefined ? null : squadOp;
  const deserted = op ? op.present === 0 : false;
  // 그 작전에 이 탭의 대원이 남아 있으면(방금 나온 작전) 자리가 다 차 있어도 그 몸으로 돌아가므로 가득 찬 것이 아니다.
  // 모두 떠난 작전도 떠난 몸이 재접속 유예 동안 자리를 차지하므로 가득 찰 수 있다. 그때는 남은 작전에 참가를 숨기고 가득 참으로 적는다.
  // 보이면 그 작전에 자기 몸이 없는 사람이 누를 때마다 409였다(PR #48 3차 리뷰 3). 주된 버튼은 그대로 새 작전 시작이다.
  const full = op ? op.players >= op.maxPlayers && ownGuest(op.room) === undefined : false;
  // 투입 자리가 모두 찬 작전에도 들어가 구경할 수 있다(이슈 #47). 명단 머리와 같은 셈으로 적는다.
  const seated = op ? seatCount(op.players, op.seated, op.seats) : undefined;
  const people = op && seated ? `${seated.squad}/${op.seats}명${seated.watching > 0 ? ` · 구경 ${seated.watching}` : ''}` : '';
  let text = '';
  if (secret === undefined) text = touchMode ? 'ARGUS · 협동 전투' : '';
  else if (op === undefined) text = '내 분대 · 작전 확인 중';
  else if (op === null) text = squadAskFailed ? '내 분대 · 작전을 확인하지 못함' : '내 분대 · 진행 중인 작전 없음';
  // 작전 시간은 첫 착지부터라, 아무도 투입하지 않은 작전은 00:00 대신 투입 준비로 적는다(막 시작한 작전처럼 읽히지 않게).
  else if (deserted && full) text = `분대 작전 ${op.phase === 'staging' ? '투입 준비' : time(op.elapsed)} · ${people} · 가득 참`;
  else if (deserted) text = `분대 작전 ${op.phase === 'staging' ? '투입 준비' : time(op.elapsed)} · 접속한 대원 없음`;
  else if (op.phase === 'staging') text = `분대 작전 투입 준비 · ${people}${full ? ' · 가득 참' : ''}`;
  else text = `분대 작전 ${time(op.elapsed)} · ${people} · ${full ? '가득 참' : `전투 ${op.fighting}`}`;
  if (squadNote && performance.now() > squadNoteUntil) squadNote = '';
  $('squad-text').textContent = squadNote || text;
  $('squad-status').hidden = !touchMode && !squadNote && text === '';
  const known = secret !== undefined || squadNote !== '';
  $('squad-status').classList.toggle('known', known);
  $('squad-status').classList.toggle('noted', squadNote !== '');
  $('lobby').classList.toggle('squad-linked', secret !== undefined && secret === linkedSquad);
  // 아무도 없는 작전은 새 작전 시작(바꾸기)을 앞세우고, 남은 작전에 참가는 분대 줄의 글 버튼으로 둔다. 모두 떠난 작전에 들어가면
  // 떠난 대원의 몸만 서 있는 지도에서 혼자 시작하게 된다. 그래도 그 작전을 이어 가고 싶은 사람은 고를 수 있다.
  // 터치 로비는 이 버튼의 줄을 늘 비워 둔다(reserved, 보이지 않음). 생기고 사라질 때마다 아래의 호출명과 주된 버튼이 12~28px 움직여, 마침 그때
  // 누른 것이 다른 것에 떨어졌다(PR #48 16차 리뷰 5).
  const rejoin = deserted && !full && squadNote === '';
  $('squad-rejoin').hidden = !rejoin && !(touchMode && known);
  $('squad-rejoin').classList.toggle('reserved', !rejoin);
  const create = $<HTMLButtonElement>('create');
  // 묻지 못했으면 참가와 시작 어느 쪽이든 맞는 글이다(서버가 누를 때 정한다).
  // 같은 내용이면 다시 쓰지 않는다(setMarkup). 다시 쓰면 누르고 있던 ↗가 사라져 그 클릭이 없어졌다(PR #48 14차 리뷰 3). 아래의 새 분대도 같다.
  setMarkup('create', op && !deserted ? '분대 작전에 참가 <span>↗</span>' : op === null && secret !== undefined && squadAskFailed ? '작전에 들어가기 <span>↗</span>' : '새 작전 시작 <span>↗</span>');
  // 분대 상태를 모르는 동안(방에서 막 나온 0.5초 남짓)은 누르지 못하게 한다. 그 사이의 글과 서버가 실제로 하는 일(있으면 참가)이 다를 수 있다.
  create.disabled = connecting || op === undefined;
  const armed = performance.now() < newSquadArmedUntil;
  $('new-squad').hidden = secret === undefined;
  const made = performance.now() < newSquadMadeUntil;
  // 휴대폰의 확인 문구는 짧게 둔다. 버튼 셋이 폭 190px쯤의 한 줄을 나눠 써서, 길면(다시 눌러 확인) 옆의 훈련·전체 화면 글이 꺾였다
  // (PR #48 16차 리뷰 4). CI 실행기 글꼴에서는 "한 번 더"도 꺾였다.
  setMarkup('new-squad', armed ? (touchMode ? '확인?' : '한 번 더 누르면 새 분대를 만듭니다') : touchMode ? '새 분대' : made ? '새 분대를 만들었습니다' : '새 분대 만들기');
}

// 그 분대의 지금 작전을 한 번 묻는다. 답을 받지 못하면(제한, 서버 오류, 시간 제한) undefined다. 결과 화면의 다음 작전이 쓴다.
async function askSquad(secret: string): Promise<SquadOperation | null | undefined> {
  const abort = new AbortController();
  const limit = window.setTimeout(() => abort.abort(), squadAskMilliseconds);
  try {
    const response = await fetch('/api/squads/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ squad: secret }), signal: abort.signal });
    return response.ok ? (await response.json() as SquadStatus).operation : undefined;
  } catch { return undefined; } finally { window.clearTimeout(limit); }
}

// 분대 상태를 묻는다. 로비가 보이는 동안 5초마다 다시 묻는다. 묻는 것은 참가가 아니라 서버의 참가 제한을 먹지 않는다.
// delay가 있으면 그만큼 기다렸다가 묻는다(방에서 막 나왔을 때. 서버가 내 연결이 끊긴 것을 반영하기 전에 물으면 내가 아직 그 작전에 있는 것으로 보인다).
async function refreshSquad(delay = 0) {
  window.clearTimeout(squadTimer);
  const ask = ++squadAsk;
  if (delay > 0) {
    renderSquad();
    squadTimer = window.setTimeout(() => void refreshSquad(), delay);
    return;
  }
  const secret = rememberedSquad();
  // 아직 모르면 답을 기다리는 동안에도 주된 버튼을 막는다. 로비를 처음 열 때다. 막지 않았을 때는 느린 망에서 답이 오기 전에
  // 누른 "새 작전 시작"이 replace 없이 나가, 모두 떠난 작전에 혼자 들거나 떠난 몸으로 가득 차 409였다(PR #48 11차 리뷰 1).
  if (squadOp === undefined) renderSquad();
  if (secret !== undefined && !$('lobby').hidden && !document.hidden) {
    // 답이 오지 않는 요청(망을 바꾸는 휴대폰의 반쯤 끊긴 연결)은 시간 제한으로 그만두고 실패로 친다. 기다리는 동안은 주된 버튼이 잠기고
    // 다음 물음도 잡히지 않아, 다른 탭에 다녀오기 전까지 "작전 확인 중"과 잠긴 버튼이 남았다(PR #48 리뷰 5).
    const abort = new AbortController();
    const limit = window.setTimeout(() => abort.abort(), squadAskMilliseconds);
    try {
      const response = await fetch('/api/squads/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ squad: secret }), signal: abort.signal });
      const status = response.ok ? await response.json() as SquadStatus : undefined;
      if (ask !== squadAsk) return;
      if (status && rememberedSquad() === secret) { squadOp = status.operation; squadAskFailed = false; }
      // 답을 받지 못했고(제한, 서버 오류) 아직 모르면 작전이 없는 것으로 두되 묻지 못했다고 적는다. 버튼을 계속 막아 두지 않는다. 서버는 누를 때 다시 정한다.
      else if (squadOp === undefined) { squadOp = null; squadAskFailed = true; }
    } catch {
      if (ask !== squadAsk) return;
      if (squadOp === undefined) { squadOp = null; squadAskFailed = true; }
    } finally { window.clearTimeout(limit); }
  }
  if (ask !== squadAsk) return;
  renderSquad();
  if (!$('lobby').hidden) squadTimer = window.setTimeout(() => void refreshSquad(), squadPollMilliseconds);
}

// 그래픽(World)을 준비하는 중이거나 준비한 것이다. 처음 들어간 방에서 한 번만 만든다. 그리기 도구를 따로 받아 오므로 느린 망에서는 몇 초 걸린다.
// 실패하면 비워, 다음에 들어갈 때 다시 해 본다. 그리기는 작전 화면을 열 때 켠다(둘 다 showOperation).
// 실패는 셋으로 가른다(이슈 #76). device는 그래픽 장치를 쓸 수 없음, offline은 그리기 파일을 받지 못했고 지금도 받을 수 없음, stuck은 받지 못했지만
// 지금은 받을 수 있음이다. 모두 하드웨어 가속을 확인하라고 알렸을 때는 망 때문인 줄 몰랐다.
let preparing: Promise<World | 'device' | 'offline' | 'stuck'> | undefined;
async function prepareWorld() {
  // Vite는 나눠 둔 파일을 가져오지 못하면 던지기 전에 그 오류를 이 이벤트로 알린다. 오류의 글은 브라우저마다 달라 믿지 않는다.
  let missing: unknown;
  const missed = (event: Event) => { missing = (event as Event & { payload: unknown }).payload; };
  window.addEventListener('vite:preloadError', missed);
  try {
    const made = new World();
    await made.init($('canvas-host'));
    made.app.ticker.stop();
    return made;
  } catch (error) {
    console.error(error);
    if (missing === undefined || error !== missing) return 'device';
    return await refetchGraphics() ? 'stuck' : 'offline';
  } finally { window.removeEventListener('vite:preloadError', missed); }
}
// 가져오려던 그리기 파일을 다시 받아 본다. 모두 받을 수 있으면 참이다. Vite는 가져올 파일마다 modulepreload 링크를 문서에 남긴다.
// 망이 돌아왔는지 보는 것이면서, WebKit이 기억한 실패를 지우는 일이다. WebKit은 받지 못한 파일을 같은 탭에서는 새로 고쳐도 다시 청하지 않고,
// 캐시를 거치지 않고 한 번 받은 뒤 새로 고쳐야 다시 가져온다(2026-12-29 Playwright로 잼). 404는 서버가 새 판으로 바뀐 것이라 새로 고치면 풀린다.
// 답하지 않는 망이면 받지 못한 것으로 친다. 제한이 없으면 안내 없이 빈 작전 화면에 남고, 나갔다 다시 눌러도 이 답을 기다렸다. 서버는 아직 한 번도
// 접속하지 않은 대원의 자리를 15초(Rules.FirstConnectSeconds) 뒤에 비운다. 처음 받기가 곧 실패했으면 그 안에 새로 고쳐 같은 대원으로 들어간다. 실패하기까지
// 걸린 시간은 여기서 세지 않는다. 합쳐 15초를 넘기면 새로 고친 뒤 참가 정보가 만료됐다는 안내를 보고 한 번 더 누른다.
const refetchMilliseconds = 8_000;
async function refetchGraphics() {
  const abort = new AbortController();
  const limit = window.setTimeout(() => abort.abort(), refetchMilliseconds);
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')];
  try {
    const answers = await Promise.all(links.map(async link => {
      const response = await fetch(link.href, { cache: 'reload', signal: abort.signal });
      await response.arrayBuffer();
      return response.ok || response.status === 404;
    }));
    return answers.every(Boolean);
  } catch { return false; } finally { window.clearTimeout(limit); }
}
// 그리기 파일을 다시 가져오려고 페이지를 새로 고쳤다는 표시다. 시작할 때 읽고 지운다. 새로 고친 뒤에도 실패하면 저절로 또 새로 고치지 않고 로비로
// 돌아간다. 다시 누르면 한 번 더 해 본다. 들어가며 띄운 알림도 함께 넘긴다. 넘기지 않으면 초대받은 방에 들어갈 수 없어 있던 방으로 돌아온 사람이
// 까닭을 모른 채 다른 방에 있었다.
const reopenedKey = 'argus-reopened';
let reopened = readTab(reopenedKey);
removeTab(reopenedKey);
// 그리기 파일을 받지 못해 로비로 보낸 대원과 그 방의 표시다. 그 뒤에 새로 고치면 로비가 아니라 그 방으로 돌아간다(안내가 새로 고치라고 한다). 남기지 않았을 때는
// 훈련하던 사람이 훈련을 잃었다. WebKit은 새로 고치기 시작하면 가져오던 파일을 끊고 실패로 알려, 새 화면이 뜨기 전에 떠나는 화면이 이 길로 로비에 간다.
// 떠나는 중인지를 알아내 막지는 않는다. pagehide는 새 화면의 답이 온 뒤라 늦고, iOS의 Safari에는 beforeunload가 없다(MDN 호환표, webkit.org/b/219102).
const failedKey = 'argus-failed';
// 서버가 그 자리를 갖고 있을 만한 동안만 쓴다. 접속해 본 대원은 이 화면이 열리기 전에 끊겼으므로 열린 때부터, 접속한 적이 없으면 참가한 때(enteredAt,
// 새로 고친 화면이면 열린 때)부터 센다. 거듭 새로 고치면 다시 세는 어림이다. 이미 빠진 자리면 보통의 새로 고침처럼 만료를 알리고 로비에 선다.
const firstConnectMilliseconds = 15_000;
let enteredAt = 0;
function rememberFailed(entered: Guest) {
  const connected = readTab(connectedKey) === memberKey(entered);
  const until = performance.timeOrigin + (connected ? leftUsableMilliseconds : enteredAt + firstConnectMilliseconds);
  return JSON.stringify({ guest: entered, tutorial: tutorialRoom === entered.room, squadRoom, until });
}
// 시작할 때 한 번, 다른 복구 정보를 읽기 전에 부른다. 있던 방의 복구 정보를 그대로 되살리므로 그 뒤는 새로 고친 탭과 같다.
function restoreFailed() {
  const text = readTab(failedKey);
  removeTab(failedKey);
  if (text === null || savedGuest()) return;
  const failed = JSON.parse(text) as { guest: Guest; tutorial: boolean; squadRoom?: { room: string; squad: string }; until: number };
  if (Date.now() >= failed.until) return;
  writeTab(guestKey, JSON.stringify(failed.guest));
  if (failed.tutorial) writeTab(tutorialRoomKey, failed.guest.room);
  if (failed.squadRoom) writeTab(squadRoomKey, JSON.stringify(failed.squadRoom));
  if (leftGuest()?.room === failed.guest.room) removeTab(leftKey);
}
// 준비를 기다리는 한도다. 답 없이 멈춘 요청은 오류도 나지 않아, 한도가 없으면 빈 작전 화면에 말없이 남았다. 서버가 한 번도 접속하지 않은 대원의 자리를
// 비우는 15초(Rules.FirstConnectSeconds)보다 조금 길게 둔다. 짧으면 느린 망에서 아직 들어갈 수 있는 사람을 내보내고, 안내를 보고 곧바로 다시 누른
// 사람이 같은 대원을 돌려받았다가 접속하는 사이에 잃는다(돌려줘도 그 15초는 새로 재지 않는다).
const prepareMilliseconds = 16_000;
// 이 탭이 이미 접속했던 대원(작전 중에 새로 고친 탭)은 서버가 끊긴 뒤 120초(Rules.ReconnectSeconds) 기다린다. 16초에 내보내면 느린 망에서 새로 고친
// 사람이 아직 들어갈 수 있는데 로비로 가고, 훈련은 처음부터 다시 해야 했다. 그때는 할 일을 거듭 알리며 더 기다린다.
const resumeMilliseconds = 60_000;
const resumeNoticeMilliseconds = 8_000;
// 이 탭이 접속해 본 대원이다(첫 스냅샷에서 적는다). 참가 정보(guestKey)는 접속하기 전에 적으므로 그것만으로는 접속했는지 모른다. 그것으로 가렸을 때는
// 처음 들어가다 멈춘 화면을 새로 고친 사람이, 15초에 자리가 비었는데도 60초를 기다렸다.
const connectedKey = 'argus-connected';
const memberKey = (member: Guest | undefined) => `${member?.room}/${member?.id}`;
// 아직 끝나지 않은 준비가 시작한 때다. 이만큼 지난 준비는 멈춘 것일 수 있어, 다시 누르면 그것만 기다리지 않는다.
let pendingSince = Infinity;
const stallMilliseconds = 5_000;
// 준비한 것이나 실패한 까닭을 준다. 한도를 넘기면 late다. 그때도 받던 것은 버리지 않는다. 로비에 있는 동안 끝나면 다음에 들어갈 때 쓴다.
async function awaitGraphics(entered: Guest | undefined, returning: boolean) {
  const resumed = returning && readTab(connectedKey) === memberKey(entered);
  if (!preparing) {
    const started = preparing = prepareWorld();
    pendingSince = performance.now();
    // 실패하면 기다리는 사람이 없어도 비운다. 남기면 망이 돌아온 뒤에 누른 사람이 지난 실패를 받는다.
    void started.then(made => { pendingSince = Infinity; if (!(made instanceof World)) preparing = undefined; });
  }
  let limit = 0, notice = 0;
  const late = new Promise<'late'>(resolve => { limit = window.setTimeout(() => resolve('late'), resumed ? resumeMilliseconds : prepareMilliseconds); });
  const remind = () => {
    if (guest === entered) toast('그래픽 파일을 아직 받지 못했습니다 · 계속되면 페이지를 새로 고쳐 주세요');
    notice = window.setTimeout(remind, resumeNoticeMilliseconds);
  };
  if (resumed) notice = window.setTimeout(remind, prepareMilliseconds);
  const ways: Promise<World | 'device' | 'offline' | 'stuck' | 'late'>[] = [preparing, late];
  // 앞의 준비가 멈춰 있으면 따로 다시 받아 본다. 받을 수 있으면 새로 고쳐 연다. 받지 못하면 앞의 준비를 한도까지 더 기다린다.
  if (performance.now() - pendingSince > stallMilliseconds) ways.push(new Promise(resolve => { void refetchGraphics().then(back => { if (back) resolve('stuck'); }); }));
  try { return await Promise.race(ways); } finally { window.clearTimeout(limit); window.clearTimeout(notice); }
}
// returning은 사람이 참가를 누른 것이 아니라 이 탭이 있던 방으로 저절로 돌아가는 때다.
async function openOperation(returning = false) {
  const entered = guest;
  try { await showOperation(entered, returning); }
  catch (error) {
    // 여기서 받지 않으면 콘솔에만 남고, 아무것도 움직이지 않는 작전 화면에 갇힌다. enter는 이 일을 기다리지 않는다.
    console.error(error);
    if (guest !== entered) return;
    leaveKeepingMember();
    showLobbyError('작전 화면을 열지 못했습니다. 다시 눌러 주세요.');
  }
}
async function showOperation(entered: Guest | undefined, returning: boolean) {
  $('lobby').hidden = true; $('welcome').hidden = true; $('operation').hidden = false; document.body.classList.add('operating');
  // 당겨서 새로고침을 막는 규칙은 html에 있어야 한다(style.css). :has()를 쓰지 않으려고 html에도 붙인다.
  document.documentElement.classList.toggle('touch-operating', touchMode);
  if (!world) {
    // 준비가 끝난 뒤에만 world에 넣는다. 먼저 넣었을 때는 준비하는 사이에 나가기를 누르면 leave가 아직 없는 것(ticker)을 만지다 멈춰, 로비로
    // 돌아가지 못하고 나간 것도 서버에 알리지 못했다. 그 사이에 나갔으면 여기서 그친다. 다른 방에 들어갔으면 그 방이 같은 준비를 기다린다.
    const made = await awaitGraphics(entered, returning);
    if (guest !== entered) return;
    if (!(made instanceof World)) {
      // Chromium과 WebKit은 가져오지 못한 파일을 페이지가 살아 있는 동안 기억해, 망이 돌아와도 다시 누르기로는 풀리지 않는다(Firefox는 다시 받는다.
      // 2026-12-29 Playwright로 잼). 받을 수 있게 됐으면 한 번 새로 고쳐, 새로 고친 탭처럼 참가 정보로 이 대원에게 돌아온다.
      // 참가 정보를 저장하지 못하는 탭은 새로 고치면 이 대원을 잃으므로 저절로 하지 않고 알리기만 한다.
      passToastTime();
      const kept = made === 'stuck' && writeTab(guestKey, JSON.stringify(entered))
        && writeTab(reopenedKey, JSON.stringify({ returned, notices: toastLines.map(line => line.text) }));
      if (kept && reopened === null) { location.reload(); return; }
      removeTab(reopenedKey);
      reopened = null;
      const failed = entered && made !== 'device' ? rememberFailed(entered) : undefined;
      leaveKeepingMember();
      if (failed !== undefined) writeTab(failedKey, failed);
      showLobbyError(made === 'device' ? '그래픽 초기화에 실패했습니다. 브라우저의 하드웨어 가속을 확인해 주세요.'
        : made === 'stuck' && !kept ? '그래픽 파일을 받지 못했습니다. 페이지를 새로 고친 뒤 다시 눌러 주세요.'
        : '그래픽 파일을 받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요. 계속되면 페이지를 새로 고쳐 주세요.');
      return;
    }
    // 미니맵까지 갖춘 뒤에 넣는다. 만들다 실패하면 world가 비어 있어 다음에 들어갈 때 다시 한다.
    made.minimap = new Minimap($<HTMLCanvasElement>('minimap'));
    world = made;
    // 준비하는 사이에 한 조작을 전한다. 스냅샷 없이도 되는 조작은 서랍과 전체 지도 둘이다. 전하지 않았을 때는 그 사이에 연 서랍을 미니맵이 덮었다
    // (PR #75 마지막 확인). **스냅샷 없이 world를 바꾸는 조작을 더하면 여기서도 맞춘다.**
    world.menuOpen = document.body.classList.contains('menu-open');
    world.overview = overviewAwaits;
    overviewAwaits = false;
    const canvas = world.app.canvas;
    // 투입을 기다리는 동안 지도의 좌클릭은 투입 위치를 고른다. 서버처럼 분대가 본 칸의 빈 지면에만 투입한다.
    const choosesLanding = () => me()?.state === 'waiting' && snapshot?.phase !== 'ended';
    const chooseLanding = (event: PointerEvent) => {
      if (!world) return;
      const point = world.screenToWorld(event.clientX, event.clientY);
      const check = world.deployCheck(point);
      if (check === 'unseen') { toast('아직 보지 못한 곳에는 투입할 수 없습니다.'); return; }
      if (check === 'blocked') { toast('벽을 피해 빈 지면을 선택하세요.'); return; }
      world.landing = point; updateUi();
    };
    canvas.addEventListener('pointermove', event => {
      // 손가락은 조준에 쓰지 않는다. 손가락이 지나간 자리를 조준으로 치면 기술 버튼을 누를 때마다 방향이 튄다.
      if (fingerLike(event)) return;
      mouse = { x: event.clientX, y: event.clientY, known: true };
      // 다른 버튼을 쥔 채 누른 좌클릭은 pointerdown 대신 pointermove로 온다. 그것으로도 투입 위치를 고른다. 받지 않았을 때는 이동에 붙인 버튼을 쥔 채
      // 쓰러지면 떼기 전까지 지도에서 고를 수 없었다(PR #45 여섯째 리뷰 4. 예전에도 우클릭을 쥔 채면 그랬다). 새로 누른 것인지는 직전 상태와 견준다.
      // event.button은 믿지 않는다. WebKit은 그냥 움직일 때도 0을 보내, 끄는 동안 위치가 계속 바뀐다(2026-12-07 Playwright로 잼).
      const leftPressed = !pointerBaseline && (event.buttons & 1) !== 0 && (pointerButtons & 1) === 0;
      if (leftPressed && choosesLanding()) { syncButtons(event.buttons, false); chooseLanding(event); }
      else syncButtons(event.buttons, true);
    });
    canvas.addEventListener('pointerdown', event => {
      if (!world || event.button < 0 || event.button >= buttonBits.length) return;
      // 손가락은 투입 위치 고르기에만 쓴다. 기술은 화면의 기술 버튼으로 쓴다.
      // 손가락은 마우스 버튼 상태(syncButtons)에 넣지 않는다. 다른 포인터 이벤트도 손가락은 건너뛰므로, 넣으면 뗀 것을 맞추지 못한다.
      const touched = fingerLike(event);
      if (touched && me()?.state !== 'waiting') return;
      if (!touched) mouse = { x: event.clientX, y: event.clientY, known: true };
      if (event.button === 0 && choosesLanding()) {
        if (!touched) syncButtons(event.buttons, false, true);
        chooseLanding(event);
      } else { syncButtons(event.buttons, true, true); }
    });
    canvas.addEventListener('contextmenu', event => event.preventDefault());
  }
  // 로비에 있는 동안 창이나 화면 방향이 바뀌면, Pixi는 숨은 작전 화면의 크기를 0으로 읽고 예전 캔버스 크기를 그대로 둔다. 보인 뒤에 다시 맞춘다.
  world.app.resize();
  world.app.ticker.start();
  connect();
}

// 소리를 고를 때 견줄 지난 스냅샷과 들은 예고·효과다. 접속할 때마다(재접속 포함) 비워, 접속 뒤 첫 스냅샷은 소리 없이 기준으로만 받는다.
// 비우지 않으면 끊기기 전 스냅샷과 견줘 끊긴 동안 일어난 일의 소리가 한꺼번에 늦게 났다(PR #42 리뷰 8).
let soundBase: Snapshot | undefined;
let soundHeard = new Heard();
function connect() {
  if (!guest) return;
  soundBase = undefined;
  soundHeard = new Heard();
  window.clearTimeout(reconnectTimer);
  status('연결 중');
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
  socket = ws;
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'hello', room: guest!.room, token: guest!.token }));
    // 끊긴 동안 덧붙이기로 한 제보 내용을 보낸다. 서버는 메시지를 차례로 처리하므로 첫 스냅샷을 기다리지 않아도 이 대원의 글로 받는다.
    if (noteWaits && reportTick !== null) sendReportNote(reportTick, $<HTMLInputElement>('report-text').value);
  });
  ws.addEventListener('message', event => {
    if (socket !== ws) return;
    const message = JSON.parse(event.data);
    if (message.type === 'pong') {
      ping = Math.round(performance.now() - message.sent);
      // 서버는 차례로 답하므로, 제보 내용보다 나중에 보낸 ping의 답이 왔으면 그 내용의 답(거절 포함)은 이미 왔다. 더 쥐고 있지 않는다.
      if (sentNote && message.sent > sentNote.at) sentNote = undefined;
      return;
    }
    if (message.type === 'error' && sentNote && message.message === alreadyNotedText) { sentNote = undefined; toast(reportNotedNotice, false); return; }
    if (message.type === 'error') { deployRequested = false; yieldRequested = false; toast(message.message); updateUi(); return; }
    // 서버가 제보를 이 방의 기록에 남겼다. 방 코드와 틱을 알려 주면 그 순간을 그대로 다시 돌려 볼 수 있다.
    // 내용을 적을 입력란을 연다. 싸우는 중일 수 있으므로 키보드를 빼앗지 않도록 입력란으로 커서를 옮기지는 않는다.
    if (message.type === 'reported') {
      toast(`제보를 남겼습니다 · 방 ${guest?.room ?? ''} · ${message.tick}틱`, false);
      reportTick = message.tick;
      $('report-note').hidden = false;
      return;
    }
    if (message.type === 'reportNoted') { sentNote = undefined; toast(reportNotedNotice, false); return; }
    // 분대가 다음 작전을 시작했다(이슈 #46). 끝난 작전의 연결로만 오고, 방 코드만 담는다(분대 주소는 오지 않는다). 결과 화면의 버튼이 한 번 눌러 따라가게 한다.
    // 저절로 끌고 가지 않는다. 결과를 보던 사람이 장비를 바꾸거나 쉬어 갈 수 있다.
    if (message.type === 'next') {
      // room이 null이면 앞서 알린 작전이 끝났거나 사라졌다. 합류를 거둔다. 남겨 두면 끝난 작전의 합류를 눌러 409를 받았다(PR #48 11차 리뷰).
      if (message.room === null) { nextRoom = undefined; updateUi(); return; }
      const room = typeof message.room === 'string' ? normalizeRoomCode(message.room) : undefined;
      if (room !== undefined && room !== guest?.room) { nextRoom = room; updateUi(); }
      return;
    }
    if (message.type !== 'snapshot') return;
    if (message.version !== 6) { leave(); showLobbyError('서버와 클라이언트 버전이 다릅니다. 새로고침 후 다시 접속하세요.'); return; }
    // 벽은 바뀔 때만, 규칙과 맵은 접속 직후에만 온다. 빠진 값은 같은 방의 이전 스냅샷에서 이어 쓴다.
    const wire = message as SnapshotWire;
    const previous = snapshot?.room === wire.room ? snapshot : undefined;
    // 벽은 전체가 오거나, 받은 배열에서 바뀐 칸만 온다. 바뀐 칸은 같은 방의 이전 배열에 적용한다.
    let walls = wire.walls ?? previous?.walls;
    if (!wire.walls && wire.wallChanges && walls !== undefined) walls = applyWallChanges(walls, wire.wallChanges);
    const rules = wire.rules ?? previous?.rules, map = wire.map ?? previous?.map;
    // 서버는 실제로 보낼 때까지 다시 담으므로 처음 받은 스냅샷에는 모두 있다. 그래도 빠졌으면 다음 것을 기다린다.
    if (walls === undefined || rules === undefined || map === undefined) return;
    const wasAlive = me()?.state === 'alive';
    const wasEnded = previous?.phase === 'ended';
    // 자리가 모두 차서 구경하던 사람에게 자리가 났다고 알린다(이슈 #47). 먼저 투입하는 사람이 가지므로 바로 알 수 있어야 한다.
    const wasWatching = previous !== undefined && me()?.seat === 0 && previous.players.filter(member => member.seat > 0).length >= previous.seats;
    snapshot = { ...wire, walls, rules, map };
    if (previous === undefined) writeTab(connectedKey, memberKey(guest));
    // 방에 들어간 것이 확인됐다(그 방의 첫 스냅샷). 초대는 여기 한 곳에서 다 쓴 것으로 치운다. 초대받은 방이든, 초대를 두고 새로 만든 방이든,
    // 같은 방의 링크로 돌아간 방이든 같다. 그 전에 치우면, 복구 정보가 만료되어(1008) 들어가지 못했거나 그래픽 초기화에 실패해 로비로
    // 돌아왔을 때 받은 링크의 초대가 사라져 그 방에 들어갈 길이 없다(PR #31 리뷰 1·13). 화면을 그리기 전에 치워 방 코드가 보일 때 주소도 깨끗하다.
    if (invitedRoom !== undefined) showInvite();
    linkedSquad = undefined;
    const self = me();
    // 나갔던 대원으로 돌아왔다(enter). 투입하기 전이었으면 서버가 로비에서 고른 장비로 바꿨다(11차 리뷰 3). 투입한 대원의 장비는 바꾸지 못한다.
    if (returned && self) {
      returned = false;
      toast(self.hasDeployed || self.state !== 'waiting' ? '나갔던 대원으로 돌아왔습니다 · 장비는 그대로입니다' : '나갔던 대원으로 돌아왔습니다');
    }
    // 다시 붙었다. 서버의 재접속 유예도 다시 처음부터다.
    lostAt = undefined;
    if (me()?.state !== 'waiting') deployRequested = false;
    if (me()?.state !== 'waiting' || me()?.seat === 0) yieldRequested = false;
    // 서버 안내가 이미 "구경 중인 대원이 투입할 수 있습니다"를 알렸으면(양보, 나간 사람의 자리) 같은 일을 한 줄 더 띄우지 않는다. 알림은 세 줄까지다.
    // 서버 안내가 덧붙이지 않는 때(재접속 유예가 끝나 몸이 빠짐)에만 화면이 알린다(PR #53 2차 리뷰 4).
    const toldSeat = snapshot.notices.some(notice => notice.id > lastNotice && notice.text.includes(seatNoticeText));
    if (wasWatching && !toldSeat && snapshot.phase !== 'ended' && me()?.seat === 0 && snapshot.players.filter(member => member.seat > 0).length < snapshot.seats) {
      toast('투입 자리가 났습니다 · 먼저 투입하는 대원이 자리를 갖습니다', false);
    }
    // 서랍을 연 채 쓰러지거나 작전이 끝나면 서랍을 닫는다. 서랍이 투입 버튼이나 다음 작전 버튼을 덮으면 플레이어가 알아채기 어렵다.
    if (wasAlive && me()?.state !== 'alive') { releaseSkills(); closeMenu(); }
    // 작전이 끝나는 순간 한 번만 입력을 비운다. 끝난 뒤의 스냅샷마다 비울 필요는 없다.
    if (!wasEnded && snapshot.phase === 'ended') { clearInput(); closeMenu(); queuedPresses.length = 0; }
    sequence = Math.max(sequence, (me()?.ack ?? -1) + 1);
    status('분대 연결됨', true);
    world!.update(snapshot);
    updateUi();
    // 순번이 마지막으로 띄운 것보다 큰 안내를 모두 띄운다. 한 방송에 여러 개가 와도, 같은 틱에 같은 문구가 와도 빠뜨리지 않는다.
    // 방에 들어온 직후에는 지난 안내가 최대 여섯 개 함께 오므로 가장 최근 것만 띄운다.
    const fresh = snapshot.notices.filter(notice => notice.id > lastNotice);
    if (fresh.length > 0) {
      for (const notice of lastNotice === 0 ? fresh.slice(-1) : fresh) toast(notice.text, false);
      lastNotice = fresh[fresh.length - 1].id;
    }
    // 지난 스냅샷 뒤로 새로 일어난 일의 소리다. 같은 방의 이전 스냅샷이 없으면(접속 직후) 지난 일은 울리지 않는다. 게임 처리 맨 뒤에 둔다.
    // 소리를 내다 예외가 나도(Sound.play가 삼킨다) 안내와 기준 스냅샷은 이미 바뀌어 있다(PR #42 리뷰, ee96b62).
    const base = soundBase;
    soundBase = snapshot;
    for (const cue of snapshotCues(base, snapshot, soundHeard)) sound.play(cue);
  });
  ws.addEventListener('close', event => {
    if (socket !== ws || !guest) return;
    deployRequested = false;
    yieldRequested = false;
    clearInput();
    // 기다리던 누름은 서버에 닿아 시작했을 수도 있어 소리 없이 버린다(PR #42 리뷰, f6aa71e).
    queuedPresses.length = 0;
    // 초대 링크로 돌아가려던 방이면 로비가 그 방의 참가를 그대로 보인다(초대는 첫 스냅샷에서만 치운다).
    if (event.code === 1008) {
      // 끝난 방은 모두 끊긴 뒤 30초, 결과 화면이 열려 있어도 끝난 지 5분이면 지운다(서버 Room.EndedRoomGrace·EndedRoomLimit, 이슈 #50). 5분이면 서버가
      // 1000으로 닫고 다시 붙으려던 이 연결이 1008을 받는다. 결과 화면을 띄운 채 30초보다 오래 끊겼다 돌아온 연결도 여기로 온다. leave()가 받은
      // 다음 작전을 비우기 전에 붙잡아 로비에 남긴다. 남기지 않았을 때는 방 코드로 들어온 사람이 따라갈 길을 잃었다(PR #48 9차 리뷰 2).
      // 결과 화면에서 왔으면 끝난 작전의 방이 닫혔다고 알린다. 분대 주소로 들어온 사람은 로비의 분대 줄이 분대의 지금 작전을 보인다.
      const next = nextRoom;
      const squad = squadRoom?.room === guest.room ? squadRoom.squad : undefined;
      const invited = invitedRoom !== undefined;
      const ended = snapshot?.room === guest.room && snapshot.phase === 'ended';
      leave();
      const kept = keepNext(next, squad);
      // 끝난 방에서 받아 둔 다음 작전이 없으면 할 일은 덧붙이지 않는다. 로비의 주된 버튼이 이미 그것이다(분대 주소로 들어온 사람에게는 분대의
      // 지금 작전에 참가하거나 새로 시작, 방 코드로 들어온 사람에게는 새 작전 시작). "새 작전에 참가해 주세요"는 분대의 작전이 있을 때 틀린 말이다.
      if (ended) showLobbyError(kept ? '끝난 작전의 방이 닫혔습니다. 다음 작전에 참가해 주세요.' : '끝난 작전의 방이 닫혔습니다.');
      else showLobbyError(kept ? '참가 정보가 만료되었습니다. 다음 작전에 참가해 주세요.' : invited ? '참가 정보가 만료되었습니다. 다시 참가해 주세요.' : '참가 정보가 만료되었습니다. 새 작전에 참가해 주세요.');
      return;
    }
    if (event.code === 4001) { leave(); showLobbyError('같은 대원이 다른 창에서 접속했습니다. 이 창에서는 별도 대원으로 참가할 수 있습니다.'); return; }
    status('재접속 중');
    // 답을 받지 못한 제보 내용은 닿았는지 알 수 없다. 입력란에 되살려 두고 다시 연결되면 보낸다.
    if (sentNote) waitToSendNote(sentNote.tick, sentNote.text);
    if (lostAt === undefined) lostAt = Date.now();
    // 결과 화면에서는 이어질 임무가 없다. 끝난 방이 닫히면(끝난 지 5분, 이슈 #50) 서버가 1000으로 닫아 이 알림 뒤에 1008로 로비에 간다.
    toast(snapshot?.room === guest.room && snapshot.phase === 'ended' ? '연결을 복구하고 있습니다.' : '연결을 복구하고 있습니다. 캐릭터와 임무는 계속 진행됩니다.');
    reconnectTimer = window.setTimeout(connect, 1500);
  });
}

// 터치 화면의 서랍을 열고 닫는다. 서랍 상태는 여기 한 곳에서 바꾼다. 미니맵은 서랍보다 위에 그려지므로 서랍이 열린 동안 숨는다.
// 미니맵이 보이는지는 World가 정하므로 서랍 상태를 알린다. 열 때는 다음 프레임을 기다리지 않고 바로 숨겨, 서랍 위에 한 프레임 남지 않게 한다.
function setMenu(open: boolean) {
  document.body.classList.toggle('menu-open', open);
  if (!world) return;
  world.menuOpen = open;
  if (open) world.minimap?.show(false);
}
function closeMenu() { setMenu(false); }

// 전체 지도를 켜고 끈다. 그래픽을 준비하는 사이에 누른 것은 적어 두었다가 준비가 끝나면 World에 전한다(showOperation).
let overviewAwaits = false;
function toggleOverview() {
  if (world) world.overview = !world.overview; else overviewAwaits = !overviewAwaits;
}

// 임무 목표 수다. 합의한 임무 규칙(docs/requirements.md)이 시설 3곳 파괴, 선택 보급품 2개 회수이고, 생성기(MissionGenerator.FacilityCount)와
// 서버의 시작 안내도 같은 수를 쓴다. 스냅샷에는 분대가 본 시설과 보급만 오므로 s.facilities.length로는 전체 수를 알 수 없다.
const facilityGoal = 3, supplyGoal = 2;

// 탈출 확보 시간(초)이다. 옆 패널과 작은 임무 진행이 같은 값을 보인다. 정수로 내리므로 20초를 채우기 전에 20이 보이지 않는다.
// 소수 한 자리를 보이면 작은 탈출 상자가 넓어져, 폭 533px 휴대폰 가로 화면에서 위쪽 줄이 두 줄로 꺾이고 오른쪽 위 기술 버튼을 덮었다.
const extractSeconds = (progress: number) => Math.floor(progress);

// 내용이 같으면 다시 쓰지 않는다. updateUi는 스냅샷마다(초당 10번) 불리는데, innerHTML을 다시 쓰면 요소를 지우고 새로 만들어
// 레이아웃과 스타일을 다시 계산한다. 버튼 안이면 클릭도 사라진다(아래 setText). 마지막으로 쓴 HTML을 기억해 견주므로, 이 id의 내용을
// 다른 길로 바꾸면 기억을 지운다(leave의 firstTexts).
const markup = new Map<string, string>();
function setMarkup(id: string, html: string) {
  if (markup.get(id) === html) return;
  markup.set(id, html);
  $(id).innerHTML = html;
}
// 글자가 바뀔 때만 쓴다. 같은 글자여도 textContent를 쓰면 글자 노드가 새로 바뀐다. WebKit은 누른 대상(옛 글자 노드)이 뗄 때 문서에
// 없으면 click을 보내지 않아, 스냅샷이 누름과 뗌 사이에 오면 투입 버튼을 눌러도 아무 일이 없었다(이슈 #52. 2026-12-11 Playwright WebKit으로
// 30~130ms씩 40번 눌러 5~6번만 click, 엔진마다 잰 값은 .claude/rules/client-main.md). 지금 화면의 글자와 견주므로 다른 길로 바꾼 글자도 따른다. updateUi의 글자는 모두 이것으로 쓴다.
function setText(target: string | Element, text: string) {
  const element = typeof target === 'string' ? $(target) : target;
  if (element.textContent !== text) element.textContent = text;
}

// 초대 링크로 들어온 로비는 그 방의 참가를 앞세운다. 참가 버튼이 주된 버튼이 되어 방 코드를 보이고, 새 작전 시작은 보조 버튼이 된다.
// 방 코드 입력란은 숨기고(코드는 버튼에 적힌다) 값만 채워 둔다. 초대받았는지는 여기서 한 번 정하고(invited), 버튼의 모양·글·차례를
// 모두 여기서 바꾼다. style.css의 .invited는 숨길 글과 버튼의 폭·크기만 맞춘다.
// 링크를 열자마자 참가시키지는 않는다. 호출명과 장비는 로비에서 고르고, 휴대폰의 전체 화면은 누름 안에서만 켤 수 있으며,
// 링크를 그냥 열어 본 사람이 네 자리뿐인 분대의 한 자리를 차지하면 안 된다.
// room 없이 부르면 평소 로비로 되돌리고 주소에서도 초대를 뺀다. 그 방의 첫 스냅샷을 받았거나, 그 방에 들어갈 수 없다는 답을 받았을 때다.
function showInvite(room?: string) {
  const invited = room !== undefined;
  invitedRoom = room;
  $('lobby').classList.toggle('invited', invited);
  const join = $('join'), create = $('create'), joinRow = join.parentElement!;
  join.className = invited ? 'primary' : 'secondary';
  create.className = invited ? 'secondary' : 'primary';
  // 방 코드는 주소에서 온 글이다. 모양을 거른 값만 오지만 그 검사에 기대지 않고 이스케이프한다(PR #31 리뷰 11).
  join.innerHTML = invited ? `${escape(room)} 방에 참가 <span>↗</span>` : '참가';
  document.querySelectorAll('.invite-code').forEach(holder => { holder.textContent = room ?? ''; });
  // 주된 버튼을 앞에 둔다. 평소에는 새 작전 시작, 초대받았으면 참가 줄이다. 화면의 자리만 CSS(order)로 바꾸면 Tab과 화면 읽기
  // 프로그램은 DOM 차례를 따라, 아래에 있는 보조 버튼에 먼저 간다(PR #31 리뷰 6). PC 로비는 둘 사이에 구분선이 있어 두 요소의 자리를 맞바꾼다.
  if (invited) placeBefore(joinRow, create);
  else placeBefore(create, joinRow);
  if (invited) $<HTMLInputElement>('room-input').value = room;
  else if (new URLSearchParams(location.search).has('room')) history.replaceState(history.state, '', withoutInvite(location.href));
}

// first가 second보다 앞에 오도록 두 요소의 자리를 맞바꾼다. 이미 그 차례면 그대로 둔다.
function placeBefore(first: Element, second: Element) {
  if (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) return;
  const mark = document.createComment('');
  first.replaceWith(mark);
  second.replaceWith(first);
  mark.replaceWith(second);
}

function leave() {
  queuedPresses.length = 0;
  guest = undefined; snapshot = undefined; lastNotice = 0; sequence = 0; pressSequence.fill(-1);
  // 투입 답을 기다리던 표시도 되돌린다. 옛 연결의 처리기는 나간 뒤에는 돌지 않으므로, 여기서 되돌리지 않으면 다음 작전의 투입 버튼이 잠긴다.
  deployRequested = false;
  yieldRequested = false;
  closeReportNote();
  sentNote = undefined;
  removeTab(guestKey);
  // 훈련 상태도 비운다. 다음 방이 훈련이면 enter가 다시 정한다.
  tutorialRoom = undefined; tutorialHurts = undefined; tutorialSupplied = false; tutorialHurtUntil = 0; drillKinds.clear();
  $('tutorial-live').textContent = '';
  removeTab(tutorialRoomKey);
  // 분대의 방이었다는 표시와 받은 다음 작전도 비운다. 분대의 작전은 방금 바뀌었을 수 있으니(내가 나가 아무도 없게 됨) 다시 물을 때까지 모른다.
  squadRoom = undefined; nextRoom = undefined; squadOp = undefined; lostAt = undefined; returned = false;
  removeTab(squadRoomKey);
  $('result-next').hidden = true; $('result-lobby').hidden = true;
  window.clearTimeout(reconnectTimer);
  // 작전 화면을 일부러 떠난다고 서버에 알린 뒤 닫는다. 서버는 이 알림을 받은 대원만 떠난 것으로 친다. 연결이 끊긴 것만으로 떠난 것으로 치면
  // 망이 바뀌어 잠깐 끊긴 대원의 작전을 다른 분대원이 새 작전으로 바꿔 분대가 갈라졌다(PR #48 3차 리뷰 2).
  send({ type: 'leave' });
  socket?.close(); socket = undefined;
  // 손가락 상태를 다음 작전으로 넘기지 않는다. 터치 조작도 숨긴다. 다음 방의 첫 스냅샷이 오기 전에는 updateUi가 돌지 않아 지난 작전의 버튼이 남는다.
  releaseStick(); releaseTouchSkills();
  clearInput();
  // 지난 방의 지도와 미니맵을 비운다(World.reset). 비우지 않으면 다음 방의 첫 스냅샷이 오기 전에 지난 방이 그려진다.
  // 미니맵이 숨으므로 알림도 제자리로 돌아온다.
  if (world) { world.app.ticker.stop(); world.reset(); }
  overviewAwaits = false;
  $('operation').hidden = true; $('lobby').hidden = false; $('welcome').hidden = true; $('result').hidden = true; $('touch-controls').hidden = true;
  resultAction = undefined;
  lobbyHeldUntil = performance.now() + lobbyHoldMilliseconds;
  holdLobby();
  window.setTimeout(holdLobby, lobbyHoldMilliseconds + 10);
  // 지난 방의 HUD도 치운다. 다음 방의 첫 스냅샷이 오기 전에는 updateUi가 돌지 않는다. 지도 위에 뜨는 체력·마나 상자와 투입 안내는
  // 숨겨 두고(첫 스냅샷이 올 때 updateUi가 다시 보인다), 초대 코드·명단·임무 수 같은 글자는 처음 값으로 되돌린다.
  $('combat-hud').hidden = true; $('deploy-panel').hidden = true;
  // setMarkup의 기억도 지운다. 남기면 다음 방이 지난 방과 같은 HTML을 쓸 때(결과 카드의 같은 버튼 글) 되돌린 처음 값이 그대로 남는다.
  for (const [id, html] of firstTexts) {
    markup.delete(id);
    $(id).innerHTML = html;
  }
  $('extract-progress').style.width = '0%';
  // 작은 임무 진행도 비운다. 다음 방의 첫 스냅샷이 오기 전에는 updateUi가 돌지 않아, 비우지 않으면 지난 작전의 진행이 보인다.
  for (const id of ['mission-mini', 'touch-mission', 'touch-extract', 'tutorial-guide']) setMarkup(id, '');
  $('tutorial-guide').hidden = true;
  document.body.classList.remove('operating', 'ended', 'skills-on', 'tutorial');
  // 지난 방의 알림도 비운다. 로비에서는 작전 화면과 함께 숨을 뿐이라, 곧 다른 방에 들어가면 그 방의 일처럼 보였다(이슈 #66). 방에 들어가며 띄우는
  // 알림(enter의 "있던 방으로 돌아왔습니다", "분대가 옮겨 간 작전" 등)은 나간 뒤에 띄우므로 지워지지 않는다.
  toastLines.length = 0;
  renderToast();
  setMenu(false);
  document.documentElement.classList.remove('touch-operating');
  status('투입 대기');
  void refreshSquad(squadAfterLeave);
}
// 방에서 나온 뒤 분대 상태를 묻기까지 기다리는 시간이다. 서버가 내 연결이 끊긴 것을 반영하기 전에 물으면 내가 아직 그 작전에 있는 것으로 보여,
// 혼자 하던 작전에서 나와도 로비가 "분대 작전에 참가"를 보인다. 연결을 닫는 데는 같은 기계에서 수 ms, 먼 서버에서도 왕복 한두 번이다.
const squadAfterLeave = 500;

// 이기는 손이다. 상성은 타격 < 방어 < 잡기 < 타격이다(서버의 Affinity.Beats).
const winningKind: Record<Exclude<Affinity, 'none'>, Exclude<Affinity, 'none'>> = { strike: 'block', block: 'channel', channel: 'strike' };
// 안내의 손 그림은 종류마다 한 번 만들어 다시 쓴다. handIcon은 부를 때마다 마스크 id가 달라, 그대로 쓰면 같은 안내도 스냅샷마다 글이 달라져
// 다시 쓰지 않는 확인(setMarkup)이 듣지 않았다(PR #41 리뷰 4). 한 안내에는 한 종류의 손이 한 번씩만 나와 id가 겹치지 않는다.
const guideHands = new Map<Affinity, string>();
const guideHand = (kind: Affinity) => {
  if (!guideHands.has(kind)) guideHands.set(kind, handIcon(kind));
  return guideHands.get(kind)!;
};
const kindMark = (kind: Exclude<Affinity, 'none'>) => `<span class="skill-${kind}">${guideHand(kind)}${affinityNames[kind]}</span>`;
// 그 종류의 기술을 내는 내 칸과 누를 것이다. 종류 칸(1~3번)은 칸마다 종류가 정해져 있다(loadout.ts의 kindSlots). 터치 화면은 버튼 이름이다.
function answerMark(p: Player, kind: Exclude<Affinity, 'none'>) {
  const slot = kindSlots.findIndex(entry => entry.kind === kind) + 1;
  const name = `<span class="skill-${kind}">${guideHand(kind)}${skillNames[p.slots[slot - 1]]}</span>`;
  return touchMode ? `<em>${name}</em> 버튼` : `<em>${name}</em> <kbd>${slotKeys(slot)}</kbd>`;
}
// 훈련 병사는 셋이다(서버의 MissionLayout.CreateTutorial). 분대가 쓰러뜨린 수로 단계를 정한다. 병사는 시야에 들어와야 스냅샷에 오므로
// 남은 병사 수로는 알 수 없다.
const tutorialDrills = 3;

// 훈련 중 지도 위의 안내다. 단계는 넷이고 스냅샷의 상태로 정한다. 투입(살아 있지 않음) → 이동과 보급(마나 없음) → 받아치기(병사 셋)
// → 탈출. 받아치기 단계에서는 가장 가까운 병사가 예고한 손과 그것을 이기는 내 칸을 기기에 맞춰 알린다(PC는 키, 터치 화면은 버튼 이름).
// 터치 화면은 자리가 좁아(가장 좁은 가로 화면에서 폭 180px 안팎) 줄을 줄인다.
// html은 안내 상자에 그릴 글, say는 화면 읽기 프로그램에 읽어 줄 글이다. say에는 0.1초마다 바뀌는 수(투입 초읽기, 탈출 초, 보급 대기 초)를
// 넣지 않는다. 안내 상자를 live 영역으로 두었을 때 스냅샷마다 다시 읽혔다(PR #41 리뷰 4).
// 안내 상자의 HTML을 읽을 글로 바꾼다. 태그를 지우고 엔티티를 글자로 되돌린다. 키 이름은 escape한 HTML이라, 태그만 지웠을 때는 AZERTY의 &(숫자 1
// 자리)를 "&amp;"로, '를 "&#39;"로 읽었다(PR #45 셋째 리뷰 3). template의 내용은 문서에 붙지 않아 그림을 불러오거나 스크립트를 돌리지 않는다.
const plain = (html: string) => {
  const box = document.createElement('template');
  box.innerHTML = html;
  return (box.content.textContent ?? '').replace(/\s+/g, ' ').trim();
};
function tutorialGuide(s: Snapshot, p: Player): { html: string; say: string } {
  const kills = s.players.reduce((sum, member) => sum + member.kills, 0);
  // 막 체력을 잃었으면 그 까닭을 보인다. 받아치기 단계에서는 늘 있는 손해 줄을 이 줄로 바꾸고, 다른 단계에서는 덧붙인다. 덧붙이는 단계는
  // 줄이 하나뿐이도록 둔다(보급 단계는 아래에서 줄을 바꾼다).
  const hurt = performance.now() < tutorialHurtUntil ? '<strong>체력을 잃었습니다</strong> · 지거나 비기거나 늦으면 맞습니다.' : '';
  const step = (n: number, title: string, lines: string[], say: string[]) => {
    const shown = hurt && n !== 3 ? [...lines, hurt] : lines;
    return {
      html: `<span class="guide-step">훈련 ${n} / 4</span><b>${title}</b>${shown.map(line => `<p${line === hurt ? ' class="guide-alert"' : ''}>${line}</p>`).join('')}`,
      say: [`훈련 ${n} / 4 ${title}`, ...say, ...(hurt ? [plain(hurt)] : [])].join('. '),
    };
  };
  if (p.state !== 'alive') {
    // 지도에서 다른 자리를 골라 투입할 수도 있으므로 "캠프에" 내린다고 하지 않는다(PR #41 리뷰 6).
    if (p.state === 'deploying') return step(1, '투입', [`${p.deploy.toFixed(1)}초 뒤 고른 자리에 내립니다.`], ['곧 고른 자리에 내립니다']);
    const line = p.hasDeployed ? '쓰러졌습니다. 캠프를 골라 다시 투입하세요.' : '아래의 <em>캠프 선택</em>을 누르고 <em>투입</em>을 누르세요.';
    return step(1, '투입', [line], [plain(line)]);
  }
  if (kills >= tutorialDrills) {
    const ext = s.extraction;
    const goal = ext ? `탈출 지점 안에서 ${ext.duration}초 버티면 훈련이 끝납니다` : '오른쪽 끝으로 가면 탈출 지점이 보입니다.';
    return step(4, '탈출', [ext ? `${goal} · <em>${extractSeconds(ext.progress)}초</em>` : goal, ...(touchMode ? [] : ['실전에서는 적 시설 셋을 부숴야 탈출이 열립니다.'])], [goal]);
  }
  // 걷는 키 뒤의 조사는 마지막(오른쪽으로 걷기) 키 이름의 받침으로 고른다(withRo, PR #45 재리뷰 4).
  const walk = touchMode ? '화면 왼쪽 아래를 누른 채 끌면 걷습니다.'
    : `${moveActions.map(action => `<kbd>${escape(firstKey(action))}</kbd>`).join('')}${ro(firstKey('right'))} 걷습니다.`;
  // 읽어 줄 글의 걷는 키는 조작 안내처럼 moveText로 쓴다. 한 글자가 아닌 이름을 빈칸으로 띄운다. 안내 상자의 <kbd>를 그대로 지우면
  // "Num 8Num 4Num 5Num 6으로 걷습니다"처럼 붙어 읽혔다(PR #45 넷째 리뷰 3).
  const walkSay = touchMode ? walk : `${moveText()}${ro(firstKey('right'))} 걷습니다.`;
  if (p.mana < 1) {
    // 기술마다 드는 마나는 터치 화면에서 빼고 알린다. 기술 버튼마다 적혀 있고, 가장 작은 세로 화면(320×568)에서 한 줄 길면 대원을 덮었다.
    // 다시 채울 때는 캠프 상자의 대기(같은 대원은 18초)와 남은 횟수를 알린다. 상자가 비었는데 "다시 채우세요"만 되풀이하지 않는다(PR #41 리뷰 2).
    // 안내는 피격 줄을 더해도 두 줄까지다. 처음 채우기 전에는 걷기 줄과 상자 줄이고, 막 맞았으면 걷기 줄 대신 피격 줄이다. 한 번 채운
    // 뒤에는 걷기 줄을 빼고 제목을 "마나를 다 썼습니다"로 바꿔 상자 줄 하나만 둔다. 걷기·상자·피격 세 줄이거나 상자 줄이 두 줄로 꺾이면
    // 가장 작은 세로 화면(320×568)에서 한글·CI 실행기 글꼴로 대원을 덮었다(PR #41 재리뷰 가).
    if (!tutorialSupplied) {
      const supply = `캠프 옆 청록색 보급 상자에 닿으면 마나가 찹니다.${touchMode ? '' : ' 기술마다 마나 1을 씁니다.'}`;
      return step(2, '이동과 보급', hurt ? [supply] : [walk, supply], [walkSay, plain(supply)]);
    }
    const camp = s.supplies.find(supply => supply.kind === 'camp');
    let line = '캠프 보급 상자에서 다시 채우세요.';
    let say = line;
    if (camp && camp.uses <= 0) line = say = '보급 상자를 다 썼습니다. 훈련을 다시 시작하세요.';
    else if (camp && camp.cooldown > 0) {
      line = `보급 상자는 <em>${Math.ceil(camp.cooldown)}초</em> 뒤 다시 쓸 수 있습니다.`;
      say = '보급 상자를 다시 쓸 수 있을 때까지 기다리세요.';
    }
    return step(2, '마나를 다 썼습니다', [line], [say]);
  }
  // 가장 가까운 병사다. 시야(410) 안의 병사만 스냅샷에 온다.
  let near: Snapshot['enemies'][number] | undefined;
  let nearest = Infinity;
  for (const enemy of s.enemies) {
    const distance = Math.hypot(enemy.x - p.x, enemy.y - p.y);
    if (distance < nearest) { nearest = distance; near = enemy; }
  }
  const kind = near ? drillKinds.get(near.id) : undefined;
  const cue = !near ? '오른쪽으로 걸어 병사에게 다가가세요.'
    : kind === undefined || kind === 'none' ? '다가가면 병사가 손을 예고합니다.'
    : `${kindMark(kind)} 예고 → ${answerMark(p, winningKind[kind])}`;
  const penalty = hurt || '지면 나만, 비기면 서로 체력 1을 잃습니다.';
  return step(3, `이기는 손으로 받아치기 · ${kills}/${tutorialDrills}`, touchMode ? [cue, penalty] : [cue, '예고 장판 안에서 누르면 그 순간 쓰러집니다.', penalty], [plain(cue)]);
}

// 훈련 중 스냅샷마다 부른다. 병사가 예고한 손과 마나를 채웠는지를 적고, 맞았으면 안내에 까닭을 3.5초 보인 뒤 안내를 고친다.
// 화면 읽기 프로그램에 읽어 줄 글은 따로 두고(#tutorial-live), 글이 바뀔 때만 고친다.
function updateTutorial(s: Snapshot, p: Player) {
  for (const enemy of s.enemies) if (enemy.action && enemy.action.kind !== 'none') drillKinds.set(enemy.id, enemy.action.kind);
  const alive = p.state === 'alive';
  if (alive && p.mana > 0) tutorialSupplied = true;
  // 쓰러뜨린 한 방은 알리지 않지만 센 수는 살아 있지 않을 때도 이어 적는다. 적지 않으면 다시 투입해 내린 순간 막 맞은 것이 된다.
  const hurts = s.hurtCount ?? 0;
  if (alive && tutorialHurts !== undefined && hurts > tutorialHurts) tutorialHurtUntil = performance.now() + 3500;
  tutorialHurts = hurts;
  const guide = tutorialGuide(s, p);
  setMarkup('tutorial-guide', guide.html);
  if ($('tutorial-live').textContent !== guide.say) $('tutorial-live').textContent = guide.say;
}

function updateUi() {
  const s = snapshot, p = me();
  if (!s || !p) return;
  const alive = p.state === 'alive', ended = s.phase === 'ended';
  // 이 탭이 튜토리얼로 만든 방이다. 임무 HUD(시설·보급품·초대) 대신 훈련 안내를 보인다(style.css의 body.tutorial).
  const tutorial = tutorialRoom !== undefined && s.room === tutorialRoom;
  document.body.classList.toggle('tutorial', tutorial);
  setText('op-kicker', tutorial ? 'TRAINING' : firstTexts.get('op-kicker')!);
  setText('op-title', tutorial ? '훈련장' : firstTexts.get('op-title')!);
  $('tutorial-guide').hidden = !tutorial || ended;
  if (tutorial && !ended) updateTutorial(s, p);
  // 터치 화면의 훈련 안내는 미니맵 자리에 놓인다(style.css). 미니맵이 보이는지는 World가 정하므로 알린다.
  if (world) world.minimapYielded = tutorial && touchMode;
  setText('room-code', s.room);
  setText('mission-state', ended ? '작전 종료' : s.phase === 'active' ? '진행 중' : '투입 대기');
  setText('elapsed', time(s.elapsed));
  // 작은 임무 진행이다. 옆 패널이 보이지 않을 때만 보인다(style.css). 폭 760px 이하의 PC 창은 경과 시간 옆(#mission-mini)에 둔다.
  // 터치 화면은 시설·보급품을 메뉴 버튼 아래(#touch-mission)에, 탈출을 경과 시간 아래(#touch-extract)에 나눠 둔다.
  // 가로 화면에서는 체력·마나 상자가 두 상자보다 키가 커서 그 아래가 비어 있으므로, 나눠 두면 위쪽 줄이 높아지지 않는다.
  const destroyed = s.facilities.filter(f => f.hp <= 0).length;
  const collected = s.supplies.filter(f => f.objective && f.collected).length;
  const ext = s.extraction;
  // 탈출은 주목표(시설 파괴)를 이룬 뒤에만 보인다. 그 전에는 탈출 지점을 찾았는지가 쓸모없는 정보다(2026-11-08 사용자).
  // 탈출 지점이 보이면 서버가 보낸 unlocked(주목표 완료)로 정한다. 옆 패널도 이 값을 쓴다. 보이지 않으면 그 값이 오지 않으므로
  // 부순 시설 수로 정한다. 시설은 사선이 열린 대원만 부술 수 있어, 부순 시설은 분대가 본 시설로 스냅샷에 온다.
  // 주목표를 이뤘는데 아직 못 찾았으면 찾으라고 알리고, 찾은 뒤에는 확보한 시간을 옆 패널과 같은 값으로 보인다.
  const primaryDone = ext ? ext.unlocked : destroyed >= facilityGoal;
  // 단위(초)는 숫자 밖에 이름과 같은 작은 글자로 붙인다. 그러면 탈출 상자가 같은 글꼴의 "경과 00:00" 상자보다 늘 좁아, 경과 시간
  // 아래에 두어도 오른쪽 묶음이 넓어지지 않는다. 숫자 안에 넣었을 때는 한글 글꼴에서 1px, CI 실행기의 글꼴에서 2px 넓었다.
  const item = (text: string, count: string, done: boolean, unit = '') => `<span class="mission-item${done ? ' done' : ''}">${text}${count ? ` <b>${count}</b>${unit}` : ''}</span>`;
  const objectives = item('시설', `${destroyed}/${facilityGoal}`, destroyed >= facilityGoal) + item('보급품', `${collected}/${supplyGoal}`, collected >= supplyGoal);
  const extraction = !primaryDone ? ''
    : ext ? item('탈출', `${extractSeconds(ext.progress)}/${ext.duration}`, false, '초') : item('탈출 지점 찾기', '', false);
  // 훈련장에는 시설과 보급품이 없다. 탈출은 안내가 알린다.
  setMarkup('mission-mini', tutorial ? '' : objectives + extraction);
  setMarkup('touch-mission', tutorial ? '' : objectives);
  setMarkup('touch-extract', tutorial ? '' : extraction);
  setText('primary-count', `${destroyed}/${facilityGoal}`);
  setText('secondary-count', `${collected}/${supplyGoal}`);
  // 시설과 탈출 지점은 분대가 본 것만 온다. 아직 찾지 못한 시설은 자리만 표시한다.
  setMarkup('facility-list', s.facilities.map(f => `<span class="${f.hp <= 0 ? 'done' : ''}">${f.hp <= 0 ? '✓' : '◇'} 0${f.id}</span>`).join('')
    + '<span class="unknown">? 미발견</span>'.repeat(Math.max(0, facilityGoal - s.facilities.length)));
  setText('extract-note', !ext ? '탈출 지점 미발견 · 지도를 탐색하세요'
    : ext.unlocked ? `구역 안에서 ${ext.duration}초 확보 · ${extractSeconds(ext.progress)}초` : '주목표 완료 후 활성화');
  $('extract-progress').style.width = ext ? `${Math.min(100, 100 * ext.progress / ext.duration)}%` : '0%';
  // 자리를 가진 대원을 자리 번호 차례로 먼저 적고(번호와 색이 자리를 따른다), 자리 없는 사람을 뒤에 적는다. 자리가 모두 찼으면 자리 없는
  // 사람은 구경하는 사람이라 흐리게 묶는다(이슈 #47). 자리가 남아 있으면 지금처럼 투입 대기다.
  const seats = seatCount(s.players.length, s.players.filter(member => member.seat > 0).length, s.seats);
  setText('team-count', `${seats.squad} / ${s.seats}${seats.watching > 0 ? ` · 구경 ${seats.watching}` : ''}`);
  const seatedFirst = [...s.players.filter(member => member.seat > 0).sort((a, b) => a.seat - b.seat), ...s.players.filter(member => member.seat === 0)];
  setMarkup('roster', seatedFirst.map(member => {
    const watching = member.seat === 0 && seats.full;
    const number = member.seat > 0 ? `<span class="member-number color-${(member.seat - 1) % 4}">0${member.seat}</span>` : '<span class="member-number">—</span>';
    const state = !member.connected ? '연결 끊김' : member.state === 'alive' ? `${Math.ceil(member.hp)} HP` : member.state === 'deploying' ? `투입까지 ${member.deploy.toFixed(1)}초`
      : watching ? '구경 · 자리가 나면 투입' : member.seat > 0 && member.hasDeployed ? '증원 대기' : '투입 대기';
    return `<div class="member ${member.id === s.you ? 'self' : ''}${watching ? ' watching' : ''}">${number}<div><b>${escape(member.name)}${member.id === s.you ? ' <small>나</small>' : ''}</b><span>${state}</span><span class="roster-loadout">마나 ${member.mana}/${member.maxMana} · ${loadoutText(member.slots)}</span></div><i class="${member.state === 'alive' ? 'alive-dot' : ''}"></i></div>`;
  }).join(''));
  $('deploy-panel').hidden = alive || ended;
  $('combat-hud').hidden = !alive || ended;
  setText('view-label', alive ? '분대 공유 시야 / SECTOR 07' : '전술 지도 / 투입 위치 선택');
  setText('controls', alive
    ? `${moveText()} 이동 · ${firstKey('slot1')} 타격 · ${firstKey('slot2')} 받아치기 · ${firstKey('slot3')} 잡기 · ${firstKey('slot4')} 자유 슬롯 · ${firstKey('map')} 지도`
    : '클릭 위치 선택 · 캠프는 권장 투입 지점');
  if (!alive && !ended) {
    const preparing = p.state === 'deploying';
    // 자리 없이 구경하는 중이다(자리가 모두 참). 투입 버튼을 막고 까닭을 적는다. 위치는 미리 골라 둘 수 있다(자리가 나면 바로 누르도록).
    const watching = p.seat === 0 && seats.full;
    // 쓰러져 다시 투입을 기다리는 동안 자리를 내놓을 수 있다. 투입 중(5초를 세는 중)이나 투입을 보낸 뒤에는 내놓지 못한다.
    // 자리 없는 사람(구경하는 사람)이 없으면 받을 사람이 없으므로 버튼을 보이지 않는다. 둘이 하는 작전이나 훈련장에서 캠프 선택 옆에 쓸 일 없는
    // 버튼이 서 있으면 잘못 누르기 쉽다(PR #53 리뷰 nit 1). 서버는 구경하는 사람이 없어도 받는다(서드파티 클라이언트, 곧 들어올 사람).
    const watched = s.players.some(member => member.seat === 0);
    const canYield = p.seat > 0 && p.state === 'waiting' && !deployRequested && !yieldRequested && watched;
    setText('deploy-kicker', preparing ? 'DEPLOYMENT IN PROGRESS' : watching ? 'SPECTATING' : p.hasDeployed && p.seat > 0 ? 'REINFORCEMENT' : 'READY TO DEPLOY');
    setText('deploy-title', preparing ? `${p.deploy.toFixed(1)}초 후 투입합니다` : watching ? '투입 자리가 모두 찼습니다' : p.hasDeployed && p.seat > 0 ? '증원할 위치를 선택하세요' : '투입할 위치를 선택하세요');
    setText('deploy-description', preparing ? '투입이 완료될 때까지 해당 위치의 시야는 열리지 않습니다.'
      : watching ? `분대가 본 것을 함께 봅니다. 자리를 가진 대원이 쓰러져 자리를 양보하거나 작전에서 나가면 먼저 투입하는 사람이 그 자리를 갖습니다.`
      : canYield ? `분대가 본 곳의 빈 지면을 ${pick}. 구경하는 대원에게 자리를 양보할 수도 있습니다.`
      : `분대가 본 곳의 빈 지면을 ${pick}. 지금 보이지 않는 곳의 안전은 보장되지 않습니다.`);
    $<HTMLButtonElement>('camp').disabled = preparing;
    $('yield').hidden = !canYield;
    $<HTMLButtonElement>('deploy').disabled = preparing || deployRequested || watching || !world?.landing;
    setText('deploy', preparing || deployRequested ? '투입 준비 중…' : watching ? '자리 없음' : world?.landing ? '5초 후 투입 ↗' : '위치 선택 필요');
  }
  if (alive) {
    setText('my-name', p.name);
    setText('hp', Math.ceil(p.hp).toString()); setText('max-hp', `/ ${p.maxHp} HP`);
    $('health-fill').style.width = `${100 * p.hp / p.maxHp}%`;
    $('health-fill').classList.toggle('low', p.hp < p.maxHp * .3);
    setText('mana', p.mana.toString());
    setText('max-mana', `/ ${p.maxMana}`);
    $('mana-fill').style.width = `${100 * p.mana / p.maxMana}%`;
    const current = p.actions.at(-1);
    // 기술 칸에 적는 지금 단계다. 기운이 도는 동안, 장판이 깔린 동안(받아치기의 반격은 상성이 없어 따로 적는다), 그 뒤의 회복이다.
    // 대시는 기운도 장판도 없이 처음부터 끝까지 움직인다.
    const phaseText = !current ? '준비' : current.phase === 'dash' ? '이동' : current.phase === 'aura' ? '기운' : current.phase === 'recovery' ? '후딜레이' : current.kind === 'none' ? '일반 반격' : '장판';
    // 기술 칸 하나의 표시다. 기술 막대와 터치 기술 버튼이 같은 규칙을 쓴다.
    const slotView = (slot: number) => {
      const skill = p.slots[slot - 1];
      const definition = s.rules.skills.find(d => d.id === skill)!;
      const active = current?.slot === slot && current.endsAt > s.now;
      return { name: skillNames[skill], kind: definition.kind, active, empty: p.mana < definition.mana, note: active ? phaseText : `마나 ${definition.mana}` };
    };
    // 터치 화면에서는 기술 막대를 숨기고 기술 버튼이 그 일을 한다. 보이는 쪽만 갱신한다.
    if (touchMode) {
      for (const button of document.querySelectorAll<HTMLButtonElement>('.touch-skill')) {
        const slot = Number(button.dataset.slot);
        const view = slotView(slot);
        button.className = `touch-skill skill-${view.kind}${touchedSlots().has(slot) ? ' held' : ''}${view.empty ? ' empty' : ''}${view.active ? ' active' : ''}`;
        setText(button.querySelector('b')!, view.name);
        setText(button.querySelector('small')!, view.note);
        showHand(button.querySelector<HTMLElement>('.hand')!, view.kind);
      }
    } else {
      const busy = Math.max(0, Math.min(1, p.busy / (current ? s.rules.skills.find(d => d.id === current.skill)!.duration : 1)));
      // 터치 버튼처럼 칸은 한 번만 만들어 두고, 클래스와 글자, 진행 막대 폭만 고친다.
      for (const element of document.querySelectorAll<HTMLElement>('.skill-slot')) {
        const view = slotView(Number(element.dataset.slot));
        element.className = `skill-slot skill-${view.kind}${view.active ? ' active' : ''}${view.empty ? ' empty' : ''}`;
        setText(element.querySelector('.name')!, view.name);
        setText(element.querySelector('small')!, view.note);
        element.querySelector('i')!.style.width = `${100 * busy}%`;
        showHand(element.querySelector<HTMLElement>('.hand')!, view.kind);
      }
    }
    // 터치 화면의 체력·마나 상자는 내용만큼 넓고, 그 폭은 이 글자가 정한다. 대기 문구가 마나가 없을 때의 문구보다 넓으면
    // 마나가 생기는 순간 상자가 넓어져, 좁은 가로 화면에서 위쪽 줄이 꺾이고 세로 화면에서 한 줄 더 높아진다. 화면 배치는 마나가 없는
    // 상태로 재므로 그보다 넓지 않게 쓴다(touch.spec.ts가 두 문구의 폭을 비교한다).
    setText('combat-status', p.mana === 0 ? '마나가 없습니다 · 보급 상자에 접근해 충전하세요' : p.busy > 0 ? `${phaseText} · ${p.busy.toFixed(1)}초` : '예고 안에서 이기는 기술 · 누른 채로 기운 유지');
    $('combat-status').classList.toggle('empty', p.mana === 0);
  }
  const skillsShown = touchMode && alive && !ended;
  $('touch-controls').hidden = !skillsShown;
  // 기술 버튼이 보이는 동안이다. 가로 화면의 알림이 오른쪽 아래 기술 버튼 무리 쪽을 비운다(style.css, 이슈 #27).
  document.body.classList.toggle('skills-on', skillsShown);
  syncToast();
  setText('performance', `${ping} ms · ${world?.fps ?? 60} FPS · 적 ${world?.shownEnemies ?? 0}/${s.enemies.length}`);
  $('result').hidden = !ended;
  // 종료 카드가 보이는 동안이다. CSS가 :has() 없이 이 상태를 고른다(임무 진행과 알림 숨김).
  document.body.classList.toggle('ended', ended);
  if (ended) {
    const success = s.result === 'success';
    // 분대 처치는 서버가 세는 누적 값이다. 명단의 kills를 더하면 나간 대원의 유예가 끝날 때 그 대원의 처치가 빠졌다(이슈 #71).
    const kills = s.squadKills;
    // 훈련이 끝나면 로비로 간다. 실전에서 달라지는 것(섞여 오는 적, 시설, 엘리트)을 한 줄로 알린다.
    setText('result-kicker', tutorial ? 'TRAINING' : firstTexts.get('result-kicker')!);
    // 분대 주소로 들어간 방이면 다음 작전 버튼이 곧바로 분대의 다음 작전에 들어간다(있으면 참가, 없으면 시작, 이슈 #46). 호출명과 장비는 그대로다.
    // 분대가 이미 다음 작전을 시작했으면(next) 합류라고 알리고, 방 코드로 들어온 사람은 그 코드로 참가한다. 그 밖에는 예전처럼 로비로 간다.
    const squadNext = squadRoom?.room === s.room;
    setMarkup('again', tutorial ? '작전 로비로 <span>↗</span>' : nextRoom ? '다음 작전에 합류 <span>↗</span>' : squadNext ? '다음 작전 시작 <span>↗</span>' : firstTexts.get('again')!);
    const action = tutorial ? 'lobby' : squadNext ? 'squad' : nextRoom ?? 'lobby';
    if (action !== resultAction) {
      resultAction = action;
      resultHeldFrom = performance.now();
      resultHeldUntil = resultHeldFrom + resultHoldMilliseconds;
      holdResult();
    }
    // 분대의 작전이면 알림 줄의 자리를 미리 비워 둔다(같은 길이의 보이지 않는 글). 알림이 올 때 끼어들면 버튼이 밀려, 로비에서 장비 바꾸기를
    // 누르려던 사람이 합류를 눌렀다(PR #48 15차 리뷰 3). 방 코드로 들어온 사람은 버튼이 하는 일까지 바뀌므로 위에서 잠깐 막는다.
    $('result-next').hidden = tutorial || (!squadNext && nextRoom === undefined);
    $('result-next').classList.toggle('reserved', nextRoom === undefined);
    setText('result-next', `분대원이 다음 작전을 시작했습니다 · 방 ${nextRoom ?? s.room}`);
    // 장비를 바꾸려면 로비를 거친다. 곧바로 들어가는 버튼이 있을 때만 따로 둔다.
    $('result-lobby').hidden = tutorial || (!squadNext && nextRoom === undefined);
    if (tutorial) {
      setText('result-title', success ? '훈련 완료.' : '훈련 중 쓰러졌습니다.');
      setText('result-description', success ? '실전에서는 적이 섞여 오고, 적 시설 셋을 부숴야 탈출이 열립니다. Ⅱ가 붙은 엘리트는 동료와 함께 받아치세요.'
        : '로비의 훈련 버튼으로 다시 해 볼 수 있습니다.');
      setMarkup('result-stats', `<div><b>${time(s.elapsed)}</b><span>훈련 시간</span></div><div><b>${kills}/${tutorialDrills}</b><span>쓰러뜨린 병사</span></div>`);
    } else {
      setText('result-title', success ? '분대, 복귀 완료.' : '분대 신호 소실.');
      setText('result-description', success ? '적 시설을 무력화하고 탈출 지점을 확보했습니다.' : '전원이 사망하여 작전이 종료되었습니다.');
      setMarkup('result-stats', `<div><b>${time(s.elapsed)}</b><span>작전 시간</span></div><div><b>${kills}</b><span>분대 처치</span></div><div><b>${collected}/${supplyGoal}</b><span>보급품 회수</span></div>`);
    }
  }
}

// 주된 버튼은 분대의 작전에 들어간다(있으면 참가, 없으면 시작). 로비가 본 분대의 작전이 아무도 없는 작전이면 그 작전을 두고 새로 시작한다.
// 그 사이에 누가 들어왔으면 서버가 바꾸지 않고 그 작전에 넣는다. 둘이 함께 눌러도 한 작전에 모인다.
$('create').addEventListener('click', () => void enter(undefined, false, squadOp && squadOp.present === 0 ? squadOp.room : undefined));
// 첫 방문 화면과 로비의 훈련 버튼이다. 건너뛰면 마친 것으로 적고 로비를 보인다.
$('tutorial-start').addEventListener('click', () => void enter(undefined, true));
$('lobby-tutorial').addEventListener('click', () => void enter(undefined, true));
$('tutorial-skip').addEventListener('click', () => {
  markTutorialDone();
  $('welcome').hidden = true; $('lobby').hidden = false;
  if (!touchMode) $<HTMLInputElement>('callsign').focus();
  void refreshSquad();
});
$('join').addEventListener('click', () => void enter($<HTMLInputElement>('room-input').value));
$('room-input').addEventListener('keydown', event => { if (event.key === 'Enter') void enter($<HTMLInputElement>('room-input').value); });
// 호출명을 적고 Enter를 누르면 초대받은 방에 참가한다. 평소에는 새 작전을 시작할지 참가할지 알 수 없어 아무 일도 하지 않는다.
// 분대 주소로 연 PC 로비에서는 주된 버튼이 그것을 정하므로 그 버튼을 누른다. 버튼이 잠긴 동안은 아무 일도 없다. 터치 화면은 안내가 없고,
// 자판을 닫으려는 Enter일 수 있어 받지 않는다. 한글을 조합하는 중의 Enter(글자를 확정하는 Enter)는 참가로 치지 않는다.
$('callsign').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  if (invitedRoom) void enter(invitedRoom);
  else if (!touchMode && !event.repeat && linkedSquad !== undefined && linkedSquad === rememberedSquad()) $('create').click();
});
// 링크로 온 사람이 곧바로 이름을 적고 Enter로 들어가게 호출명에 커서를 둔다. 터치 화면에서는 자판이 로비를 덮으므로 두지 않는다.
function focusCallsign() {
  if (touchMode) return;
  $<HTMLInputElement>('callsign').focus({ preventScroll: true });
  $<HTMLInputElement>('callsign').select();
}
// 글을 클립보드에 넣는다. navigator.clipboard는 보안 문맥(https, localhost)에만 있다. 사설 주소로 연 화면(같은 공유기의 휴대폰)에는
// 없으므로, 그때와 권한이 없어 실패했을 때는 화면 밖의 입력란을 골라 복사한다. 입력란은 읽기 전용이라 휴대폰에서 자판이 뜨지 않는다.
// still이 거짓이면(누른 방에서 나갔으면) 그 방법을 시작하지 않는다. 다른 방에서 뒤늦게 지난 방의 링크를 복사하고 포커스를 옮기지 않게 한다(이슈 #73).
async function copyText(text: string, still: () => boolean): Promise<boolean> {
  try {
    if (navigator.clipboard) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* 아래 방법으로 한 번 더 해 본다. */ }
  if (!still()) return false;
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const holder = document.createElement('textarea');
  holder.value = text;
  holder.readOnly = true;
  // 글자는 16px로 둔다. 아이폰 Safari는 그보다 작은 입력란에 커서가 가면 화면을 확대하고 되돌리지 않는다(입력란 글자 16px과 같은 까닭, PR #31 리뷰 3).
  holder.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.append(holder);
  // 아이폰 Safari는 읽기 전용 입력란에서 select()만으로는 글을 고르지 않는다. 고른 범위를 따로 정한다(PR #31 리뷰 2).
  holder.select();
  holder.setSelectionRange(0, text.length);
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { copied = false; }
  holder.remove();
  focused?.focus();
  return copied;
}
// 옆 패널의 버튼은 방 코드가 아니라 초대 링크를 복사한다. 받은 사람은 링크를 열고 참가만 누르면 된다.
// 이 기기에서만 열리는 주소(localhost)나 같은 망에서만 열리는 주소(사설 주소)로 연 화면이면, 그 링크가 어디까지 열리는지 함께 알린다(invite.ts의 linkReach).
// 복사하지 못했으면 방 코드를 보인다. 긴 주소는 알림에 띄워도 옮겨 적을 수 없다.
// 분대 주소로 들어간 방이면 분대 주소를 복사한다(이슈 #46, 사용자 결정 "초대 링크 복사가 분대 주소로"). 받은 사람은 지금 작전에 들어오고,
// 그 뒤로도 같은 링크로 분대의 작전에 들어온다. 방 코드로 들어간 방이면 예전처럼 그 방의 초대 링크다. 그 사람은 분대 주소를 모르고 서버도 알려 주지 않는다.
$('copy-code').addEventListener('click', async () => {
  if (!guest) return;
  const pressed = guest, room = guest.room;
  const squad = squadRoom?.room === room ? squadRoom.squad : undefined;
  // 권한 창을 띄워 두면 결과가 한참 뒤에 온다. 그 사이에 나갔으면 알리지 않는다. 알렸을 때는 다음 방의 화면에 지난 방의 초대 코드가 떴다(이슈 #73).
  // 방 코드가 아니라 참가(guest)로 견준다. 같은 방에 다시 들어왔어도 나갈 때 비운 알림이 되살아나지 않는다.
  const still = () => guest === pressed;
  const copied = await copyText(squad ? squadLink(location.origin, location.pathname, squad) : inviteLink(location.origin, location.pathname, room), still);
  if (!still()) return;
  toast(copied ? (squad ? squadCopiedNotices : copiedNotices)[linkReach(location.hostname)] : `복사하지 못했습니다. 초대 코드: ${room}`);
});
// 아무도 없는 분대의 작전에 그대로 들어간다(바꾸지 않는다).
$('squad-rejoin').addEventListener('click', () => void enter());
// 새 분대를 만든다. 두 번 눌러야 바꾼다. 옛 분대의 주소로는 새 분대의 작전에 들어올 수 없으므로 잘못 누르면 분대원을 잃는다.
// 옛 주소를 가진 사람들은 옛 분대에 그대로 남는다(서버는 분대를 지우지 않는다. 방이 하나도 남지 않은 분대에 대해서는 원래 아무것도 쥐지 않는다).
// 첫 누름 바로 뒤의 누름은 확인으로 치지 않는다. 쳤을 때는 더블클릭 한 번에 확인 문구를 읽을 틈 없이 분대가 바뀌었다(PR #48 13차 리뷰 1).
// Enter를 누르고 있으면 그 틈이 지난 뒤에도 누름이 되풀이되므로, 되풀이된 키는 누름으로 치지 않는다.
$('new-squad').addEventListener('keydown', event => { if (event.repeat) event.preventDefault(); });
$('new-squad').addEventListener('click', () => {
  const now = performance.now();
  if (now >= newSquadArmedUntil) {
    newSquadArmedUntil = now + newSquadArmMilliseconds;
    renderSquad();
    window.setTimeout(renderSquad, newSquadArmMilliseconds + 100);
    return;
  }
  if (now < newSquadArmedUntil - newSquadArmMilliseconds + newSquadReadMilliseconds) return;
  newSquadArmedUntil = 0;
  newSquadMadeUntil = now + squadNoteMilliseconds;
  rememberSquad(newSquadSecret());
  removeTab(failedKey);
  // 새 분대에는 아직 작전이 없다.
  squadOp = null;
  squadAskFailed = false;
  showSquadNote('새 분대를 만들었습니다 · 작전을 시작하고 링크를 나누세요');
});
// 로비의 분대 줄에 안내를 잠깐 보인다.
function showSquadNote(note: string) {
  squadNote = note;
  squadNoteUntil = performance.now() + squadNoteMilliseconds;
  renderSquad();
  window.setTimeout(renderSquad, squadNoteMilliseconds + 100);
}
$('camp').addEventListener('click', () => {
  if (!world || !snapshot) return;
  // 같은 캠프를 추천한다. 아군끼리는 겹칠 수 있다.
  world.landing = { x: snapshot.map.campX, y: snapshot.map.campY };
  updateUi();
});
// 요청을 보내는 즉시 버튼을 막는다. 다음 스냅샷이 오기 전에 다시 눌러도 요청이 두 번 나가지 않는다.
$('deploy').addEventListener('click', () => {
  if (!world?.landing || deployRequested) return;
  if (send({ type: 'deploy', ...world.landing })) { deployRequested = true; updateUi(); }
});
// 쓰러져 다시 투입을 기다리는 동안 투입 자리를 내놓는다(이슈 #47). 받을 사람을 고르지 않는다. 구경하던 사람 가운데 먼저 투입하는 사람이 갖고,
// 아무도 갖지 않았으면 내가 다시 투입해 되찾는다. 판정은 서버가 한다(살아 있거나 투입 중이면 거절하고 error로 답한다).
$('yield').addEventListener('click', () => {
  if (yieldRequested) return;
  if (send({ type: 'yield' })) { yieldRequested = true; updateUi(); }
});
// 작전에서 나간다. 진행 중인 작전이면 나간 대원의 참가 정보를 남겨, 같은 작전에 다시 들어갈 때 그 몸으로 돌아가게 한다(leftGuest).
// 훈련 방은 남기지 않는다(로비의 훈련 버튼은 늘 새 훈련 방을 만든다). 끝난 작전에는 다시 들어갈 수 없다.
// 진행 중인 작전에서 나오며 그 대원으로 돌아갈 참가 정보를 남긴다(leftEntry). "작전에서 나가기"와, 작전 화면을 열지 못해 로비로 돌아올 때 쓴다.
// 뒤의 경우에 남기지 않으면, 새로 고쳤다가 열지 못한 사람이 다시 참가할 때 새 대원이 되어 제 몸이 자리를 쥔 분대에서 구경만 한다.
function leaveKeepingMember() {
  const left = guest && tutorialRoom !== guest.room && !(snapshot?.room === guest.room && snapshot.phase === 'ended') ? guest : undefined;
  // 재접속을 기다리던 중이면 끊긴 때부터 센다(lostAt). 서버의 재접속 유예가 그때부터다.
  const at = lostAt ?? Date.now();
  const squad = left && squadRoom?.room === left.room ? squadRoom.squad : undefined;
  leave();
  if (left) writeTab(leftKey, JSON.stringify({ guest: left, ...(squad ? { squad } : {}), at }));
}
$('leave').addEventListener('click', () => {
  // 결과 화면에서 나가면 받은 다음 작전을 로비에 남긴다(keepNext). 결과 카드의 버튼과 같은 판단이다. PC의 옆 패널은 결과 카드가 떠 있어도 보여,
  // 남기지 않았을 때는 방 코드로 들어온 사람이 이 버튼으로 나오면 받은 코드가 사라졌다(PR #48 11차 리뷰).
  const next = nextRoom, nextSquad = guest && squadRoom?.room === guest.room ? squadRoom.squad : undefined;
  // leave() 안의 leave 메시지와 함께 HTTP로도 늘 알린다. 연결이 끊겨 재접속을 기다리는 동안에는 메시지가 가지 않고(PR #48 4차 리뷰 3), 망이 바뀐
  // 휴대폰의 끊긴 연결은 브라우저에서 한동안 OPEN으로 남아 메시지가 죽은 연결의 버퍼에만 들어간다(6차 리뷰 1. 클라이언트는 pong이 끊겨도 연결을
  // 닫지 않는다). 알리지 못하면 그 작전이 재접속 유예 동안 있는 대원 하나로 남아, 다른 분대원이 떠난 몸만 선 작전에 혼자 들어갔다. 서버는 같은
  // 알림을 두 번 받아도 결과가 같고, 돌아갈 때 토큰을 새로 내므로 늦게 닿아도 다시 싸우는 대원을 떠난 것으로 적지 않는다(5차 리뷰 1).
  // 창을 닫은 것과 달리 사람이 나가겠다고 누른 경우라 이 버튼에서만 보낸다.
  const leaving = guest;
  leaveKeepingMember();
  if (leaving) void fetch(`/api/rooms/${leaving.room}/leave`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: leaving.token }), keepalive: true }).catch(() => { /* 알리지 못하면 재접속 유예가 끝날 때 빠진다. */ });
  keepNext(next, nextSquad);
});
// 버그 제보는 누른 순간의 틱을 서버 기록에 찍는다. 내용은 그 뒤에 화면 안 입력란으로 받아 그 제보에 덧붙인다.
// 브라우저 입력 창(prompt)을 쓰면 닫을 때까지 게임이 멈추고, 닫은 순간이 제보 틱으로 찍힌다.
$('report').addEventListener('click', () => {
  if (!send({ type: 'report' })) toast('작전에 연결된 뒤에 제보할 수 있습니다.');
});
// 입력란에서 친 키는 게임 키로 받지 않는다(keydown 처리가 입력란을 건너뛴다). 이모지를 반으로 자르지 않도록 글자 단위로 자른다.
$('report-note').addEventListener('submit', event => {
  event.preventDefault();
  const text = Array.from($<HTMLInputElement>('report-text').value.trim()).slice(0, 200).join('');
  if (!text || reportTick === null) { closeReportNote(); return; }
  if (sendReportNote(reportTick, text)) return;
  waitToSendNote(reportTick, text);
  toast('아직 보내지 못했습니다 · 다시 연결되면 제보에 덧붙입니다');
  // 덧붙이기 버튼을 눌렀으면 그 버튼이 막혀 포커스를 잃는다. 입력란에 두어 Esc로 그만둘 수 있게 한다. 읽기 전용이라 휴대폰의 자판은 뜨지 않는다.
  $('report-text').focus();
});
$('report-close').addEventListener('click', () => closeReportNote());
$('report-text').addEventListener('keydown', event => { if (event.key === 'Escape') closeReportNote(); });
const reportNotedNotice = '제보에 내용을 덧붙였습니다.';
const reportLabel = document.querySelector<HTMLElement>('#report-note label')!, reportQuestion = reportLabel.textContent!;
// 제보 내용을 보내고 입력란을 닫는다. 연결이 없어 보내지 못했으면 거짓이고 입력란은 그대로다.
function sendReportNote(tick: number, text: string) {
  if (!send({ type: 'reportNote', tick, text })) return false;
  closeReportNote();
  sentNote = { tick, text, at: performance.now() };
  return true;
}
// 연결이 없는 동안 제보 내용을 입력란에 둔 채 다시 연결되기를 기다린다. 고치다 만 글이 저절로 나가지 않게 그동안은 고칠 수 없다.
function waitToSendNote(tick: number, text: string) {
  sentNote = undefined;
  reportTick = tick;
  showReportNote(text, true);
}
function closeReportNote() {
  $('report-text').blur();
  reportTick = null;
  showReportNote('', false);
  $('report-note').hidden = true;
}
function showReportNote(text: string, waits: boolean) {
  noteWaits = waits;
  const input = $<HTMLInputElement>('report-text');
  input.value = text;
  input.readOnly = waits;
  document.querySelector<HTMLButtonElement>('#report-note [type="submit"]')!.disabled = waits;
  reportLabel.textContent = waits ? '아직 보내지 못했습니다. 다시 연결되면 저절로 덧붙입니다. 닫으면 보내지 않습니다.' : reportQuestion;
  $('report-note').hidden = false;
}
// 결과 카드가 막는 동안의 누름이다. 아직 싸우던 손이므로 더 막는다(holdResult).
$('result').addEventListener('pointerdown', () => {
  const now = performance.now();
  if (now >= resultHeldUntil) return;
  resultHeldUntil = Math.min(Math.max(resultHeldUntil, now + resultSettleMilliseconds), resultHeldFrom + resultHoldLimitMilliseconds);
  holdResult();
});
// 결과 화면의 다음 작전이다. 분대의 방이면 분대의 다음 작전에, 분대가 시작한 다음 작전을 받았으면 그 방에 곧바로 들어간다.
// 훈련이거나 방 코드로 들어와 다음 작전을 받지 못했으면 로비로 간다.
// 분대의 방이면 그 방에 들어갈 때 쓴 분대로 간다. 브라우저가 기억하는 분대는 그 사이에 다른 탭이 바꿨을 수 있다(다른 분대 링크를 열거나 새 분대를
// 만듦). 그 분대로 가면 동료가 시작한 다음 작전이 아니라 다른 분대의 작전에 들어갔고, 같은 탭의 초대 링크 복사와도 분대가 달랐다(PR #48 리뷰 1).
$('again').addEventListener('click', () => {
  const room = snapshot?.room, next = nextRoom;
  const squad = room !== undefined && squadRoom?.room === room ? squadRoom.squad : undefined;
  const training = room !== undefined && tutorialRoom === room;
  leave();
  if (training) return;
  if (squad !== undefined) {
    // 들어가지 못하면(가득 참 409, 참가 제한 429) 로비에 남는다. 그 로비의 주된 버튼은 브라우저가 지금 기억하는 분대로 들어가는데, 다른 탭이 그 사이
    // 분대를 바꿨으면 이 방의 분대가 아니다. 그때는 받은 다음 작전의 참가를 로비에 남긴다(PR #48 8차 리뷰 1).
    if (next !== undefined && squad !== rememberedSquad()) showInvite(next);
    void enter(undefined, false, undefined, squad, true);
  }
  // 방 코드로 들어와 다음 작전을 받았으면 그 방의 참가를 로비에 앞세운 뒤 들어간다. 참가가 실패하면(가득 참 409, 참가 제한 429) 로비에 남는데,
  // leave()가 받은 코드를 비운 뒤라 그 코드가 사라졌다(PR #48 7차 리뷰 3). 409면 초대는 치우되 방 코드는 입력란에 남고, 429면 초대째 남는다.
  else if (next !== undefined) { showInvite(next); void enter(next); }
});
// 로비에서 장비를 바꾼 뒤 다음 작전으로 간다. 분대 주소로 들어간 방이고 브라우저가 기억하는 분대가 그대로면 로비의 주된 버튼이 그 분대의 작전이다. 방 코드로 들어와 분대원이
// 시작한 다음 작전을 받았으면 그 방의 참가를 로비에 앞세운다(showInvite). 남기지 않았을 때는 leave()가 받은 방 코드를 비워, 로비의 주된 버튼이
// 따라가던 분대가 아니라 이 사람 자신의 분대를 가리켰고 그 방으로 갈 길이 없었다(PR #48 5차 리뷰 2).
$('result-lobby').addEventListener('click', () => {
  const room = snapshot?.room, next = nextRoom;
  const squad = room !== undefined && squadRoom?.room === room ? squadRoom.squad : undefined;
  leave();
  keepNext(next, squad);
});
// 결과 화면에서 받은 다음 작전(next)을 로비의 참가로 남긴다. 방 코드로 들어온 방(squad가 없음)이거나, 분대 주소로 들어갔어도 다른 탭이 그 사이
// 브라우저가 기억하는 분대를 바꾼 경우다. 그때 로비의 주된 버튼은 그 분대의 작전이 아니다(PR #48 5차 리뷰 2, 8차 리뷰 1). 앞세우지 않았을 때는
// 받은 코드가 사라지고 주된 버튼이 다른 분대의 작전에 들어갔다. 남겼으면 참을 돌려준다.
function keepNext(next: string | undefined, squad: string | undefined) {
  if (next === undefined || (squad !== undefined && squad === rememberedSquad())) return false;
  showInvite(next);
  return true;
}
// 캔버스 밖에서 떼거나 움직여도 놓은 버튼은 반영한다. 새로 누르는 것은 캔버스 위에서만 받는다.
// PC 화면의 손가락을 끌면 브라우저가 화면 밀기로 받아 pointerup 대신 pointercancel을 보낸다. 받지 않으면 기술이 눌린 채로 남는다.
for (const type of ['pointerup', 'pointercancel'] as const) {
  window.addEventListener(type, event => { if (!fingerLike(event)) syncButtons(event.buttons, false); });
}
window.addEventListener('pointermove', event => {
  if (fingerLike(event)) return;
  if (event.target !== world?.app.canvas) syncButtons(event.buttons, false);
  // 이동에 붙은 Shift는 포인터 이벤트로도 뗀 것을 안다. 다른 창에서 뗀 Shift의 keyup은 오지 않아, 키 이벤트로만 알면 아무 키나 누를 때까지 걸었다
  // (일곱째 리뷰 2). 기술 칸의 Shift는 예전처럼 키 이벤트로만 뗀다.
  if (isMove(keySettings.actionOf('Shift'))) forgetShiftUnlessHeld(event);
  reviveShift(event);
});
// 캔버스 밖에서 새로 누른 것도 상태에는 적는다(동작으로는 치지 않는다). 적지 않으면 입력을 비운 뒤의 기준값(pointerBaseline)이 그대로 남아, 이어진
// 움직임이 방금 누른 이동 버튼을 비우기 전부터 쥔 것으로 되살렸다. 좌클릭을 이동에 붙인 사람이 창을 다녀와 옆 패널의 버튼을 누르면 걸었다(여섯째 리뷰 1).
window.addEventListener('pointerdown', event => { if (!fingerLike(event) && event.target !== world?.app.canvas) syncButtons(event.buttons, false, true); });
window.addEventListener('blur', clearInput);
// 같은 브라우저의 다른 탭이 분대를 바꾸면(다른 분대 링크를 열거나 새 분대를 만듦) 이 탭의 로비도 곧바로 새 분대를 묻는다(PR #48 리뷰 6).
// 다음 물음(최대 5초)까지 옛 분대의 작전이 보이는데 주된 버튼은 새 분대로 들어갔다. 다시 알 때까지 주된 버튼을 막는다(renderSquad).
// storage 이벤트는 값을 바꾼 탭이 아닌 다른 탭에만 온다. key가 null이면 저장소를 통째로 비운 것이다.
window.addEventListener('storage', event => {
  if (event.key !== squadKey && event.key !== null) return;
  squadOp = undefined;
  if ($('lobby').hidden) return;
  renderSquad();
  void refreshSquad();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearInput();
  // 다른 탭이나 앱에서 돌아왔으면 로비의 분대 상태를 곧바로 다시 묻는다(숨어 있는 동안은 묻지 않는다).
  else if (!$('lobby').hidden) void refreshSquad();
});
// 두 Shift는 한 키다(keys.ts의 codesOf). 키 이벤트의 shiftKey가 거짓이면 어느 Shift도 쥐고 있지 않으므로 둘 다 뗀 것으로 친다. Windows는 두 Shift를
// 함께 쥐었다 떼면 먼저 뗀 쪽의 keyup을 보내지 않는 것으로 알려져 있어, code마다 따로 지우면 그 Shift가 눌린 채 남아 Shift에 붙은 동작이 계속
// 눌려 있었다(PR #45 재리뷰 1). 실제 Windows에서는 확인하지 못했다(검증 기록).
const shiftCodes = codesOf('Shift');
// 글을 적는 입력란인지다. 소리 크기 막대(range)도 입력란(input)이지만 글을 적지 않는다.
const writesText = (element: EventTarget | null) => element instanceof HTMLInputElement && element.type !== 'range';
function forgetShiftUnlessHeld(event: KeyboardEvent | PointerEvent) {
  if (event.shiftKey) return;
  for (const code of shiftCodes) { keys.delete(code); staleKeys.delete(code); }
}
// Cmd(Meta)를 떼면 조합 키가 아닌 키를 모두 뗀 것으로 친다(이슈 #49). macOS의 Safari는 Cmd를 쥐고 있는 동안 뗀 다른 키의 keyup을 페이지에
// 보내지 않는다. Cmd보다 먼저 눌러 둔 키를 Cmd를 쥔 채 떼도, Cmd를 쥔 채 눌렀다 떼도 그렇다. 지우지 않으면 그 키가 keys에 남아 손을 모두 뗀 뒤에도 대원이
// 걷고 기술 칸을 누르고 있는 것으로 남았다. 2026-12-11 GitHub의 macOS 26.7.2 실행기에서 운영체제 수준 입력(CGEvent)으로 쟀다. Safari 27.2는
// 그랬고, Chrome 158(보통 창)은 Cmd를 쥔 동안에도 keyup을 보냈고, Firefox는 재지 못했다. 사람의 손과 다른 판은 재지 못했다(검증 기록). 조합 키를 뗀 것은
// Cmd를 쥐고 있어도 오므로(Shift는 같은 때 두 브라우저에서 잼, Ctrl·Alt는 알려진 동작) 남긴다. 창을 다녀온 뒤(clearInput)와 같은 상태가 된다. 아직
// 쥐고 있는 이동 키는 자동 반복이 오면 다시 걷고, 기술 키는 자동 반복으로 되살아나도 다시 눌러야 하는 키다(keydown의 revived). 누름은 새로 생기지 않는다.
// 마우스 버튼과 손가락은 뗀 것을 따로 알므로 건드리지 않는다. 운영체제는 가리지 않는다(Windows·리눅스는 어느 브라우저나 keyup이 온다고 알려져
// 있지만, 그곳의 Windows 키는 대개 창의 포커스를 가져가 이미 입력이 비워진다).
// Cmd를 뗄 때까지는 뗀 것을 알 길이 없어, Cmd를 쥔 채 뗀 키는 그때까지 눌린 채다(client-main.md의 "남는 한계").
// Cmd를 쥔 동안의 keyup을 어느 창에서나 보내는 브라우저(Chromium 160 이상, 근거는 keys.ts의 sendsMetaKeyups)에서는 잊지 않는다
// (총괄 지시문 보탬, 2026-12-11·19). 그 브라우저는 뗀 것을 그대로 알려 주므로, 잊으면 쥔 채 Cmd만 눌렀다 뗀 이동 키가 자동 반복이 올 때까지
// 멈추고 쥔 기술 키의 기운이 끊겼다. 브랜드나 판을 알 수 없으면 잊는다. iOS의 Chrome은 WebKit이라 이 값이 없어 잊는다.
type BrandedNavigator = Navigator & { userAgentData?: { brands?: { brand: string; version?: string }[] } };
const metaKeyupsArrive = sendsMetaKeyups((navigator as BrandedNavigator).userAgentData?.brands);
const modifierCode = (code: string) => /^(Shift|Control|Alt|Meta|OS)(Left|Right)$/.test(code);
// Cmd는 code로 가린다. key로도 가렸을 때는 리눅스 xkb 기본 배치에서 Shift를 쥔 채 누른 Alt(code AltLeft)가 key Meta로 올 수 있어, 걷다가 Shift+Alt를
// 눌렀다 떼면 Cmd를 뗀 것처럼 잊었다(PR #56 마지막 확인의 넘어간 사소한 것. 브라우저에서 재지는 않았다). code가 비어 자리를 모르는 key Meta(원격
// 데스크톱 같은 입력)는 Cmd로 친다. 모르면 잊는 쪽이다.
const metaCode = (event: KeyboardEvent) => /^(Meta|OS)(Left|Right)$/.test(event.code) || (event.code === '' && event.key === 'Meta');
function forgetKeysAfterMeta() {
  for (const code of [...keys]) {
    if (modifierCode(code)) continue;
    keys.delete(code);
    staleKeys.delete(code);
    forgottenKeys.add(code);
  }
}
// Enter를 동작에 붙인 사람에게는, 작전 중 마우스로 누른 버튼·링크에 포커스를 남기지 않는다. Chromium·Firefox(Windows·리눅스)는 누른 버튼에 포커스를
// 남기고, 포커스가 버튼에 있으면 Enter는 그 버튼을 누르는 키다(keydown). "버그 제보"나 "초대 링크 복사"를 마우스로 누른 뒤 Enter로 싸우면 타격 대신
// 그 버튼이 되풀이됐다(PR #45 셋째 리뷰 1). 키보드로 누른 click은 detail이 0이라 Tab으로 버튼에 간 사람의 Enter는 그대로다. Enter를 붙이지 않은
// 사람에게는 예전처럼 포커스가 남는다(이슈 #44 장면 5, 일곱째 리뷰에서 좁힘).
// 버튼이 포커스를 다른 곳(입력란)으로 옮겼으면 두고, 키 설정 화면이 열린 동안(고르는 키 상자에 포커스를 준다)도 둔다. 닫을 때 따로 뺀다(onClose).
document.addEventListener('click', event => {
  if (!guest || keySettings.isOpen || event.detail === 0 || !(event.target instanceof Element)) return;
  if (!keySettings.actionOf('Enter') && !keySettings.actionOf('NumpadEnter')) return;
  const pressed = event.target.closest('button, a[href]');
  if (pressed instanceof HTMLElement && document.activeElement === pressed) pressed.blur();
});
// NumLock을 켠 Windows에서 Shift를 쥔 채 숫자판 키를 누르면, Windows가 그 키 앞뒤로 Shift를 뗐다 누른 것처럼 끼워 넣는다. 숫자판 키는 숫자 대신
// 방향(ArrowUp 등)으로 오고 그때 shiftKey는 거짓이다. 그 숫자판 키를 뗀 직후에 오는 Shift keydown은 새 누름이 아니라 쥐고 있던 Shift다(재리뷰 1).
// 다른 운영체제(리눅스)는 Shift를 뗐다 누른 것처럼 보내지 않고 숫자판 키의 shiftKey가 참이라 여기에 걸리지 않는다.
// 끼워 넣은 Shift keyup은 숫자판 keydown 앞에 온다. 숫자판 keydown 뒤에 온 Shift keyup은 사람이 Shift를 뗀 것이라, 숫자판 키를 뗄 때 끼워 넣을 것이
// 없으므로 기다리는 표시를 지운다. 끼워 넣은 keydown은 숫자판 keyup에 바로 붙어 오므로 30ms 안만 본다. 100ms를 보면서 표시를 지우지 않았을 때는
// Shift를 먼저 떼고 숫자판 키를 뗀 뒤 곧바로 누른 Shift(대시)가 무시됐다(다섯째 리뷰 3). 실제 Windows의 이벤트 차례와 시각은 재지 못했다.
let numpadShift = false;
let numpadShiftAt = -Infinity;
// 이동에 붙인 Shift를 쥐고 있으면 되살린다. 다른 이동 키는 입력을 비운 뒤에도 자동 반복 keydown이 keys에 되살리지만, macOS는 Shift의 keydown을 자동
// 반복하지 않아 쥐고 있어도 다시 걷지 않았다(PR #45 여섯째 리뷰 3). 그래서 다른 키나 포인터 이벤트의 shiftKey로 안다. 어느 쪽 Shift인지는 몰라도
// 되는데, 뗄 때 shiftKey가 거짓이면 둘 다 뗀 것으로 치기 때문이다(forgetShiftUnlessHeld). 기술 칸의 Shift는 되살리지 않는다(다시 눌러야 한다).
// 입력란에 대문자를 쓰는 중의 Shift는 게임 키가 아니다(keydown과 같다). 창에 포커스가 없을 때도 아니다. 다른 창에 대문자를 쓰는 동안 마우스가 게임
// 화면 위를 지나면 걸었다(일곱째 리뷰 2).
function reviveShift(event: KeyboardEvent | PointerEvent) {
  if (!guest || keySettings.isOpen || !document.hasFocus() || writesText(document.activeElement)) return;
  if (event.shiftKey && isMove(keySettings.actionOf('Shift')) && !shiftCodes.some(code => keys.has(code))) keys.add(shiftCodes[0]);
}
const numpadDigit = (code: string) => /^Numpad([0-9]|Decimal)$/.test(code);
window.addEventListener('keydown', event => {
  forgetShiftUnlessHeld(event);
  // 새로 누른 키는 잊은 키가 아니다. 아래에서 받지 않고 돌아가는 키(입력란, 막대)도 여기서 지운다. 남기면 그 누름의 자동 반복을 게임이 받는다.
  if (!event.repeat) forgottenKeys.delete(event.code);
  // 숫자판 키가 방향으로 왔다(NumLock이 켜져 있는데 Shift 때문에 뒤집힘). Windows가 Shift를 뗀 것처럼 끼워 넣은 뒤다.
  if (numpadDigit(event.code) && event.getModifierState('NumLock') && !event.shiftKey && event.key.length > 1) numpadShift = true;
  else if (!shiftCodes.includes(event.code)) numpadShift = false;
  // 글을 적는 입력란에서 친 키는 게임 키로 받지 않는다. 소리 크기 막대(range)는 글을 적지 않으므로 받는다. 받지 않으면 크기를 고친 뒤
  // 지도를 다시 누를 때까지 WASD가 먹지 않는다.
  if (!guest || writesText(event.target)) return;
  // 키 설정 화면이 열린 동안의 키는 그 화면이 받는다(키 고르기, Tab, Esc). 열 때 누르고 있던 입력은 비웠다(onOpen).
  if (keySettings.isOpen) return;
  // 소리 크기 막대에 포커스가 있으면 방향키·Home·End·PageUp·PageDown은 막대를 움직인다. 게임 키로 막으면 작전 중에 키보드로 크기를 고칠
  // 수 없었다(PR #42 리뷰 6). 포인터로 만진 막대는 놓을 때 포커스를 빼므로 방향키가 대원을 걷게 한다. WASD는 언제나 대원을 움직인다.
  // 이미 대원의 키로 쥐고 있던 방향키(keys)의 자동 반복은 막대로 넘기지 않는다. →를 쥐고 걷다가 막대를 마우스로 끄는 동안(포커스가 막대에 있음)
  // 반복마다 크기가 5씩 올라 1초 안에 100이 됐다(PR #42 리뷰 db998fb, 2026-12-05 Chromium·WebKit에서 재현).
  // Cmd를 떼며 잊은 키의 자동 반복도 같다(forgottenKeys). 잊었을 뿐 쥐고 있던 대원의 키다.
  // 막대가 받는 키를 다른 동작에 붙인 사람(Home을 1번 칸에 등)에게도 같다. 막대에 포커스가 있는 동안은 막대의 키다(이슈 #44의 "함께 볼 것").
  const heldBefore = keys.has(event.code) || forgottenKeys.has(event.code);
  if (event.target instanceof HTMLInputElement && event.target.type === 'range' && !heldBefore &&
    ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
  // 포커스가 버튼·링크에 있으면 Enter는 그 버튼을 누르는 키다. Enter를 동작에 붙여도 막지 않는다. 막으면 Space(기본값)와 함께 키보드로
  // 버튼을 누를 길이 없었다(PR #45 재리뷰 3).
  if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button, a[href]')) return;
  // 동작에 붙은 키의 기본 동작(Space의 스크롤과 버튼 누르기, 방향키의 스크롤 등)을 막는다. 붙지 않은 키는 그대로 둔다.
  // Ctrl·Alt·Cmd와 함께여도 같다. 키 설정 전부터 그랬고, 키를 바꾸지 않은 사람에게는 지금과 똑같아야 한다(이슈 #44 장면 5). 싸우다 손가락이 Ctrl·Alt에
  // 걸리는 일이 일부러 단축키를 쓰는 일보다 잦고, 브라우저에 넘기면 걷다가 주소창(Alt+D)으로 가거나 기술을 쓰다 탭이 바뀐다(Ctrl+1). 재리뷰 2에서
  // 한 번 넘겼더니 작전 화면을 떠나는 단축키를 리뷰마다 하나씩 다시 막아야 했고, 일곱째 리뷰 1에서 되돌렸다(2026-12-08). 새로 고침은 F5로 된다.
  const action = keySettings.actionOf(keyInput(event.code));
  if (action) event.preventDefault();
  const pressed = slotOf(action);
  // 숫자판 키 때문에 Windows가 끼워 넣은 Shift keydown이다. 쥐고 있던 Shift라 새 누름이 아니다.
  const fakeShift = shiftCodes.includes(event.code) && numpadShift && event.timeStamp - numpadShiftAt < 30;
  if (shiftCodes.includes(event.code)) numpadShift = false;
  // 자동 반복으로 처음 보는 키다. 입력을 비우기 전(창을 떠나기 전)부터, 또는 창 밖에서부터 누르고 있던 키다. 끼워 넣은 Shift도 같게 본다.
  const revived = (!keys.has(event.code) && event.repeat) || fakeShift;
  // 살아 있을 때 새로 누른 기술 키만 누름이다. 자동 반복은 새로 누른 것이 아니다. 기술은 누를 때 한 번 시작하므로, 자동 반복으로
  // 들어온 기술 키는 누름으로 치지 않는다. 창이 포커스를 잃어 입력이 비워진 뒤에도 계속 누르고 있던 키는 자동 반복으로만 들어온다.
  // 그 키는 떼었다 다시 눌러야 기술이 나간다. 마우스 버튼도 같다(pointerBaseline). 누름으로 치면 창으로 돌아온 순간 기술이 한 번 나간다.
  // 이 키를 keys에 넣기 전에 부른다. 그 슬롯을 이미 누르고 있던 다른 입력과 겹쳐 누른 것인지를 pressSlot이 가린다.
  if (pressed > 0 && !event.repeat && !fakeShift && me()?.state === 'alive') pressSlot(pressed);
  keys.add(event.code);
  reviveShift(event);
  // 살아 있지 않을 때 누른 기술 키는 다시 눌러야 한다. 살아 있을 때 새로 누르면(자동 반복이 아니면) 다시 쓸 수 있다.
  // 자동 반복으로 되살아난 기술 키도 다시 눌러야 한다. 누르고 있는 것으로 치면, 같은 슬롯의 다른 입력(마우스)으로 짧게 낸
  // 기술의 기운을 그 키가 최대 시간까지 이어 준다(PR #28 리뷰 4번).
  if (pressed > 0 && (me()?.state !== 'alive' || revived)) staleKeys.add(event.code);
  else if (pressed > 0 && !event.repeat) staleKeys.delete(event.code);
  if (event.repeat || fakeShift) return;
  if (action === 'map' && guest) toggleOverview();
});
window.addEventListener('keyup', event => {
  keys.delete(event.code);
  staleKeys.delete(event.code);
  forgottenKeys.delete(event.code);
  forgetShiftUnlessHeld(event);
  if (metaCode(event) && !metaKeyupsArrive) forgetKeysAfterMeta();
  if (numpadShift && numpadDigit(event.code)) numpadShiftAt = event.timeStamp;
  if (shiftCodes.includes(event.code)) numpadShift = false;
});
// 이동 조이스틱: 왼쪽 아래를 누르면 그 자리가 가운데가 되고, 끄는 방향으로 걷는다. 가운데의 작은 흔들림은 멈춤으로 본다.
// 이동은 키보드처럼 늘 같은 빠르기로 한다. 서버는 길이 1보다 짧은 이동을 그만큼 느리게 걷게 하므로 길이를 1로 맞춘다.
const stickRadius = 56, stickDeadZone = 10;
let stickPointer: number | null = null;
let stickOrigin = { x: 0, y: 0 };
// 조이스틱이 미니맵과 겹치는지다. 미니맵은 누름을 받지 않아 그 자리에서도 조이스틱이 생기는데, 위쪽 줄 묶음 안이라 조이스틱보다
// 위에 그려져 받침과 손잡이를 가린다. 겹치는 동안에는 미니맵을 옅게 해 조이스틱이 비쳐 보이게 한다(style.css, 2026-11-11 사용자 결정).
// 손잡이(반지름 24, style.css의 .touch-knob)는 받침 끝까지 가므로, 누른 자리에서 그만큼 떨어진 곳까지 겹침으로 본다. 숨은 미니맵은 크기가 0이다.
const stickReach = stickRadius + 24;
function stickOverMinimap() {
  const box = $('minimap').getBoundingClientRect();
  return box.width > 0 && stickOrigin.x + stickReach > box.left && stickOrigin.x - stickReach < box.right
    && stickOrigin.y + stickReach > box.top && stickOrigin.y - stickReach < box.bottom;
}
function moveStick(event: PointerEvent) {
  // 쥐고 있는 동안 미니맵이 보이거나 숨을 수 있어(전체 지도 보기, 착지) 움직일 때마다 다시 본다.
  document.body.classList.toggle('stick-on-minimap', stickOverMinimap());
  const dx = event.clientX - stickOrigin.x, dy = event.clientY - stickOrigin.y;
  const length = Math.hypot(dx, dy);
  // 손잡이는 받침 밖으로 나가지 않는다. 걷는 방향은 손가락이 받침 밖에 있어도 손가락 쪽이다.
  const knob = Math.min(1, stickRadius / Math.max(length, 1));
  $('touch-knob').style.transform = `translate(${dx * knob}px, ${dy * knob}px)`;
  if (length < stickDeadZone) { touch.x = 0; touch.y = 0; return; }
  touch.x = dx / length; touch.y = dy / length;
  touch.aim = Math.atan2(dy, dx); touch.aimKnown = true;
}
function releaseStick() {
  stickPointer = null; touch.x = 0; touch.y = 0;
  $('touch-base').hidden = true;
  document.body.classList.remove('stick-on-minimap');
}
function releaseTouchSkills() {
  touch.pointers.clear();
  for (const button of document.querySelectorAll('.touch-skill')) button.classList.remove('held');
}
$('touch-move').addEventListener('pointerdown', event => {
  if (stickPointer !== null) return;
  stickPointer = event.pointerId;
  $('touch-move').setPointerCapture(event.pointerId);
  const area = $('touch-move').getBoundingClientRect();
  stickOrigin = { x: event.clientX, y: event.clientY };
  Object.assign($('touch-base').style, { left: `${event.clientX - area.left}px`, top: `${event.clientY - area.top}px` });
  $('touch-base').hidden = false;
  moveStick(event);
});
$('touch-move').addEventListener('pointermove', event => { if (event.pointerId === stickPointer) moveStick(event); });
// 포인터를 놓치면 lostpointercapture가 온다. 그때 비우지 않으면 다음 손가락의 누름을 받지 못한다.
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
  $('touch-move').addEventListener(type, event => { if (event.pointerId === stickPointer) releaseStick(); });
}
// 기술 버튼: 누를 때 그 슬롯의 기술을 한 번 쓰고, 누르고 있는 동안 기운이 이어진다. 키보드처럼 나중에 누른 버튼이 먼저다.
for (const button of document.querySelectorAll<HTMLButtonElement>('.touch-skill')) {
  const slot = Number(button.dataset.slot);
  button.addEventListener('pointerdown', event => {
    event.preventDefault();
    // 키보드·마우스처럼 살아 있을 때의 누름만 받는다. 살아 있지 않을 때의 누름이 착지 뒤 첫 입력에 실려 나가지 않게 한다.
    if (me()?.state !== 'alive') return;
    button.setPointerCapture(event.pointerId);
    // 누르고 있는 손가락으로 적기 전에 부른다. 이미 이 버튼을 누르고 있던 손가락과 겹쳐 누른 것인지를 pressSlot이 가린다.
    pressSlot(slot); touch.pointers.set(event.pointerId, slot);
    button.classList.add('held');
  });
  const release = (event: PointerEvent) => {
    touch.pointers.delete(event.pointerId);
    button.classList.toggle('held', touchedSlots().has(slot));
  };
  button.addEventListener('pointerup', release);
  button.addEventListener('pointercancel', release);
  button.addEventListener('lostpointercapture', release);
}
$('touch-controls').addEventListener('contextmenu', event => event.preventDefault());
$('touch-menu').addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
$('touch-map').addEventListener('click', toggleOverview);
// 안드로이드 크롬은 전체 화면으로 주소창을 숨기고 가로로 고정할 수 있다. 아이폰 사파리는 페이지 전체 화면을 지원하지 않아 버튼을 숨긴다.
// 전체 화면은 누름(사용자 동작) 안에서만 켤 수 있다. 터치 기기에서 작전을 시작하거나 참가하는 누름에서도 켠다.
function enterFullscreen() {
  if (!document.fullscreenEnabled || document.fullscreenElement) return;
  const orientation = screen.orientation as unknown as { lock?: (to: string) => Promise<void> };
  document.documentElement.requestFullscreen().then(() => orientation.lock?.('landscape')).catch(() => undefined);
}
for (const id of ['touch-full', 'lobby-full']) {
  if (!document.getElementById(id)) continue;
  $(id).hidden = !document.fullscreenEnabled;
  $(id).addEventListener('click', () => { if (document.fullscreenElement) void document.exitFullscreen(); else enterFullscreen(); });
}
document.addEventListener('fullscreenchange', () => {
  for (const id of ['touch-full', 'lobby-full']) {
    if (document.getElementById(id)) $(id).textContent = document.fullscreenElement ? '전체 화면 끄기' : '전체 화면';
  }
});
function sendControl() {
  if (!world || !snapshot || me()?.state !== 'alive' || snapshot.phase !== 'active') return;
  let x = Number(actionHeld('right')) - Number(actionHeld('left'));
  let y = Number(actionHeld('down')) - Number(actionHeld('up'));
  const length = Math.hypot(x, y); if (length > 1) { x /= length; y /= length; }
  if (x === 0 && y === 0) { x = touch.x; y = touch.y; }
  const p = world.mePosition() ?? me()!;
  const aimAt = mouse.known ? world.screenToWorld(mouse.x, mouse.y) : { x: p.x + 1, y: p.y };
  // 터치로만 조작하면 마우스 위치가 없으므로 마지막으로 움직인 방향을 조준으로 쓴다. 둘레 기술은 조준이 필요 없다.
  const aim = !mouse.known && touch.aimKnown ? touch.aim : Math.atan2(aimAt.y - p.y, aimAt.x - p.x);
  // 기술은 누름(pressed)으로만, 누를 때 한 번 시작한다(protocol v6). 지난 입력 뒤에 누른 슬롯은 이미 떼었어도 누른 차례대로 한 번 보낸다.
  // held는 지금 누르고 있는 슬롯 전부다. 누르고 있는 동안 그 슬롯으로 쓴 기술의 기운이 이어지고, 떼면 장판이 나간다.
  // 다른 기술을 쓰는 중에 누른 버튼은 누르고 있는 동안 기다렸다가, 앞의 기술이 끝나면 누른 차례대로 나간다.
  // 누르고 있다고 기술이 다시 나가지는 않는다. 클라이언트는 사실(무엇을 눌렀고 무엇을 누르고 있는지)만 보내고 나머지는 서버가 정한다.
  const pressed = pressedSinceSend;
  pressedSinceSend = [];
  world.control = { x, y, aim };
  // 연결이 끊긴 동안(재접속 중) 보내지 못한 누름은 서버에 닿지 않고 사라진다. 그 누름은 여기서 막힌 소리를 낸다. 누른 순간에 연결을 보고 냈을
  // 때는, 새 연결이 막 열리는 사이(33ms 안)에 누른 누름이 막힌 소리를 내고도 실려 가 기술이 나갔다(PR #42 리뷰 c1d5077·fc340bd).
  if (!sendInput(x, y, aim, heldSlots(), pressed)) forgetUnsent();
}
// 입력은 서버의 틱과 같은 빠르기(초당 30번)로 보낸다. 클라이언트 예측이 보낸 입력 하나를 한 틱으로 치기 때문이다.
// setInterval(…, 1000 / 30)은 브라우저가 33ms로 내려 초당 30.3번이 되고 예측이 조금씩 앞서므로, 보낼 시각을 1/30초씩 더해 정한다.
// 타이머가 늦게 깨어 보낼 차례를 놓치면 밀린 입력을 몰아 보내지 않는다. 서버는 그동안 마지막 입력을 계속 쓰므로,
// 예측도 마지막 입력을 놓친 틱만큼 더 쓴 것으로 치고(holdLastInput) 다음 차례부터 다시 1/30초 간격으로 보낸다.
let nextInputAt = performance.now();
function pumpInput() {
  const missed = Math.max(0, Math.floor((performance.now() - nextInputAt) / tickMilliseconds));
  try {
    if (missed > 0) world?.holdLastInput(missed);
    sendControl();
    settleQueuedPresses();
  } finally {
    // 입력이나 예측에서 예외가 나도 다음 차례는 반드시 예약한다. 예약이 끊기면 새로고침할 때까지 입력이 나가지 않는다.
    nextInputAt += (missed + 1) * tickMilliseconds;
    window.setTimeout(pumpInput, Math.max(0, nextInputAt - performance.now()));
  }
}
showKeys();
pumpInput();
window.setInterval(() => send({ type: 'ping', sent: performance.now() }), 2000);

// 주소의 분대 주소(#squad=비밀)를 읽어 그 분대를 기억하고 주소창에서 뺀다(이슈 #46). 브라우저마다 분대 하나라, 다른 분대를 기억하고 있었으면
// 바꾼다. 옛 분대의 링크는 그대로 남아 있으므로 다시 열면 돌아간다. 처음 열 때와, 열려 있는 탭의 주소창에 링크를 붙여 넣었을 때(hashchange) 쓴다.
// 다른 분대에서 바꿨으면 true다. 부르는 쪽이 알린다.
function takeSquadLink(link: { secret?: string; malformed: boolean }) {
  if (link.secret !== undefined || link.malformed) history.replaceState(history.state, '', withoutSquadLink(location.href));
  if (link.secret === undefined) return false;
  const before = rememberedSquad();
  rememberSquad(link.secret);
  linkedSquad = link.secret;
  // 분대를 새로 골랐다. 새로 고쳐도 받지 못했던 방으로 데려가지 않는다.
  removeTab(failedKey);
  return before !== undefined && before !== link.secret;
}
// 열려 있는 탭의 주소창에 분대 주소를 붙여 넣으면 페이지를 다시 읽지 않고 # 뒤만 바뀐다(hashchange). 처음 열 때만 읽으면 아무 일도 없고
// 비밀이 주소창과 방문 기록에 남았다(PR #48 재리뷰 2). 처음 열 때와 같이 기억하고 주소창에서 뺀 뒤, 로비면 그 분대를 곧바로 묻는다.
// 작전 중이면 작전은 그대로 둔다. 링크를 붙여 넣었다고 싸우던 작전에서 끌어내지 않는다. 바뀐 분대는 로비에서 시작하는 작전부터 쓴다
// (결과 화면의 다음 작전은 그 방에 들어갈 때 쓴 분대로 간다).
window.addEventListener('hashchange', () => {
  const link = readSquadLink(location.hash);
  if (link.secret === undefined && !link.malformed) return;
  const switched = takeSquadLink(link);
  // 첫 방문 화면이면 처음 열 때처럼 로비를 보인다. 분대의 작전에 곧바로 합류하게 하려는 것이다.
  const fromWelcome = !$('welcome').hidden && !connecting;
  if (fromWelcome) { $('welcome').hidden = true; $('lobby').hidden = false; }
  if ($('lobby').hidden) {
    if (link.malformed) toast('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
    else if (switched) toast('받은 링크의 분대로 바꿨습니다 · 로비에서 시작하는 작전부터');
    return;
  }
  $('lobby-error').textContent = '';
  linkError.textContent = link.malformed ? '분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.' : '';
  // 다시 알 때까지 주된 버튼을 막는다(renderSquad). 옛 분대의 작전을 보인 채 새 분대로 들어가지 않게 한다.
  if (link.secret !== undefined) {
    // 남아 있던 초대(결과 화면에서 받은 다음 작전, 초대 링크)는 치운다. 두면 분대를 바꿨다고 알리면서 주된 버튼과 Enter가 그 초대의 방으로
    // 들어갔다(PR #48 16차 리뷰 1). 같은 링크를 새 탭에서 열어도 분대의 작전이 앞에 선다. 방 코드는 입력란에 남는다.
    if (invitedRoom !== undefined) showInvite();
    squadOp = undefined;
    if (switched) showSquadNote('받은 링크의 분대로 바꿨습니다'); else renderSquad();
    focusCallsign();
  }
  // 로비를 아래로 내려 둔 채 붙여 넣었으면 그 결과가 보이게 올린다.
  (link.malformed ? linkError : $('squad-status')).scrollIntoView({ block: 'nearest' });
  // 첫 방문 화면에서 막 보인 로비는 링크의 모양이 틀렸어도 묻는다. 숨어 있던 동안에는 묻지 않아 기억하는 분대의 상태를 모르므로,
  // 묻지 않으면 주된 버튼이 "작전 확인 중"으로 잠긴 채 남았다(PR #48 3차 리뷰 7).
  if (link.secret !== undefined || fromWelcome) void refreshSquad();
});

restoreFailed();
const saved = savedGuest();
const invite = readInvite(location.search);
const squadInvite = readSquadLink(location.hash);
if (takeSquadLink(squadInvite)) showSquadNote('받은 링크의 분대로 바꿨습니다');
// 초대가 없거나 모양이 틀렸으면 주소의 ?room을 바로 뺀다.
if (invite.room === undefined) showInvite();
// 분대 주소를 열었으면 있던 방으로 저절로 돌아가지 않고 로비에서 분대의 작전을 보인다. 그 작전이 이 탭의 방이면 참가를 누를 때 돌아간다(enter).
// 그리기 파일 때문에 스스로 새로 고친 탭(reopened)은 주소에 다른 방의 초대가 남아 있어도 들어가던 방으로 돌아간다. 초대를 두고 새 작전을 시작한
// 사람이다. 초대는 새로 고치지 않았을 때처럼 첫 스냅샷에서 치운다.
if (saved && squadInvite.secret === undefined && (reopened !== null || invite.room === undefined || invite.room === saved.room)) {
  // 이 탭이 들어가 있던 방으로 돌아간다. 그 방의 초대 링크를 다시 연 것이어도 이미 그 방의 대원이므로 새로 참가하지 않는다.
  // 그 방의 초대는 남겨 두었다가 첫 스냅샷에서 치운다. 복구 정보가 만료되어 들어가지 못하면(1008) 로비가 그 방의 참가를 보인다(PR #31 리뷰 1).
  guest = saved;
  rememberTutorialRoom(saved.room);
  rememberSquadRoom(saved.room);
  if (invite.room !== undefined) showInvite(invite.room);
  // 모양이 틀린 분대 링크(메신저가 잘라 버린 링크)는 주소창에서 뺐다. 작전으로 돌아가므로 로비 대신 알림으로 알린다. 열린 탭에 붙여 넣었을 때와
  // 같다. 알리지 않았을 때는 링크가 말없이 사라져 받은 사람이 분대에 든 줄 알았다(PR #48 10차 리뷰 1).
  if (squadInvite.malformed) toast('분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.');
  if (reopened !== null) {
    const carried = JSON.parse(reopened) as { returned: boolean; notices: string[] };
    returned = carried.returned;
    for (const notice of carried.notices) toast(notice);
  }
  void openOperation(true);
} else {
  // 다른 방의 초대 링크로 왔으면 있던 방으로 돌아가지 않고 초대받은 방의 참가를 보인다. 링크를 누른 사람은 그 방에 들어가려는 것이다.
  // 저장된 복구 정보는 지우지 않는다. 참가하지 않고 뒤로 가면 있던 방으로 돌아갈 수 있고, 참가하거나 새 작전을 시작하면 덮어쓴다.
  // 초대받은 방이 들어갈 수 없는 방이면(409) 그 방으로 돌아간다(enter).
  showInvite(invite.room);
  if (invite.malformed) showLobbyError('초대 링크의 방 코드가 올바르지 않습니다. 방 코드를 직접 입력해 주세요.');
  else if (squadInvite.malformed) linkError.textContent = '분대 링크가 올바르지 않습니다. 링크를 다시 받아 주세요.';
  if (invite.room !== undefined || squadInvite.secret !== undefined) focusCallsign();
  // 처음 온 사람은 로비 대신 첫 방문 화면을 본다. 초대 링크로 온 사람(모양이 틀린 초대 포함)은 그 방의 참가 로비를 바로 보고,
  // 훈련은 나중에 로비의 훈련 버튼으로 한다(2026-11-24 사용자 결정). 친구를 기다리게 하지 않으려는 것이다.
  // PC에서는 훈련 시작 버튼에 커서를 두어 Enter로 시작한다. 터치 화면은 커서를 두지 않는다.
  // 분대 주소로 처음 온 사람도 첫 방문 화면 대신 로비를 본다. 분대의 작전에 곧바로 합류하게 하려는 것이다(초대 링크와 같은 까닭).
  if (invite.room === undefined && !invite.malformed && squadInvite.secret === undefined && !squadInvite.malformed && !tutorialDone()) {
    $('lobby').hidden = true; $('welcome').hidden = false;
    if (!touchMode) $('tutorial-start').focus();
  }
  void refreshSquad();
}
