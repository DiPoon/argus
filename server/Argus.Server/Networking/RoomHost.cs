using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Argus.Server.Game;
using Argus.Server.Recording;

namespace Argus.Server.Networking;

// 연결로 보낼 메시지와, 그 안에 바뀌지 않는 정보가 담겼는지를 함께 둔다.
public sealed class OutgoingMessage
{
    public byte[] Bytes { get; }
    // 담긴 벽 정보의 판 번호다. 벽이 없으면 -1이다.
    public int WallRevision { get; }
    // 규칙과 맵 정보를 담았는지 나타낸다.
    public bool HasStatic { get; }

    public OutgoingMessage(byte[] bytes, int wallRevision, bool hasStatic)
    {
        Bytes = bytes;
        WallRevision = wallRevision;
        HasStatic = hasStatic;
    }
}

public sealed class Peer
{
    public long Connection { get; }
    public bool Replaced { get; set; }
    // 그 대원이 이 연결 밖에서 돌아갔다(RoomHost.Rejoin). 이 연결이 늦게 보낸 leave 메시지는 버린다. 나가기를 누른 옛 연결이 느린 망에 있어
    // leave가 늦게 닿는 사이 사용자가 다른 망으로 같은 대원에 돌아가면, 새 연결이 붙기 전에 닿은 그 leave가 돌아간 대원을 다시 떠난 것으로 적어
    // 다른 분대원의 바꾸기가 통과했다(PR #48 7차 리뷰 2). 방 잠금 안에서 읽고 쓴다.
    public bool Retired { get; set; }
    public Channel<OutgoingMessage> Outgoing { get; }
    // 오류 안내와 pong을 보내는 통로다. 스냅샷은 느린 연결에서 오래된 것부터 버려도 되지만 이 메시지들은
    // 버려지면 안 되므로 따로 둔다. 읽지 않는 연결이 ping만 쏟아 서버 메모리를 늘리지 못하도록 용량은 둔다.
    // 이 통로가 차면 새 메시지를 버리며, 그 피해는 스스로 넘치게 만든 연결만 입는다.
    public Channel<OutgoingMessage> Control { get; }
    // 실제로 보낸 벽 판 번호와 규칙·맵 전송 여부다. 느린 수신자에게 쌓인 메시지는 버려질 수 있으므로
    // 만들 때가 아니라 보낸 뒤에 기록한다. 보내는 작업과 방송이 다른 스레드에서 쓰고 읽으므로 volatile로 둔다.
    private volatile int _sentWallRevision = -1;
    private volatile bool _sentStatic;

    public int SentWallRevision
    {
        get
        {
            return _sentWallRevision;
        }
    }

    public bool SentStatic
    {
        get
        {
            return _sentStatic;
        }
    }

    public Peer(long connection)
    {
        Connection = connection;
        BoundedChannelOptions options = new BoundedChannelOptions(2);
        options.FullMode = BoundedChannelFullMode.DropOldest;
        options.SingleReader = true;
        options.SingleWriter = false;
        Outgoing = Channel.CreateBounded<OutgoingMessage>(options);
        BoundedChannelOptions controlOptions = new BoundedChannelOptions(32);
        controlOptions.FullMode = BoundedChannelFullMode.DropWrite;
        controlOptions.SingleReader = true;
        controlOptions.SingleWriter = false;
        Control = Channel.CreateBounded<OutgoingMessage>(controlOptions);
    }

    // 메시지를 실제로 보낸 뒤에 부른다.
    public void MarkSent(OutgoingMessage message)
    {
        if (message.WallRevision >= 0)
        {
            _sentWallRevision = message.WallRevision;
        }
        if (message.HasStatic)
        {
            _sentStatic = true;
        }
    }

    // 두 통로의 메시지를 소켓으로 보낸다. 오류 안내와 pong을 스냅샷보다 먼저 보낸다.
    // 스냅샷 통로가 닫히면(연결 교체·해제·방 닫힘) 끝나고, 취소되면 OperationCanceledException으로 끝난다.
    public async Task Send(WebSocket socket, CancellationToken token)
    {
        // 끝나지 않은 기다림은 다음 차례에도 그대로 쓴다. 차례마다 새로 기다리면, 메시지가 드문 제어 통로에
        // 끝나지 않은 기다림이 스냅샷마다 하나씩 쌓인다. ping을 보내지 않는 연결에서는 끝없이 쌓인다.
        Task<bool>? controlReady = null;
        Task<bool>? snapshotReady = null;
        while (true)
        {
            // 오류 안내와 pong을 먼저 모두 보낸다. 이 통로의 메시지는 스냅샷과 달리 버려지지 않는다.
            while (Control.Reader.TryRead(out OutgoingMessage? control))
            {
                await socket.SendAsync(control.Bytes.AsMemory(), WebSocketMessageType.Text, true, token);
            }
            if (Outgoing.Reader.TryRead(out OutgoingMessage? message))
            {
                await socket.SendAsync(message.Bytes.AsMemory(), WebSocketMessageType.Text, true, token);
                // 실제로 보낸 뒤에야 이 연결이 바뀌지 않는 정보를 받았다고 본다.
                MarkSent(message);
                continue;
            }
            // 둘 다 비었으면 어느 쪽이든 새 메시지가 올 때까지 기다린다.
            if (controlReady == null || controlReady.IsCompleted)
            {
                controlReady = Control.Reader.WaitToReadAsync(token).AsTask();
            }
            if (snapshotReady == null || snapshotReady.IsCompleted)
            {
                snapshotReady = Outgoing.Reader.WaitToReadAsync(token).AsTask();
            }
            Task<bool> first = await Task.WhenAny(controlReady, snapshotReady);
            // 취소되었으면 여기서 예외로 끝난다. 취소된 기다림은 곧바로 끝나므로, 넘어가면 같은 자리를 헛돈다.
            bool open = await first;
            if (!open)
            {
                // 스냅샷 통로가 닫혀 끝나더라도 이미 들어온 오류 안내와 pong은 마저 보낸다.
                // 두 기다림이 함께 깨면 어느 쪽이 먼저인지 정해져 있지 않아, 여기서 비우지 않으면 남은 메시지를 버린다.
                while (Control.Reader.TryRead(out OutgoingMessage? remaining))
                {
                    await socket.SendAsync(remaining.Bytes.AsMemory(), WebSocketMessageType.Text, true, token);
                }
                return;
            }
        }
    }
}

// 스냅샷을 방송할 시각을 정한다. 방송 간격은 0.1초다.
public sealed class PublishSchedule
{
    public const double Interval = 0.1;
    private double _next;

    // 이번 틱에 방송할지 정하고, 방송하면 다음 방송 시각을 정한다.
    public bool Due(double current)
    {
        if (current < _next)
        {
            return false;
        }
        // 다음 방송 시각은 실제로 깨어난 시각이 아니라 이번 방송의 예정 시각에서 잡는다.
        // 깨어난 시각에서 잡으면, 타이머 주기(1/30초를 밀리초 단위로 내린 33ms) 세 번이 0.1초에 조금 못 미치거나
        // 조금만 늦게 깨어나도 방송이 한 틱씩 밀려 실제로는 8Hz 안팎이 된다.
        _next += Interval;
        // 서버가 오래 멈췄다 깨어나 방송을 한 번 이상 건너뛰었으면, 밀린 방송을 몰아서 보내지 않고 지금부터 다시 센다.
        if (_next <= current)
        {
            _next = current + Interval;
        }
        return true;
    }
}

// 벽시계로 지난 시간에 맞춰, 깨어날 때마다 진행할 틱 수를 정한다. 게임은 정수 틱으로만 진행하고
// 한 틱에 못 미치는 남은 시간은 다음에 깨어날 때로 넘긴다. 그래서 서버가 언제 깨어났는지는 결과에 영향을 주지 않는다.
// 타이머 주기(33ms)가 틱(33.3ms)보다 조금 짧고 깨어나는 시각도 흔들리므로, 가끔은 진행할 틱 없이 깨어나거나
// 한 번에 두 틱을 진행한다.
public sealed class TickClock
{
    // 한 번 깨어날 때 진행하는 틱 수의 상한이다. 8틱은 약 0.27초다.
    public const int MaxTicksPerWake = 8;
    // 서버 타이머의 실제 주기다. PeriodicTimer는 주기를 밀리초 단위로 내려 쓰므로 1/30초(33.3ms)가 33ms가 된다.
    // 타이머와 검사가 이 값을 함께 써서, 틱 빈도를 바꿔도 검사가 실제 타이머와 어긋나지 않게 한다.
    public static readonly TimeSpan TimerPeriod = TimeSpan.FromMilliseconds(Math.Floor(Rules.Step * 1000));
    // 시작한 뒤 지금까지 진행하기로 한 틱 수다.
    private long _ticked;

    // current는 시작한 뒤 지난 초다. 이번에 진행할 틱 수를 돌려준다.
    public int Due(double current)
    {
        long due = (long)Math.Floor(current * Rules.TicksPerSecond);
        long behind = due - _ticked;
        if (behind <= 0)
        {
            return 0;
        }
        // 절전이나 디버거로 서버가 멈췄다 깨어나도 밀린 시간을 한꺼번에 따라잡지 않는다.
        // 따라잡으면 잠금을 쥔 채 수천 틱을 돌리고, 아무도 보지 못하는 사이에 대원이 죽거나 작전이 끝난다.
        // 넘친 시간은 게임 시간에서 버린다. 처리가 밀릴수록 다음에 진행할 틱이 늘어나는 악순환도 막는다.
        if (behind > MaxTicksPerWake)
        {
            behind = MaxTicksPerWake;
        }
        // 버린 시간까지 진행한 것으로 친다.
        _ticked = due;
        return (int)behind;
    }
}

public sealed class Room
{
    public object Gate { get; } = new object();
    public Match Match { get; }
    public Dictionary<string, Player> Tokens { get; } = new Dictionary<string, Player>();
    public Dictionary<string, Peer> Peers { get; } = new Dictionary<string, Peer>();

