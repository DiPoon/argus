using Argus.Server.Game;
using Argus.Server.Networking;
using Argus.Server.Recording;
using Microsoft.Extensions.Logging.Abstractions;
using static TestTools;

// 방의 수명이 주소당 방 수(4)와 서버의 방 수(32)를 오래 붙잡지 않는지 본다(이슈 #50).
// 끝난 방은 끝난 지 5분이면 연결이 있어도 닫고, 모두 떠나 바꾸기로 둔 방은 아무도 돌아오지 않으면 30초만 남긴다.
// 방은 모두 조용한 방(적 없음)으로 만든다. 시간은 방의 시각(EndedAt·ReplacedAt·LastVisit)을 앞으로 돌려 흘린다.
internal static class RoomLifetimeTests
{
    public static void Register(List<TestCase> tests)
    {
        tests.Add(new TestCase("An ended operation with a result screen still open closes five minutes after it ends, and the squad's operation stays", EndedRoomCloses));
        tests.Add(new TestCase("An operation in progress is never closed by time while someone is connected or comes back", LiveRoomStays));
        tests.Add(new TestCase("A player who leaves and starts a new operation five times in a row starts the fifth", RepeatedReplace));
        tests.Add(new TestCase("A deserted operation set aside by a replace is removed soon unless someone goes back to it", SetAsideRoomRelease));
        tests.Add(new TestCase("One address that keeps leaving and replacing cannot hold more rooms than the address limit", ReplaceCannotFill));
    }

    // 분대 주소다. 공식 클라이언트는 난수 16바이트를 base64url로 쓴 22글자를 만든다.
    private const string Alpha = "Alpha1squad2secret3life";
    private const string Bravo = "Bravo1squad2secret3life";

    private static EntryRequest Quiet(string name)
    {
        return new EntryRequest(name, null, EntryRequest.QuietLayout);
    }

    // 분대의 작전에 들어간다. replace는 로비가 본 모두 떠난 작전의 코드다(없으면 null). 주소당 방 수를 세는 공개 주소에서 온 요청이다.
    private static Guest Enter(RoomHost host, string secret, string name, string? replace, string? address)
    {
        EntryFailure failure;
        Guest? guest = host.EnterSquad(secret, Quiet(name), replace, address, out failure);
        Check(guest != null, $"분대의 작전에 들어가지 못했습니다: {failure}");
        Equal(failure, EntryFailure.None);
        return guest!;
    }

    // 대원을 캠프에 투입해 착지시킨다.
    private static void Land(RoomHost host, Room room, Player player)
    {
        lock (room.Gate)
        {
            Check(room.Match.Deploy(player, room.Match.Layout.Camp.X.ToDouble(), room.Match.Layout.Camp.Y.ToDouble()));
        }
        host.StepRoom(room.Match.Code, room, (int)Rules.ToTicks(room.Match.Rules.DeploySeconds) + 2, false);
        lock (room.Gate)
        {
            Equal(player.State, "alive");
        }
    }

    // 착지한 대원 하나만 싸우는 작전을 전멸로 끝낸다. 진행 루프가 끝난 때(EndedAt)를 적는다.
    private static void Wipe(RoomHost host, Room room, Player player)
    {
        lock (room.Gate)
        {
            room.Match.Hurt(player, 1000);
        }
        host.StepRoom(room.Match.Code, room, 3, false);
        lock (room.Gate)
        {
            Equal(room.Match.Phase, "ended");
            Check(room.EndedAt.HasValue, "작전이 끝난 때를 적지 않았습니다");
        }
    }

    // 대원이 "작전에서 나가기"로 나온다. 클라이언트가 leave 메시지를 보내고 연결을 닫는 것과 같다.
    private static void LeaveOperation(RoomHost host, Room room, Player player, Peer peer)
    {
        host.MarkLeft(room, player, peer);
        host.Detach(room, player, peer);
    }

    // 그 연결의 통로를 서버가 닫았는지다. 닫힌 통로에는 더 쓸 수 없고, 연결 처리는 그때 소켓을 1000으로 닫는다.
    private static bool Closed(Peer peer)
    {
        OutgoingMessage probe = new OutgoingMessage(new byte[0], -1, false);
        return !peer.Outgoing.Writer.TryWrite(probe);
    }

