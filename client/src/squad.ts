// 분대 주소다(이슈 #46, 2026-12-02 사용자 결정 "초대 링크 복사가 분대 주소로").
// 계정 없이, 한 번 나누면 계속 쓰는 링크다. 링크의 # 뒤에 든 긴 비밀이 분대의 정체이고, 링크를 가진 사람이 분대원이다.
// 비밀은 브라우저가 만든다. # 뒤는 브라우저가 서버로 보내지 않으므로 주소창의 링크가 서버 로그나 Referer에 남지 않는다.
// 서버는 요청 본문으로 받은 비밀에서 계산한 값과 분대의 지금 작전만 쥐고, 비밀은 어디에도 두지 않는다(server Networking/Squads.cs).

// 서버가 받는 비밀의 모양이다(SquadSecret.Valid). base64url 글자 22~64개다.
const secretPattern = /^[A-Za-z0-9_-]{22,64}$/;

export const validSquadSecret = (secret: string) => secretPattern.test(secret);

// 난수 16바이트(128비트)를 base64url(덧붙이는 = 없음)로 쓴 22글자다. 오래 쓰는 주소라 추측할 수 없어야 한다.
export function newSquadSecret(random: (bytes: Uint8Array) => Uint8Array = bytes => crypto.getRandomValues(bytes)) {
  const bytes = random(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// 분대 주소다. 보내는 사람의 주소에 붙은 다른 인자(?touch·?layout·?room)는 싣지 않는다. 받은 사람의 화면을 바꾸면 안 된다.
export const squadLink = (origin: string, pathname: string, secret: string) => `${origin}${pathname}#squad=${secret}`;

// 주소의 # 뒤에서 분대 비밀을 읽는다. squad가 없으면 아무것도 없고, 모양이 틀렸으면 malformed다.
export function readSquadLink(hash: string): { secret?: string; malformed: boolean } {
  const value = new URLSearchParams(hash.replace(/^#/, '')).get('squad');
  if (value === null) return { malformed: false };
  const secret = value.trim();
  return validSquadSecret(secret) ? { secret, malformed: false } : { malformed: true };
}

// 분대 주소를 주소창에서 뺀다. 읽은 뒤에는 브라우저가 기억하므로 주소창(방문 기록, 화면 공유)에 비밀을 남기지 않는다.
export function withoutSquadLink(href: string) {
  const url = new URL(href);
  url.hash = '';
  return url.href.replace(/#$/, '');
}

// 이 브라우저가 기억하는 분대다. 브라우저마다 하나다(탭끼리 함께 쓰고 창을 닫아도 남는다).
// 저장소를 쓸 수 없는 창(저장소를 막은 창)이면 이 페이지에서만 기억한다. 링크를 다시 열거나 새로 만들면 된다.
// 다른 탭이 분대를 바꾸면 이 탭이 storage 이벤트로 이 이름을 받아 다시 묻는다(main.ts).
export const squadKey = 'argus-squad';
let remembered: string | undefined;

export function rememberedSquad(): string | undefined {
  try {
    const stored = localStorage.getItem(squadKey);
    if (stored !== null && validSquadSecret(stored)) return stored;
  } catch { /* 아래의 이 페이지 값을 쓴다. */ }
  return remembered;
}

export function rememberSquad(secret: string) {
  remembered = secret;
  try { localStorage.setItem(squadKey, secret); } catch {
    // 이 페이지에서만 기억한다. 쓰지 못했으면(저장 용량 초과 등) 저장소의 옛 분대를 지운다. 남겨 두면 rememberedSquad가 그것을 먼저 돌려줘,
    // 새 분대를 만들거나 받은 링크를 열어도 옛 분대에 남았다(PR #48 4차 리뷰 4).
    try { localStorage.removeItem(squadKey); } catch { /* 저장소를 아예 쓸 수 없는 창이면 읽기도 실패해 이 페이지 값을 쓴다. */ }
  }
}