    // 그 연결이 지금 그 대원에게 붙어 있는 연결인지만 본다. 그 연결의 메시지를 받을지는 RoomHost.Hears가 정한다. 방 잠금 안에서 부른다.
    public bool Holds(Player player, Peer peer)
    {
        Peer? current;
        if (!Peers.TryGetValue(player.Id, out current))
        {
            return false;
        }
        return current == peer;
    }
    public DateTime LastVisit { get; set; } = DateTime.UtcNow;
    // 방을 만든 접속 주소다. 한 주소가 동시에 가질 수 있는 방 수를 셀 때 쓴다. 상한에서 뺀 주소면 null이다.
    public string? Address { get; }
    // 토큰을 마지막으로 정리했을 때의 Match.Departures 값이다.
    public int SeenDepartures { get; set; }
    // 진행에 연속해서 실패한 횟수다.
    public int Failures { get; set; }
    // 이 방의 기록 파일이다. 기록하지 않으면 null이다.
    public RecordingFile? Recording { get; set; }
    // 대원마다 마지막으로 제보를 받은 틱과, 이 방에서 받은 제보 수다. 제보로 기록을 부풀리지 못하게 센다.
    public Dictionary<string, long> ReportTicks { get; } = new Dictionary<string, long>();
    public int Reports { get; set; }
    // 대원마다 내용을 덧붙인 마지막 제보의 틱이다. 제보 하나에 내용은 한 번만 덧붙인다.
    public Dictionary<string, long> NotedTicks { get; } = new Dictionary<string, long>();
    // 이 방을 작전으로 시작한 분대의 값이다(SquadSecret.Key, 비밀이 아니다). 분대 주소 없이 만든 방(방 코드로 만든 방, 튜토리얼)은 null이다.
    // 방이 사라질 때 분대 등록부에서 이 방을 지우는 데 쓴다. 클라이언트에 보내지 않는다.
    public string? Squad { get; }
    // 끝난 분대 작전에서, 분대가 그 뒤에 시작한 가장 최근 작전의 방 코드다. 분대가 또 새 작전을 시작하면 고쳐 적고, 그 작전이 끝나거나 방이 사라지면
    // 비운다(RoomHost.AnnounceNext·RetractNext). 바뀔 때마다 이 방의 연결에 알린다.
    // 방 잠금 안에서 읽고 쓴다.
    public string? Next { get; set; }
    // 작전이 끝난 것을 진행 루프가 처음 본 시각이다(StepRoom). 끝난 방의 유예(EndedRoomGrace)를 이때와 마지막 연결 해제 가운데
    // 늦은 때부터 센다. 방 잠금 안에서 읽고 쓴다.
    public DateTime? EndedAt { get; set; }
    // 분대가 모두 떠난 이 작전을 두고 새 작전을 시작한 시각이다(RoomHost.EnterSquad의 replace). 아무도 돌아오지 않으면 이때부터 짧게만 남긴다
    // (ReplacedRoomGrace, 이슈 #50). 방 잠금 안에서 읽고 쓴다.
    public DateTime? ReplacedAt { get; set; }
    // 돌아갈 때(RoomHost.Rejoin) 바꾼 옛 복구 토큰 → 그 대원이다. 같은 옛 토큰으로 다시 오면 다시 바꾸지 않고 그 대원의 지금 토큰을 돌려준다.
    // 옛 토큰으로 접속(Attach)하면 그 토큰을 다시 지금 토큰으로 삼는다(9차 리뷰 1, 답을 받기 전에 새로 고친 탭).
    // 돌아가기의 답(새 토큰)이 망에서 사라지거나 답을 받기 전에 새로 고치면, 클라이언트에는 옛 토큰만 남는다. 표가 없을 때는 다시 누르면 새 대원으로
    // 들어가, 넷이던 작전은 가득 참(409)이고 셋 이하면 한 사람의 몸이 둘이었다(PR #48 7차 리뷰 1). HTTP 나가기(MarkLeft)는 이 표를 보지 않고
    // 지금 토큰만 받으므로, 돌아가기 전에 보낸 옛 토큰의 늦은 나가기는 여전히 아무 일도 하지 않는다(5차 리뷰 1). 대원이 빠지면 함께 치운다
    // (RemoveExpiredTokens). 방 잠금 안에서 읽고 쓴다.
    public Dictionary<string, Player> Rotated { get; } = new Dictionary<string, Player>();

    // RoomHost가 비밀 시드로 만든 Match를 받는다. 검사는 시드를 정해 만든 Match를 넘긴다.
    public Room(Match match, string? address)
        : this(match, address, null)
    {
    }

    public Room(Match match, string? address, string? squad)
    {
        Match = match;
        Address = address;
        Squad = squad;
    }

    // 기록을 끝 줄과 함께 닫고 방에서 뗀다. 방 잠금 안에서 부른다. 이미 닫았으면 아무것도 하지 않는다.
    public void CloseRecording(string reason)
    {
        if (Recording == null)
        {
            return;
        }
        Recording.Close(Match.Tick, reason);
        Match.Recorder = null;
        Recording = null;
    }

    // 대원이 모두 떠난 방에는 복구할 자리가 없으므로 곧바로 지운다. 오래 남기면 빈 방으로 방 생성을 막을 수 있다.
    // 방을 만들고 첫 대원을 넣기 전의 짧은 틈에 지워지지 않도록 2초만 기다린다.
    // 접속 없이 참가만 한 자리는 15초 뒤에 풀리므로 그런 방은 만든 지 15초 남짓이면 사라진다.
    private static readonly TimeSpan EmptyRoomGrace = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan IdleRoomGrace = TimeSpan.FromMinutes(15);
    // 끝난 작전은 이어 할 것이 없으므로 끝난 뒤(또는 그 뒤 마지막 연결이 끊긴 뒤) 이만큼만 남긴다. 결과 화면에서 잠깐 끊긴 연결이 다시 붙을 만큼이다.
    // 재접속 유예(120초)를 기다리면 짧은 작전을 연달아 할 때 끝난 방이 주소당 방 수(MaxRoomsPerAddress)를 채워
    // 다음 작전을 만들지 못했다(이슈 #46, 분대가 결과 화면에서 바로 다음 작전으로 가는 길을 만들며 잼).
    public static readonly TimeSpan EndedRoomGrace = TimeSpan.FromSeconds(30);
    // 끝난 작전의 방은 끝난 뒤 이만큼 지나면 연결이 있어도 닫는다(이슈 #50, 5분은 시험 수치). 결과 화면을 띄운 채 자리를 비운 사람이나
    // 서버가 끊긴 것을 아직 모르는 반쯤 열린 연결이 하나라도 있으면 위의 30초를 세지 않아, 그 방이 창을 닫을 때까지 주소당 방 수와
    // 서버의 방 수를 차지했다. 결과 화면의 다음 작전 버튼을 누를 시간은 넉넉히 둔다. 닫힌 결과 화면은 다시 붙으려다 만료(1008)를 받아
    // 로비로 가고, 받아 둔 다음 작전은 로비에 남는다(client-main.md의 "결과 카드").
    public static readonly TimeSpan EndedRoomLimit = TimeSpan.FromMinutes(5);
    // 모두 떠나 바꾸기로 둔 작전(ReplacedAt)은 아무도 돌아오지 않으면 이만큼만 남긴다(이슈 #50). 재접속 유예(120초) 동안 남겼을 때는
    // 장비를 바꾸러 나갔다 새 작전을 시작하기를 2분 안에 되풀이하면 둔 방들이 주소당 방 수(MaxRoomsPerAddress)를 채워 다섯째가 429였다.
    // 둔 방을 주소당 방 수에서 빼지는 않는다. 빼면 한 주소가 참가 제한 안에서 방을 계속 바꿔 2분 사이에 서버의 방 수를 채울 수 있다.
    // 그동안은 거기 남긴 몸으로 돌아갈 수 있고, 그 코드로 새로 오는 사람은 분대의 지금 작전에 든다(RoomHost.SquadFollow).
    public static readonly TimeSpan ReplacedRoomGrace = TimeSpan.FromSeconds(30);

    // "작전에서 나가기"로 나오지 않은 대원을 모두 센다. 접속해 있거나, 막 참가해 접속을 기다리거나, 연결이 끊겨 돌아오기를 기다리는 대원이다.
    // 연결만 보면 혼자 싸우던 대원이 망이 바뀌어 몇 초 끊긴 사이에 그 작전이 모두 떠난 작전으로 보여, 다른 분대원이 새 작전으로 바꿔
    // 분대가 갈라졌다(PR #48 3차 리뷰 2). 나가기 없이 창을 닫은 대원도 재접속 유예가 끝날 때까지 센다. 돌아올지 서버가 알 수 없어서다.
    // 방 잠금 안에서 부른다.
    public int CountPresent()
    {
        int present = 0;
        for (int i = 0; i < Match.Players.Count; i++)
        {
            if (!Match.Players[i].Left)
            {
                present++;
            }
        }
        return present;
    }

    // 바꾸기로 둔 뒤 지금 있는 대원이 없는 작전인지다. 누가 돌아와 있는 대원이 생기면 분대가 떠난 방이 아니라 그 사람이 이어 하는 작전이다.
    // 그 작전이 끝나도 결과를 보는 사람은 있는 대원이라 끝난 방의 규칙을 받고, 모두 다시 나가면 다시 둔 방이다. 남겨 둔 몸이 쓰러져 끝난 방도
    // 결과를 볼 사람이 없으므로 둔 방으로 친다. 방 잠금 안에서 부른다.
    public bool SetAside()
    {
        return ReplacedAt.HasValue && CountPresent() == 0;
    }

    // 방을 지울지 정한다. 기준은 마지막 참가·접속·연결 해제 시각이다.
    // 끝난 작전은 끝난 지 5분(EndedRoomLimit)이면 연결이 있어도, 바꾸기로 둔 작전은 아무도 돌아오지 않으면 30초(ReplacedRoomGrace) 뒤에 지운다.
    // 그 밖에는 연결이 모두 끊긴 방만 지운다. 끝난 작전이면 30초(EndedRoomGrace), 복구를 기다리는 대원이 있으면 15분,
    // 대원이 아무도 없으면 2초(EmptyRoomGrace) 뒤다. 끊긴 대원은 재접속 유예(120초)가 지나면 Match가 빼므로, 방은 보통 그 뒤 2초 규칙으로 지워진다.
    // 15분은 대원이 빠지지 않는 경우를 대비한 안전장치다. 진행 중인 작전은 연결이 있는 한 시간으로 닫지 않는다.
    public bool Expired(DateTime now)
    {
        if (Match.Phase == "ended" && EndedAt.HasValue && now - EndedAt.Value > EndedRoomLimit)
        {
            return true;
        }
        if (SetAside())
        {
            // 둔 때와 마지막 연결 해제 가운데 늦은 때부터 센다. 돌아왔던 사람이 다시 나가면 그때부터다. 남은 연결이 있어도 세는 것은,
            // 있는 대원이 없는데 붙어 있는 연결은 leave를 보내고도 닫지 않은 연결뿐이기 때문이다(공식 클라이언트는 보낸 뒤 닫는다).
            DateTime aside = LastVisit;
            if (ReplacedAt!.Value > aside)
            {
                aside = ReplacedAt.Value;
            }
            return now - aside > ReplacedRoomGrace;
        }
        if (Peers.Count > 0)
        {
            return false;
        }
        if (Match.Players.Count == 0)
        {
            return now - LastVisit > EmptyRoomGrace;
        }
        if (Match.Phase == "ended")
        {
            // 끝난 때와 마지막 연결 해제 가운데 늦은 때부터 센다. 마지막 연결 해제만 보면, 모두 끊긴 채 30초 넘게 흐른 뒤 작전이 끝났을 때
            // (끊긴 몸이 쓰러져 실패) 끝나는 그 틱에 방이 지워져, 재접속 유예 안에 돌아온 대원이 결과 대신 만료(1008)를 받았다(PR #48 리뷰 2).
            // 진행 루프를 거치지 않고 끝난 방(검사가 직접 진행한 방)은 끝난 때를 모르므로 마지막 연결 해제부터 센다.
            DateTime since = LastVisit;
            if (EndedAt.HasValue && EndedAt.Value > since)
            {
                since = EndedAt.Value;
            }
            return now - since > EndedRoomGrace;
        }
        return now - LastVisit > IdleRoomGrace;
    }
}

public sealed class Guest
{
    public string Room { get; }
    public string Id { get; }
    public string Token { get; }

    public Guest(string room, string id, string token)
    {
        Room = room;
        Id = id;
        Token = token;
    }
}