    // 다음 작전 알림만 남기고 제어 통로를 비운 뒤, 마지막 알림의 방 코드를 돌려준다. 알림이 없으면 null이다.
    private static string? LastNext(Peer peer)
    {
        string? room = null;
        while (peer.Control.Reader.TryRead(out OutgoingMessage? message))
        {
            string text = System.Text.Encoding.UTF8.GetString(message.Bytes);
            using System.Text.Json.JsonDocument json = System.Text.Json.JsonDocument.Parse(text);
            if (json.RootElement.GetProperty("type").GetString() == "next")
            {
                room = json.RootElement.GetProperty("room").GetString();
            }
        }
        return room;
    }

    // 기록 폴더에서 그 방의 기록을 읽는다.
    private static RecordingContent ReadRecording(string folder, string room)
    {
        string[] files = Directory.GetFiles(folder, "*" + RecordingFormat.Extension);
        for (int i = 0; i < files.Length; i++)
        {
            RecordingContent content = RecordingReader.Read(files[i]);
            if (content.Header.Room == room)
            {
                return content;
            }
        }
        throw new Exception($"{room} 방의 기록이 없습니다");
    }

    // 기록이 끝 줄과 함께 닫혔고 그 끝 줄의 까닭이 reason인지 본다. 다시 돌려 갈라지지 않는지도 본다.
    private static void ExpectClosedRecording(string folder, string room, string reason)
    {
        RecordingContent content = ReadRecording(folder, room);
        Check(!content.Truncated, $"{room} 방의 기록이 잘려 있습니다");
        ReplayResult result = MatchReplay.Run(content.Header, content.Records);
        Check(!result.DivergedAt.HasValue, $"{room} 방의 기록이 {result.DivergedAt}틱에서 갈라졌습니다");
        Check(result.Ended, $"{room} 방의 기록에 끝 줄이 없습니다");
        Equal(result.EndReason, reason);
    }

