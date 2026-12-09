using System.IO.Compression;
using System.Text;
using System.Text.Json;
using Argus.Server.Game;
using Argus.Server.Networking;
using Argus.Server.Recording;
using Microsoft.Extensions.Logging.Abstractions;
using static TestTools;

// 분대 주소의 장면이다(이슈 #46, 2026-12-02 사용자 결정 "초대 링크 복사가 분대 주소로").
// 분대 주소에 든 긴 비밀이 분대의 정체이고, 서버는 그 비밀에서 계산한 값과 분대의 지금 작전만 쥔다.
// 방은 모두 조용한 방(적 없음)으로 만든다. 적이 대원을 쳐 결과가 흔들리지 않게 하려는 것이다.
internal static class SquadTests
{
    public static void Register(List<TestCase> tests)
    {
        tests.Add(new TestCase("A member who opens the squad address sees the squad's operation and joins it while the first member presses nothing", Following));
        tests.Add(new TestCase("After an operation ends, the first member to go on starts the squad's next operation and the others are told and join it with one press", NextOperation));
        tests.Add(new TestCase("Members who press at the same moment all land in one operation and only one map is made", SimultaneousPress));
        tests.Add(new TestCase("Two members who both replace a deserted operation at the same moment end up in the same new one", SimultaneousReplace));
        tests.Add(new TestCase("A full squad operation is refused without starting a second one", FullOperation));
        tests.Add(new TestCase("A deserted operation is joined unless the lobby asks to replace it, and a stale replace joins the squad's newer one", DesertedOperation));
        tests.Add(new TestCase("Someone who joined by room code follows to the next operation by its code and never receives the squad address", CodeEntrant));
        tests.Add(new TestCase("An idle or unknown squad leaves nothing on the server and gets the same answer, and after a restart the same address starts anew", IdleSquad));
        tests.Add(new TestCase("A new squad address has its own operations and cannot join the old squad's", NewSquad));
        tests.Add(new TestCase("The squad address never appears in recordings, entry answers, status answers or messages", SecretStaysOut));
        tests.Add(new TestCase("Squad requests check the address shape, the loadout and the map before touching any room", SquadRequestChecks));
        tests.Add(new TestCase("An ended operation that everyone has left frees its address slot soon so short operations can follow one another", EndedRoomRelease));
        tests.Add(new TestCase("An operation that ends long after everyone left still keeps its room for the grace after it ends", LateEnd));
        tests.Add(new TestCase("The squad status limit stays positive however high the entry limit is set", StatusLimitBound));
        tests.Add(new TestCase("A replace that cannot open a room keeps the deserted operation as the squad's", FailedReplace));
        tests.Add(new TestCase("A member who left goes back to the same member only when it is in the squad's current operation", RejoinCurrent));
        tests.Add(new TestCase("Every ended operation of the squad hears of its newest operation, not only the one just before", LatestNext));
        tests.Add(new TestCase("Only members who leave count as gone, so a member whose connection drops keeps the operation from being replaced", DropIsNotLeaving));
        tests.Add(new TestCase("A member going back by squad address or room code counts as present at once, before connecting", ReturnCountsAtOnce));
        tests.Add(new TestCase("An operation that ends after the squad moved on hears of the squad's current operation", LateEndFollowsSquad));
        tests.Add(new TestCase("A newcomer by room code to a room the squad has left lands in the squad's current operation", CodeJoinFollowsSquad));
        tests.Add(new TestCase("A join by room code and a replace pressed at the same moment end up in one operation", CodeJoinAndReplaceTogether));
        tests.Add(new TestCase("A member who leaves while the connection is down can tell the server without a connection", LeaveWithoutConnection));
        tests.Add(new TestCase("Going back with the same old token again returns the same member and token, and a late leave from the old connection is ignored", RepeatedReturn));
        tests.Add(new TestCase("A tab that reloads before the answer of going back connects with its old token to the same member and can still leave", ReturnAnswerLost));
        tests.Add(new TestCase("A member going back before ever deploying takes the loadout of the request, and one who has deployed keeps theirs", ReturnLoadout));
        tests.Add(new TestCase("A next operation that ends or disappears is taken back from the result screens it was announced to, but a newer one stays", NextTakenBack));
        tests.Add(new TestCase("When two operations of a squad end at the same moment, neither is left announced as the other's next", EndedTogether));
    }

    // 검사의 분대 주소다. 공식 클라이언트는 난수 16바이트를 base64url로 쓴 22글자를 만든다.
    private const string Alpha = "Alpha1squad2secret3abcd";
    private const string Bravo = "Bravo1squad2secret3wxyz";

    private static EntryRequest Quiet(string name)
    {
        return new EntryRequest(name, null, EntryRequest.QuietLayout);
    }

    private static Guest Enter(RoomHost host, string secret, string name)
    {
        return Enter(host, secret, name, null);
    }

    private static Guest Enter(RoomHost host, string secret, string name, string? replace)
    {
        EntryFailure failure;
        Guest? guest = host.EnterSquad(secret, Quiet(name), replace, null, out failure);
        Check(guest != null, $"분대의 작전에 들어가지 못했습니다: {failure}");
        Equal(failure, EntryFailure.None);
        return guest!;
    }