public sealed class EntryRequest
{
    // 검사가 손으로 만든 맵의 방을 만들 때만 쓰는 값이다. 서버 설정(Argus:Missions:AllowHandmade)이 켜져 있어야 받는다.
    public const string HandmadeLayout = "handmade";
    // 손으로 만든 맵에 적이 처음부터 없고 증원도 오지 않는 조용한 방이다. 같은 서버 설정이 켜져 있어야 받는다.
    // 조작과 화면을 보는 브라우저 검사가 쓴다. 적이 다가와 대원을 치면 그런 검사의 결과가 흔들린다.
    public const string QuietLayout = "quiet";
    // 같은 맵에 적도 시설도 없고 탈출 지점이 캠프인 짧은 방이다(이슈 #46). 캠프에 착지하고 1초면 작전이 끝난다. 같은 서버 설정이 켜져 있어야 받는다.
    // 결과 화면과 분대의 다음 작전을 실제 서버로 보는 브라우저 검사가 쓴다.
    public const string BriefLayout = "brief";
    // 튜토리얼 훈련장이다. 처음 온 사람이 로비에서 고른다(이슈 #36). 서버 설정 없이 받는다.
    public const string TutorialLayout = "tutorial";
    public string? Name { get; }
    public string[]? Slots { get; }
    // 방을 만들 때 고르는 맵이다. 비어 있으면 생성 작전이다. 참가할 때는 쓰지 않는다.
    public string? Layout { get; }
    // 방 코드로 참가할 때, 이 사람이 그 방에 남겨 둔 대원의 복구 토큰이다(작전에서 나온 탭). 그 대원이 아직 있으면 새로 참가하지 않고
    // 그 대원을 돌려준다(RoomHost.Rejoin, PR #48 3차 리뷰 1). 방을 만들 때는 쓰지 않는다. 분대의 작전은 SquadEntry.Token으로 받는다.
    public string? Token { get; }

    public EntryRequest(string? name, string[]? slots = null, string? layout = null, string? token = null)
    {
        Name = name;
        Slots = slots;
        Layout = layout;
        Token = token;
    }

    public bool Valid
    {
        get
        {
            return Slots == null || Rules.ValidSlots(Slots);
        }
    }
}

// 연결 없이 작전에서 나간다는 알림이다(POST /api/rooms/{code}/leave). 그 방에 남긴 대원의 복구 토큰을 본문으로 받는다(주소에 남기지 않는다).
public sealed class LeaveRequest
{
    public string? Token { get; }

    public LeaveRequest(string? token)
    {
        Token = token;
    }
}

// 방 만들기와 참가가 실패한 이유다. HTTP 처리가 이 값으로 상태 코드와 안내를 고른다.
public enum EntryFailure
{
    None,
    // 선택할 수 없는 장비를 골랐다.
    InvalidRequest,
    // 서버의 방이 모두 찼다.
    ServerFull,
    // 이 주소가 만든 방이 이미 상한만큼 있다.
    AddressFull,
    // 방이 없거나, 가득 찼거나, 끝났다. 방을 만든 직후 참가에 실패한 경우도 여기에 든다.
    Unavailable,
    // 이 서버에서 고를 수 없는 맵을 골랐다. 손으로 만든 맵은 서버 설정이 허락할 때만 고를 수 있다.
    LayoutUnavailable,
    // 분대 주소의 비밀이 모양에 맞지 않는다(SquadSecret.Valid).
    InvalidSquad,
    // 분대의 지금 작전이 가득 찼다. 분대의 둘째 작전은 따로 만들지 않는다.
    SquadFull
}

public sealed class RoomHost : BackgroundService
{
    public static readonly JsonSerializerOptions Json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
    private readonly ConcurrentDictionary<string, Room> _rooms = new ConcurrentDictionary<string, Room>();
    private readonly ILogger<RoomHost> _logger;
    // 방마다 기록 파일을 만드는 곳이다. 검사처럼 기록하지 않을 때는 null이다.
    private readonly RecordingStore? _recordings;
    // 방을 만들 때 손으로 만든 맵을 고를 수 있는지다. 화면 흐름과 임무 봇처럼 정해진 맵이 필요한 검사만 켠다.
    private readonly bool _allowHandmade;
    // 방마다 쓸 비밀 시드를 만든다. 운영 서버는 넘기지 않아 방마다 RandomNumberGenerator로 새로 만든다(NewSeed).
    // 검사는 정해 둔 시드를 차례로 내주는 함수를 넘긴다. 무작위 시드면 방마다 맵이 달라져 검사 결과가 실행마다 바뀌고 실패를 다시 볼 수 없다.
    private readonly Func<byte[]> _seeds;
    private long _connection;
    // 연속해서 이만큼 진행에 실패한 방은 닫는다. 30번이면 약 1초다.
    private const int MaxRoomFailures = 30;
    // 튜토리얼 훈련장의 캠프 상자 횟수다. 병사 셋을 받아치는 동안 마나와 체력을 채우러 오갈 만큼이다.
    public const int TutorialSupplyUses = 20;
    // 짧은 방(검사용)의 탈출 확보 시간(초)이다. 착지한 뒤 곧바로 작전이 끝나게 짧게 둔다.
    public const double BriefExtractionSeconds = 1;
    // 서버 전체에 동시에 둘 수 있는 방 수의 기본값(운영)이다. 설정 Argus:Limits:MaxRooms로 바꿀 수 있고(Program.CreateRoomHost),
    // 브라우저 검사의 서버만 올린다. 검사는 방을 계속 만들고, 모두 끊긴 방은 재접속 유예(120초) 동안 남아 2분 창 안의 방이 32개에 닿았다
    // (2026-12-07, PR #48 10차 반영의 CI에서 squad.spec 다음의 touch.spec 검사가 503. 기록으로 센 동시 방 수가 9차 CI는 30, 그때는 32).
    public const int DefaultMaxRooms = 32;
    // 한 주소가 동시에 가질 수 있는 방 수다. 방을 만들고 접속을 붙잡아 두는 방법으로 몇 개 주소만으로
    // 방 32개 상한을 채우지 못하게 한다. 끝난 방도 끝난 때와 마지막 연결 해제 가운데 늦은 때부터 30초(Room.EndedRoomGrace) 남고
    // 바꾸기로 둔 방도 30초(Room.ReplacedRoomGrace) 남으므로 혼자 여러 판을 연달아 해도 걸리지 않을 만큼은 둔다.
    // 둔 방과 끝난 방도 이 수에 센다. 빼면 이 상한이 막으려는 길(한 주소가 방을 바꿔 가며 서버의 방 수를 채움)이 열린다(이슈 #50).
    public const int MaxRoomsPerAddress = 4;
    // 방 수 확인과 자리 예약, 방 등록이 따로 일어나면 동시 요청으로 상한을 넘을 수 있으므로 함께 잠근다.
    private readonly object _createGate = new object();
    // 맵을 만들고 있는 방의 수다. 서버 전체와 주소별로 센다. 상한은 등록된 방과 이 수를 합쳐 본다(Reserve).
    // 생성 잠금 안에서만 읽고 바꾼다.
    private int _reserved;
    private readonly Dictionary<string, int> _reservedByAddress = new Dictionary<string, int>();
    // 버그 제보는 대원마다 이 간격에 한 번, 방마다 이 수까지만 받는다. 내용은 이 길이까지만 남긴다.
    private const double ReportIntervalSeconds = 5;
    private const int MaxReportsPerRoom = 20;
    private const int MaxReportLength = 200;
    // 분대마다 지금 작전의 방이다(이슈 #46). 키는 분대 비밀에서 계산한 값(SquadSecret.Key)이고 비밀은 어디에도 두지 않는다.
    // 끝난 작전의 방도 사라질 때까지 남는다. 분대가 다음 작전을 시작하면 그 방의 연결에 알리기 위해서다(AnnounceNext).
    // 방이 사라지면 그 방을 가리키던 값도 지운다(ForgetSquad). 그래서 방이 하나도 남지 않은 분대에 대해서는 아무것도 쥐지 않는다.
    private readonly ConcurrentDictionary<string, Room> _squads = new ConcurrentDictionary<string, Room>();
    // 서버 전체에 동시에 둘 수 있는 방 수다(DefaultMaxRooms, 설정으로 바꿀 수 있다).
    private readonly int _maxRooms;
    // 같은 분대의 작전 요청을 한 줄로 세우는 잠금이다. 둘이 거의 함께 눌러도 분대의 작전은 하나만 생긴다.
    // 분대마다 잠금을 만들어 두면 쉬는 분대의 값이 남으므로, 정해 둔 수의 잠금을 분대의 값으로 나눠 쓴다. 그래서 다른 분대의 새 작전을 대개
    // 기다리지 않지만, 해시가 같은 잠금에 걸린 분대끼리는 한쪽이 새 방의 맵을 만들고 기록 파일을 여는 동안(최악 십수 ms) 다른 쪽의 들어가기와
    // 그 분대의 방에 방 코드로 들어오는 참가가 기다린다(PR #48 6차 리뷰 3). 64개로 나누면 동시에 새 작전을 여는 분대가 몇 안 되는 한 드물다.
    // 잠금 차례: 분대 잠금 → (방 잠금 | 생성 잠금). 방 잠금이나 생성 잠금을 쥔 채 분대 잠금을 잡는 길은 없다.
    private readonly object[] _squadGates = CreateSquadGates(64);

    public RoomHost(ILogger<RoomHost> logger, RecordingStore? recordings = null, bool allowHandmade = false, Func<byte[]>? seeds = null, int maxRooms = DefaultMaxRooms)
    {
        if (maxRooms < 1)
        {
            throw new ArgumentOutOfRangeException(nameof(maxRooms), "방 수 상한은 1 이상이어야 합니다.");
        }
        _maxRooms = maxRooms;
        _logger = logger;
        _recordings = recordings;
        _allowHandmade = allowHandmade;
        if (seeds == null)
        {
            _seeds = NewSeed;
        }
        else
        {
            _seeds = seeds;
        }
    }

    // 방마다 비밀 시드를 새로 만든다. 시드는 기록 파일에만 적고 클라이언트에는 보내지 않는다.
    private static byte[] NewSeed()
    {
        return RandomNumberGenerator.GetBytes(SeededRandom.SeedLength);
    }

    // 방 코드는 헷갈리기 쉬운 글자(I, O, 0, 1)를 뺀 32글자 가운데 여섯 개다.
    private static string NewCode()
    {
        byte[] bytes = RandomNumberGenerator.GetBytes(6);
        const string alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        char[] letters = new char[bytes.Length];
        for (int i = 0; i < bytes.Length; i++)
        {
            letters[i] = alphabet[bytes[i] % alphabet.Length];
        }
        return new string(letters);
    }

    // 주소별 상한을 적용하지 않고 만든다. 검사처럼 접속 주소가 없을 때 쓴다.
    public Guest? Create(EntryRequest request)
    {
        EntryFailure failure;
        return Create(request, null, out failure);
    }

    // address가 null이면 주소별 상한을 적용하지 않는다. 만들지 못하면 null을 돌려주고 failure에 이유를 담는다.
    // 장비 검증은 여기서 한다. HTTP 처리는 따로 검증하지 않고 failure로 상태 코드를 고른다.
    public Guest? Create(EntryRequest request, string? address, out EntryFailure failure)
    {
        Room? room = OpenRoom(request, address, null, out failure);
        if (room == null)
        {
            return null;
        }
        return JoinOpened(room, request, out failure);
    }

