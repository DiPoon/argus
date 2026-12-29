using System.Text.Json.Serialization;

namespace Argus.Server.Game;

// 모든 위치·피해·기술 시간은 서버가 계산한 값이다. JSON 속성명은 camelCase다.
// 팀 전체가 똑같이 받는 부분만 담는다. 수신자별 값(you, 보급, 기다리는 누름, 벽·규칙·맵)은 PersonalSnapshot에 있고
// 직렬화한 뒤 이어 붙이므로, 이 클래스에는 수신자별 속성을 두지 않는다.
public sealed class SnapshotMessage
{
    public string Type { get; set; } = "snapshot";
    public int Version { get; set; } = 6;
    public string Room { get; set; } = "";
    public double Now { get; set; }
    public double Elapsed { get; set; }
    public string Phase { get; set; } = "";
    public string? Result { get; set; }
    // 분대가 탈출 지점의 칸을 보기 전에는 null이다.
    public ExtractionSnapshot? Extraction { get; set; }
    public int MapRevision { get; set; }
    // 투입 자리의 수다(Rules.Seats, 이슈 #47). 대원마다 가진 자리의 번호는 players의 seat다.
    public int Seats { get; set; } = Rules.Seats;
    // 작전이 시작된 뒤 분대가 처치한 적의 수다(Match.SquadKills). 나간 대원의 처치도 들어 있어, 명단의 kills를 더한 값보다 클 수 있다(이슈 #71).
    public int SquadKills { get; set; }
    public List<PlayerSnapshot> Players { get; set; } = new List<PlayerSnapshot>();
    public List<EnemySnapshot> Enemies { get; set; } = new List<EnemySnapshot>();
    public List<EffectSnapshot> Effects { get; set; } = new List<EffectSnapshot>();
    // 정수 좌표라 double보다 직렬화가 빠르다. 전송되는 JSON은 같다.
    public List<int[]> Sight { get; set; } = new List<int[]>();
    public List<FacilitySnapshot> Facilities { get; set; } = new List<FacilitySnapshot>();
    public List<NoticeSnapshot> Notices { get; set; } = new List<NoticeSnapshot>();
}

// 누름 하나의 결과다(PressOutcome). seq는 그 누름을 실은 입력의 순번, result는 started·dropped·replaced다.
public sealed class PressOutcomeMessage
{
    public long Seq { get; set; }
    public int Slot { get; set; }
    public string Result { get; set; } = "";
}

// 수신자마다 다른 값만 담는다. 공통 부분과 따로 직렬화해 앞에 이어 붙인다.
// 수신자별 값을 새로 추가하면 여기에 둔다. 공통 부분(SnapshotMessage)에 두면 모든 수신자에게 같은 값이 간다.
public sealed class PersonalSnapshot
{
    public string You { get; set; } = "";
    // 보급 대기 시간이 대원마다 달라 보급 목록 전체를 수신자별 값으로 다룬다.
    public List<SupplySnapshot> Supplies { get; set; } = new List<SupplySnapshot>();
    // 수신자가 눌렀지만 아직 시작하지 못해 기다리는 누름의 슬롯이다(Player.Waiting). 누른 차례대로이고, 없으면 빠진다.
    // 기다리는 누름은 그 버튼을 누르고 있는 동안만 남는다. 그래서 클라이언트는 이 값으로, 그 슬롯을 누르고 있는 것이 서버에서
    // 아직 뜻이 있는지를 안다. 한 슬롯에 묶인 입력이 여럿일 때(1번 키와 좌클릭, 한 버튼의 두 손가락) 겹쳐 누른 입력이
    // 새 누름인지 가리는 데 쓴다. 진행 중인 기술은 대원의 actions에 있지만, 기다리는 누름은 다른 곳에 드러나지 않는다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int[]? Waiting { get; set; }
    // 기다리는 누름 가운데 버튼을 이미 뗀 것의 슬롯이다(WaitingPress.Held가 꺼진 것). 없으면 빠진다.
    // 뗀 누름도 방금 들어왔으면 다음 틱까지 남으므로 Waiting에 실린다. 그 누름은 다음 틱에 앞의 기술이 끝나면 시작하고 아니면 버려진다.
    // 슬롯 번호만으로는 쥐고 있는 누름과 가를 수 없다. 클라이언트가 내 기술 차례를 미리 계산할 때(대시의 예측) 둘을 같게 보면,
    // 뗀 누름의 버튼을 다시 눌렀을 때 차례가 서버와 달라진다. 서버는 뗀 누름을 버리고 새 누름을 맨 뒤에 넣는데, 쥐고 있는
    // 누름이었다면 자리를 그대로 둔다(Match.Press). 한 슬롯의 기다리는 누름은 하나뿐이라 슬롯 번호로 적어도 헷갈리지 않는다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int[]? WaitingReleased { get; set; }
    // 수신자가 체력을 깎인 횟수다(Player.HurtCount, 작전 내내 늘기만 함). 화면은 이 수가 늘면 "내가 맞은 소리"를 내고, 훈련 중이면
    // 안내에 "체력을 잃었습니다" 줄을 띄운다(이슈 #51). 체력이나 효과 자리로
    // 짐작하면, 겹쳐 선 동료가 맞거나 같은 0.1초에 보급을 받거나 내 피격이 시야 밖일 때 틀렸다(PR #42 리뷰 1·ee96b62·c1d5077·572ee03·be47593).
    // 수신자 자신의 체력 변화 말고는 알리지 않는다.
    public int HurtCount { get; set; }
    // 지난 1초 동안 서버가 처리를 끝낸 수신자의 누름과 그 결과다(Player.PressOutcomes, 난 차례). 없으면 빠진다. 화면은 앞 기술 뒤에서
    // 기다리던 누름이 시작했는지, 버려졌는지, 같은 슬롯의 다른 누름이 대신했는지를 이것으로 안다. 수신자 자신의 누름 말고는 알리지 않는다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public PressOutcomeMessage[]? Presses { get; set; }
    // 지금 보이는 효과 가운데 수신자에게 난 피격 효과의 id다. 없으면 빠진다. 화면이 내 피격 효과를 동료가 맞은 소리로 한 번 더 내지 않게
    // 거르는 데 쓴다. 공통 효과 목록(effects)에 이미 실린 것만 담는다(같은 시야 검사).
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int[]? HurtEffects { get; set; }
    // 벽은 수신자가 아직 받지 못한 판일 때만, 맵과 규칙은 아직 받지 못했을 때만 담는다.
    // 벽은 받은 판이 있으면 그 뒤로 바뀐 칸만(WallChanges), 처음이거나 바뀐 칸이 많으면 배열 전체(Walls)를 담는다. 둘은 함께 오지 않는다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public byte[]? Walls { get; set; }
    // 받은 판 뒤로 바뀐 칸이다. [칸 번호, 값, 칸 번호, 값, …] 순서이고 앞에서부터 차례로 적용한다. 같은 칸이 두 번 나올 수 있다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int[]? WallChanges { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public MapSnapshot? Map { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public RulesSnapshot? Rules { get; set; }
}

