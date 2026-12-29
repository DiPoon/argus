// 이 탭의 복구 정보(참가 정보, 나온 대원, 훈련 방, 분대 방, 접속해 본 대원, 스스로 새로 고친 표시,
// 그리기 파일을 받지 못해 나온 방)를 두는 곳이다. 새로 고쳐도 이어지게 탭별 sessionStorage에 두고, 쓸 수 없으면 이
// 페이지의 메모리에 둔다(이슈 #70). 메모리에 두면 페이지가 살아 있는 동안은 저장소가 될 때와 같고, 새로 고치면 사라진다. 토큰과 분대 비밀이
// 들므로 localStorage 같은 탭 밖의 저장소로는 옮기지 않는다.
// 저장소는 셋으로 실패한다: sessionStorage에 닿는 것만으로 예외(저장소를 막은 브라우저), 값이 null(Firefox의 dom.storage.enabled=false. 부르면
// TypeError), 읽기는 되는데 쓰기만 예외(용량이 참). 그래서 저장소를 만지는 줄을 모두 여기서 감싼다. 감싸지 않았을 때는 로비에서 버튼을 눌러도 아무
// 일이 없거나, 서버가 대원을 만든 뒤에 멈춰 누를 때마다 대원이 하나씩 늘었다.

// 저장소에 넣거나 지우지 못한 값이다. 저장소의 값보다 앞선다. null은 지우지 못한 자리다(저장소에 남은 옛 값을 읽지 않는다).
const memory = new Map<string, string | null>();

export function readTab(key: string): string | null {
  const kept = memory.get(key);
  if (kept !== undefined) return kept;
  try { return sessionStorage.getItem(key); } catch { return null; }
}

// 저장소에 넣었으면 참이다. 거짓이면 새로 고친 뒤에는 이 값이 없다.
export function writeTab(key: string, value: string): boolean {
  try {
    sessionStorage.setItem(key, value);
    memory.delete(key);
    return true;
  } catch {
    // 옛 값은 지운다. 남기면 새로 고친 탭이 지난 방의 대원으로 돌아간다.
    removeTab(key);
    memory.set(key, value);
    return false;
  }
}

export function removeTab(key: string) {
  try {
    sessionStorage.removeItem(key);
    memory.delete(key);
  } catch { memory.set(key, null); }
}