    // 방을 만들어 등록하고 기록을 연다. 아직 아무도 참가하지 않은 방이다. 만들지 못하면 null을 돌려주고 failure에 이유를 담는다.
    // squad는 분대 작전으로 만드는 방의 분대 값이다(EnterSquad). 아니면 null이다.
    private Room? OpenRoom(EntryRequest request, string? address, string? squad, out EntryFailure failure)
    {
        failure = EntryFailure.None;
        if (!request.Valid)
        {
            failure = EntryFailure.InvalidRequest;
            return null;
        }
        // 운영 방은 모두 생성 작전이다. 손으로 만든 맵과 그 맵의 조용한 방·짧은 방은 서버 설정이 허락할 때 검사가 고를 수 있고,
        // 다른 값은 받지 않는다.
        // 튜토리얼 훈련장(tutorial)은 운영에서도 쓰므로 설정 없이 고를 수 있다(이슈 #36).
        bool handmade = false;
        bool quiet = false;
        bool brief = false;
        bool tutorial = false;
        if (request.Layout != null)
        {
            handmade = request.Layout == EntryRequest.HandmadeLayout;
            quiet = request.Layout == EntryRequest.QuietLayout;
            brief = request.Layout == EntryRequest.BriefLayout;
            tutorial = request.Layout == EntryRequest.TutorialLayout;
            bool known = handmade || quiet || brief || tutorial;
            if (!known || (!tutorial && !_allowHandmade))
            {
                failure = EntryFailure.LayoutUnavailable;
                return null;
            }
        }

        // 맵을 만들기 전에 생성 잠금 안에서 자리를 예약한다. 상한은 등록된 방과 맵을 만들고 있는 방을 합쳐 세므로,
        // 동시에 들어온 요청도 상한을 넘는 만큼은 맵을 만들기 전에 거절된다. 맵 생성은 최악 십수 밀리초라 거절할 요청마다
        // 만들고 버리지 않게 한다. 예약한 자리는 늘 비어 있으므로 방을 등록할 때 상한을 다시 보지 않는다.
        lock (_createGate)
        {
            failure = Reserve(address);
            if (failure != EntryFailure.None)
            {
                return null;
            }
        }

        byte[] seed;
        Room room;
        bool registered = false;
        try
        {
            // 운영 방은 방의 시드로 만든 생성 작전이고, 엘리트가 나오고 준비 동작이 기본 길이다(Rules.ForGeneratedMission).
            // 손으로 만든 맵은 검사가 고를 때만 쓰고, 그 맵의 검사가 맞춰 둔 기본 규칙(병사만, 준비 동작 두 배)을 쓴다.
            seed = _seeds();
            Rules rules;
            MissionLayout layout;
            if (handmade)
            {
                rules = new Rules();
                layout = MissionLayout.CreateHandmade();
            }
            else if (tutorial)
            {
                // 튜토리얼은 병사만, 준비 동작 두 배(기본 규칙)에 증원이 없다. 훈련용 병사 셋만 있다(CreateTutorial).
                // 캠프 상자는 들판 상자가 없으므로 넉넉히 둔다(TutorialSupplyUses). 기본 네 번이면 지거나 비겨 체력을 채우러 몇 번 오가는
                // 사이에 다 써서, 그 뒤로 마나가 떨어지면 훈련을 이어 갈 길이 없었다(PR #41 리뷰 2).
                rules = new Rules { Reinforcements = false, CampSupplyUses = TutorialSupplyUses };
                layout = MissionLayout.CreateTutorial();
            }
            else if (quiet)
            {
                // 조용한 방에는 처음 적이 없고(CreateQuiet) 증원도 오지 않는다(적 상한 0).
                rules = new Rules { MaxEnemies = 0 };
                layout = MissionLayout.CreateQuiet();
            }
            else if (brief)
            {
                // 짧은 방은 적이 없고(적 상한 0) 탈출 확보가 1초다. 캠프에 착지하면 곧바로 끝난다(CreateBrief).
                rules = new Rules { MaxEnemies = 0, ExtractionSeconds = BriefExtractionSeconds };
                layout = MissionLayout.CreateBrief();
            }
            else
            {
                rules = Rules.ForGeneratedMission();
                layout = MissionGenerator.Generate(seed);
            }
            // 맵과 Match는 생성 잠금 밖에서 만든다. 잠금 안에서 만들면 모든 방 만들기가 다른 방의 맵 생성을 기다린다.
            room = new Room(new Match(NewCode(), rules, seed, layout), address, squad);
            lock (_createGate)
            {
                // 방 코드가 이미 쓰이고 있으면 코드만 새로 뽑아 Match를 다시 만든다. 맵은 다시 만들지 않는다.
                while (!_rooms.TryAdd(room.Match.Code, room))
                {
                    room = new Room(new Match(NewCode(), rules, seed, layout), address, squad);
                }
                // 등록한 방은 이제 등록된 방으로 센다. 같은 잠금 안에서 예약을 풀어야 한 방을 두 번 세는 틈이 없다.
                Release(address);
                registered = true;
            }
        }
        finally
        {
            // 맵이나 Match를 만들다 예외가 나면 방을 등록하지 못했으므로 예약만 푼다.
            if (!registered)
            {
                lock (_createGate)
                {
                    Release(address);
                }
            }
        }

        // 기록 파일은 첫 참가보다 먼저 연다. 파일을 만드는 일이라 생성 잠금 밖에서 하고,
        // 진행 루프와 겹치지 않도록 방 잠금 안에서 붙인다. 붙이기 전에 진행한 틱은 재생할 때도 그대로 진행된다.
        if (_recordings != null)
        {
            RecordingFile? recording = _recordings.Open(room.Match.Code, seed, room.Match.Rules, room.Match.Layout);
            lock (room.Gate)
            {
                room.Recording = recording;
                room.Match.Recorder = recording;
            }
        }
        return room;
    }

    // 막 만든 방에 첫 대원을 넣는다.
    private Guest? JoinOpened(Room room, EntryRequest request, out EntryFailure failure)
    {
        Guest? guest = JoinRoom(room, request, out failure);
        if (guest == null)
        {
            // 방을 만든 직후 참가에 실패하면 빈 방을 바로 지운다. 남겨 두면 빈 방이 2초 동안 자리를 차지한다.
            // 방 삭제는 그 방의 잠금 안에서 한다. 분대 등록부에는 참가에 성공한 뒤에야 넣으므로 여기서 지울 것이 없다.
            lock (room.Gate)
            {
                room.CloseRecording("unused");
                _rooms.TryRemove(room.Match.Code, out _);
            }
        }
        return guest;
    }

    // 방 하나를 만들 자리를 예약한다. 생성 잠금 안에서 부른다. 상한을 넘으면 예약하지 않고 이유를 돌려준다.
    // 상한은 등록된 방과 맵을 만들고 있는 방(예약)을 합쳐 센다. address가 null이면 주소별 상한은 보지 않는다.
    private EntryFailure Reserve(string? address)
    {
        if (_rooms.Count + _reserved >= _maxRooms)
        {
            return EntryFailure.ServerFull;
        }
        if (address != null)
        {
            int reservedHere;
            _reservedByAddress.TryGetValue(address, out reservedHere);
            if (CountRooms(address) + reservedHere >= MaxRoomsPerAddress)
            {
                return EntryFailure.AddressFull;
            }
            _reservedByAddress[address] = reservedHere + 1;
        }
        _reserved++;
        return EntryFailure.None;
    }

    // 예약을 푼다. 방을 등록했거나 만들다 실패했을 때 생성 잠금 안에서 부른다.
    private void Release(string? address)
    {
        _reserved--;
        if (address == null)
        {
            return;
        }
        int reservedHere = _reservedByAddress[address];
        if (reservedHere <= 1)
        {
            _reservedByAddress.Remove(address);
        }
        else
        {
            _reservedByAddress[address] = reservedHere - 1;
        }
    }

    // 이 주소가 만든 방 가운데 아직 남아 있는 방의 수다.
    private int CountRooms(string address)
    {
        int count = 0;
        foreach (KeyValuePair<string, Room> entry in _rooms)
        {
            if (entry.Value.Address == address)
            {
                count++;
            }
        }
        return count;
    }

    // 방 삭제는 그 방의 잠금 안에서만 일어난다. 그래서 잠금을 잡은 뒤 확인하면
    // 방을 찾은 뒤 잠금을 얻기 전에 지워졌는지 알 수 있다.
    private bool IsRegistered(Room room)
    {
        if (!_rooms.TryGetValue(room.Match.Code, out Room? current))
        {
            return false;
        }
        return current == room;
    }

    public Guest? Join(string code, EntryRequest request)
    {
        EntryFailure failure;
        return Join(code, request, out failure);
    }

    // 참가하지 못하면 null을 돌려주고 failure에 이유를 담는다.
    public Guest? Join(string code, EntryRequest request, out EntryFailure failure)
    {
        failure = EntryFailure.None;
        if (!request.Valid)
        {
            failure = EntryFailure.InvalidRequest;
            return null;
        }
        if (!_rooms.TryGetValue(code.ToUpperInvariant(), out Room? room))
        {
            failure = EntryFailure.Unavailable;
            return null;
        }
        if (room.Squad == null)
        {
            // 그 방에 남겨 둔 대원이 있으면 그 대원으로 돌아간다. 가득 찬 방이어도 그렇다. 한 사람이 두 자리를 차지하지 않는다.
            Guest? back = Rejoin(room, request.Token, request.Slots);
            if (back != null)
            {
                return back;
            }
            return JoinRoom(room, request, out failure);
        }
        // 분대의 방이다. 분대의 작전에 들어가는 길(EnterSquad)과 같은 분대 잠금 안에서 정한다. 잠그지 않으면 모두 떠난 작전을 바꾸는(replace) 요청이
        // 그 작전에 아무도 없는 것을 본 뒤 새 방을 만드는 사이에 방 코드로 그 방에 들어온 사람이, 분대가 새 작전으로 옮겨 간 뒤 떠난 몸만 선 방에
        // 혼자 남았다(PR #48 4차 리뷰 1). 차례는 분대 잠금 → 방 잠금 그대로다.
        lock (SquadGate(room.Squad))
        {
            Guest? back = Rejoin(room, request.Token, request.Slots);
            if (back != null)
            {
                return back;
            }
            Room target = SquadFollow(room);
            // 분대의 지금 작전으로 옮겼으면 그 작전에 남겨 둔 자기 대원으로도 돌아가 본다. 요청한 방에만 해 보면 옮긴 작전에 자기 몸이 있어도
            // 새 대원이 되어, 한 사람이 두 자리를 차지하고 다른 분대원이나 자신이 가득 참(409)을 받았다(PR #48 5차 리뷰 3).
            if (target != room)
            {
                back = Rejoin(target, request.Token, request.Slots);
                if (back != null)
                {
                    return back;
                }
            }
            return JoinRoom(target, request, out failure);
        }
    }

    // 방 코드로 새로 들어오는 분대의 방이 이미 분대가 떠난 방이면(분대가 다른 작전으로 옮겼고, 그 방은 끝났거나 모두 나가기로 떠남) 분대의 지금 작전을 돌려준다.
    // 그 밖에는 그 방이다. 분대 잠금 안에서 부른다. 잠금만으로는 차례가 정해질 뿐이라, 바꾸기가 먼저 끝나면 뒤에 온 사람(끝난 작전의 next를
    // 따라온 방 코드 참가자)은 여전히 떠난 방에 혼자 들어갔다. 분대의 다음 작전까지 따라오는 것은 방 코드를 아는 사람에게 허락한 범위다(authority.md).
    // 자기 몸으로 돌아가는 길(Rejoin)은 이보다 먼저 본다. 사람이 고른 그 방의 자기 몸이다.
    private Room SquadFollow(Room room)
    {
        Room? current = SquadRoom(room.Squad!);
        if (current == null || current == room)
        {
            return room;
        }
        lock (room.Gate)
        {
            if (IsRegistered(room) && room.Match.Phase != "ended" && room.CountPresent() > 0)
            {
                return room;
            }
        }
        return current;
    }

