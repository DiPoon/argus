using System.Security.Cryptography;
using System.Text;

namespace Argus.Server.Networking;

// 분대 주소의 비밀이다(이슈 #46, 2026-12-02 사용자 결정 "초대 링크 복사가 분대 주소로"). 계정 없이, 한 번 나누면 계속 쓰는 링크에
// 든 긴 비밀이 분대의 정체이고 링크를 가진 사람이 분대원이다. 비밀은 브라우저가 만든다.
// 서버는 비밀을 저장하지 않고 기록·로그·응답에 남기지 않는다. 요청을 처리하는 동안만 읽고, 비밀에서 계산한 값(Key)만 쥔다.
public static class SquadSecret
{
    // 오래 쓰는 주소라 추측할 수 없는 길이여야 한다. 6자리 방 코드처럼 짧으면 여러 날에 걸쳐 맞혀 들어올 수 있다.
    // base64url 글자 22개는 132비트를 담는다. 공식 클라이언트는 난수 16바이트(128비트)를 이 모양으로 만든다(client/src/squad.ts).
    // 서버는 글자가 무작위인지 알 수 없으므로 모양만 본다.
    public const int MinLength = 22;
    public const int MaxLength = 64;

    // 비밀의 모양이다. base64url 글자(A–Z, a–z, 0–9, -, _)만 쓴다. 주소의 # 뒤에 그대로 실린다.
    public static bool Valid(string? secret)
    {
        if (secret == null || secret.Length < MinLength || secret.Length > MaxLength)
        {
            return false;
        }
        for (int i = 0; i < secret.Length; i++)
        {
            char letter = secret[i];
            bool alphanumeric = (letter >= 'A' && letter <= 'Z') || (letter >= 'a' && letter <= 'z') || (letter >= '0' && letter <= '9');
            if (!alphanumeric && letter != '-' && letter != '_')
            {
                return false;
            }
        }
        return true;
    }

    // 서버가 쥐는 분대의 값이다. 비밀의 SHA-256이라 이 값으로 비밀을 되찾을 수 없다. 서버를 다시 켜도 같은 비밀은 같은 값이 되지만,
    // 서버는 이 값도 그 분대의 방이 하나라도 남아 있는 동안만 쥔다(RoomHost의 분대 등록부와 방의 Room.Squad). 진행 중인 방만이 아니다.
    // 끝난 방은 끝난 뒤 30초(결과 화면의 연결이 남아 있으면 그동안, 이슈 #50), replace로 둔 방은 재접속 유예 동안 남는다(PR #48 10차 리뷰 3).
    // 모양이 맞는 비밀만 넘긴다.
    public static string Key(string secret)
    {
        byte[] hash = SHA256.HashData(Encoding.UTF8.GetBytes("argus-squad:" + secret));
        return Convert.ToHexString(hash).ToLowerInvariant();
    }
}

// 분대 상태 조회의 1분 한도다(정책 squad, Program.ConfigureRateLimiter).
public static class SquadLimits
{
    // 분대 상태 조회는 참가 제한의 이 배수만큼 1분에 받는다(기본 120번). 로비는 보이는 동안 5초마다 묻는다(분에 12번).
    // 조회는 방을 만들거나 자리를 차지하지 않아 참가 제한을 먹지 않게 따로 센다(이슈 #46 "로비가 분대 상태를 다시 묻는 일이 참가 제한을 먹지 않게").
    // 한 집의 여러 사람이 한 주소로 나가도 넉넉하고, 되풀이 요청으로 서버를 붙잡지 못할 만큼은 둔다. 같은 설정(EntriesPerMinute)에서
    // 구해, 그 값을 올린 브라우저 검사의 서버에서는 함께 오른다.
    public const int ChecksPerEntry = 4;

    // 참가 제한이 아주 크면(536870912 이상) 곱이 int를 넘어 음수가 되고, 첫 조회에서 제한기를 만들다 예외가 나
    // 모든 조회가 500이 된다(PR #48 리뷰 9). 그때는 int의 최댓값으로 둔다.
    public static int ChecksPerMinute(int entriesPerMinute)
    {
        if (entriesPerMinute > int.MaxValue / ChecksPerEntry)
        {
            return int.MaxValue;
        }
        return entriesPerMinute * ChecksPerEntry;
    }
}