public sealed class PlayerSnapshot
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string[] Slots { get; set; } = Array.Empty<string>();
    public string State { get; set; } = "";
    public bool Connected { get; set; }
    public bool HasDeployed { get; set; }
    // 가진 투입 자리의 번호(1~seats)다. 0이면 자리 없이 구경한다(Player.Seat, 이슈 #47).
    public int Seat { get; set; }
    // 그리기용 좌표(소수 둘째 자리로 반올림)다.
    public double X { get; set; }
    public double Y { get; set; }
    // 예측용 좌표다. 고정소수점의 Raw(4096분의 1 단위 정수)를 반올림 없이 보내, 클라이언트가 서버와 같은 자리에서 계산을 시작하게 한다.
    public long RawX { get; set; }
    public long RawY { get; set; }
    public double Aim { get; set; }
    public double Hp { get; set; }
    public double MaxHp { get; set; }
    public int Mana { get; set; }
    public int MaxMana { get; set; }
    // 지금 기술이 끝나 다음 기술을 쓸 수 있을 때까지 남은 시간(초)이다. 기술을 쓰고 있지 않으면 0이다.
    // 버튼을 누르고 있어 기운이 이어지는 중이면 최대 기운 시간까지 누른다고 보고 센다.
    public double Busy { get; set; }
    public List<ActionSnapshot> Actions { get; set; } = new List<ActionSnapshot>();
    public double Deploy { get; set; }
    public int Kills { get; set; }
    public int Deaths { get; set; }
    public long Ack { get; set; }
    public double LandingX { get; set; }
    public double LandingY { get; set; }
}