    // 찾은 방에 참가한다. 방이 지워졌거나, 가득 찼거나, 끝났으면 Unavailable이다.
    private Guest? JoinRoom(Room room, EntryRequest request, out EntryFailure failure)
    {
        failure = EntryFailure.None;
        if (!request.Valid)
        {
            failure = EntryFailure.InvalidRequest;
            return null;
        }

        // 같은 방의 접속 처리와 게임 진행이 동시에 상태를 바꾸지 않도록 잠근다.
        lock (room.Gate)
        {
            // 지워진 방에 참가시키면 토큰은 발급되지만 이어지는 WebSocket 접속이 실패한다.
            if (!IsRegistered(room))
            {
                failure = EntryFailure.Unavailable;
                return null;
            }
            string name = CleanText(request.Name, 16, "대원");
            string id = Convert.ToHexString(RandomNumberGenerator.GetBytes(6)).ToLowerInvariant();
            Player? player = room.Match.Join(id, name);
            if (player == null)
            {
                failure = EntryFailure.Unavailable;
                return null;
            }

            if (request.Slots != null)
            {
                room.Match.SetLoadout(player, request.Slots);
            }

            string token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
            room.Tokens[token] = player;
            // HTTP 참가 후 WebSocket으로 접속하지 않으면 짧은 유예 뒤에 자리를 비운다.
            // 방 코드를 아는 사람이 참가만 반복해 자리를 막아 두지 못하게 한다.
            room.Match.AwaitConnection(player);
            room.LastVisit = DateTime.UtcNow;
            return new Guest(room.Match.Code, player.Id, token);
        }
    }

    // 대원 이름과 제보 내용처럼 사람이 적은 글을 정리한다. 앞뒤 공백과 제어 문자를 빼고 maxLength(UTF-16 단위)까지 남긴다.
    // 이모지처럼 두 단위로 된 글자(서로게이트 쌍)는 반으로 자르지 않고 통째로 넣거나 뺀다. 짝이 없는 반쪽은 버린다.
    // 남은 글이 없으면 fallback을 돌려준다.
    private static string CleanText(string? text, int maxLength, string fallback)
    {
        if (text == null)
        {
            return fallback;
        }
        string trimmed = text.Trim();
        StringBuilder result = new StringBuilder();
        int index = 0;
        while (index < trimmed.Length)
        {
            char letter = trimmed[index];
            bool pair = char.IsHighSurrogate(letter) && index + 1 < trimmed.Length && char.IsLowSurrogate(trimmed[index + 1]);
            if (pair)
            {
                if (result.Length + 2 > maxLength)
                {
                    break;
                }
                result.Append(letter);
                result.Append(trimmed[index + 1]);
                index += 2;
                continue;
            }
            index++;
            if (char.IsSurrogate(letter) || char.IsControl(letter))
            {
                continue;
            }
            if (result.Length + 1 > maxLength)
            {
                break;
            }
            result.Append(letter);
        }
        if (result.Length == 0)
        {
            return fallback;
        }
        return result.ToString();
    }

    private static object[] CreateSquadGates(int count)
    {
        object[] gates = new object[count];
        for (int i = 0; i < gates.Length; i++)
        {
            gates[i] = new object();
        }
        return gates;
    }

    // 분대 값의 해시로 잠금을 고른다. 다른 분대가 같은 잠금을 나눠 써도 순서만 기다릴 뿐 결과는 같다.
    // 문자열 해시는 프로세스마다 달라지지만 잠금은 이 프로세스 안에서만 쓰므로 상관없다.
    private object SquadGate(string squad)
    {
        uint hash = (uint)StringComparer.Ordinal.GetHashCode(squad);
        return _squadGates[hash % (uint)_squadGates.Length];
    }

    // 분대 주소로 분대의 작전에 들어간다(이슈 #46). 분대의 작전이 있으면 참가하고, 없으면 새로 시작한다. 끝난 작전은 없는 것으로 친다.
    // 분대의 작전이 가득 찼으면 SquadFull이다. 둘째 작전을 따로 만들지 않는다.
    // replace는 로비가 본, 아무도 없는 작전의 코드다(SquadEntry.Replace). 그 작전이 아직 분대의 작전이고 여전히 아무도 없으면
    // 그 작전을 두고 새 작전을 시작한다(새 방을 만들지 못하면 분대의 작전은 그대로다). 그 밖에는 보통과 같다.
    // 방을 새로 만들면 방 만들기와 같은 상한(주소당 방 수, 서버의 방 수)을 받는다. 참가 제한(분당 횟수)은 HTTP 처리가 건다.
    public Guest? EnterSquad(string? secret, EntryRequest request, string? replace, string? address, out EntryFailure failure)
    {
        return EnterSquad(secret, request, replace, null, address, out failure);
    }

    // rejoin은 이 사람이 분대의 작전에 남겨 둔 대원의 토큰이다(SquadEntry.Token, PR #48 재리뷰 3). 분대의 지금 작전에 그 토큰의 대원이
    // 아직 있으면 새로 참가하지 않고 그 대원을 돌려준다(가득 찬 작전이어도). 작전에서 나왔다 다시 들어가는 사람이 두 자리를 차지하지 않게 하려는 것이다.
    // 어느 작전이 분대의 지금 작전인지는 여기 분대 잠금 안에서 정한다. 로비가 본 상태는 몇 초 묵었을 수 있어, 클라이언트가 그것으로
    // 정하면 분대가 그 사이에 옮겨 간 뒤에도 옛 작전의 몸으로 돌아갔다. 다른 작전의 토큰이거나 모르는 토큰이면 보통처럼 들어간다.
    public Guest? EnterSquad(string? secret, EntryRequest request, string? replace, string? rejoin, string? address, out EntryFailure failure)
    {
        failure = EntryFailure.None;
        if (!SquadSecret.Valid(secret))
        {
            failure = EntryFailure.InvalidSquad;
            return null;
        }
        if (!request.Valid)
        {
            failure = EntryFailure.InvalidRequest;
            return null;
        }
        // 튜토리얼 훈련장은 혼자 익히는 방이라 분대의 작전으로 만들지 않는다. 로비의 훈련 버튼은 방 만들기로 연다.
        if (request.Layout == EntryRequest.TutorialLayout)
        {
            failure = EntryFailure.LayoutUnavailable;
            return null;
        }
        string squad = SquadSecret.Key(secret!);
        lock (SquadGate(squad))
        {
            // 보고 참가하는 사이에 작전이 끝나거나 방이 지워지면 한 번 더 본다. 그때는 작전이 없는 것이라 새로 시작한다.
            for (int attempt = 0; attempt < 2; attempt++)
            {
                Room? current = SquadRoom(squad);
                Room? replacing = null;
                if (current != null && replace != null && current.Match.Code == replace.ToUpperInvariant() && Present(current) == 0)
                {
                    // 모두 떠난 작전을 두고 새 작전을 시작한다. 떠난 대원의 몸은 그 방에 잠깐(Room.ReplacedRoomGrace) 남는다. 그 방에는 연결이 없으므로
                    // 다음 작전을 알릴 곳도 없다. 분대 등록부에서는 여기서 떼지 않고 새 작전에 첫 대원이 든 뒤 덮어쓴다. 먼저 떼면 새 방을
                    // 만들지 못했을 때(주소당 방 수 429, 서버가 가득 참 503) 분대가 남은 작전까지 잃어, 로비가 "진행 중인 작전 없음"이 되고
                    // 남은 작전에 참가할 길도 사라졌다(PR #48 재리뷰 1).
                    replacing = current;
                    current = null;
                    // 이 분대가 앞서 바꾸기로 둔 방 가운데 아직 아무도 돌아오지 않은 방은 이제 지운다. 분대마다 둔 방은 하나만 남기므로,
                    // 장비를 바꾸러 나갔다 새 작전을 시작하기를 30초 안에 몇 번 되풀이해도 주소당 방 수(4)에 걸리지 않는다(이슈 #50 장면 4).
                    // 새 방의 자리를 예약하기 전에 지워 그 자리를 쓴다.
                    CloseSetAside(squad, replacing);
                }
                if (current != null)
                {
                    Guest? back = Rejoin(current, rejoin, request.Slots);
                    if (back != null)
                    {
                        return back;
                    }
                    Guest? joined = JoinRoom(current, request, out failure);
                    if (joined != null)
                    {
                        return joined;
                    }
                    if (failure != EntryFailure.Unavailable)
                    {
                        return null;
                    }
                    if (Full(current))
                    {
                        failure = EntryFailure.SquadFull;
                        return null;
                    }
                    continue;
                }
                Room? room = OpenRoom(request, address, squad, out failure);
                if (room == null)
                {
                    return null;
                }
                Guest? guest = JoinOpened(room, request, out failure);
                if (guest == null)
                {
                    return null;
                }
                // 첫 대원이 든 뒤에 분대의 작전으로 올린다. 그 전에 올리면 상태를 묻는 로비가 아무도 없는 작전을 볼 수 있다.
                _squads[squad] = room;
                AnnounceNext(squad, room);
                if (replacing != null)
                {
                    // 새 작전을 연 뒤에야 둔 방으로 적는다. 새 방을 만들지 못했으면 그 방은 그대로 분대의 작전이다.
                    lock (replacing.Gate)
                    {
                        replacing.ReplacedAt = DateTime.UtcNow;
                    }
                }
                return guest;
            }
            failure = EntryFailure.Unavailable;
            return null;
        }
    }

    // 이 분대가 앞서 바꾸기로 둔 방 가운데 지금 있는 대원이 없는 방(Room.SetAside)을 지금 지운다. keep(지금 바꾸려는 방)은 두지 않은 방이라
    // 건드리지 않는다. 분대 잠금 안에서 부르며 방 잠금을 하나씩 잡는다(분대 잠금 → 방 잠금 차례). 누가 돌아와 있는 방은 그대로다.
    // 버그 제보를 받은 방은 곧바로 지우지 않고 30초를 채운다. 곧바로 지우면 방을 새로 여는 빠르기를 참가 제한(분당 30)만 묶어, 한 주소가
    // 접속해 제보하고 나가 바꾸기를 되풀이해 제보된 기록의 보관분(200개)을 7분쯤에 밀어낼 수 있었다(자체 리뷰 1). 채우면 주소당 방 수(4)가
    // 30초에 4개로 묶는다. 제보하지 않은 사람에게는 같다.
    private void CloseSetAside(string squad, Room keep)
    {
        foreach (Room room in _rooms.Values)
        {
            if (room == keep || room.Squad != squad)
            {
                continue;
            }
            bool closed = false;
            lock (room.Gate)
            {
                if (IsRegistered(room) && room.SetAside() && room.Reports == 0)
                {
                    RemoveRoom(room, "replaced");
                    closed = true;
                }
            }
            // 지운 방의 코드를 다음 작전으로 쥔 결과 화면이 있으면 거둔다. 방 잠금을 놓은 뒤에 한다.
            if (closed)
            {
                RetractNext(room);
            }
        }
    }