    private static SquadOperation? Operation(RoomHost host, string secret)
    {
        SquadStatus? status = host.DescribeSquad(secret);
        Check(status != null, "모양이 맞는 분대 주소의 상태를 답하지 않았습니다");
        return status!.Operation;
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

    // 대원이 "작전에서 나가기"로 나온다. 클라이언트가 leave 메시지를 보내고 연결을 닫는 것과 같다.
    private static void LeaveOperation(RoomHost host, Room room, Player player, Peer peer)
    {
        host.MarkLeft(room, player, peer);
        host.Detach(room, player, peer);
    }

    // 착지한 대원 하나만 있는 작전을 전멸로 끝낸다.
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
        }
    }

    // 끝난 방의 시각(마지막 연결 해제와 끝난 때)을 끝난 방의 유예보다 앞으로 돌린다. 다음 진행에서 지워진다.
    private static void AgeEnded(Room room)
    {
        DateTime past = DateTime.UtcNow - Room.EndedRoomGrace - TimeSpan.FromSeconds(1);
        lock (room.Gate)
        {
            room.LastVisit = past;
            room.EndedAt = past;
        }
    }

    // 제어 통로에 쌓인 메시지를 모두 꺼낸다(오류 안내, pong, 다음 작전 알림).
    private static List<string> ControlMessages(Peer peer)
    {
        List<string> messages = new List<string>();
        while (peer.Control.Reader.TryRead(out OutgoingMessage? message))
        {
            messages.Add(Encoding.UTF8.GetString(message.Bytes));
        }
        return messages;
    }

    // 다음 작전 알림이 하나 왔고, 그 안에 type과 room만 있는지 본다. room이 null이면 앞서 알린 작전을 거두는 알림이다.
    private static void ExpectNext(Peer peer, string? room)
    {
        List<string> messages = ControlMessages(peer);
        Equal(messages.Count, 1);
        using JsonDocument json = JsonDocument.Parse(messages[0]);
        Equal(json.RootElement.GetProperty("type").GetString(), "next");
        Equal(json.RootElement.GetProperty("room").GetString(), room);
        int properties = 0;
        foreach (JsonProperty property in json.RootElement.EnumerateObject())
        {
            properties++;
        }
        Equal(properties, 2);
    }

    private static void Following()
    {
        using RoomHost host = NewHost(null, true);
        // A가 혼자 싸운다.
        Guest first = Enter(host, Alpha, "A");
        (Room room, Player a, Peer aPeer) = host.Attach(first.Room, first.Token)!.Value;
        Land(host, room, a);
        host.StepRoom(room.Match.Code, room, 90, false);
        FixedVector before;
        lock (room.Gate)
        {
            before = a.Position;
        }

        // B가 예전에 받은 분대 주소를 연다. 로비가 분대의 작전과 인원, 경과 시간을 본다.
        SquadOperation? seen = Operation(host, Alpha);
        Check(seen != null, "싸우는 분대의 작전이 보이지 않습니다");
        Equal(seen!.Room, first.Room);
        Equal(seen.Players, 1);
        Equal(seen.Present, 1);
        Equal(seen.Fighting, 1);
        Equal(seen.MaxPlayers, Rules.MaxPlayers);
        Equal(seen.Phase, "active");
        Check(seen.Elapsed >= 3, $"경과 시간이 진행을 따르지 않습니다: {seen.Elapsed}");

        // B가 들어가면 같은 작전이고, 투입할 자리를 고르기만 하면 된다. A는 아무것도 누르지 않았다.
        Guest second = Enter(host, Alpha, "B");
        Equal(second.Room, first.Room);
        (Room joined, Player b, Peer bPeer) = host.Attach(second.Room, second.Token)!.Value;
        Check(ReferenceEquals(joined, room), "다른 방에 들어갔습니다");
        lock (room.Gate)
        {
            Equal(b.State, "waiting");
            Equal(a.State, "alive");
            Check(a.Position == before, "B가 들어온 것이 A를 움직였습니다");
        }
        SquadOperation? after = Operation(host, Alpha);
        Equal(after!.Players, 2);
        Equal(after.Present, 2);
        // B는 아직 투입하지 않아 싸우는 대원이 아니다.
        Equal(after.Fighting, 1);
        host.Detach(room, a, aPeer);
        host.Detach(room, b, bPeer);
    }

    private static void NextOperation()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest first = Enter(host, Alpha, "A");
        (Room room, Player a, Peer aPeer) = host.Attach(first.Room, first.Token)!.Value;
        Guest second = Enter(host, Alpha, "B");
        (Room same, Player b, Peer bPeer) = host.Attach(second.Room, second.Token)!.Value;
        Guest third = Enter(host, Alpha, "C");
        (Room also, Player c, Peer cPeer) = host.Attach(third.Room, third.Token)!.Value;
        Land(host, room, a);
        Wipe(host, room, a);
        // 끝난 작전은 분대의 작전으로 치지 않는다.
        Check(Operation(host, Alpha) == null, "끝난 작전이 분대의 작전으로 보입니다");
        // C는 결과 화면에서 잠깐 끊겼다.
        host.Detach(room, c, cPeer);
        ControlMessages(aPeer);
        ControlMessages(bPeer);

        // A가 결과 화면에서 다음 작전으로 간다. 분대의 새 작전이 생긴다.
        host.Detach(room, a, aPeer);
        Guest next = Enter(host, Alpha, "A");
        Check(next.Room != first.Room, "끝난 작전에 다시 들어갔습니다");
        Equal(seeds.Issued, 2);
        // 결과 화면에 남은 B는 다음 작전의 방 코드를 받는다. 다시 나눌 것이 없다.
        ExpectNext(bPeer, next.Room);
        // 결과 화면에서 끊겼다 다시 붙은 C도 받는다.
        (Room again, Player cAgain, Peer cPeerAgain) = host.Attach(third.Room, third.Token)!.Value;
        ExpectNext(cPeerAgain, next.Room);

        // B와 C는 한 번씩 눌러 들어간다. 호출명과 장비는 다시 보낸 그대로다.
        host.Detach(room, b, bPeer);
        EntryFailure failure;
        Guest? bNext = host.EnterSquad(Alpha, new EntryRequest("B", new string[] { "strike", "parry", "grab", "dash" }, EntryRequest.QuietLayout),
            null, null, out failure);
        Check(bNext != null, $"B가 다음 작전에 들어가지 못했습니다: {failure}");
        Equal(bNext!.Room, next.Room);
        Guest cNext = Enter(host, Alpha, "C");
        Equal(cNext.Room, next.Room);
        // 맵은 다음 작전의 것 하나만 더 만들었다.
        Equal(seeds.Issued, 2);
        (Room nextRoom, Player bPlayer, Peer bNextPeer) = host.Attach(bNext.Room, bNext.Token)!.Value;
        lock (nextRoom.Gate)
        {
            Equal(bPlayer.Name, "B");
            Equal(bPlayer.Slots[3], "dash");
            Equal(nextRoom.Match.Players.Count, 3);
        }
        host.Detach(nextRoom, bPlayer, bNextPeer);
        host.Detach(room, cAgain, cPeerAgain);
    }

    private static void SimultaneousPress()
    {
        // 거의 함께 누르는 장면을 여러 번 되풀이한다. 분대 잠금이 없으면 둘 다 작전이 없다고 보고 각자 맵을 만든다.
        for (int round = 0; round < 12; round++)
        {
            TestSeeds seeds = new TestSeeds();
            using RoomHost host = NewHost(null, true, seeds.Next);
            string secret = "Simultaneous-press-" + round.ToString("D4");
            Guest?[] guests = PressTogether(host, secret, null, Rules.MaxPlayers);
            for (int i = 0; i < guests.Length; i++)
            {
                Check(guests[i] != null, $"{round}번째 되풀이에서 {i}번 대원이 들어가지 못했습니다");
                Equal(guests[i]!.Room, guests[0]!.Room);
            }
            Equal(seeds.Issued, 1);
            Equal(Operation(host, secret)!.Players, Rules.MaxPlayers);
        }
    }

    private static void SimultaneousReplace()
    {
        for (int round = 0; round < 12; round++)
        {
            TestSeeds seeds = new TestSeeds();
            using RoomHost host = NewHost(null, true, seeds.Next);
            string secret = "Simultaneous-replace-" + round.ToString("D4");
            Guest stale = Enter(host, secret, "gone");
            (Room room, Player player, Peer peer) = host.Attach(stale.Room, stale.Token)!.Value;
            LeaveOperation(host, room, player, peer);
            Equal(Operation(host, secret)!.Present, 0);
            // 둘이 같은 로비 화면(아무도 없는 작전)을 보고 함께 새 작전을 고른다.
            Guest?[] guests = PressTogether(host, secret, stale.Room, 2);
            Check(guests[0] != null && guests[1] != null, $"{round}번째 되풀이에서 새 작전에 들어가지 못했습니다");
            Check(guests[0]!.Room != stale.Room, "아무도 없는 작전을 바꾸지 않았습니다");
            Equal(guests[1]!.Room, guests[0]!.Room);
            Equal(seeds.Issued, 2);
        }
    }

    // count명이 함께 분대의 작전에 들어간다. 모두 준비된 뒤 한꺼번에 출발한다.
    private static Guest?[] PressTogether(RoomHost host, string secret, string? replace, int count)
    {
        Guest?[] guests = new Guest?[count];
        Exception?[] errors = new Exception?[count];
        using Barrier start = new Barrier(count);
        Thread[] threads = new Thread[count];
        for (int i = 0; i < count; i++)
        {
            int index = i;
            threads[i] = new Thread(() =>
            {
                // 스레드에서 난 예외는 검사 프로그램 전체를 끝내므로 모았다가 검사의 실패로 낸다.
                try
                {
                    start.SignalAndWait();
                    EntryFailure failure;
                    guests[index] = host.EnterSquad(secret, Quiet("p" + index), replace, null, out failure);
                }
                catch (Exception error)
                {
                    errors[index] = error;
                }
            });
            threads[i].Start();
        }
        for (int i = 0; i < count; i++)
        {
            threads[i].Join();
        }
        for (int i = 0; i < count; i++)
        {
            if (errors[i] != null)
            {
                throw new Exception($"{i}번 대원의 요청이 예외로 끝났습니다", errors[i]);
            }
        }
        return guests;
    }

    private static void FullOperation()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        string room = "";
        for (int i = 0; i < Rules.MaxPlayers; i++)
        {
            room = Enter(host, Alpha, "p" + i).Room;
        }
        EntryFailure failure;
        Guest? fifth = host.EnterSquad(Alpha, Quiet("fifth"), null, null, out failure);
        Check(fifth == null, "가득 찬 작전에 다섯째가 들어갔습니다");
        Equal(failure, EntryFailure.SquadFull);
        // 둘째 작전을 만들지 않았다. 분대의 작전은 그대로다.
        Equal(seeds.Issued, 1);
        Equal(Operation(host, Alpha)!.Room, room);
        Equal(Operation(host, Alpha)!.Players, Rules.MaxPlayers);
        // 가득 찬 작전을 아무도 없는 작전으로 보고 바꾸려 해도 바꾸지 않는다(모두 접속을 기다리는 중이라 있는 대원이다).
        Guest? replaced = host.EnterSquad(Alpha, Quiet("fifth"), room, null, out failure);
        Check(replaced == null, "사람이 있는 작전을 바꿨습니다");
        Equal(failure, EntryFailure.SquadFull);
        Equal(seeds.Issued, 1);
    }

    private static void DesertedOperation()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest gone = Enter(host, Alpha, "gone");
        (Room room, Player player, Peer peer) = host.Attach(gone.Room, gone.Token)!.Value;
        Land(host, room, player);
        LeaveOperation(host, room, player, peer);
        // 모두 나가기로 떠난 작전이다. 몸은 재접속 유예 동안 남아 인원에 들지만 지금 있는 대원과 싸우는 대원은 없다.
        SquadOperation? deserted = Operation(host, Alpha);
        Equal(deserted!.Room, gone.Room);
        Equal(deserted.Players, 1);
        Equal(deserted.Present, 0);
        Equal(deserted.Fighting, 0);

        // 바꾸지 않고 들어가면 그 작전에 참가한다.
        Guest joined = Enter(host, Alpha, "late");
        Equal(joined.Room, gone.Room);
        Equal(seeds.Issued, 1);
        // 들어간 사람이 있는 작전은 바꾸지 않는다. 로비가 본 뒤에 누가 들어간 경우다.
        Guest kept = Enter(host, Alpha, "kept", gone.Room);
        Equal(kept.Room, gone.Room);
        Equal(seeds.Issued, 1);
        (Room again, Player late, Peer latePeer) = host.Attach(joined.Room, joined.Token)!.Value;
        (Room still, Player keptPlayer, Peer keptPeer) = host.Attach(kept.Room, kept.Token)!.Value;
        LeaveOperation(host, room, late, latePeer);
        LeaveOperation(host, room, keptPlayer, keptPeer);

        // 다시 모두 떠난 작전을 로비가 바꾸면 분대의 새 작전이 된다. 방 코드는 대소문자를 가리지 않는다.
        Equal(Operation(host, Alpha)!.Present, 0);
        Guest fresh = Enter(host, Alpha, "fresh", gone.Room.ToLowerInvariant());
        Check(fresh.Room != gone.Room, "아무도 없는 작전을 바꾸지 않았습니다");
        Equal(seeds.Issued, 2);
        Equal(Operation(host, Alpha)!.Room, fresh.Room);
        // 같은 옛 화면을 본 다른 사람이 늦게 바꾸기를 눌러도 이미 바뀐 새 작전에 들어간다.
        Guest follower = Enter(host, Alpha, "follower", gone.Room);
        Equal(follower.Room, fresh.Room);
        Equal(seeds.Issued, 2);
    }

    private static void CodeEntrant()
    {
        using RoomHost host = NewHost(null, true);
        Guest first = Enter(host, Alpha, "A");
        (Room room, Player a, Peer aPeer) = host.Attach(first.Room, first.Token)!.Value;
        // 방 코드를 받아 들어온 사람이다. 분대 주소를 모른다.
        EntryFailure failure;
        Guest? byCode = host.Join(first.Room, new EntryRequest("code"), out failure);
        Check(byCode != null, $"방 코드로 들어가지 못했습니다: {failure}");
        (Room same, Player coder, Peer coderPeer) = host.Attach(byCode!.Room, byCode.Token)!.Value;
        Land(host, room, a);
        Wipe(host, room, a);
        ControlMessages(coderPeer);
        host.Detach(room, a, aPeer);
        Guest next = Enter(host, Alpha, "A");
        // 끝난 방의 연결로 다음 작전의 방 코드만 받는다. 그 코드로 참가해 따라간다.
        ExpectNext(coderPeer, next.Room);
        Guest? followed = host.Join(next.Room, new EntryRequest("code"), out failure);
        Check(followed != null, $"알린 코드로 따라가지 못했습니다: {failure}");
        host.Detach(room, coder, coderPeer);
    }

    private static void IdleSquad()
    {
        TestSeeds seeds = new TestSeeds();
        using (RoomHost host = NewHost(null, true, seeds.Next))
        {
            // 작전을 한 번도 하지 않은 분대와 처음 보는 분대는 같은 답이다.
            string unknown = Serialize(host.DescribeSquad(Bravo));
            Check(Operation(host, Alpha) == null, "작전이 없는 분대에 작전이 보입니다");
            Equal(host.SquadCount, 0);

            Guest guest = Enter(host, Alpha, "A");
            Equal(host.SquadCount, 1);
            (Room room, Player player, Peer peer) = host.Attach(guest.Room, guest.Token)!.Value;
            Land(host, room, player);
            Wipe(host, room, player);
            host.Detach(room, player, peer);
            // 작전이 끝나 방이 사라지면 서버는 분대에 대해 아무것도 쥐지 않는다.
            AgeEnded(room);
            host.StepRoom(room.Match.Code, room, 1, false);
            Check(host.Attach(guest.Room, guest.Token) == null, "끝난 방이 지워지지 않았습니다");
            Equal(host.SquadCount, 0);
            // 쉬는 분대와 모르는 분대의 답이 같다.
            Equal(Serialize(host.DescribeSquad(Alpha)), unknown);
            Equal(unknown, "{\"operation\":null}");
        }

        // 서버를 다시 켰다. 같은 주소로 새로 시작한다.
        using (RoomHost restarted = NewHost(null, true, seeds.Next))
        {
            Check(Operation(restarted, Alpha) == null, "다시 켠 서버가 분대의 작전을 압니다");
            Guest again = Enter(restarted, Alpha, "A");
            Equal(Operation(restarted, Alpha)!.Room, again.Room);
        }
    }

    private static void NewSquad()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest old = Enter(host, Alpha, "A");
        // 로비에서 새 분대를 만들면 새 주소다. 새 분대에는 아직 작전이 없다.
        Check(Operation(host, Bravo) == null, "새 분대에 옛 분대의 작전이 보입니다");
        Guest fresh = Enter(host, Bravo, "A");
        Check(fresh.Room != old.Room, "새 분대가 옛 분대의 작전에 들어갔습니다");
        Equal(seeds.Issued, 2);
        // 옛 주소를 가진 사람은 옛 분대의 작전에 들어가고, 새 분대의 작전에는 들어가지 못한다.
        Guest oldMember = Enter(host, Alpha, "B");
        Equal(oldMember.Room, old.Room);
        Equal(Operation(host, Bravo)!.Room, fresh.Room);
        Equal(Operation(host, Bravo)!.Players, 1);
    }

    private static void SecretStaysOut()
    {
        string folder = Path.Combine(Path.GetTempPath(), "argus-squad-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            string key = SquadSecret.Key(Alpha);
            List<string> sent = new List<string>();
            RecordingStore store = new RecordingStore(folder, 200, NullLogger<RecordingStore>.Instance);
            using RoomHost host = NewHost(store, true);
            Guest first = Enter(host, Alpha, "A");
            sent.Add(Serialize(first));
            sent.Add(Serialize(host.DescribeSquad(Alpha)));
            (Room room, Player a, Peer aPeer) = host.Attach(first.Room, first.Token)!.Value;
            // 서버가 쥐는 것은 비밀에서 계산한 값(SHA-256 16진수 64글자)뿐이다.
            Equal(room.Squad, key);
            Equal(key.Length, 64);
            Check(!key.Contains(Alpha), "분대의 값에 비밀이 들어 있습니다");
            Guest second = Enter(host, Alpha, "B");
            (Room same, Player b, Peer bPeer) = host.Attach(second.Room, second.Token)!.Value;
            Land(host, room, a);
            Wipe(host, room, a);
            host.Detach(room, a, aPeer);
            Guest next = Enter(host, Alpha, "A");
            // 한 번도 접속하지 않은 방의 기록은 지워지므로 다음 작전에도 접속한다.
            (Room nextRoom, Player nextPlayer, Peer nextPeer) = host.Attach(next.Room, next.Token)!.Value;
            sent.Add(Serialize(next));
            sent.Add(Serialize(host.DescribeSquad(Alpha)));
            sent.AddRange(ControlMessages(bPeer));
            while (nextPeer.Outgoing.Reader.TryRead(out OutgoingMessage? opening))
            {
                sent.Add(Encoding.UTF8.GetString(opening.Bytes));
            }
            while (bPeer.Outgoing.Reader.TryRead(out OutgoingMessage? snapshot))
            {
                sent.Add(Encoding.UTF8.GetString(snapshot.Bytes));
            }
            host.Detach(room, b, bPeer);
            host.Detach(nextRoom, nextPlayer, nextPeer);
            host.StopAsync(CancellationToken.None).GetAwaiter().GetResult();

            Check(sent.Count >= 6, "확인할 응답과 메시지가 모이지 않았습니다");
            for (int i = 0; i < sent.Count; i++)
            {
                Check(!sent[i].Contains(Alpha), $"보낸 것에 분대 주소가 있습니다: {sent[i]}");
                Check(!sent[i].Contains(key), $"보낸 것에 분대의 값이 있습니다: {sent[i]}");
            }
            string[] files = Directory.GetFiles(folder, "*" + RecordingFormat.Extension);
            Equal(files.Length, 2);
            for (int i = 0; i < files.Length; i++)
            {
                string text = ReadRecording(files[i]);
                Check(text.Contains(first.Room) || text.Contains(next.Room), "기록을 읽지 못했습니다");
                Check(!text.Contains(Alpha), "기록에 분대 주소가 있습니다");
                Check(!text.Contains(key), "기록에 분대의 값이 있습니다");
            }
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }

    private static string ReadRecording(string path)
    {
        using FileStream file = File.OpenRead(path);
        using GZipStream gzip = new GZipStream(file, CompressionMode.Decompress);
        using StreamReader reader = new StreamReader(gzip, Encoding.UTF8);
        return reader.ReadToEnd();
    }

    private static string Serialize(object? value)
    {
        return JsonSerializer.Serialize(value, RoomHost.Json);
    }

    private static void SquadRequestChecks()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        // 짧거나(추측할 수 있음), 길거나, base64url 밖의 글자가 든 주소는 받지 않는다.
        string[] bad = new string[]
        {
            "",
            "short-secret",
            new string('a', SquadSecret.MinLength - 1),
            new string('a', SquadSecret.MaxLength + 1),
            "Alpha1squad2secret3ab=d",
            "Alpha1squad2secret3ab/d",
            "Alpha1squad2secret3ab d",
            "Alpha1squad2secret3ab#d",
            "Alpha1squad2secret3한글",
        };
        for (int i = 0; i < bad.Length; i++)
        {
            EntryFailure failure;
            Check(host.EnterSquad(bad[i], Quiet("a"), null, null, out failure) == null, $"모양이 틀린 주소를 받았습니다: {bad[i]}");
            Equal(failure, EntryFailure.InvalidSquad);
            Check(host.DescribeSquad(bad[i]) == null, $"모양이 틀린 주소의 상태를 답했습니다: {bad[i]}");
        }
        EntryFailure missing;
        Check(host.EnterSquad(null, Quiet("a"), null, null, out missing) == null, "주소 없이 들어갔습니다");
        Equal(missing, EntryFailure.InvalidSquad);
        Check(host.DescribeSquad(null) == null, "주소 없는 상태 요청에 답했습니다");
        Check(SquadSecret.Valid(new string('a', SquadSecret.MinLength)), "가장 짧은 주소를 받지 않습니다");
        Check(SquadSecret.Valid(new string('_', SquadSecret.MaxLength)), "가장 긴 주소를 받지 않습니다");

        // 장비가 틀리면 방을 만들기 전에 거절한다.
        EntryFailure loadout;
        Check(host.EnterSquad(Alpha, new EntryRequest("a", new string[] { "grab", "grab", "grab", "grab" }), null, null, out loadout) == null,
            "틀린 장비로 들어갔습니다");
        Equal(loadout, EntryFailure.InvalidRequest);
        // 튜토리얼 훈련장은 분대의 작전이 아니다.
        EntryFailure tutorial;
        Check(host.EnterSquad(Alpha, new EntryRequest("a", null, EntryRequest.TutorialLayout), null, null, out tutorial) == null,
            "튜토리얼 훈련장을 분대의 작전으로 열었습니다");
        Equal(tutorial, EntryFailure.LayoutUnavailable);
        // 검사용 맵은 서버 설정이 허락할 때만 고른다. 방 만들기와 같다.
        using RoomHost strict = NewHost();
        EntryFailure handmade;
        Check(strict.EnterSquad(Alpha, Quiet("a"), null, null, out handmade) == null, "허락하지 않은 맵으로 열었습니다");
        Equal(handmade, EntryFailure.LayoutUnavailable);
        Equal(seeds.Issued, 0);
        Equal(host.SquadCount, 0);
        Equal(strict.SquadCount, 0);
    }

    private static void EndedRoomRelease()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        string address = "203.0.113.7";
        // 한 사람이 짧은 작전을 연달아 한다. 착지하자마자 쓰러지고 결과 화면에서 나간다.
        List<Room> ended = new List<Room>();
        for (int i = 0; i < RoomHost.MaxRoomsPerAddress; i++)
        {
            EntryFailure failure;
            Guest? guest = host.EnterSquad(Alpha, Quiet("a"), null, address, out failure);
            Check(guest != null, $"{i}번째 작전을 만들지 못했습니다: {failure}");
            (Room room, Player player, Peer peer) = host.Attach(guest!.Room, guest.Token)!.Value;
            Land(host, room, player);
            Wipe(host, room, player);
            host.Detach(room, player, peer);
            ended.Add(room);
        }
        // 막 나간 끝난 작전은 잠깐 남는다. 결과 화면에서 끊겼다 다시 붙는 연결을 위해서다.
        EntryFailure capped;
        Check(host.EnterSquad(Alpha, Quiet("a"), null, address, out capped) == null, "주소당 방 수 상한이 듣지 않습니다");
        Equal(capped, EntryFailure.AddressFull);
        for (int i = 0; i < ended.Count; i++)
        {
            Check(!ended[i].Expired(DateTime.UtcNow + Room.EndedRoomGrace - TimeSpan.FromSeconds(2)), "끝난 작전이 너무 일찍 지워집니다");
            // 끊긴 대원은 재접속 유예(120초) 동안 방에 남지만, 끝난 작전은 이어 할 것이 없어 그보다 일찍 자리를 내준다.
            Check(ended[i].Expired(DateTime.UtcNow + Room.EndedRoomGrace + TimeSpan.FromSeconds(1)),
                "끝난 작전이 재접속 유예 동안 주소당 방 수를 차지합니다");
        }
        Check(Room.EndedRoomGrace < TimeSpan.FromSeconds(new Rules().ReconnectSeconds), "끝난 작전의 유예가 재접속 유예보다 깁니다");
        // 진행 중인 작전에서 나간 대원의 방은 그대로 재접속 유예 동안 남는다.
        Guest live = Enter(host, Bravo, "b");
        (Room liveRoom, Player livePlayer, Peer livePeer) = host.Attach(live.Room, live.Token)!.Value;
        host.Detach(liveRoom, livePlayer, livePeer);
        Check(!liveRoom.Expired(DateTime.UtcNow + Room.EndedRoomGrace + TimeSpan.FromSeconds(1)), "진행 중인 작전이 재접속 유예 전에 지워집니다");

        // 그만큼 지나면 끝난 방이 지워지고 다음 작전을 만들 수 있다.
        for (int i = 0; i < ended.Count; i++)
        {
            AgeEnded(ended[i]);
            host.StepRoom(ended[i].Match.Code, ended[i], 1, false);
        }
        EntryFailure freed;
        Guest? after = host.EnterSquad(Alpha, Quiet("a"), null, address, out freed);
        Check(after != null, $"끝난 방이 지워진 뒤에도 작전을 만들지 못했습니다: {freed}");
    }

    // 혼자 하던 휴대폰 사용자가 앱을 바꿔 연결이 끊겼고, 끊긴 몸이 한참 뒤 쓰러져 작전이 실패로 끝난다. 끝난 방의 유예를
    // 마지막 연결 해제부터만 세면 끝나는 그 틱에 방이 지워져, 재접속 유예 안에 돌아온 사람이 결과 화면 대신 만료(1008)를 받았다(PR #48 리뷰 2).
    private static void LateEnd()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest guest = Enter(host, Alpha, "A");
        (Room room, Player player, Peer peer) = host.Attach(guest.Room, guest.Token)!.Value;
        Land(host, room, player);
        host.Detach(room, player, peer);
        // 끊긴 지 40초가 지났다. 몸은 재접속 유예(120초) 동안 남아 있다.
        lock (room.Gate)
        {
            room.LastVisit = DateTime.UtcNow - TimeSpan.FromSeconds(40);
        }
        Check(!room.Expired(DateTime.UtcNow), "재접속을 기다리는 진행 중인 작전이 지워질 차례입니다");
        // 그 몸이 쓰러져 작전이 끝난다. 진행 루프가 끝난 때를 적고, 방은 그때부터 유예 동안 남는다.
        Wipe(host, room, player);
        Check(room.EndedAt.HasValue, "작전이 끝난 때를 적지 않았습니다");
        (Room Room, Player Player, Peer Peer)? back = host.Attach(guest.Room, guest.Token);
        Check(back.HasValue, "모두 끊긴 채 끝난 작전이 끝나자마자 지워져 돌아온 대원이 결과를 보지 못합니다");
        host.Detach(back!.Value.Room, back.Value.Player, back.Value.Peer);
        // 다시 끊긴 뒤에는 그때부터 센다. 끝난 때가 더 이르다.
        lock (room.Gate)
        {
            room.EndedAt = DateTime.UtcNow - TimeSpan.FromSeconds(10);
        }
        Check(!room.Expired(DateTime.UtcNow + Room.EndedRoomGrace - TimeSpan.FromSeconds(2)), "끝난 뒤 다시 끊긴 방이 너무 일찍 지워집니다");
        Check(room.Expired(DateTime.UtcNow + Room.EndedRoomGrace + TimeSpan.FromSeconds(1)), "끝난 방이 유예가 지나도 남습니다");
        // 끝난 때가 마지막 연결 해제보다 늦으면 끝난 때부터 센다.
        lock (room.Gate)
        {
            room.LastVisit = DateTime.UtcNow - TimeSpan.FromSeconds(40);
            room.EndedAt = DateTime.UtcNow;
        }
        Check(!room.Expired(DateTime.UtcNow + Room.EndedRoomGrace - TimeSpan.FromSeconds(2)), "끝난 방의 유예를 끝난 때부터 세지 않습니다");
        Check(room.Expired(DateTime.UtcNow + Room.EndedRoomGrace + TimeSpan.FromSeconds(1)), "끝난 방이 끝난 뒤 유예가 지나도 남습니다");
    }

    // 분대 상태 조회의 한도는 참가 제한의 네 배다. 참가 제한을 아주 크게 주어도 int를 넘어 음수가 되지 않는다(PR #48 리뷰 9).
    // 음수 한도로 제한기를 만들면 예외가 나 모든 조회가 500이었다.
    private static void StatusLimitBound()
    {
        Equal(SquadLimits.ChecksPerMinute(30), 120);
        Equal(SquadLimits.ChecksPerMinute(1000), 4000);
        Equal(SquadLimits.ChecksPerMinute(int.MaxValue / SquadLimits.ChecksPerEntry), int.MaxValue / SquadLimits.ChecksPerEntry * SquadLimits.ChecksPerEntry);
        Equal(SquadLimits.ChecksPerMinute(int.MaxValue / SquadLimits.ChecksPerEntry + 1), int.MaxValue);
        Equal(SquadLimits.ChecksPerMinute(536870912), int.MaxValue);
        Equal(SquadLimits.ChecksPerMinute(int.MaxValue), int.MaxValue);
    }

    // 모두 떠난 작전을 두고 새 작전을 시작하려다 방을 만들지 못하면(주소당 방 수, 429) 분대는 남은 작전을 그대로 쥔다. 새 방을 만들기 전에
    // 분대 등록부에서 떼었을 때는 로비가 "진행 중인 작전 없음"이 되고 남은 작전에 참가할 길도 사라졌다(PR #48 재리뷰 1).
    private static void FailedReplace()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        // 공개 주소 하나에서 혼자 하는 사람이다. 사설망 주소는 주소당 방 수를 세지 않는다.
        string address = "203.0.113.9";
        EntryFailure failure;
        Guest? gone = host.EnterSquad(Alpha, Quiet("gone"), null, address, out failure);
        Check(gone != null, $"첫 작전을 만들지 못했습니다: {failure}");
        (Room room, Player player, Peer peer) = host.Attach(gone!.Room, gone.Token)!.Value;
        LeaveOperation(host, room, player, peer);
        Equal(Operation(host, Alpha)!.Present, 0);
        // 같은 주소의 다른 방들이 주소당 방 수를 채운다.
        for (int i = 1; i < RoomHost.MaxRoomsPerAddress; i++)
        {
            string other = "Other-squad-secret-" + i.ToString("D4");
            Guest? filler = host.EnterSquad(other, Quiet("f" + i), null, address, out failure);
            Check(filler != null, $"{i}번째 방을 만들지 못했습니다: {failure}");
        }
        int issued = seeds.Issued;
        Guest? replaced = host.EnterSquad(Alpha, Quiet("gone"), gone.Room, address, out failure);
        Check(replaced == null, "주소당 방 수를 넘어 새 작전을 만들었습니다");
        Equal(failure, EntryFailure.AddressFull);
        Equal(seeds.Issued, issued);
        // 분대의 작전은 그대로 남은 작전이다. 로비는 그 작전을 보이고, 남은 작전에 참가로 들어갈 수 있다.
        SquadOperation? kept = Operation(host, Alpha);
        Check(kept != null, "새 작전을 만들지 못했는데 남은 작전까지 잃었습니다");
        Equal(kept!.Room, gone.Room);
        Equal(kept.Present, 0);
        Guest? back = host.EnterSquad(Alpha, Quiet("again"), null, address, out failure);
        Check(back != null, $"남은 작전에 들어가지 못했습니다: {failure}");
        Equal(back!.Room, gone.Room);
    }

    // 작전에서 나온 사람이 다시 들어가며 남겨 둔 대원의 토큰을 보내면, 그 대원이 분대의 지금 작전에 있을 때만 그 대원으로 돌아간다.
    // 어느 작전인지는 서버가 분대 잠금 안에서 정한다. 로비가 본 몇 초 묵은 상태로 클라이언트가 정했을 때는 분대가 그 사이에 새 작전으로
    // 옮겨 간 뒤에도 옛 작전의 몸으로 돌아가, 아무도 없는 작전에 혼자 남았다(PR #48 재리뷰 3).
    private static void RejoinCurrent()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        // 넷이 든 작전에서 하나가 나왔다. 가득 찬 작전이어도 자기 몸으로 돌아간다. 몸은 그대로이고 새 자리를 차지하지 않는다.
        Guest[] members = new Guest[Rules.MaxPlayers];
        for (int i = 0; i < members.Length; i++)
        {
            members[i] = Enter(host, Alpha, "p" + i);
        }
        (Room room, Player first, Peer firstPeer) = host.Attach(members[0].Room, members[0].Token)!.Value;
        host.Detach(room, first, firstPeer);
        EntryFailure failure;
        Guest? back = host.EnterSquad(Alpha, Quiet("p0"), null, members[0].Token, null, out failure);
        Check(back != null, $"가득 찬 작전에서 나온 대원이 돌아가지 못했습니다: {failure}");
        Equal(back!.Room, members[0].Room);
        Equal(back.Id, members[0].Id);
        // 돌려줄 때 토큰을 새로 낸다. 옛 토큰으로 늦게 닿은 나가기는 아무 일도 하지 않는다(PR #48 5차 리뷰 1). 옛 토큰의 접속은 받는다. 답을 받기
        // 전에 새로 고친 탭이 그 토큰으로 접속하기 때문이다(9차 리뷰 1, ReturnAnswerLost).
        Check(back.Token != members[0].Token, "돌아간 대원의 토큰을 바꾸지 않았습니다");
        host.MarkLeft(members[0].Room, members[0].Token);
        Equal(Operation(host, Alpha)!.Present, Rules.MaxPlayers);
        // 답이 망에서 사라져 같은 옛 토큰으로 다시 눌러도 같은 대원과 같은 새 토큰이다. 새 대원이면 가득 참이었다(7차 리뷰 1).
        Guest? again = host.EnterSquad(Alpha, Quiet("p0"), null, members[0].Token, null, out failure);
        Check(again != null, $"같은 옛 토큰으로 다시 돌아가지 못했습니다: {failure}");
        Equal(again!.Id, members[0].Id);
        Equal(again.Token, back.Token);
        (Room returned, Player returnedPlayer, Peer returnedPeer) = host.Attach(back.Room, back.Token)!.Value;
        Equal(returnedPlayer.Id, members[0].Id);
        host.Detach(returned, returnedPlayer, returnedPeer);
        Equal(Operation(host, Alpha)!.Players, Rules.MaxPlayers);
        // 그 작전의 대원이 아닌 토큰은 보통 참가라 가득 참이다.
        Guest? stranger = host.EnterSquad(Alpha, Quiet("x"), null, "0123456789abcdef", null, out failure);
        Check(stranger == null, "모르는 토큰으로 가득 찬 작전에 들어갔습니다");
        Equal(failure, EntryFailure.SquadFull);
        Equal(seeds.Issued, 1);

        // 다른 분대다. A와 B가 작전에서 나왔고, A가 아무도 없는 그 작전을 두고 새 작전을 시작했다. B의 로비는 아직 옛 작전을 보고 있다.
        Guest a = Enter(host, Bravo, "A");
        Guest b = Enter(host, Bravo, "B");
        (Room deserted, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        (Room same, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;
        LeaveOperation(host, deserted, aPlayer, aPeer);
        LeaveOperation(host, same, bPlayer, bPeer);
        Guest fresh = Enter(host, Bravo, "A", a.Room);
        Check(fresh.Room != a.Room, "아무도 없는 작전을 바꾸지 않았습니다");
        // B가 옛 작전의 토큰을 보내도 옛 작전의 몸으로 돌아가지 않는다. 분대의 지금 작전에 새로 들어가 A와 만난다.
        Guest? bNext = host.EnterSquad(Bravo, Quiet("B"), null, b.Token, null, out failure);
        Check(bNext != null, $"B가 분대의 작전에 들어가지 못했습니다: {failure}");
        Equal(bNext!.Room, fresh.Room);
        Check(bNext.Id != b.Id, "옛 작전의 대원을 돌려줬습니다");
        Equal(Operation(host, Bravo)!.Players, 2);
    }

    // 분대가 새 작전을 시작하면 남아 있는 그 분대의 끝난 작전 모두가 새 작전의 코드를 받는다. 바로 앞의 작전에만 알렸을 때는, 더 앞의
    // 결과 화면에 머문 사람이 그 뒤에 버려지거나 끝난 작전의 코드를 쥐고 있다가 혼자 남거나 409를 받았다(PR #48 재리뷰 4).
    private static void LatestNext()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        // A의 작전이 끝났고, A는 결과 화면에 머문다.
        Guest a = Enter(host, Alpha, "A");
        (Room first, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        Land(host, first, aPlayer);
        Wipe(host, first, aPlayer);
        ControlMessages(aPeer);
        // B가 다음 작전을 시작했다가 아무도 남기지 않고 나왔다. 그 작전은 끝나지 않았다.
        Guest b = Enter(host, Alpha, "B");
        ExpectNext(aPeer, b.Room);
        (Room second, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;
        LeaveOperation(host, second, bPlayer, bPeer);
        // B가 그 작전을 두고 새 작전을 시작한다. A의 결과 화면은 버려진 작전이 아니라 새 작전을 받는다.
        Guest c = Enter(host, Alpha, "B", b.Room);
        ExpectNext(aPeer, c.Room);
        lock (first.Gate)
        {
            Equal(first.Next, c.Room);
        }
        // 버려진 작전은 끝나지 않았으므로 다음 작전을 적지 않는다. 그 방에 돌아온 사람은 그 작전을 이어 한다.
        lock (second.Gate)
        {
            Check(second.Next == null, "끝나지 않은 작전에 다음 작전을 적었습니다");
        }

        // 그 작전도 끝나고 C는 결과 화면에 머문다. 로비의 D가 다음 작전을 시작한다. 끝난 두 작전 모두 가장 새 작전을 받는다.
        (Room third, Player cPlayer, Peer cPeer) = host.Attach(c.Room, c.Token)!.Value;
        Land(host, third, cPlayer);
        Wipe(host, third, cPlayer);
        ControlMessages(cPeer);
        ExpectNext(aPeer, null);
        Guest d = Enter(host, Alpha, "D");
        ExpectNext(aPeer, d.Room);
        ExpectNext(cPeer, d.Room);
        lock (first.Gate)
        {
            Equal(first.Next, d.Room);
        }
        lock (third.Gate)
        {
            Equal(third.Next, d.Room);
        }
        // 결과 화면에서 끊겼다 다시 붙은 A도 가장 새 작전을 받는다.
        host.Detach(first, aPlayer, aPeer);
        (Room again, Player aAgain, Peer aPeerAgain) = host.Attach(a.Room, a.Token)!.Value;
        ExpectNext(aPeerAgain, d.Room);
        host.Detach(again, aAgain, aPeerAgain);
        host.Detach(third, cPlayer, cPeer);
    }

    // 혼자 싸우던 대원의 휴대폰 망이 바뀌어 연결이 몇 초 끊겼다. 연결이 끊긴 것만으로 떠난 것으로 치면 그 사이에 분대 링크를 연 사람의 로비가
    // 모두 떠난 작전을 보이고, 새 작전 시작이 그 작전을 바꿔 분대가 갈라졌다(PR #48 3차 리뷰 2). "작전에서 나가기"로 나온 대원만 떠난 것으로 친다.
    private static void DropIsNotLeaving()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest a = Enter(host, Alpha, "A");
        (Room room, Player player, Peer peer) = host.Attach(a.Room, a.Token)!.Value;
        Land(host, room, player);
        host.Detach(room, player, peer);
        SquadOperation? dropped = Operation(host, Alpha);
        Equal(dropped!.Present, 1);
        Equal(dropped.Fighting, 0);
        // 로비가 본 것과 달리 바꾸기를 보내도 서버는 그 작전에 넣는다.
        Guest b = Enter(host, Alpha, "B", a.Room);
        Equal(b.Room, a.Room);
        Equal(seeds.Issued, 1);
        (Room same, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;

        // 둘 다 나가기로 나오면 모두 떠난 작전이고, 바꾸기가 새 작전을 연다.
        (Room back, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        LeaveOperation(host, back, aPlayer, aPeer);
        Equal(Operation(host, Alpha)!.Present, 1);
        LeaveOperation(host, same, bPlayer, bPeer);
        Equal(Operation(host, Alpha)!.Present, 0);
        // 나가기로 나온 대원이 다시 접속하면 다시 있는 대원이다.
        (Room again, Player aAgain, Peer aPeerAgain) = host.Attach(a.Room, a.Token)!.Value;
        Equal(Operation(host, Alpha)!.Present, 1);
        LeaveOperation(host, again, aAgain, aPeerAgain);
        Equal(Operation(host, Alpha)!.Present, 0);
        Guest fresh = Enter(host, Alpha, "B", a.Room);
        Check(fresh.Room != a.Room, "모두 나가기로 떠난 작전을 바꾸지 않았습니다");
        Equal(seeds.Issued, 2);
    }

    // 나가기로 나온 대원이 그 대원으로 돌아가면, 접속(hello)이 닿기 전에도 곧바로 있는 대원이다. 새 참가가 곧바로 세는 것과 같다.
    // 세지 않으면 돌아가는 사이에 그 작전이 모두 떠난 작전으로 보여, 거의 같은 때 누른 다른 분대원의 바꾸기가 통과해 분대가 갈라졌다(PR #48 3차 리뷰 1).
    private static void ReturnCountsAtOnce()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest a = Enter(host, Alpha, "A");
        Guest b = Enter(host, Alpha, "B");
        (Room room, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        (Room same, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;
        LeaveOperation(host, room, aPlayer, aPeer);
        LeaveOperation(host, same, bPlayer, bPeer);
        Equal(Operation(host, Alpha)!.Present, 0);
        // A가 남은 작전에 참가를 눌러 분대 주소로 돌아간다. 아직 접속하지 않았다. 거의 같은 때 B가 새 작전 시작을 누른다.
        EntryFailure failure;
        Guest? aBack = host.EnterSquad(Alpha, Quiet("A"), null, a.Token, null, out failure);
        Check(aBack != null, $"A가 돌아가지 못했습니다: {failure}");
        Equal(aBack!.Id, a.Id);
        Equal(Operation(host, Alpha)!.Present, 1);
        Guest bNext = Enter(host, Alpha, "B", a.Room);
        Equal(bNext.Room, a.Room);
        Equal(seeds.Issued, 1);

        // 방 코드로 돌아가는 길도 같다. 그 방에 남겨 둔 대원이면 가득 찬 방이어도 그 대원이고, 곧바로 있는 대원이다.
        Guest c = Enter(host, Bravo, "C");
        (Room bravo, Player cPlayer, Peer cPeer) = host.Attach(c.Room, c.Token)!.Value;
        for (int i = 1; i < Rules.MaxPlayers; i++)
        {
            Check(host.Join(c.Room, Quiet("filler" + i)) != null, "방 코드로 자리를 채우지 못했습니다");
        }
        LeaveOperation(host, bravo, cPlayer, cPeer);
        Guest? cBack = host.Join(c.Room, new EntryRequest("C", null, null, c.Token), out failure);
        Check(cBack != null, $"가득 찬 방에 남겨 둔 대원으로 돌아가지 못했습니다: {failure}");
        Equal(cBack!.Id, c.Id);
        Check(cBack.Token != c.Token, "돌아간 대원의 토큰을 바꾸지 않았습니다");
        Guest? cAgain = host.Join(c.Room, new EntryRequest("C", null, null, c.Token), out failure);
        Check(cAgain != null, $"같은 옛 토큰으로 방 코드로 다시 돌아가지 못했습니다: {failure}");
        Equal(cAgain!.Id, c.Id);
        Equal(cAgain.Token, cBack.Token);
        lock (bravo.Gate)
        {
            Equal(bravo.Match.Players.Count, Rules.MaxPlayers);
            Check(!bravo.LeftPlayers.Contains(c.Id), "방 코드로 돌아간 대원을 아직 떠난 대원으로 셉니다");
        }
        // 그 방의 대원이 아닌 토큰은 보통 참가라 가득 참이다.
        Check(host.Join(c.Room, new EntryRequest("D", null, null, a.Token), out failure) == null, "다른 방의 토큰으로 가득 찬 방에 들어갔습니다");
        Equal(failure, EntryFailure.Unavailable);
    }

    // 모두 떠난 작전을 바꿔 분대가 새 작전으로 옮긴 뒤, 옛 작전에 누가 돌아와 이어 하다 끝났다. 새 작전이 열릴 때는 끝나지 않아 다음 작전을 받지 못했으므로,
    // 끝날 때 분대의 지금 작전을 받아야 그 결과 화면에서 따라갈 수 있다(PR #48 3차 리뷰 5).
    private static void LateEndFollowsSquad()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest a = Enter(host, Alpha, "A");
        (Room old, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        Land(host, old, aPlayer);
        LeaveOperation(host, old, aPlayer, aPeer);
        Guest b = Enter(host, Alpha, "B", a.Room);
        Check(b.Room != a.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        lock (old.Gate)
        {
            Check(old.Next == null, "끝나지 않은 작전에 다음 작전을 적었습니다");
        }
        // A가 옛 작전에 돌아와 이어 하다 쓰러져 작전이 끝난다. 끝나는 때 분대의 지금 작전을 받는다.
        (Room again, Player aAgain, Peer aPeerAgain) = host.Attach(a.Room, a.Token)!.Value;
        ControlMessages(aPeerAgain);
        Wipe(host, again, aAgain);
        ExpectNext(aPeerAgain, b.Room);
        lock (again.Gate)
        {
            Equal(again.Next, b.Room);
        }
        // 분대가 또 새 작전을 열면 그것으로 고쳐 적는다(AnnounceNext).
        (Room second, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;
        Land(host, second, bPlayer);
        Wipe(host, second, bPlayer);
        ExpectNext(aPeerAgain, null);
        Guest c = Enter(host, Alpha, "C");
        ExpectNext(aPeerAgain, c.Room);
        host.Detach(again, aAgain, aPeerAgain);
        host.Detach(second, bPlayer, bPeer);
    }

    // 방 코드로 새로 들어오는 사람이 고른 분대의 방을 분대가 이미 떠났으면(끝났거나 모두 나가기로 떠남) 분대의 지금 작전에 넣는다. 끝난 작전의 결과 화면에서
    // next로 받은 코드를 누른 사이에 분대가 그 작전을 바꿨으면, 떠난 몸만 선 방에 혼자 들어갔다(PR #48 4차 리뷰 1). 자기 몸으로 돌아가는 것은 그 방이다.
    private static void CodeJoinFollowsSquad()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        // 작전 W가 끝났고, 분대에는 아직 다음 작전이 없다. 끝난 방에는 방 코드로 들어갈 수 없다.
        Guest a = Enter(host, Alpha, "A");
        (Room ended, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        Land(host, ended, aPlayer);
        Wipe(host, ended, aPlayer);
        EntryFailure failure;
        Check(host.Join(a.Room, Quiet("C")) == null, "끝난 방에 방 코드로 들어갔습니다");
        // B가 다음 작전 X를 시작했다가 나가기로 떠났고, D가 그 작전을 바꿔 Y를 시작했다.
        Guest b = Enter(host, Alpha, "B");
        (Room deserted, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;
        LeaveOperation(host, deserted, bPlayer, bPeer);
        Guest d = Enter(host, Alpha, "D", b.Room);
        Check(d.Room != b.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        // 떠난 X의 코드로 들어오는 사람은 분대의 지금 작전 Y에 든다. 끝난 W의 코드도 같다.
        Guest? viaDeserted = host.Join(b.Room, Quiet("C1"), out failure);
        Check(viaDeserted != null, $"떠난 방의 코드로 들어가지 못했습니다: {failure}");
        Equal(viaDeserted!.Room, d.Room);
        Guest? viaEnded = host.Join(a.Room, Quiet("C2"), out failure);
        Check(viaEnded != null, $"끝난 방의 코드로 들어가지 못했습니다: {failure}");
        Equal(viaEnded!.Room, d.Room);
        Equal(Operation(host, Alpha)!.Players, 3);
        // 떠난 X에 남긴 자기 몸으로는 그 방에 돌아간다. 사람이 고른 방이다. 그 뒤에는 X에 있는 대원이 있으므로 방 코드로 X에 든다.
        Guest? bBack = host.Join(b.Room, new EntryRequest("B", null, null, b.Token), out failure);
        Check(bBack != null, $"자기 몸으로 돌아가지 못했습니다: {failure}");
        Equal(bBack!.Room, b.Room);
        Equal(bBack.Id, b.Id);
        Guest? withB = host.Join(b.Room, Quiet("E"), out failure);
        Check(withB != null, $"사람이 있는 방에 방 코드로 들어가지 못했습니다: {failure}");
        Equal(withB!.Room, b.Room);

        // 방 코드로 따라온 C1이 Y에서 나가기로 나온 뒤, 끝난 W의 코드(옛 초대 링크)로 다시 참가한다. 서버가 Y로 옮기는데, Y에 남긴 자기 몸이
        // 있으므로 그 몸으로 돌아간다(그 토큰을 보냄). 새 대원으로 넣으면 한 사람이 두 자리를 차지했다(5차 리뷰 3).
        (Room y, Player c1, Peer c1Peer) = host.Attach(viaDeserted.Room, viaDeserted.Token)!.Value;
        LeaveOperation(host, y, c1, c1Peer);
        int before = Operation(host, Alpha)!.Players;
        Guest? c1Back = host.Join(a.Room, new EntryRequest("C1", null, null, viaDeserted.Token), out failure);
        Check(c1Back != null, $"옮긴 작전의 자기 몸으로 돌아가지 못했습니다: {failure}");
        Equal(c1Back!.Room, d.Room);
        Equal(c1Back.Id, viaDeserted.Id);
        Equal(Operation(host, Alpha)!.Players, before);
        // 분대가 없는 방(방 코드로 만든 방)은 그대로다.
        Guest? plain = host.Create(Quiet("solo"));
        Check(plain != null, "방 코드 방을 만들지 못했습니다");
        Equal(host.Join(plain!.Room, Quiet("friend"))!.Room, plain.Room);
        host.Detach(ended, aPlayer, aPeer);
    }

    // 돌아가기는 몇 번 보내도 같다. 휴대폰에서 나온 뒤 "남은 작전에 참가"를 눌렀는데 답(새 토큰)이 망에서 사라지거나 받기 전에 새로 고치면,
    // 화면에는 옛 토큰만 남는다. 다시 누르면 같은 대원과 같은 새 토큰이어야 한다. 새 대원이 되면 한 사람의 몸이 둘이었다(PR #48 7차 리뷰 1).
    // 또 나가기를 누른 옛 연결이 느린 망에 있어 그 leave가 늦게 닿으면, 그 사이 다른 망으로 돌아간 대원을 다시 떠난 것으로 적지 않는다(7차 리뷰 2).
    private static void RepeatedReturn()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest a = Enter(host, Alpha, "A");
        Guest b = Enter(host, Alpha, "B");
        (Room room, Player aPlayer, Peer oldPeer) = host.Attach(a.Room, a.Token)!.Value;
        (Room same, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;
        LeaveOperation(host, same, bPlayer, bPeer);
        // A는 나가기를 눌렀지만 그 연결의 leave는 아직 닿지 않았다(느린 망). A는 다른 망으로 남은 작전에 참가를 누른다. 답을 받지 못해 한 번 더 누른다.
        EntryFailure failure;
        Guest? first = host.EnterSquad(Alpha, Quiet("A"), null, a.Token, null, out failure);
        Check(first != null, $"돌아가지 못했습니다: {failure}");
        Guest? second = host.EnterSquad(Alpha, Quiet("A"), null, a.Token, null, out failure);
        Check(second != null, $"같은 옛 토큰으로 다시 돌아가지 못했습니다: {failure}");
        Equal(second!.Id, a.Id);
        Equal(second.Token, first!.Token);
        lock (room.Gate)
        {
            Equal(room.Match.Players.Count, 2);
        }
        // 옛 연결의 leave가 이제 닿는다. 돌아간 대원을 떠난 것으로 적지 않으므로, B가 새 작전 시작을 눌러도 A의 작전에 든다.
        host.MarkLeft(room, aPlayer, oldPeer);
        Equal(Operation(host, Alpha)!.Present, 1);
        Guest bAgain = Enter(host, Alpha, "B2", a.Room);
        Equal(bAgain.Room, a.Room);
        // 새 토큰으로 붙은 연결의 leave는 듣는다.
        (Room again, Player aAgain, Peer newPeer) = host.Attach(second.Room, second.Token)!.Value;
        host.MarkLeft(again, aAgain, newPeer);
        lock (again.Gate)
        {
            Check(again.LeftPlayers.Contains(a.Id), "새 연결의 나가기를 듣지 않았습니다");
        }
        host.Detach(again, aAgain, newPeer);
        host.Detach(room, aPlayer, oldPeer);
    }

    // 모두 떠난 작전을 한 사람은 바꾸고(replace) 한 사람은 그 방 코드로 들어오는 것을 거의 함께 한다. 바꾸기가 아무도 없는 것을 본 뒤 새 방을
    // 만드는 사이에 방 코드 참가가 끼어든다. 방 코드 참가가 분대 잠금을 거치지 않았을 때는 옛 방에 들어가, 분대가 새 방으로 옮긴 뒤 혼자 남았다
    // (PR #48 4차 리뷰 1). 그 틈은 짧아 두 스레드를 함께 출발시켜서는 잘 끼어들지 않으므로, 새 방의 시드를 뽑는 순간(분대 잠금 안, 바꾸기를 정한 뒤)에
    // 방 코드 참가를 다른 스레드로 시작하고 0.2초 기다린다. 분대 잠금이 있으면 참가는 그동안 기다렸다가 바꾸기가 끝난 뒤 분대의 새 작전에 든다.
    private static void CodeJoinAndReplaceTogether()
    {
        TestSeeds seeds = new TestSeeds();
        RoomHost? shared = null;
        string? code = null;
        Guest? joined = null;
        Exception? error = null;
        Thread? joiner = null;
        Func<byte[]> drawSeed = () =>
        {
            byte[] seed = seeds.Next();
            if (seeds.Issued == 2)
            {
                joiner = new Thread(() =>
                {
                    try
                    {
                        joined = shared!.Join(code!, Quiet("joiner"));
                    }
                    catch (Exception caught)
                    {
                        error = caught;
                    }
                });
                joiner.Start();
                joiner.Join(TimeSpan.FromMilliseconds(200));
            }
            return seed;
        };
        using RoomHost host = NewHost(null, true, drawSeed);
        shared = host;
        Guest gone = Enter(host, Alpha, "gone");
        code = gone.Room;
        (Room room, Player player, Peer peer) = host.Attach(gone.Room, gone.Token)!.Value;
        LeaveOperation(host, room, player, peer);
        Guest replaced = Enter(host, Alpha, "replacer", gone.Room);
        Check(joiner != null, "바꾸기가 새 방을 만들지 않았습니다");
        joiner!.Join();
        if (error != null)
        {
            throw new Exception("방 코드 참가가 예외로 끝났습니다", error);
        }
        Check(joined != null, "방 코드로 들어가지 못했습니다");
        Check(replaced.Room != gone.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        // 둘은 분대의 새 작전에 모인다. 떠난 몸만 선 옛 방에는 아무도 새로 들지 않았다.
        Equal(joined!.Room, replaced.Room);
        Equal(Operation(host, Alpha)!.Players, 2);
        lock (room.Gate)
        {
            Equal(room.Match.Players.Count, 1);
        }
    }

    // 연결이 끊겨 재접속을 기다리는 동안 "작전에서 나가기"를 누르면 leave 메시지를 보낼 연결이 없다. 토큰으로 HTTP에 알려 떠난 것으로 센다(PR #48 4차 리뷰 3).
    private static void LeaveWithoutConnection()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest a = Enter(host, Alpha, "A");
        (Room room, Player player, Peer peer) = host.Attach(a.Room, a.Token)!.Value;
        host.Detach(room, player, peer);
        Equal(Operation(host, Alpha)!.Present, 1);
        // 다른 방의 토큰이나 모르는 토큰은 아무 일도 하지 않는다.
        Guest other = Enter(host, Bravo, "B");
        host.MarkLeft(a.Room, other.Token);
        host.MarkLeft(a.Room, "0123456789abcdef");
        host.MarkLeft("ZZZZZZ", a.Token);
        Equal(Operation(host, Alpha)!.Present, 1);
        // 그 방의 토큰이면 떠난 것으로 센다. 방 코드는 대소문자를 가리지 않는다.
        host.MarkLeft(a.Room.ToLowerInvariant(), a.Token);
        Equal(Operation(host, Alpha)!.Present, 0);

        // 나가기 알림이 죽은 망에 묶여 있는 사이 그 사람이 새 망에서 같은 대원으로 돌아가 싸운다. 돌아갈 때 토큰을 새로 내므로, 그 뒤에 닿은
        // 옛 토큰의 알림은 아무 일도 하지 않는다. 적었으면 다른 분대원의 로비가 아무도 없는 작전을 보고 바꿔 분대가 갈라졌다(5차 리뷰 1).
        EntryFailure failure;
        Guest? back = host.EnterSquad(Alpha, Quiet("A"), null, a.Token, null, out failure);
        Check(back != null, $"돌아가지 못했습니다: {failure}");
        Equal(back!.Id, a.Id);
        (Room again, Player aAgain, Peer aPeer) = host.Attach(back.Room, back.Token)!.Value;
        host.MarkLeft(a.Room, a.Token);
        Equal(Operation(host, Alpha)!.Present, 1);
        Guest joined = Enter(host, Alpha, "C", a.Room);
        Equal(joined.Room, a.Room);
        // 지금 토큰의 알림은 듣는다. 둘 다 나가기로 떠나면 바꾸기가 새 작전을 연다.
        LeaveOperation(host, again, aAgain, aPeer);
        (Room same, Player cPlayer, Peer cPeer) = host.Attach(joined.Room, joined.Token)!.Value;
        LeaveOperation(host, same, cPlayer, cPeer);
        Equal(Operation(host, Alpha)!.Present, 0);
        Guest fresh = Enter(host, Alpha, "D", a.Room);
        Check(fresh.Room != a.Room, "나가기를 알린 작전을 바꾸지 않았습니다");
    }

    // 같은 탭이 분대 주소로 다시 열려 분대 작전에 참가를 누르면, 서버는 그 탭의 복구 토큰으로 같은 대원을 돌려주며 토큰을 새로 낸다. 그 답이 망에서
    // 사라지거나 답을 받기 전에 새로 고치면, 탭의 복구 정보에는 옛 토큰만 남아 그 토큰으로 저절로 접속한다. 접속이 옛 토큰을 받지 않았을 때는 1008로
    // 닫혀 탭이 복구 정보를 지우고, 몸은 재접속 유예 동안 남아 넷이던 작전은 가득 찼고 셋 이하면 한 사람의 몸이 둘이었다(PR #48 9차 리뷰 1).
    private static void ReturnAnswerLost()
    {
        TestSeeds seeds = new TestSeeds();
        using RoomHost host = NewHost(null, true, seeds.Next);
        Guest a = Enter(host, Alpha, "A");
        Guest b = Enter(host, Alpha, "B");
        (Room room, Player aPlayer, Peer oldPeer) = host.Attach(a.Room, a.Token)!.Value;
        EntryFailure failure;
        Guest? lost = host.EnterSquad(Alpha, Quiet("A"), null, a.Token, null, out failure);
        Check(lost != null, $"돌아가지 못했습니다: {failure}");
        Equal(lost!.Id, a.Id);
        Check(lost.Token != a.Token, "돌아갈 때 토큰을 새로 내지 않았습니다");

        // 답을 받지 못한 탭이 새로 고쳐 옛 토큰으로 접속한다. 같은 대원에 붙고, 대원이 늘지 않는다.
        (Room Room, Player Player, Peer Peer)? attached = host.Attach(a.Room, a.Token);
        Check(attached != null, "돌아간 뒤 옛 토큰의 접속을 받지 않았습니다");
        (Room same, Player again, Peer newPeer) = attached!.Value;
        Equal(again.Id, a.Id);
        Check(oldPeer.Replaced, "옛 연결을 교체하지 않았습니다");
        lock (same.Gate)
        {
            Equal(same.Match.Players.Count, 2);
        }
        Equal(Operation(host, Alpha)!.Present, 2);

        // 그 탭은 앞으로도 옛 토큰을 쓴다. 받지 못한 새 토큰의 나가기는 아무 일도 하지 않고, 그 탭의 HTTP 나가기는 듣는다.
        host.MarkLeft(a.Room, lost.Token);
        Equal(Operation(host, Alpha)!.Present, 2);
        host.MarkLeft(a.Room, a.Token);
        Equal(Operation(host, Alpha)!.Present, 1);

        // 받지 못한 새 토큰으로 다시 돌아가기를 보내도 같은 대원이고, 답은 그 탭이 쓰는 토큰이다. 지금 토큰은 늘 하나다.
        Guest? repeated = host.EnterSquad(Alpha, Quiet("A"), null, lost.Token, null, out failure);
        Check(repeated != null, $"다시 돌아가지 못했습니다: {failure}");
        Equal(repeated!.Id, a.Id);
        Equal(repeated.Token, a.Token);
        Equal(Operation(host, Alpha)!.Present, 2);
        host.Detach(same, again, newPeer);
        Check(b.Room == a.Room, "두 분대원이 같은 작전에 있지 않습니다");
    }

    private static EntryRequest Loadout(string name, string[]? slots, string? token)
    {
        return new EntryRequest(name, slots, EntryRequest.QuietLayout, token);
    }

    // 작전 화면에는 장비를 바꾸는 곳이 없다. 투입하기 전에 장비를 잘못 고른 것을 알아챈 사람은 나가서 로비에서 바꾸고 돌아온다. 돌아가기가 요청의
    // 장비를 버렸을 때는 잘못 고른 장비로 싸우거나, 몸이 빠질 때까지 2분 가까이 기다려야 했다(PR #48 11차 리뷰 3).
    private static void ReturnLoadout()
    {
        using RoomHost host = NewHost(null, true);
        string[] strike = new string[] { "strike", "parry", "grab", "strike" };
        string[] dash = new string[] { "strike", "parry", "grab", "dash" };
        string[] grab = new string[] { "strike", "parry", "grab", "grab" };
        EntryFailure failure;
        Guest? a = host.EnterSquad(Alpha, Loadout("A", strike, null), null, null, out failure);
        Check(a != null, $"분대의 작전에 들어가지 못했습니다: {failure}");
        (Room room, Player player, Peer peer) = host.Attach(a!.Room, a.Token)!.Value;
        LeaveOperation(host, room, player, peer);

        // 투입하기 전이다. 장비를 보내지 않으면 그대로이고, 보내면 그 장비로 바뀐다.
        Guest? same = host.EnterSquad(Alpha, Loadout("A", null, null), null, a.Token, null, out failure);
        Check(same != null, $"돌아가지 못했습니다: {failure}");
        Equal(string.Join(",", player.Slots), string.Join(",", strike));
        Guest? back = host.EnterSquad(Alpha, Loadout("A", dash, null), null, same!.Token, null, out failure);
        Check(back != null, $"돌아가지 못했습니다: {failure}");
        Equal(back!.Id, a.Id);
        Equal(string.Join(",", player.Slots), string.Join(",", dash));
        // 답을 받지 못해 같은 옛 토큰으로 다시 누르는 사이에 장비를 더 고쳤다. 마지막에 고른 장비다.
        Guest? again = host.EnterSquad(Alpha, Loadout("A", grab, null), null, same.Token, null, out failure);
        Check(again != null, $"다시 돌아가지 못했습니다: {failure}");
        Equal(again!.Id, a.Id);
        Equal(string.Join(",", player.Slots), string.Join(",", grab));
        // 방 코드로 돌아가는 길도 같다.
        Guest? byCode = host.Join(a.Room, Loadout("A", dash, again.Token), out failure);
        Check(byCode != null, $"방 코드로 돌아가지 못했습니다: {failure}");
        Equal(byCode!.Id, a.Id);
        Equal(string.Join(",", player.Slots), string.Join(",", dash));

        // 투입한 뒤에는 서버가 장비를 받지 않는다. 돌아가기는 되지만 장비는 그대로다.
        (Room landed, Player landedPlayer, Peer landedPeer) = host.Attach(byCode.Room, byCode.Token)!.Value;
        Land(host, landed, landedPlayer);
        LeaveOperation(host, landed, landedPlayer, landedPeer);
        Guest? late = host.EnterSquad(Alpha, Loadout("A", strike, null), null, byCode.Token, null, out failure);
        Check(late != null, $"투입한 대원으로 돌아가지 못했습니다: {failure}");
        Equal(late!.Id, a.Id);
        Equal(string.Join(",", player.Slots), string.Join(",", dash));
    }

    // 결과 화면에 머문 사람에게 알린 다음 작전이 끝나거나 방이 사라지면 거둔다. 거두지 않았을 때는 결과 화면이 이미 끝난 작전의 합류를 계속 보여,
    // 방 코드로 들어온 사람이 누르면 409였고 분대 주소로 들어온 사람이 누르면 합류가 아니라 새 작전이 시작됐다(PR #48 11차 리뷰).
    private static void NextTakenBack()
    {
        using RoomHost host = NewHost(null, true);
        Guest a = Enter(host, Alpha, "A");
        EntryFailure failure;
        Guest? byCode = host.Join(a.Room, new EntryRequest("code"), out failure);
        Check(byCode != null, $"방 코드로 들어가지 못했습니다: {failure}");
        (Room first, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        (Room same, Player coder, Peer coderPeer) = host.Attach(byCode!.Room, byCode.Token)!.Value;
        Land(host, first, aPlayer);
        Wipe(host, first, aPlayer);
        host.Detach(first, aPlayer, aPeer);
        ControlMessages(coderPeer);

        // 분대가 다음 작전을 시작해 알렸다. 결과 화면의 연결이 끊긴 사이에 그 작전이 끝났고, 분대는 그다음 작전을 시작하지 않았다.
        // 거두는 알림을 받지 못했으므로 다시 붙을 때 다음 작전이 없다고 알린다. 알리지 않았을 때는 끝난 작전의 합류가 남았다(12차 리뷰 1).
        Guest second = Enter(host, Alpha, "A");
        ExpectNext(coderPeer, second.Room);
        host.Detach(same, coder, coderPeer);
        (Room secondRoom, Player secondPlayer, Peer secondPeer) = host.Attach(second.Room, second.Token)!.Value;
        Equal(ControlMessages(secondPeer).Count, 0);
        Land(host, secondRoom, secondPlayer);
        Wipe(host, secondRoom, secondPlayer);
        (Room again, Player coderAgain, Peer coderBack) = host.Attach(byCode.Room, byCode.Token)!.Value;
        ExpectNext(coderBack, null);

        // 끝나지 않은 채 사라진 방(대원이 모두 빠짐)도 거둔다. 앞의 두 결과 화면이 모두 받는다.
        Guest third = Enter(host, Alpha, "A");
        ExpectNext(coderBack, third.Room);
        ExpectNext(secondPeer, third.Room);
        (Room thirdRoom, Player thirdPlayer, Peer thirdPeer) = host.Attach(third.Room, third.Token)!.Value;
        LeaveOperation(host, thirdRoom, thirdPlayer, thirdPeer);
        lock (thirdRoom.Gate)
        {
            thirdRoom.LastVisit = DateTime.UtcNow - TimeSpan.FromHours(1);
        }
        host.StepRoom(third.Room, thirdRoom, 1, false);
        ExpectNext(coderBack, null);
        ExpectNext(secondPeer, null);

        // 모두 떠난 작전을 두고 새 작전으로 옮긴 뒤 두고 온 작전이 끝나도, 이미 고쳐 적은 더 새 작전은 그대로다.
        Guest fourth = Enter(host, Alpha, "A");
        ExpectNext(coderBack, fourth.Room);
        (Room fourthRoom, Player fourthPlayer, Peer fourthPeer) = host.Attach(fourth.Room, fourth.Token)!.Value;
        Land(host, fourthRoom, fourthPlayer);
        LeaveOperation(host, fourthRoom, fourthPlayer, fourthPeer);
        Guest fifth = Enter(host, Alpha, "B", fourth.Room);
        Check(fifth.Room != fourth.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        ExpectNext(coderBack, fifth.Room);
        Wipe(host, fourthRoom, fourthPlayer);
        Equal(ControlMessages(coderBack).Count, 0);
        lock (again.Gate)
        {
            Equal(again.Next, fifth.Room);
        }
        // 다른 분대의 작전이 끝나도 상관없다.
        Guest other = Enter(host, Bravo, "X");
        (Room otherRoom, Player otherPlayer, Peer otherPeer) = host.Attach(other.Room, other.Token)!.Value;
        Land(host, otherRoom, otherPlayer);
        Wipe(host, otherRoom, otherPlayer);
        Equal(ControlMessages(coderBack).Count, 0);
        host.Detach(otherRoom, otherPlayer, otherPeer);
        host.Detach(again, coderAgain, coderBack);
        host.Detach(secondRoom, secondPlayer, secondPeer);
    }

    // 모두 떠나 바꾸기로 둔 작전에 A가 돌아와 이어 하고, 분대는 B의 작전을 하는 중이다. 두 작전이 같은 순간에 끝난다. A의 방이 분대의 지금 작전(B)을
    // 진행 중으로 읽은 뒤 적기 전에 B가 끝나면, B의 방이 거두러 왔을 때 A의 방은 아직 비어 있다. 그 뒤에 끝난 B가 A의 다음 작전으로 적혔다(12차 리뷰 3).
    // 그 틈은 아주 짧으므로 검사가 방 잠금을 쥐어 만든다. 바쁜 기계에서는 스레드가 제때 그 틈까지 가지 못할 수 있어, 만들지 못했으면 다시 해 본다.
    private static void EndedTogether()
    {
        for (int attempt = 0; attempt < 5; attempt++)
        {
            if (EndTogether())
            {
                return;
            }
        }
        Check(false, "두 작전이 같은 순간에 끝나는 틈을 만들지 못했습니다");
    }

    // 두 작전을 같은 순간에 끝내 보고 확인한다. 틈을 만들지 못했으면 false다.
    private static bool EndTogether()
    {
        using RoomHost host = NewHost(null, true);
        Guest a = Enter(host, Alpha, "A");
        (Room old, Player aPlayer, Peer aPeer) = host.Attach(a.Room, a.Token)!.Value;
        Land(host, old, aPlayer);
        LeaveOperation(host, old, aPlayer, aPeer);
        Guest b = Enter(host, Alpha, "B", a.Room);
        Check(b.Room != a.Room, "모두 떠난 작전을 바꾸지 않았습니다");
        (Room current, Player bPlayer, Peer bPeer) = host.Attach(b.Room, b.Token)!.Value;
        Land(host, current, bPlayer);
        (Room again, Player aAgain, Peer aPeerAgain) = host.Attach(a.Room, a.Token)!.Value;
        ControlMessages(aPeerAgain);
        lock (old.Gate)
        {
            old.Match.Hurt(aAgain, 1000);
        }

        Exception? error = null;
        Thread ending = new Thread(() =>
        {
            try
            {
                host.StepRoom(a.Room, old, 3, false);
            }
            catch (Exception caught)
            {
                error = caught;
            }
        });
        // 확인이 실패해도 검사 프로그램이 이 스레드를 기다리며 멈추지 않게 한다.
        ending.IsBackground = true;
        bool holdsCurrent = false;
        bool holdsOld = false;
        try
        {
            // 분대의 지금 작전을 쥐고 A의 작전을 끝낸다. 그 스레드는 끝난 것을 적고 A의 방을 놓은 뒤, 분대의 지금 작전을 보려고 기다린다.
            Monitor.Enter(current.Gate, ref holdsCurrent);
            ending.Start();
            WaitUntil(() =>
            {
                lock (old.Gate)
                {
                    return old.EndedAt.HasValue;
                }
            });
            // 이번에는 A의 방을 쥐고 분대의 지금 작전을 놓는다. 그 스레드는 B를 진행 중으로 읽고, 적으려고 A의 방을 기다린다.
            Monitor.Enter(old.Gate, ref holdsOld);
            Monitor.Exit(current.Gate);
            holdsCurrent = false;
            Thread.Sleep(100);
            // 그 사이에 B의 작전이 끝난다. B의 방은 A의 방이 비어 있는 것을 보고 지나간다(같은 스레드라 쥔 잠금을 다시 잡는다).
            Wipe(host, current, bPlayer);
        }
        finally
        {
            if (holdsOld)
            {
                Monitor.Exit(old.Gate);
            }
            if (holdsCurrent)
            {
                Monitor.Exit(current.Gate);
            }
        }
        ending.Join();
        if (error != null)
        {
            throw new Exception("작전을 끝내다 예외가 났습니다", error);
        }
        List<string> messages = ControlMessages(aPeerAgain);
        host.Detach(again, aAgain, aPeerAgain);
        host.Detach(current, bPlayer, bPeer);
        // 아무것도 알리지 않았으면 그 스레드가 B를 이미 끝난 작전으로 읽은 것이다. 틈이 아니다.
        if (messages.Count == 0)
        {
            return false;
        }
        Check(messages[0].Contains(b.Room), $"B의 작전을 알리지 않았습니다: {messages[0]}");
        lock (again.Gate)
        {
            Check(again.Next == null, $"이미 끝난 작전이 다음 작전으로 남았습니다: {again.Next}");
        }
        // 알렸다가 거뒀다. 마지막에 온 것은 거두는 알림이다.
        Equal(messages.Count, 2);
        Check(messages[1].Contains("null"), $"거두는 알림이 아닙니다: {messages[1]}");
        return true;
    }

    // 조건이 참이 될 때까지 기다린다. 5초가 지나면 실패다.
    private static void WaitUntil(Func<bool> condition)
    {
        DateTime limit = DateTime.UtcNow + TimeSpan.FromSeconds(5);
        while (!condition())
        {
            Check(DateTime.UtcNow < limit, "기다리던 상태가 되지 않았습니다");
            Thread.Sleep(5);
        }
    }
}