// 대원의 기술과 적의 행동을 같은 모양으로 담는다. 둘 다 기운이 도는 동안 → 장판이 깔린 동안 → 회복 순서로 진행한다.
public sealed class ActionSnapshot
{
    public int Id { get; set; }
    public string Skill { get; set; } = "";
    // 지금 단계의 상성 종류다. 기운이 도는 동안에는 기운의 종류, 장판이 깔린 동안에는 장판의 종류다.
    // 상성 없는 장판(받아치기의 반격)이 깔린 동안에는 none이다.
    public string Kind { get; set; } = "";
    public int Slot { get; set; }
    public int Tier { get; set; } = 1;
    // 대원의 기술은 aura(기운) → zone(장판) → recovery, 적의 행동은 telegraph(예고, 기운이 돈다) → active(공격 창, 장판이 나감) → recovery다.
    // 대원의 대시는 기운도 장판도 없이 시작부터 끝까지 dash다.
    public string Phase { get; set; } = "";
    public double Aim { get; set; }
    public double StartedAt { get; set; }
    // 장판이 나가는 시각이다. 이때부터 몸의 기운은 없다. 서버가 지금 정해 둔 틱 그대로다(추측을 섞지 않는다).
    // 대원이 버튼을 누르고 있어 기운이 이어지는 중(Held)이면 지금 놓았을 때 나가는 시각이고, 누르고 있는 동안 한 틱씩 뒤로 밀린다.
    // 뒤의 두 시각도 함께 밀린다.
    public double ContactAt { get; set; }
    // 장판이 걷히는 시각이다.
    public double ActiveUntil { get; set; }
    public double EndsAt { get; set; }
    // 대원이 버튼을 누르고 있어 기운이 이어지는 중인지다. 이어지는 동안에는 ContactAt이 되어도 장판이 나가지 않고 한 틱씩 미뤄진다.
    // 버튼을 놓았거나 최대 기운 시간에 닿았으면 false다. 적의 행동에는 빠진다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public bool? Held { get; set; }
    // 대원이 버튼을 계속 누르고 있을 때 장판이 나가는 시각이다(시작 + 최대 기운 시간을 틱으로 올린 값). 장판은 이보다 늦게 나가지 않는다.
    // 적의 행동에는 빠진다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public double? HoldUntil { get; set; }
    public double Range { get; set; }
    public double HalfWidth { get; set; }
    // 대시가 가는 방향(길이 1)의 고정소수점 Raw다. 대원의 대시에만 있다. 화면이 내 대시를 서버와 같은 계산으로 이어 그리는 데 쓴다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? DashX { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public long? DashY { get; set; }
    // 적의 행동이 노린 대원의 id다. 화면이 나를 노린 예고를 내 예측 위치 쪽으로 그리는 데 쓴다.
    // 대원의 행동과 노린 대원이 없는 행동에는 빠진다. 보이는 적의 행동이 이미 그 대원을 향하므로 숨은 정보가 아니다.
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Target { get; set; }
}

public sealed class EnemySnapshot
{
    public int Id { get; set; }
    public double X { get; set; }
    public double Y { get; set; }
    // 예측용 좌표(Raw)다. 클라이언트 예측이 대원을 막는 몸을 서버와 같은 자리로 본다.
    public long RawX { get; set; }
    public long RawY { get; set; }
    public string Kind { get; set; } = "";
    public string Name { get; set; } = "";
    public double Radius { get; set; }
    public double Hp { get; set; }
    public int MaxHp { get; set; }
    public int[] Tiers { get; set; } = Array.Empty<int>();
    public ActionSnapshot? Action { get; set; }
}

// 효과는 서버에서 사라지는 틱으로 다루지만 보낼 때는 초(until)로 바꾼다.
public sealed class EffectSnapshot
{
    public int Id { get; set; }
    public double X { get; set; }
    public double Y { get; set; }
    public string Kind { get; set; } = "";
    public double Until { get; set; }
}

// 안내도 서버에서는 나온 틱으로 다루고 보낼 때 초(at)로 바꾼다. 클라이언트는 순번(id)으로 새 안내를 가린다.
public sealed class NoticeSnapshot
{
    public int Id { get; set; }
    public double At { get; set; }
    public string Text { get; set; } = "";
}

public sealed class FacilitySnapshot
{
    public int Id { get; set; }
    public double X { get; set; }
    public double Y { get; set; }
    public double Hp { get; set; }
    public double MaxHp { get; set; }
}

public sealed class SupplySnapshot
{
    public int Id { get; set; }
    public double X { get; set; }
    public double Y { get; set; }
    // 보급 종류(camp·field·objective)다. 시설 자리 상자도 field다.
    public string Kind { get; set; } = "";
    public bool Objective { get; set; }
    public bool Collected { get; set; }
    // 남은 횟수다. 0이면 다 쓴 상자다. 부목표 상자는 1에서 회수하면 0이 된다.
    public int Uses { get; set; }
    public double Cooldown { get; set; }
}

public sealed class ExtractionSnapshot
{
    public double X { get; set; }
    public double Y { get; set; }
    public double Progress { get; set; }
    public double Duration { get; set; }
    public bool Unlocked { get; set; }
}

public sealed class MapSnapshot
{
    public int Width { get; set; }
    public int Height { get; set; }
    public int Cell { get; set; }
    public int Columns { get; set; }
    public int Rows { get; set; }
    public double CampX { get; set; }
    public double CampY { get; set; }
}

public sealed class RulesSnapshot
{
    public double Deploy { get; set; }
    public double Speed { get; set; }
    public double PlayerRadius { get; set; }
    public double GuardHalfAngle { get; set; }
    // 기운이 도는 가장 긴 시간(초)이다. 버튼을 누르고 있어도 이 시간이 지나면 장판이 나간다.
    public double MaxAuraSeconds { get; set; }
    public List<SkillDefinition> Skills { get; set; } = new List<SkillDefinition>();
}