    // 분대의 지금 작전을 묻는다. 모양이 틀린 비밀이면 null이다. 모르는 분대와 쉬는 분대는 똑같이 작전이 없다고 답한다.
    // 분대 잠금을 잡지 않는다. 만드는 중인 작전은 첫 대원이 든 뒤에 보인다.
    public SquadStatus? DescribeSquad(string? secret)
    {
        if (!SquadSecret.Valid(secret))
        {
            return null;
        }
        Room? room = SquadRoom(SquadSecret.Key(secret!));
        if (room == null)
        {
            return new SquadStatus(null);
        }
        lock (room.Gate)
        {
            if (!IsRegistered(room) || room.Match.Phase == "ended")
            {
                return new SquadStatus(null);
            }
            int present = room.CountPresent();
            int fighting = 0;
            for (int i = 0; i < room.Match.Players.Count; i++)
            {
                Player player = room.Match.Players[i];
                if (player.Connected && (player.State == "alive" || player.State == "deploying"))
                {
                    fighting++;
                }
            }
            double elapsed = Snapshot.Seconds(room.Match.ElapsedTicks);
            SquadOperation operation = new SquadOperation(room.Match.Code, room.Match.Players.Count, present, fighting,
                Rules.MaxPlayers, room.Match.SeatedCount, Rules.Seats, room.Match.Phase, elapsed);
            return new SquadStatus(operation);
        }
    }

    // 분대의 지금 작전(등록되어 있고 끝나지 않은 방)을 돌려준다. 없으면 null이다. 분대의 끝난 작전들은 새 작전을 시작할 때
    // AnnounceNext가 방 목록에서 찾는다.
    private Room? SquadRoom(string squad)
    {
        if (!_squads.TryGetValue(squad, out Room? room))
        {
            return null;
        }
        lock (room.Gate)
        {
            if (!IsRegistered(room))
            {
                // 방이 지워지는 길은 모두 ForgetSquad를 부르지만, 혹시 남은 값이 있으면 여기서 치운다. 쉬는 분대의 값을 쥐지 않기 위해서다.
                _squads.TryRemove(new KeyValuePair<string, Room>(squad, room));
                return null;
            }
            if (room.Match.Phase == "ended")
            {
                return null;
            }
            return room;
        }
    }

    // 지금 방에 있는 대원 수다. 바꾸기(replace)의 판단과 로비의 present가 같은 셈을 쓴다.
    private int Present(Room room)
    {
        lock (room.Gate)
        {
            return room.CountPresent();
        }
    }

    // 연결 없이 나가기를 알린다(POST /api/rooms/{code}/leave). 클라이언트는 나갈 때 leave 메시지와 함께 늘 보낸다. 재접속을 기다리는 동안에는 메시지를
    // 보낼 연결이 없고(PR #48 4차 리뷰 3), 끊긴 연결이 한동안 열려 보이기도 한다(6차 리뷰 1). 닿지 않으면 그 작전이 재접속 유예 동안 있는 대원 하나로
    // 남았다. 그 방의 토큰이 아니면 아무 일도 하지 않는다.
    public void MarkLeft(string code, string? token)
    {
        if (token == null || !_rooms.TryGetValue(code.ToUpperInvariant(), out Room? room))
        {
            return;
        }
        lock (room.Gate)
        {
            if (!IsRegistered(room))
            {
                return;
            }
            if (!room.Tokens.TryGetValue(token, out Player? player) || !room.Match.Players.Contains(player))
            {
                return;
            }
            room.Match.Leave(player);
            // 그 대원에게 붙어 있는 연결을 떼고 닫는다(PR #53 3차 리뷰 1). 사람이 이 토큰으로 나가겠다고 누른 것이라 그 연결을 더 믿지 않는다.
            // 휴대폰 망이 바뀌면 서버는 반쯤 열린 옛 연결을 TCP가 포기할 때(리눅스 기본 15분가량)까지 접속한 것으로 알아, 쓰러져 기다리던
            // 사람의 자리가 그동안 비지 않았다(Match는 접속해 있는 대원의 자리를 나간 표시로 비우지 않는다). 정말 살아 있던 다른 탭이었다면
            // 닫힌(1000) 뒤 다시 붙으면서 Connect가 나간 표시를 지우므로, 싸우는 대원은 자리를 지킨다. 그 대원이 이미 쓰러져 기다리던 중이거나
            // 다시 붙기 전(1.5초쯤)에 쓰러지면 자리가 빈다. 서버는 반쯤 열린 연결과 살아 있는 연결을 가리지 못한다(자체 리뷰 2, 남는 한계).
            // 공식 클라이언트에서 같은 토큰의 살아 있는 탭에 나가기가 닿는 길은 좁고, 손해는 그 토큰의 주인만 본다.
            if (room.Peers.TryGetValue(player.Id, out Peer? peer))
            {
                Detach(room, player, peer);
            }
        }
    }

    // 그 대원의 지금 복구 토큰이다. 돌아갈 때마다 옛 토큰을 지우므로 대원마다 하나다. 방 잠금 안에서 부른다.
    private static string? CurrentToken(Room room, Player player)
    {
        foreach (KeyValuePair<string, Player> entry in room.Tokens)
        {
            if (entry.Value == player)
            {
                return entry.Key;
            }
        }
        return null;
    }

    // 그 연결로 온 메시지를 받을지다(종류를 보지 않는다. 핑에도 답하지 않는다). 교체된 연결(다른 연결 번호)과 떼어 낸 연결(HTTP 나가기가 뗌,
    // 방에 붙어 있지 않음)의 메시지는 받지 않는다. 떼어 낸 연결은 서버가 닫기를 마치기까지(1초까지) 남는데, 그동안 받으면 끊긴 몸이 다시
    // 걷거나 투입해 자리를 가지고, 다른 망에서 돌아간 대원을 늦게 닿은 leave가 다시 떠난 것으로 적었다(PR #53 자체 리뷰). 방 잠금 안에서 부른다.
    public static bool Hears(Room room, Player player, Peer peer)
    {
        return player.Connection == peer.Connection && room.Holds(player, peer);
    }

    // 대원이 "작전에서 나가기"로 나왔다는 알림(leave 메시지)을 적는다. 그 연결이 아직 그 대원의 연결일 때만 적는다. 교체된 옛 탭의 알림과,
    // 그 대원이 이 연결 밖에서 돌아간 뒤(Peer.Retired) 늦게 닿은 알림은 버린다.
    public void MarkLeft(Room room, Player player, Peer peer)
    {
        lock (room.Gate)
        {
            if (!IsRegistered(room) || !Hears(room, player, peer) || peer.Retired || !room.Match.Players.Contains(player))
            {
                return;
            }
            room.Match.Leave(player);
        }
    }

    // 아직 진행 중인 방이 인원 상한에 찼는지다. 참가가 Unavailable로 실패한 까닭을 가린다.
    private bool Full(Room room)
    {
        lock (room.Gate)
        {
            return IsRegistered(room) && room.Match.Phase != "ended" && room.Match.Players.Count >= Rules.MaxPlayers;
        }
    }

    // 그 방(분대의 지금 작전이나 방 코드로 고른 방)에 rejoin 토큰의 대원이 아직 있으면 그 대원의 참가 정보를 돌려준다. 없거나(유예가 끝나 빠짐,
    // 다른 작전의 토큰, 모르는 토큰) 작전이 그 사이에 끝났으면 null이다. 대원의 상태는 투입 전의 장비 말고는 바꾸지 않는다. 그 토큰으로 접속(Attach)하는 것이 복구다.
    // 나간 표시만 지워, 접속(hello)이 닿기 전에도 그 대원을 있는 대원으로 센다. 지우지 않으면 돌아가는 사이에 그 작전이 모두 떠난 작전으로 보여
    // 거의 같은 때 누른 다른 분대원의 바꾸기가 통과해 분대가 갈라졌다(PR #48 3차 리뷰 1). 새 참가(JoinRoom)가 곧바로 세는 것과 같다.
    // 돌려줄 때 그 대원의 복구 토큰을 새로 내고 옛 토큰을 지운다. 나가기를 누를 때 연결이 없어 보낸 HTTP 나가기(MarkLeft(code, token))가 죽은 망에
    // 묶였다가 돌아간 뒤에 닿으면, 다시 싸우는 대원을 떠난 것으로 적어 분대가 갈라졌다(5차 리뷰 1). 옛 토큰은 이제 아무 대원도 가리키지 않으므로 그 알림은
    // 아무 일도 하지 않는다. "살아 있는 연결이 있으면 버림"은 쓰지 않았다. 서버가 아직 끊김을 모르는 반쯤 열린 연결이 남아 있으면 제때 온 나가기까지 버린다.
    // slots는 요청의 장비다(없으면 null). 아직 한 번도 투입하지 않은 대원이면 그 장비로 바꾼다. 작전 화면에는 장비를 바꾸는 곳이 없어, 투입 전에 장비를
    // 바꾸러 나왔다 돌아온 사람의 새 장비를 버리면 잘못 고른 장비로 싸워야 했다(11차 리뷰 3). 투입한 대원이면 Match.SetLoadout이 거절한다.
    private Guest? Rejoin(Room room, string? rejoin, string[]? slots)
    {
        if (rejoin == null)
        {
            return null;
        }
        lock (room.Gate)
        {
            if (!IsRegistered(room) || room.Match.Phase == "ended")
            {
                return null;
            }
            Player? player;
            bool repeated = false;
            if (!room.Tokens.TryGetValue(rejoin, out player))
            {
                // 이미 바꾼 옛 토큰으로 다시 왔다. 같은 대원의 지금 토큰을 돌려준다(7차 리뷰 1).
                if (!room.Rotated.TryGetValue(rejoin, out player))
                {
                    return null;
                }
                repeated = true;
            }
            if (!room.Match.Players.Contains(player))
            {
                return null;
            }
            // 나가기로 나와 재접속 유예 동안 남은 몸이다. 살아서 싸우던 몸이면 자리도 그대로다. 쓰러져 기다리던 몸이면 나간 다음 틱에 자리를 잃었으므로
            // 구경하는 대원으로 돌아온다(자리가 비어 있으면 다시 투입해 갖는다).
            if (player.Left)
            {
                room.Match.Return(player);
            }
            // 되풀이로 온 돌아가기도 같다. 답을 받지 못한 사람이 장비를 더 고친 뒤 다시 눌렀을 수 있다.
            if (slots != null)
            {
                room.Match.SetLoadout(player, slots);
            }
            if (repeated)
            {
                // 지금 붙어 있는 연결이 있으면 바꾼 새 토큰으로 붙은 연결이라 건드리지 않는다. 옛 연결은 처음 바꿀 때 이미 표시했다.
                string? current = CurrentToken(room, player);
                if (current == null)
                {
                    return null;
                }
                return new Guest(room.Match.Code, player.Id, current);
            }
            // 그 대원에게 남은 옛 연결이 보낼 늦은 leave는 버린다(7차 리뷰 2). 새 연결이 붙으면 이 연결은 교체된다(Attach).
            if (room.Peers.TryGetValue(player.Id, out Peer? old))
            {
                old.Retired = true;
            }
            string token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
            room.Tokens.Remove(rejoin);
            room.Tokens[token] = player;
            room.Rotated[rejoin] = player;
            return new Guest(room.Match.Code, player.Id, token);
        }
    }