    // 장면 1과 2: 분대원 B가 결과 화면을 띄운 채 자리를 비우고, 방 코드로 들어온 C의 연결은 서버가 끊긴 것을 모르는 반쯤 열린 연결이다.
    // A는 5분 안에 결과 화면에서 다음 작전으로 간다(지금의 흐름). 끝난 방은 끝난 지 5분이 지나면 두 연결이 있어도 닫히고, 기록은 끝 줄과 함께 닫힌다.
    // 다시 붙으려는 화면은 만료(1008)를 받고 로비로 가는데, 분대의 지금 작전은 그대로 보인다.
    private static void EndedRoomCloses()
    {
        string folder = Path.Combine(Path.GetTempPath(), "argus-lifetime-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            RecordingStore store = new RecordingStore(folder, 200, NullLogger<RecordingStore>.Instance);
            using RoomHost host = NewHost(store, true);
            Guest first = Enter(host, Alpha, "A", null, null);
            (Room ended, Player a, Peer aPeer) = host.Attach(first.Room, first.Token)!.Value;
            Guest second = Enter(host, Alpha, "B", null, null);
            (Room same, Player b, Peer bPeer) = host.Attach(second.Room, second.Token)!.Value;
            EntryFailure failure;
            Guest? byCode = host.Join(first.Room, Quiet("C"), out failure);
            Check(byCode != null, $"방 코드로 들어가지 못했습니다: {failure}");
            (Room also, Player c, Peer cPeer) = host.Attach(byCode!.Room, byCode.Token)!.Value;
            Land(host, ended, a);
            Wipe(host, ended, a);

            // 5분 안에는 지금과 같다. A가 결과 화면에서 다음 작전을 시작하고, 결과 화면의 B와 C가 그 방 코드를 받는다.
            host.Detach(ended, a, aPeer);
            Guest next = Enter(host, Alpha, "A", null, null);
            Check(next.Room != first.Room, "끝난 작전에 다시 들어갔습니다");
            Equal(LastNext(bPeer), next.Room);
            Equal(LastNext(cPeer), next.Room);
            DateTime endedAt;
            lock (ended.Gate)
            {
                endedAt = ended.EndedAt!.Value;
            }
            // 연결이 있는 끝난 방은 5분이 다 될 때까지 남는다(끝난 방의 30초는 연결이 모두 끊긴 뒤에만 센다).
            Check(!ended.Expired(endedAt + Room.EndedRoomGrace + TimeSpan.FromSeconds(1)), "결과 화면이 열린 끝난 방이 30초 만에 닫힐 차례입니다");
            Check(!ended.Expired(endedAt + Room.EndedRoomLimit - TimeSpan.FromSeconds(1)), "끝난 방이 5분 전에 닫힐 차례입니다");
            Check(ended.Expired(endedAt + Room.EndedRoomLimit + TimeSpan.FromSeconds(1)), "결과 화면이 열린 끝난 방이 5분이 지나도 남습니다");
            // 4분 59초째의 진행에서는 닫지 않는다.
            lock (ended.Gate)
            {
                ended.EndedAt = DateTime.UtcNow - Room.EndedRoomLimit + TimeSpan.FromSeconds(1);
            }
            host.StepRoom(first.Room, ended, 1, false);
            Check(!Closed(bPeer) && !Closed(cPeer), "5분이 되기 전에 결과 화면의 연결을 닫았습니다");
            Guest? cNext = host.Join(next.Room, Quiet("C"), out failure);
            Check(cNext != null, $"5분 안에 결과 화면에서 다음 작전에 합류하지 못했습니다: {failure}");

            // 5분이 지난 진행에서 닫는다. 두 연결의 통로를 닫아 연결 처리가 소켓을 닫는다.
            lock (ended.Gate)
            {
                ended.EndedAt = DateTime.UtcNow - Room.EndedRoomLimit - TimeSpan.FromSeconds(1);
            }
            host.StepRoom(first.Room, ended, 1, false);
            Check(Closed(bPeer), "자리를 비운 결과 화면의 연결을 닫지 않았습니다");
            Check(Closed(cPeer), "반쯤 열린 연결을 닫지 않았습니다");
            Check(host.Attach(first.Room, second.Token) == null, "닫힌 방에 다시 붙었습니다");
            // 로비로 돌아간 B는 분대의 지금 작전을 본다. 닫힌 방이 분대의 작전을 지우지 않는다.
            SquadStatus? status = host.DescribeSquad(Alpha);
            Check(status != null && status.Operation != null, "끝난 방을 닫자 분대의 지금 작전이 보이지 않습니다");
            Equal(status!.Operation!.Room, next.Room);
            // 연결 처리가 끝나면서 떼는 것은 아무 일도 하지 않는다.
            host.Detach(ended, b, bPeer);
            host.Detach(ended, c, cPeer);

            (Room nextRoom, Player nextA, Peer nextPeer) = host.Attach(next.Room, next.Token)!.Value;
            host.Detach(nextRoom, nextA, nextPeer);
            host.StopAsync(CancellationToken.None).GetAwaiter().GetResult();
            ExpectClosedRecording(folder, first.Room, "expired");
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }

    // 장면 3: 끝나지 않은 작전은 연결이 있는 한 시간으로 닫지 않는다. 바꾸기로 둔 작전도 누가 돌아와 있으면 그 사람이 이어 하는 작전이다.
    private static void LiveRoomStays()
    {
        using RoomHost host = NewHost(null, true);
        Guest guest = Enter(host, Alpha, "A", null, null);
        (Room room, Player player, Peer peer) = host.Attach(guest.Room, guest.Token)!.Value;
        Land(host, room, player);
        lock (room.Gate)
        {
            room.LastVisit = DateTime.UtcNow - TimeSpan.FromDays(1);
        }
        Check(!room.Expired(DateTime.UtcNow + TimeSpan.FromDays(1)), "연결이 있는 진행 중인 작전이 시간으로 닫힐 차례입니다");
        host.StepRoom(guest.Room, room, 1, false);
        Check(!Closed(peer), "진행 중인 작전의 연결을 닫았습니다");

        // 모두 떠난 작전을 B가 바꾼 뒤 A가 그 작전에 돌아와 이어 한다. 둔 때가 오래되어도 닫지 않는다.
        LeaveOperation(host, room, player, peer);
        Guest fresh = Enter(host, Alpha, "B", guest.Room, null);
        Check(fresh.Room != guest.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        (Room back, Player again, Peer againPeer) = host.Attach(guest.Room, guest.Token)!.Value;
        lock (back.Gate)
        {
            Check(back.ReplacedAt.HasValue, "바꾼 작전을 둔 방으로 적지 않았습니다");
            back.ReplacedAt = DateTime.UtcNow - TimeSpan.FromDays(1);
            back.LastVisit = DateTime.UtcNow - TimeSpan.FromDays(1);
        }
        Check(!back.Expired(DateTime.UtcNow + TimeSpan.FromDays(1)), "돌아와 이어 하는 작전이 닫힐 차례입니다");
        host.StepRoom(guest.Room, back, 1, false);
        Check(!Closed(againPeer), "돌아와 이어 하는 작전의 연결을 닫았습니다");
        // 연결이 끊긴 것만으로는 떠난 것이 아니다. 재접속을 기다리는 동안 남는다.
        host.Detach(back, again, againPeer);
        Check(!back.Expired(DateTime.UtcNow + Room.ReplacedRoomGrace + TimeSpan.FromSeconds(1)), "끊긴 대원을 기다리는 작전이 둔 방처럼 닫힐 차례입니다");
    }

    // 장면 4: 공개 주소에서 혼자 하는 사람이 장비를 바꾸려고 "작전에서 나가기"와 "새 작전 시작"을 잇달아 다섯 번 한다. 시간이 거의 흐르지 않아도
    // 다섯째가 시작된다. 분대마다 둔 방은 하나만 남기 때문에 이 주소의 방은 지금 작전과 바로 앞에 둔 방, 둘을 넘지 않는다.
    private static void RepeatedReplace()
    {
        string folder = Path.Combine(Path.GetTempPath(), "argus-lifetime-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            RecordingStore store = new RecordingStore(folder, 200, NullLogger<RecordingStore>.Instance);
            using RoomHost host = NewHost(store, true);
            string address = "203.0.113.20";
            List<string> rooms = new List<string>();
            Room? reported = null;
            string? previous = null;
            for (int round = 0; round < 5; round++)
            {
                Guest guest = Enter(host, Alpha, "solo", previous, address);
                Check(guest.Room != previous, $"{round + 1}번째에 모두 떠난 작전을 바꾸지 않았습니다");
                (Room room, Player player, Peer peer) = host.Attach(guest.Room, guest.Token)!.Value;
                if (round == 0)
                {
                    // 첫 작전에서는 버그 제보를 보냈다. 제보가 든 둔 방은 다음 바꾸기가 곧바로 지우지 않고 30초를 채운다.
                    // 곧바로 지우면 제보하고 나가 바꾸기를 되풀이해 제보된 기록의 보관분을 몇 분 만에 밀어낼 수 있다.
                    lock (room.Gate)
                    {
                        string why;
                        Check(host.Report(room, player, "", out why).HasValue, why);
                    }
                    reported = room;
                }
                Check(host.RoomCount <= 3, $"{round + 1}번째에 이 주소의 방이 {host.RoomCount}개입니다");
                LeaveOperation(host, room, player, peer);
                rooms.Add(guest.Room);
                previous = guest.Room;
            }
            // 남은 방은 마지막 작전과 바로 앞에 둔 방, 그리고 제보가 든 첫 방이다. 첫 방도 30초가 지나면 지운다.
            Equal(host.RoomCount, 3);
            Check(reported!.Expired(DateTime.UtcNow + Room.ReplacedRoomGrace + TimeSpan.FromSeconds(1)), "제보가 든 둔 방이 유예가 지나도 남습니다");
            host.StopAsync(CancellationToken.None).GetAwaiter().GetResult();
            // 사이에 둔 방은 다음 바꾸기가 지웠고 기록은 그 까닭과 함께 닫혔다. 남은 방은 서버를 끌 때 닫혔다.
            ExpectClosedRecording(folder, rooms[0], "shutdown");
            for (int i = 1; i < rooms.Count - 2; i++)
            {
                ExpectClosedRecording(folder, rooms[i], "replaced");
            }
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }

    // 바꾸기로 둔 방은 아무도 돌아오지 않으면 30초 뒤 지운다. 그동안은 거기 남긴 몸으로 돌아갈 수 있고, 그 코드로 새로 오는 사람은 분대의 지금 작전에 든다.
    private static void SetAsideRoomRelease()
    {
        using RoomHost host = NewHost(null, true);
        string address = "203.0.113.21";
        Guest gone = Enter(host, Alpha, "A", null, address);
        (Room aside, Player a, Peer aPeer) = host.Attach(gone.Room, gone.Token)!.Value;
        LeaveOperation(host, aside, a, aPeer);
        Guest fresh = Enter(host, Alpha, "B", gone.Room, address);
        Check(fresh.Room != gone.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        // 진행 루프가 한 번 돌아도 둔 방은 남는다.
        host.StepRoom(gone.Room, aside, 1, false);
        Check(host.RoomCount == 2, "바꾸기로 둔 방을 곧바로 지웠습니다");
        DateTime setAside;
        lock (aside.Gate)
        {
            Check(aside.ReplacedAt.HasValue, "바꾼 작전을 둔 방으로 적지 않았습니다");
            setAside = aside.ReplacedAt!.Value;
        }
        Check(!aside.Expired(setAside + Room.ReplacedRoomGrace - TimeSpan.FromSeconds(1)), "둔 방이 너무 일찍 지워질 차례입니다");
        Check(aside.Expired(setAside + Room.ReplacedRoomGrace + TimeSpan.FromSeconds(1)), "둔 방이 유예가 지나도 남습니다");
        Check(Room.ReplacedRoomGrace < TimeSpan.FromSeconds(new Rules().ReconnectSeconds), "둔 방의 유예가 재접속 유예보다 깁니다");
        // 그동안 그 코드로 새로 오는 사람은 분대의 지금 작전에 든다.
        EntryFailure failure;
        Guest? newcomer = host.Join(gone.Room, Quiet("C"), out failure);
        Check(newcomer != null, $"둔 방의 코드로 들어가지 못했습니다: {failure}");
        Equal(newcomer!.Room, fresh.Room);

        // 유예가 지난 진행에서 지운다. 이 주소의 방은 지금 작전 하나다.
        DateTime past = DateTime.UtcNow - Room.ReplacedRoomGrace - TimeSpan.FromSeconds(1);
        lock (aside.Gate)
        {
            aside.ReplacedAt = past;
            aside.LastVisit = past;
        }
        host.StepRoom(gone.Room, aside, 1, false);
        Equal(host.RoomCount, 1);
        Check(host.Join(gone.Room, new EntryRequest("A", null, null, gone.Token), out failure) == null, "지운 둔 방의 몸으로 돌아갔습니다");

        // 유예 안에 남긴 몸으로 돌아가면 그 사람이 이어 하는 작전이다. 다시 나가면 그때부터 유예를 센다.
        Guest second = Enter(host, Bravo, "D", null, address);
        (Room kept, Player d, Peer dPeer) = host.Attach(second.Room, second.Token)!.Value;
        LeaveOperation(host, kept, d, dPeer);
        Guest third = Enter(host, Bravo, "E", second.Room, address);
        Check(third.Room != second.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        Guest? back = host.Join(second.Room, new EntryRequest("D", null, null, second.Token), out failure);
        Check(back != null, $"둔 방에 남긴 몸으로 돌아가지 못했습니다: {failure}");
        Equal(back!.Room, second.Room);
        Equal(back.Id, second.Id);
        (Room again, Player dAgain, Peer dAgainPeer) = host.Attach(back.Room, back.Token)!.Value;
        Check(!again.Expired(DateTime.UtcNow + TimeSpan.FromDays(1)), "돌아와 이어 하는 작전이 닫힐 차례입니다");
        // D가 싸우는 동안 분대의 E가 장비를 바꾸러 나갔다 한 번 더 새 작전을 시작한다. 앞서 둔 방이라도 D가 있는 방은 지우지 않는다.
        (Room thirdRoom, Player e, Peer ePeer) = host.Attach(third.Room, third.Token)!.Value;
        LeaveOperation(host, thirdRoom, e, ePeer);
        Guest fourth = Enter(host, Bravo, "E", third.Room, address);
        Check(fourth.Room != third.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        host.StepRoom(second.Room, again, 1, false);
        Check(!Closed(dAgainPeer), "다음 바꾸기가 돌아와 싸우는 사람의 방을 닫았습니다");
        // D가 새로 고쳐 다시 붙어도 그 방이다. 그 뒤로는 새 연결로 이어 간다.
        (Room Room, Player Player, Peer Peer)? still = host.Attach(second.Room, back.Token);
        Check(still.HasValue, "다음 바꾸기가 돌아와 싸우는 사람의 방을 지웠습니다");
        (again, dAgain, dAgainPeer) = still!.Value;
        // 둔 지 10분 동안 이어 하다 다시 나간다.
        lock (again.Gate)
        {
            again.ReplacedAt = DateTime.UtcNow - TimeSpan.FromMinutes(10);
        }
        LeaveOperation(host, again, dAgain, dAgainPeer);
        Check(!again.Expired(DateTime.UtcNow + Room.ReplacedRoomGrace - TimeSpan.FromSeconds(1)), "다시 나간 뒤의 유예를 둔 때부터 셌습니다");
        Check(again.Expired(DateTime.UtcNow + Room.ReplacedRoomGrace + TimeSpan.FromSeconds(1)), "다시 나간 둔 방이 유예가 지나도 남습니다");
    }

    // 장면 5: 한 주소가 분대 여럿으로 나가기와 새 작전 시작을 되풀이해도 그 주소의 방은 주소당 방 수(4)를 넘지 않는다. 바꾸기로 둔 방도 그 수에 센다.
    // 빼면 한 주소가 참가 제한(분당 30) 안에서 방을 계속 바꿔 2분 사이에 서버의 방 수(32)를 채울 수 있다. 다른 주소는 그동안에도 작전을 시작한다.
    private static void ReplaceCannotFill()
    {
        using RoomHost host = NewHost(null, true);
        string address = "203.0.113.22";
        int refused = 0;
        // 분대마다 작전을 시작하고 나가기와 새 작전 시작을 세 번 되풀이한 뒤 다음 분대로 넘어간다. 분대마다 지금 작전과 둔 방 하나가 남는다.
        for (int i = 0; i < 8; i++)
        {
            string secret = "Filler-squad-secret-" + i.ToString("D4");
            string? last = null;
            Room? lastRoom = null;
            for (int round = 0; round < 4; round++)
            {
                EntryFailure failure;
                Guest? guest = host.EnterSquad(secret, Quiet("f"), last, address, out failure);
                if (guest == null)
                {
                    Equal(failure, EntryFailure.AddressFull);
                    refused++;
                    // 새 방을 만들지 못한 바꾸기는 그 작전을 둔 방으로 적지 않는다. 적으면 분대의 작전이 30초 뒤 사라진다.
                    if (lastRoom != null)
                    {
                        lock (lastRoom.Gate)
                        {
                            Check(!lastRoom.ReplacedAt.HasValue, "새 작전을 열지 못했는데 분대의 작전을 둔 방으로 적었습니다");
                        }
                    }
                    continue;
                }
                (Room room, Player player, Peer peer) = host.Attach(guest.Room, guest.Token)!.Value;
                LeaveOperation(host, room, player, peer);
                last = guest.Room;
                lastRoom = room;
                Check(host.RoomCount <= RoomHost.MaxRoomsPerAddress, $"한 주소의 방이 {host.RoomCount}개입니다");
            }
        }
        Check(refused > 0, "주소당 방 수에 한 번도 걸리지 않았습니다");
        Guest other = Enter(host, Bravo, "other", null, "198.51.100.5");
        Check(other.Room.Length > 0, "다른 주소가 작전을 시작하지 못했습니다");

        // 다른 주소에서, 모두 떠난 작전을 바꾸려 했는데 그 주소의 방이 다른 분대들로 차 새 방을 만들지 못한다(429). 그 작전은 분대의 작전으로 남고
        // 둔 방으로 적히지 않는다. 적히면 30초 뒤 사라져, 로비가 보이던 남은 작전과 거기 남긴 몸을 잃는다.
        string full = "198.51.100.6";
        Guest deserted = Enter(host, Alpha, "A", null, full);
        (Room kept, Player a, Peer aPeer) = host.Attach(deserted.Room, deserted.Token)!.Value;
        LeaveOperation(host, kept, a, aPeer);
        for (int i = 1; i < RoomHost.MaxRoomsPerAddress; i++)
        {
            Enter(host, "Other-squad-secret-" + i.ToString("D4"), "o", null, full);
        }
        EntryFailure capped;
        Check(host.EnterSquad(Alpha, Quiet("A"), deserted.Room, full, out capped) == null, "주소당 방 수를 넘어 새 작전을 만들었습니다");
        Equal(capped, EntryFailure.AddressFull);
        Check(!kept.Expired(DateTime.UtcNow + Room.ReplacedRoomGrace + TimeSpan.FromSeconds(1)), "새 작전을 열지 못한 바꾸기가 남은 작전을 둔 방으로 적었습니다");
        SquadStatus? status = host.DescribeSquad(Alpha);
        Equal(status!.Operation!.Room, deserted.Room);
    }
}