// 분대 주소로 상태를 묻는 요청이다(POST /api/squads/status). 비밀이 주소창이나 서버 로그에 남지 않도록 본문으로 받는다.
public sealed class SquadQuery
{
    public string? Squad { get; }

    public SquadQuery(string? squad)
    {
        Squad = squad;
    }
}

// 분대의 작전에 들어가는 요청이다(POST /api/squads/enter). 장비와 이름은 방 만들기·참가와 같다.
public sealed class SquadEntry
{
    public string? Squad { get; }
    public string? Name { get; }
    public string[]? Slots { get; }
    // 분대의 작전이 없어 새로 만들 때 고르는 맵이다(검사용 handmade·quiet·brief). 튜토리얼은 분대의 작전이 아니라 받지 않는다.
    public string? Layout { get; }
    // 로비가 본, 아무도 없는 분대의 작전 코드다. 그 작전이 아직 분대의 작전이고 여전히 아무도 없을 때만 새 작전으로 바꾼다.
    // 그 사이에 누가 들어갔거나 다른 작전으로 바뀌었으면 보통 참가처럼 분대의 지금 작전에 들어간다. 둘이 함께 눌러도 한 작전에 모인다.
    public string? Replace { get; }
    // 이 사람이 분대의 작전에 남겨 둔 대원의 복구 토큰이다(방에서 막 나온 탭). 분대의 지금 작전에 그 대원이 아직 있으면 새로 참가하지 않고
    // 그 대원으로 돌아간다(가득 찬 작전이어도). 다른 작전의 토큰이면 보통처럼 들어간다. 어느 작전인지는 서버가 정한다(PR #48 재리뷰 3).
    public string? Token { get; }

    public SquadEntry(string? squad, string? name, string[]? slots = null, string? layout = null, string? replace = null, string? token = null)
    {
        Squad = squad;
        Name = name;
        Slots = slots;
        Layout = layout;
        Replace = replace;
        Token = token;
    }
}

// 분대 상태의 답이다. 진행 중인 작전이 없으면 Operation이 null이다. 모르는 분대와 쉬는 분대를 구분하지 않는다.
// 끝난 작전은 없는 것으로 친다.
public sealed class SquadStatus
{
    public SquadOperation? Operation { get; }

    public SquadStatus(SquadOperation? operation)
    {
        Operation = operation;
    }
}

// 분대의 지금 작전이다. 로비가 참가할지, 새 작전을 고를지 정하도록 인원과 경과 시간을 보인다.
public sealed class SquadOperation
{
    public string Room { get; }
    // 방에 든 대원 수다. 연결이 끊겨 복구를 기다리는 대원도 든다.
    public int Players { get; }
    // 지금 방에 있는 대원 수다. "작전에서 나가기"로 나오지 않은 대원이다(접속해 있거나, 막 참가해 접속을 기다리거나, 끊겨 돌아오기를 기다림).
    // 0이면 모두 나가기로 떠난 작전이다. 망이 끊긴 대원은 떠난 것으로 치지 않는다(RoomHost.CountPresent).
    public int Present { get; }
    // 지금 싸우는 대원 수다. 접속해 있고 살아 있거나 투입 중인 대원이다.
    public int Fighting { get; }
    // 방에 들 수 있는 사람의 수다(Rules.MaxPlayers). 이만큼 차면 들어오지 못한다(가득 참). 넘지 않으면 투입 자리가 찼어도 들어와 구경한다(이슈 #47).
    public int MaxPlayers { get; }
    // 투입 자리를 가진 대원 수다. 나머지(players - seated)는 자리 없이 구경하거나 아직 한 번도 투입하지 않은 대원이다.
    public int Seated { get; }
    // 투입 자리의 수다(Rules.Seats).
    public int Seats { get; }
    // staging(아직 아무도 투입하지 않음)이나 active다.
    public string Phase { get; }
    // 첫 투입 뒤 지난 초다. 스냅샷의 elapsed와 같다.
    public double Elapsed { get; }

    public SquadOperation(string room, int players, int present, int fighting, int maxPlayers, int seated, int seats, string phase, double elapsed)
    {
        Room = room;
        Players = players;
        Present = present;
        Fighting = fighting;
        MaxPlayers = maxPlayers;
        Seated = seated;
        Seats = seats;
        Phase = phase;
        Elapsed = elapsed;
    }
}