    // 분대가 새 작전을 시작하면, 아직 남아 있는 그 분대의 끝난 작전 모두에 새 작전의 방 코드를 적고 그 연결들에 알린다.
    // 결과 화면에서 한 번 눌러 따라가게 한다. 방 코드로 들어온 사람도 받는다. 분대 주소(비밀)는 보내지 않는다. 나중에 다시 접속한 연결에는
    // Attach가 알린다. 바로 앞의 끝난 작전에만 적으면, 더 앞의 결과 화면에 머문 사람이 그 사이에 끝났거나 버려진 작전의 코드를 쥐고 있다가
    // 끝난 방(409)이나 떠난 몸만 선 방에 들어갔다(PR #48 재리뷰 4). 분대 잠금 안에서 부르므로 분대 잠금 → 방 잠금 차례다.
    private void AnnounceNext(string squad, Room next)
    {
        string code = next.Match.Code;
        byte[] message = NextMessage(code);
        foreach (Room room in _rooms.Values)
        {
            if (room == next || room.Squad != squad)
            {
                continue;
            }
            lock (room.Gate)
            {
                if (!IsRegistered(room) || room.Match.Phase != "ended")
                {
                    continue;
                }
                room.Next = code;
                foreach (KeyValuePair<string, Peer> entry in room.Peers)
                {
                    entry.Value.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
                }
            }
        }
    }

    // 작전이 끝났거나 방이 사라지면, 그 코드를 다음 작전으로 알렸던 같은 분대의 끝난 방에서 거두고 그 연결들에 알린다(room이 null인 next).
    // 거두지 않았을 때는 앞선 결과 화면이 이미 끝난 작전의 합류를 계속 보였다. 방 코드로 들어온 사람이 누르면 409였고, 분대 주소로 들어온 사람이
    // 누르면 합류가 아니라 새 작전이 시작됐다(PR #48 11차 리뷰). 그 사이에 AnnounceNext가 적은 더 새 코드는 건드리지 않는다.
    // 방 잠금을 하나씩 잡으므로 다른 방의 잠금을 쥔 채 부르지 않는다.
    private void RetractNext(Room gone)
    {
        if (gone.Squad == null)
        {
            return;
        }
        string code = gone.Match.Code;
        byte[] message = NextMessage(null);
        foreach (Room room in _rooms.Values)
        {
            if (room == gone || room.Squad != gone.Squad)
            {
                continue;
            }
            lock (room.Gate)
            {
                if (!IsRegistered(room) || room.Next != code)
                {
                    continue;
                }
                room.Next = null;
                foreach (KeyValuePair<string, Peer> entry in room.Peers)
                {
                    entry.Value.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
                }
            }
        }
    }

    // 다음 작전의 알림이다. code가 null이면 앞서 알린 작전을 거둔다.
    private static byte[] NextMessage(string? code)
    {
        return JsonSerializer.SerializeToUtf8Bytes(new { type = "next", room = code }, Json);
    }

    // 방이 사라질 때 분대 등록부가 그 방을 가리키고 있으면 지운다. 다른 방을 가리키면(분대가 이미 다음 작전으로 갔으면) 그대로 둔다.
    private void ForgetSquad(Room room)
    {
        if (room.Squad == null)
        {
            return;
        }
        _squads.TryRemove(new KeyValuePair<string, Room>(room.Squad, room));
    }

    // 지금 등록된 방의 수다. 한 주소가 방을 바꿔 가며 서버의 방 수를 채우지 못하는지 검사가 본다.
    public int RoomCount
    {
        get
        {
            return _rooms.Count;
        }
    }

    // 분대 등록부의 분대 수다. 방이 하나도 남지 않은 분대를 쥐고 있지 않은지 검사가 본다.
    public int SquadCount
    {
        get
        {
            return _squads.Count;
        }
    }

    // 성공하면 방, 대원, 연결 정보를 묶어 반환한다. 실패하면 null을 반환한다.
    public (Room Room, Player Player, Peer Peer)? Attach(string code, string token)
    {
        if (!_rooms.TryGetValue(code.ToUpperInvariant(), out Room? room))
        {
            return null;
        }
        lock (room.Gate)
        {
            // 지워진 방에 접속하면 더 이상 진행되지 않는 방에서 게임이 멈춘다.
            if (!IsRegistered(room))
            {
                return null;
            }
            Player? player;
            if (!room.Tokens.TryGetValue(token, out player))
            {
                // 돌아가기(Rejoin)로 바꾼 옛 토큰이다. 돌아가기의 답(새 토큰)을 받기 전에 새로 고친 탭은 복구 정보에 옛 토큰만 남아, 그 토큰으로
                // 저절로 다시 붙는다. 받지 않으면 1008로 닫혀 그 탭이 복구 정보를 지우고, 몸은 재접속 유예 동안 자리를 차지한 채 남아
                // 넷이던 작전은 409, 셋 이하면 한 사람의 몸이 둘이었다(PR #48 9차 리뷰 1). 받으면 그 토큰을 다시 지금 토큰으로 삼는다.
                // 그 탭은 앞으로도 그 토큰을 쓰므로, 그래야 그 탭이 보내는 HTTP 나가기(지금 토큰만 받음)가 듣는다. 답으로 냈던 새 토큰은
                // 바꾼 옛 토큰 표로 옮긴다.
                if (!room.Rotated.TryGetValue(token, out player) || !room.Match.Players.Contains(player))
                {
                    return null;
                }
                string? current = CurrentToken(room, player);
                if (current != null)
                {
                    room.Tokens.Remove(current);
                    room.Rotated[current] = player;
                }
                room.Rotated.Remove(token);
                room.Tokens[token] = player;
            }
            if (!room.Match.Players.Contains(player))
            {
                return null;
            }
            if (room.Peers.TryGetValue(player.Id, out Peer? old))
            {
                old.Replaced = true;
                old.Outgoing.Writer.TryComplete();
            }

            Peer peer = new Peer(Interlocked.Increment(ref _connection));
            room.Peers[player.Id] = peer;
            player.Connection = peer.Connection;
            // 나가기로 나왔던 대원이 다시 접속했으면 Connect가 나간 표시도 지운다. 다시 있는 대원이다.
            room.Match.Connect(player);
            room.LastVisit = DateTime.UtcNow;
            byte[] snapshot = Snapshot.Create(room.Match, player, Json);
            peer.Outgoing.Writer.TryWrite(new OutgoingMessage(snapshot, room.Match.WallsRevision, true));
            // 결과 화면에서 끊겼다 다시 붙은 연결도 분대의 다음 작전을 알게 한다. 제어 통로라 위의 첫 스냅샷보다 먼저 간다(Peer.Send가 제어 통로를
            // 먼저 비운다). 스냅샷 통로는 오래된 것을 버리므로 거기에 넣지 않는다. 받는 쪽은 스냅샷 없이도 방 코드를 쓸 수 있다(PR #48 리뷰 7).
            // 다음 작전이 없어도 없다고 알린다(null). 끊기기 전에 알린 작전을 끊긴 사이에 거뒀으면(RetractNext) 그 연결은 거두는 알림을 받지 못해,
            // 다시 붙은 결과 화면이 끝난 작전의 합류를 계속 보였다(12차 리뷰 1).
            if (room.Squad != null && room.Match.Phase == "ended")
            {
                peer.Control.Writer.TryWrite(new OutgoingMessage(NextMessage(room.Next), -1, false));
            }
            return (room, player, peer);
        }
    }

    // 연결을 대원에게서 뗀다. 같은 연결로 두 번 불러도 한 번만 뗀다. 클라이언트가 닫으면 닫기를 마치기 전에 한 번,
    // 연결을 정리할 때 다시 한 번 부른다(Program.HandleWebSocket). 두 번째가 끊긴 시각을 늦춰 적으면 재접속 유예가 그만큼 늘고 기록에 줄이 하나 더 남는다.
    public void Detach(Room room, Player player, Peer peer)
    {
        lock (room.Gate)
        {
            if (player.Connection != peer.Connection)
            {
                return;
            }
            Peer? current;
            if (!room.Peers.TryGetValue(player.Id, out current) || current != peer)
            {
                return;
            }
            room.Peers.Remove(player.Id);
            room.Match.Disconnect(player);
            // 방 보존 시간은 마지막 연결이 끊긴 순간부터 센다. 갱신하지 않으면 오래 플레이한 방이
            // 끊기자마자 지워져 120초 재접속 유예가 의미가 없어진다.
            room.LastVisit = DateTime.UtcNow;
            peer.Outgoing.Writer.TryComplete();
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // await로 다음 틱을 기다리는 동안 스레드는 다른 작업에 사용될 수 있다.
        using PeriodicTimer timer = new PeriodicTimer(TickClock.TimerPeriod);
        Stopwatch watch = Stopwatch.StartNew();
        TickClock clock = new TickClock();
        PublishSchedule schedule = new PublishSchedule();
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            double current = watch.Elapsed.TotalSeconds;
            // 게임은 정수 틱으로만 진행한다. 지난 시간이 한 틱에 못 미치면 이번에는 아무것도 하지 않는다.
            // 상태가 그대로이므로 방송도 다음 차례로 미룬다.
            int ticks = clock.Due(current);
            if (ticks == 0)
            {
                continue;
            }
            bool publish = schedule.Due(current);

            // 순회 중 방이 추가·삭제되어도 이번 틱의 대상이 바뀌지 않도록 한 시점의 복사본을 쓴다.
            // ToArray는 LINQ가 아니라 ConcurrentDictionary 자체의 메서드다.
            KeyValuePair<string, Room>[] active = _rooms.ToArray();
            // 방마다 상태와 잠금이 독립이므로 여러 방을 동시에 진행할 수 있다.
            if (active.Length > 1)
            {
                ParallelOptions options = new ParallelOptions();
                options.MaxDegreeOfParallelism = Environment.ProcessorCount;
                Parallel.For(0, active.Length, options, index => StepRoom(active[index].Key, active[index].Value, ticks, publish));
            }
            else if (active.Length == 1)
            {
                // 방이 하나뿐이면 작업 분배 비용이 아깝다.
                StepRoom(active[0].Key, active[0].Value, ticks, publish);
            }
        }
    }

    // 방 하나를 ticks틱 진행한다. 타이머 반복문이 부르며, 검사에서도 직접 부른다.
    // 여러 틱을 진행해도 한 틱씩 따로 진행하므로, 한 번에 3틱을 진행하든 1틱씩 세 번 진행하든 결과가 같다.
    public void StepRoom(string code, Room room, int ticks, bool publish)
    {
        bool ended = false;
        bool removed = false;
        lock (room.Gate)
        {
            try
            {
                for (int i = 0; i < ticks; i++)
                {
                    room.Match.Step();
                }
                // 작전이 끝난 것을 처음 본 때를 적는다. 끝난 방의 유예를 이때부터 센다(Room.Expired).
                if (room.Match.Phase == "ended" && !room.EndedAt.HasValue)
                {
                    room.EndedAt = DateTime.UtcNow;
                    ended = true;
                }
                // 대원이 실제로 빠졌을 때만 토큰을 정리한다. 매 틱 모든 방을 훑을 필요가 없다.
                if (room.Match.Departures != room.SeenDepartures)
                {
                    RemoveExpiredTokens(room);
                    room.SeenDepartures = room.Match.Departures;
                }
                if (publish)
                {
                    PublishSnapshots(room);
                }
                room.Failures = 0;
            }
            catch (Exception error)
            {
                room.Failures++;
                // 같은 오류가 틱마다 반복되므로 연속 실패의 첫 번째만 기록한다.
                if (room.Failures == 1)
                {
                    _logger.LogError(error, "Room simulation failed: {Room}", code);
                }
            }
            // 진행에 계속 실패하는 방은 고칠 수 없으므로 닫는다. 남겨 두면 자리를 차지한 채 오류만 쌓인다.
            if (room.Failures >= MaxRoomFailures)
            {
                _logger.LogError("Closing room after repeated simulation failures: {Room}", code);
                RemoveRoom(room, "failed");
                removed = true;
            }
            else if (room.Expired(DateTime.UtcNow))
            {
                // 진행에 실패한 틱에도 만료 검사는 한다. 끝난 지 오래된 방과 바꾸기로 둔 방은 연결이 남아 있어도 지우므로 그 연결도 닫는다.
                RemoveRoom(room, "expired");
                removed = true;
            }
        }
        // 아래 둘은 같은 분대의 다른 방 잠금을 잡으므로 이 방의 잠금을 놓은 뒤에 한다.
        // 이 작전을 다음 작전으로 알렸던 앞선 결과 화면에서 거둔다. 끝나지 않은 채 사라진 방(대원이 모두 빠짐, 연속 실패)도 들어갈 수 없다.
        if (ended || removed)
        {
            RetractNext(room);
        }
        if (ended && !removed)
        {
            FollowSquad(room);
        }
    }

    // 방금 끝난 분대 작전에, 분대가 이미 옮겨 간 작전의 코드를 적고 그 연결들에 알린다. 분대가 새 작전을 시작할 때 아직 끝나지 않았던 방
    // (모두 떠나 바꾸기로 둔 방에 누가 돌아와 이어 하다 끝남)은 AnnounceNext가 적지 않아, 그 방의 결과 화면은 분대가 다시 새 작전을 열 때까지
    // 분대의 지금 작전을 몰랐다(PR #48 3차 리뷰 5). 두 방의 잠금을 겹쳐 잡지 않는다. 분대의 지금 작전을 그 방 잠금 안에서 읽고, 놓은 뒤
    // 이 방 잠금 안에서 적는다. 그 사이에 분대가 또 새 작전을 시작했으면 AnnounceNext가 더 새 코드를 이미 적었으므로 Next가 비어 있을 때만 적는다.
    // 읽은 뒤 적기 전에 그 작전이 끝났으면 그 작전의 RetractNext는 아직 비어 있는 이 방을 지나갔다. 그래서 적은 뒤에 다시 보고 끝났으면 거둔다.
    // 보지 않으면 두 방이 거의 같은 순간에 끝났을 때 이미 끝난 작전이 다음 작전으로 남았다(12차 리뷰 3).
    private void FollowSquad(Room room)
    {
        if (room.Squad == null || !_squads.TryGetValue(room.Squad, out Room? current) || current == room)
        {
            return;
        }
        string? code = null;
        lock (current.Gate)
        {
            if (IsRegistered(current) && current.Match.Phase != "ended")
            {
                code = current.Match.Code;
            }
        }
        if (code == null)
        {
            return;
        }
        lock (room.Gate)
        {
            if (!IsRegistered(room) || room.Next != null)
            {
                return;
            }
            room.Next = code;
            byte[] message = NextMessage(code);
            foreach (KeyValuePair<string, Peer> entry in room.Peers)
            {
                entry.Value.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
            }
        }
        bool over;
        lock (current.Gate)
        {
            over = !IsRegistered(current) || current.Match.Phase == "ended";
        }
        if (over)
        {
            RetractNext(current);
        }
    }

    // 서버를 끌 때 진행 루프를 멈추고, 방마다 기록을 끝 줄과 함께 닫은 뒤 다 쓰일 때까지 5초까지 기다린다.
    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        await base.StopAsync(cancellationToken);
        CloseRecordings("shutdown");
        if (_recordings != null)
        {
            Task written = _recordings.WhenAllWritten();
            await Task.WhenAny(written, Task.Delay(TimeSpan.FromSeconds(5), cancellationToken));
        }
    }

    // 모든 방의 기록을 닫는다. 방은 그대로 두며, 그 뒤의 진행은 기록하지 않는다.
    public void CloseRecordings(string reason)
    {
        foreach (KeyValuePair<string, Room> entry in _rooms)
        {
            lock (entry.Value.Gate)
            {
                entry.Value.CloseRecording(reason);
            }
        }
    }

    // 버그 제보를 그 방의 기록에 남기고 지금 틱을 돌려준다. 남길 수 없으면 null을 돌려주고 failure에 이유를 담는다.
    // 방 잠금 안에서 부른다. 제보는 게임 상태를 바꾸지 않고 기록에 표시만 남긴다. 다른 대원에게도 알리지 않는다.
    public long? Report(Room room, Player player, string text, out string failure)
    {
        RecordingFile? recording = AcceptingRecording(room, out failure);
        if (recording == null)
        {
            return null;
        }
        if (room.Reports >= MaxReportsPerRoom)
        {
            failure = "이 작전에서는 제보를 더 받을 수 없습니다.";
            return null;
        }
        if (room.ReportTicks.TryGetValue(player.Id, out long last) && room.Match.Tick - last < Rules.ToTicks(ReportIntervalSeconds))
        {
            failure = "제보는 5초에 한 번만 보낼 수 있습니다.";
            return null;
        }
        room.ReportTicks[player.Id] = room.Match.Tick;
        room.Reports++;
        MatchRecord record = new MatchRecord(room.Match.Tick, "report");
        record.Player = player.Id;
        // 공식 클라이언트는 버튼을 누른 순간 내용 없이 보내고, 내용은 ReportNote로 덧붙인다. 내용을 함께 보내는 클라이언트도 받는다.
        string cleaned = CleanText(text, MaxReportLength, "");
        if (cleaned.Length > 0)
        {
            record.Text = cleaned;
        }
        recording.Write(record);
        return room.Match.Tick;
    }

    // 제보 뒤에 적은 내용을 그 제보에 덧붙인다. 그 대원의 마지막 제보에 한 번만 받는다. 방 잠금 안에서 부른다.
    // 제보한 틱은 버튼을 누른 순간이고, 내용을 적는 동안 지난 틱은 덧붙인 줄의 틱으로 따로 남는다.
    public bool ReportNote(Room room, Player player, long tick, string text, out string failure)
    {
        RecordingFile? recording = AcceptingRecording(room, out failure);
        if (recording == null)
        {
            return false;
        }
        // 마지막 제보인지보다 먼저 본다. 답을 받기 전에 끊긴 화면은 같은 글을 다시 보내는데, 그 사이 새 제보가 닿았으면 이미 덧붙인 글에
        // 제보를 찾지 못했다고 답했다(이슈 #69).
        if (room.NotedTicks.TryGetValue(player.Id, out long noted) && noted == tick)
        {
            failure = "이미 내용을 덧붙인 제보입니다.";
            return false;
        }
        if (!room.ReportTicks.TryGetValue(player.Id, out long last) || last != tick)
        {
            failure = "내용을 덧붙일 제보를 찾지 못했습니다.";
            return false;
        }
        string cleaned = CleanText(text, MaxReportLength, "");
        if (cleaned.Length == 0)
        {
            failure = "덧붙일 내용이 비어 있습니다.";
            return false;
        }
        room.NotedTicks[player.Id] = tick;
        MatchRecord record = new MatchRecord(room.Match.Tick, "reportNote");
        record.Player = player.Id;
        record.About = tick;
        record.Text = cleaned;
        recording.Write(record);
        return true;
    }

    // 제보를 받을 수 있는 이 방의 기록을 돌려준다. 기록하지 않거나, 쓰기에 실패해 기록을 멈춘 방이면 null이다.
    // 받지 못한 제보를 받은 것처럼 답하면, 제보가 남았다고 믿은 사람이 그 기록을 찾지 못한다.
    private static RecordingFile? AcceptingRecording(Room room, out string failure)
    {
        failure = "";
        if (room.Recording == null)
        {
            failure = "이 서버는 기록을 남기지 않아 제보를 받을 수 없습니다.";
            return null;
        }
        if (!room.Recording.Accepting)
        {
            failure = "지금 이 작전의 기록을 남기지 못하고 있어 제보를 받을 수 없습니다.";
            return null;
        }
        return room.Recording;
    }

    // 방의 기록을 끝 줄과 함께 닫고, 목록과 분대 등록부에서 지우고, 남은 연결을 닫는다. 보낼 통로를 닫으면 Send가 끝나고 연결 처리가 소켓을
    // 1000으로 닫는다(Program.HandleWebSocket). 다시 붙으려는 화면은 방이 없어 만료(1008)를 받고 로비로 간다. 방 잠금 안에서 불러야 한다.
    // 다른 방의 Next를 거두는 일(RetractNext)은 부르는 곳이 이 방의 잠금을 놓은 뒤에 한다.
    private void RemoveRoom(Room room, string reason)
    {
        room.CloseRecording(reason);
        _rooms.TryRemove(new KeyValuePair<string, Room>(room.Match.Code, room));
        ForgetSquad(room);
        foreach (KeyValuePair<string, Peer> entry in room.Peers)
        {
            entry.Value.Outgoing.Writer.TryComplete();
        }
    }

    private static void RemoveExpiredTokens(Room room)
    {
        // Dictionary를 순회하는 중에 지우지 않도록 삭제할 키를 먼저 모은다.
        List<string> expired = new List<string>();
        foreach (KeyValuePair<string, Player> entry in room.Tokens)
        {
            if (!room.Match.Players.Contains(entry.Value))
            {
                expired.Add(entry.Key);
            }
        }
        for (int i = 0; i < expired.Count; i++)
        {
            room.Tokens.Remove(expired[i]);
        }
        // 빠진 대원의 바꾼 옛 토큰도 치운다.
        List<string> rotated = new List<string>();
        foreach (KeyValuePair<string, Player> entry in room.Rotated)
        {
            if (!room.Match.Players.Contains(entry.Value))
            {
                rotated.Add(entry.Key);
            }
        }
        for (int i = 0; i < rotated.Count; i++)
        {
            room.Rotated.Remove(rotated[i]);
        }
    }

    // 방에 연결된 대원들에게 스냅샷을 보낸다. 방 잠금 안에서 불러야 한다.
    public static void PublishSnapshots(Room room)
    {
        if (room.Peers.Count == 0)
        {
            return;
        }
        // 공통 부분(시야 계산 포함)은 방송마다 한 번만 만들고 한 번만 직렬화한다. 수신자마다 다른 값
        // (you, 보급 대기 시간, 아직 받지 못한 벽·규칙·맵)만 따로 직렬화해 앞에 이어 붙인다.
        SnapshotMessage shared = Snapshot.CreateShared(room.Match);
        byte[] sharedJson = Snapshot.SerializeShared(shared, Json);
        int revision = room.Match.WallsRevision;
        for (int i = 0; i < room.Match.Players.Count; i++)
        {
            Player player = room.Match.Players[i];
            if (!room.Peers.TryGetValue(player.Id, out Peer? peer))
            {
                continue;
            }
            // 벽은 이 연결이 아직 받지 못한 판일 때만 담는다. 받은 판이 있으면 그 뒤로 바뀐 칸만 담는다.
            // 규칙과 맵은 아직 받지 못했을 때만 담는다.
            bool includeStatic = !peer.SentStatic;
            PersonalSnapshot personal = Snapshot.CreatePersonal(room.Match, player, peer.SentWallRevision, includeStatic);
            byte[] snapshot = Snapshot.Combine(sharedJson, personal, Json);
            int wallRevision = -1;
            if (personal.Walls != null || personal.WallChanges != null)
            {
                wallRevision = revision;
            }
            peer.Outgoing.Writer.TryWrite(new OutgoingMessage(snapshot, wallRevision, includeStatic));
        }
    }
}
