using Argus.Server.Game;
using Argus.Server.Networking;
using System.Text.Json;
using static TestTools;

// 구경과 투입 자리의 장면이다(이슈 #47, 2026-12-02·12-03 사용자 결정). 방에는 Rules.MaxPlayers까지 들고, 투입은 자리 Rules.Seats개를 가진
// 사람만 한다. 자리는 먼저 투입한 사람이 갖고, 쓰러져 기다리는 동안 스스로 내놓을 때나 방에서 빠질 때만 빈다.
// 적이 없는 손으로 만든 맵에서 한다. 적이 대원을 쳐 결과가 흔들리지 않게 하려는 것이다.
internal static class SeatTests
{
    public static void Register(List<TestCase> tests)
    {
        tests.Add(new TestCase("A fifth person joins a room of four fighters, sees the shared view, and is refused deployment because the seats are full", Spectating));
        tests.Add(new TestCase("A seat holder who falls keeps the seat and redeploys, and a spectator cannot take it", FallenKeepsSeat));
        tests.Add(new TestCase("A fallen seat holder yields, a spectator deploys into that seat, and the yielder stays in the room to watch", Yield));
        tests.Add(new TestCase("Fighters, deploying members, spectators and ended operations cannot yield a seat", CannotYield));
        tests.Add(new TestCase("A yielded seat nobody took can be taken back by the one who yielded it", YieldTakenBack));
        tests.Add(new TestCase("A seat holder who leaves frees the seat once the body is waiting but stays to come back as a spectator, and only the first of two spectators gets it", LeftSeat));
        tests.Add(new TestCase("Someone joining a room with free seats deploys at once", FreeSeats));
        tests.Add(new TestCase("A leave that reaches a member still connected does not take the seat when that member falls", StrayLeave));
        tests.Add(new TestCase("Leaving an ended operation frees no seat and says nothing about deploying", LeaveEnded));
        tests.Add(new TestCase("A leave over HTTP drops the half-open connection still attached, so a fallen member's seat frees at once, the dropped connection is not heard, and a live fighting tab that reconnects keeps its seat", HttpLeaveDropsHalfOpen));
        tests.Add(new TestCase("The operation fails when the last fighter falls however many people watch", WipeWithSpectators));
        tests.Add(new TestCase("A room takes eight people and refuses the ninth as full, also through the squad address", RoomFull));
        tests.Add(new TestCase("A member who left while fighting and goes back keeps the seat", ReturnKeepsSeat));
        tests.Add(new TestCase("Seats and leaving are in the state hash and replay the same from a recording", SeatsRecorded));
        tests.Add(new TestCase("The squad status tells seat holders apart from the rest", SquadStatusSeats));
        tests.Add(new TestCase("A seat yielded by a member enemies knocked down replays the same from a recording", YieldReplays));
    }

    private const string Alpha = "Alpha1squad2secret3abcd";

    private static Match NewRoom()
    {
        return new Match("SEAT01", new Rules { MaxEnemies = 0 }, 73);
    }

    private static Player Person(Match match, string name)
    {
        Player? player = match.Join(name, name);
        Check(player != null, $"{name}이(가) 방에 들어오지 못했습니다");
        player!.Connected = true;
        return player;
    }

    private static bool DeployAtCamp(Match match, Player player, out DeployRefusal refusal)
    {
        return match.Deploy(player, match.Layout.Camp.X.ToDouble(), match.Layout.Camp.Y.ToDouble(), out refusal);
    }

    private static void DeployAtCamp(Match match, Player player)
    {
        DeployRefusal refusal;
        bool accepted = DeployAtCamp(match, player, out refusal);
        Check(accepted, $"{player.Name}의 투입을 거절했습니다: {refusal}");
    }

    private static void Land(Match match)
    {
        Advance(match, match.Rules.DeploySeconds + 0.1);
    }

    // 네 명이 투입해 싸우는 방이다.
    private static Player[] FourFighters(Match match)
    {
        Player[] fighters = new Player[Rules.Seats];
        for (int i = 0; i < fighters.Length; i++)
        {
            fighters[i] = Person(match, "f" + i);
            DeployAtCamp(match, fighters[i]);
        }
        Land(match);
        for (int i = 0; i < fighters.Length; i++)
        {
            Equal(fighters[i].State, "alive");
            Equal(fighters[i].Seat, i + 1);
        }
        return fighters;
    }

    private static void Spectating()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Player fifth = Person(match, "fifth");
        Equal(fifth.Seat, 0);
        DeployRefusal refusal;
        Check(!DeployAtCamp(match, fifth, out refusal), "자리가 찬 방에서 다섯째의 투입을 받았습니다");
        Equal(refusal, DeployRefusal.Seats);
        Equal(fifth.State, "waiting");
        Advance(match, 1);
        Equal(fifth.State, "waiting");
        // 구경하는 사람이 보는 것은 투입을 기다리는 대원과 같다. 공통 부분은 누가 받든 같고, 구경하는 사람은 새 시야를 주지 않는다.
        PersonalSnapshot mine = Snapshot.CreatePersonal(match, fifth, -1, true);
        Equal(mine.You, fifth.Id);
        SnapshotMessage shared = Snapshot.CreateShared(match);
        Equal(shared.Seats, Rules.Seats);
        // 명단의 자리 번호는 대원마다 가진 자리다. 화면이 이것으로 색과 구경을 가른다.
        PlayerSnapshot? entry = null;
        PlayerSnapshot? third = null;
        for (int i = 0; i < shared.Players.Count; i++)
        {
            if (shared.Players[i].Id == fifth.Id)
            {
                entry = shared.Players[i];
            }
            if (shared.Players[i].Id == fighters[2].Id)
            {
                third = shared.Players[i];
            }
        }
        Check(entry != null && third != null, "명단에 대원이 빠졌습니다");
        Equal(entry!.Seat, 0);
        Equal(third!.Seat, 3);
        Match alone = NewRoom();
        FourFighters(alone);
        Advance(alone, 1);
        Equal(Snapshot.CreateShared(alone).Sight.Count, shared.Sight.Count);
    }

    private static void FallenKeepsSeat()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Player watcher = Person(match, "watcher");
        match.Hurt(fighters[1], 1000);
        Equal(fighters[1].State, "waiting");
        Equal(fighters[1].Seat, 2);
        DeployRefusal refusal;
        Check(!DeployAtCamp(match, watcher, out refusal), "쓰러진 사람의 자리로 구경하던 사람이 투입했습니다");
        Equal(refusal, DeployRefusal.Seats);
        DeployAtCamp(match, fighters[1]);
        Land(match);
        Equal(fighters[1].State, "alive");
        Equal(fighters[1].Seat, 2);
        Equal(watcher.Seat, 0);
    }

    private static void Yield()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Player friend = Person(match, "friend");
        match.Hurt(fighters[2], 1000);
        Check(match.YieldSeat(fighters[2]), "쓰러진 사람이 자리를 내놓지 못했습니다");
        // 구경하는 사람(friend)이 있으니 투입할 수 있다고 덧붙인다.
        Equal(match.Notices[match.Notices.Count - 1].Text, "f2 투입 자리 양보 · 구경 중인 대원이 투입할 수 있습니다");
        Equal(fighters[2].Seat, 0);
        Check(match.Players.Contains(fighters[2]), "자리를 내놓은 사람이 방에서 빠졌습니다");
        Equal(match.SeatedCount, Rules.Seats - 1);
        // 부른 친구가 그 자리로 내려온다. 자리 번호(색)는 내놓은 사람의 것을 이어 받는다.
        DeployAtCamp(match, friend);
        Equal(friend.Seat, 3);
        Land(match);
        Equal(friend.State, "alive");
        // 내놓은 사람은 이제 구경한다. 자리가 찼으므로 투입하지 못한다.
        DeployRefusal refusal;
        Check(!DeployAtCamp(match, fighters[2], out refusal), "자리를 내놓은 사람이 자리 없이 다시 투입했습니다");
        Equal(refusal, DeployRefusal.Seats);
    }

    private static void CannotYield()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Player watcher = Person(match, "watcher");
        Check(!match.YieldSeat(fighters[0]), "살아서 싸우는 사람이 자리를 내놓았습니다");
        Equal(fighters[0].Seat, 1);
        Check(!match.YieldSeat(watcher), "자리 없는 사람이 자리를 내놓았습니다");
        // 투입 중(5초를 세는 중)에도 내놓지 못한다.
        match.Hurt(fighters[1], 1000);
        DeployAtCamp(match, fighters[1]);
        Equal(fighters[1].State, "deploying");
        Check(!match.YieldSeat(fighters[1]), "투입 중인 사람이 자리를 내놓았습니다");
        Equal(fighters[1].Seat, 2);
        // 끝난 작전에서도 내놓지 못한다. 모두 쓰러뜨려 끝낸다.
        Land(match);
        for (int i = 0; i < fighters.Length; i++)
        {
            match.Hurt(fighters[i], 1000);
        }
        Advance(match, 0.1);
        Equal(match.Phase, "ended");
        Check(!match.YieldSeat(fighters[0]), "끝난 작전에서 자리를 내놓았습니다");
        Equal(fighters[0].Seat, 1);
    }

    private static void YieldTakenBack()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        match.Hurt(fighters[3], 1000);
        Check(match.YieldSeat(fighters[3]));
        // 구경하는 사람이 없는 방이라 투입할 수 있다는 말을 덧붙이지 않는다(PR #53 리뷰 nit 1).
        Equal(match.Notices[match.Notices.Count - 1].Text, "f3 투입 자리 양보");
        DeployAtCamp(match, fighters[3]);
        Equal(fighters[3].Seat, 4);
    }

    private static void LeftSeat()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Player first = Person(match, "first");
        Player second = Person(match, "second");
        // 살아서 싸우는 사람이 나가면(나가기를 알리고 연결을 닫음) 몸은 재접속 유예 동안 남고 자리도 그대로다.
        match.Leave(fighters[0]);
        match.Disconnect(fighters[0]);
        Advance(match, 0.1);
        Check(match.Players.Contains(fighters[0]), "싸우던 몸이 나가자마자 빠졌습니다");
        Equal(fighters[0].Seat, 1);
        DeployRefusal refusal;
        Check(!DeployAtCamp(match, first, out refusal), "나간 사람의 몸이 싸우는 동안 그 자리로 투입했습니다");
        // 그 몸이 쓰러지면 자리가 빈다. 몸은 재접속 유예 동안 남아, 돌아오면 같은 대원으로 구경한다(PR #48의 돌아가기).
        match.Hurt(fighters[0], 1000);
        Advance(match, 0.1);
        Check(match.Players.Contains(fighters[0]), "나간 사람의 쓰러진 몸이 유예 전에 빠졌습니다");
        bool told = false;
        for (int i = 0; i < match.Notices.Count; i++)
        {
            if (match.Notices[i].Text == "f0 작전에서 나감 · 구경 중인 대원이 투입할 수 있습니다")
            {
                told = true;
            }
        }
        Check(told, "구경하는 사람이 있는데 나간 사람의 자리가 났다고 알리지 않았습니다");
        Equal(fighters[0].Seat, 0);
        Equal(match.SeatedCount, Rules.Seats - 1);
        // 거의 함께 누른 두 사람 가운데 먼저 닿은 사람만 갖는다. 다른 사람은 자리가 찼다는 까닭을 받는다.
        DeployAtCamp(match, first);
        Equal(first.Seat, 1);
        Check(!DeployAtCamp(match, second, out refusal), "빈 자리 하나에 두 사람이 투입했습니다");
        Equal(refusal, DeployRefusal.Seats);
        // 돌아온 사람은 구경한다. 자리가 찼으므로 투입하지 못한다.
        match.Return(fighters[0]);
        Check(!DeployAtCamp(match, fighters[0], out refusal), "나갔다 돌아온 사람이 찬 자리로 투입했습니다");
        Equal(refusal, DeployRefusal.Seats);
        // 쓰러져 기다리던 사람이 나가면 다음 틱에 자리가 빈다.
        match.Hurt(fighters[1], 1000);
        match.Leave(fighters[1]);
        match.Disconnect(fighters[1]);
        Advance(match, 0.1);
        Equal(fighters[1].Seat, 0);
        DeployAtCamp(match, second);
        Equal(second.Seat, 2);
        // 나간 사람이 유예 안에 돌아와 자리가 비어 있으면 다시 투입해 갖는다.
        Land(match);
        match.Hurt(second, 1000);
        Check(match.YieldSeat(second));
        match.Return(fighters[1]);
        DeployAtCamp(match, fighters[1]);
        Equal(fighters[1].Seat, 2);
    }

    // 같은 토큰을 쥔 다른 탭이나 늦게 닿은 HTTP 나가기가 싸우는 대원에게 나간 표시를 남겨도, 그 대원이 접속해 있는 동안은 쓰러져도 자리를 잃지 않는다.
    // 잃었을 때는 쓰러질 때마다 자리가 빠지고 구경하던 사람이 가져가 싸우던 사람이 구경으로 밀렸다(PR #53 2차 리뷰 1).
    private static void StrayLeave()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Player watcher = Person(match, "watcher");
        match.Leave(fighters[0]);
        match.Hurt(fighters[0], 1000);
        Advance(match, 0.1);
        Equal(fighters[0].Seat, 1);
        DeployRefusal refusal;
        Check(!DeployAtCamp(match, watcher, out refusal), "접속해 싸우던 사람의 자리로 구경하던 사람이 투입했습니다");
        for (int i = 0; i < match.Notices.Count; i++)
        {
            Check(!match.Notices[i].Text.StartsWith("f0 작전에서 나감"), "접속해 있는 사람을 나갔다고 알렸습니다");
        }
        // 그 사람이 정말 떠나 연결이 끊기면 그때 자리가 빈다.
        match.Disconnect(fighters[0]);
        Advance(match, 0.1);
        Equal(fighters[0].Seat, 0);
    }

    // 끝난 작전에서는 나가도 자리를 비우지 않고 투입하라고 알리지 않는다. 끝난 작전에는 투입할 수 없다(PR #53 2차 리뷰 2).
    private static void LeaveEnded()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Person(match, "watcher");
        for (int i = 0; i < fighters.Length; i++)
        {
            match.Hurt(fighters[i], 1000);
        }
        Advance(match, 0.1);
        Equal(match.Phase, "ended");
        // 안내는 최근 여섯까지만 남으므로 수가 아니라 마지막 안내의 순번으로 본다.
        int last = match.Notices[match.Notices.Count - 1].Id;
        match.Leave(fighters[0]);
        match.Disconnect(fighters[0]);
        Advance(match, 0.1);
        Equal(fighters[0].Seat, 1);
        Equal(match.Notices[match.Notices.Count - 1].Id, last);
    }

    // 휴대폰 망이 바뀐 뒤 쓰러져 "작전에서 나가기"를 누르면, leave 메시지는 죽은 연결로 사라지고 HTTP 나가기만 닿는다. 서버는 반쯤 열린 옛 연결을
    // 아직 접속한 것으로 알아, 자리가 TCP가 포기할 때(15분가량)까지 비지 않았다(PR #53 3차 리뷰 1). HTTP 나가기는 붙어 있던 연결을 떼고 닫는다.
    // 정말 살아 있던 다른 탭이었다면 다시 붙으면서 나간 표시가 지워져, 그 뒤에 쓰러져도 자리를 지킨다. 다만 그 탭의 대원이 이미 쓰러져 기다리는
    // 중이었거나 다시 붙기 전(1.5초쯤)에 쓰러지면 자리가 빈다. 서버는 반쯤 열린 연결과 살아 있는 연결을 가리지 못한다(자체 리뷰 2, 남는 한계).
    private static void HttpLeaveDropsHalfOpen()
    {
        using RoomHost host = NewHost(null, true);
        EntryFailure failure;
        Guest a = host.EnterSquad(Alpha, new EntryRequest("a", null, EntryRequest.QuietLayout), null, null, out failure)!;
        Guest c = host.EnterSquad(Alpha, new EntryRequest("c", null, EntryRequest.QuietLayout), null, null, out failure)!;
        (Room room, Player playerA, Peer peerA) = host.Attach(a.Room, a.Token)!.Value;
        (Room sameRoom, Player playerC, Peer peerC) = host.Attach(c.Room, c.Token)!.Value;
        lock (room.Gate)
        {
            Check(room.Match.Deploy(playerA, room.Match.Layout.Camp.X.ToDouble(), room.Match.Layout.Camp.Y.ToDouble()));
            Check(room.Match.Deploy(playerC, room.Match.Layout.Camp.X.ToDouble(), room.Match.Layout.Camp.Y.ToDouble()));
        }
        host.StepRoom(room.Match.Code, room, (int)Rules.ToTicks(room.Match.Rules.DeploySeconds) + 2, false);
        lock (room.Gate)
        {
            Equal(playerA.Seat, 1);
            Equal(playerC.Seat, 2);
            room.Match.Hurt(playerA, 1000);
            Equal(playerA.State, "waiting");
        }
        // A의 연결은 반쯤 열린 채 붙어 있다(서버는 끊긴 줄 모른다). HTTP 나가기만 닿는다.
        host.MarkLeft(a.Room, a.Token);
        host.StepRoom(room.Match.Code, room, 1, false);
        lock (room.Gate)
        {
            Check(!playerA.Connected, "HTTP 나가기가 붙어 있던 연결을 떼지 않았습니다");
            Equal(playerA.Seat, 0);
            Check(room.Match.Players.Contains(playerA), "나간 사람의 몸이 유예 전에 빠졌습니다");
        }
        // 송신 통로를 닫으면 소켓 처리가 서버 쪽에서 연결을 닫는다(1000). 남은 메시지가 있을 수 있어 더 쓸 수 없는지로 본다.
        Check(!peerA.Outgoing.Writer.TryWrite(new OutgoingMessage(new byte[0], -1, false)), "떼어 낸 연결의 송신을 닫지 않았습니다");
        lock (room.Gate)
        {
            Check(!room.Peers.ContainsKey(playerA.Id), "떼어 낸 연결이 방에 남았습니다");
        }
        // 닫히기를 기다리는 그 연결로 투입이 온다. 받으면 끊긴 몸이 비어 있는 자리를 가져간다(자체 리뷰 1). 수신 루프가 메시지마다 부르는 것을 그대로 부른다.
        string campX = room.Match.Layout.Camp.X.ToDouble().ToString(System.Globalization.CultureInfo.InvariantCulture);
        string campY = room.Match.Layout.Camp.Y.ToDouble().ToString(System.Globalization.CultureInfo.InvariantCulture);
        using (JsonDocument deploy = JsonDocument.Parse("{\"type\":\"deploy\",\"x\":" + campX + ",\"y\":" + campY + "}"))
        {
            Check(!Argus.Server.Program.Handle(deploy.RootElement, room, playerA, peerA, host), "떼어 낸 연결의 수신을 끝내지 않았습니다");
        }
        lock (room.Gate)
        {
            Equal(playerA.Seat, 0);
            Equal(playerA.State, "waiting");
        }
        using (JsonDocument ping = JsonDocument.Parse("{\"type\":\"ping\",\"sent\":1}"))
        {
            Check(Argus.Server.Program.Handle(ping.RootElement, room, playerC, peerC, host), "붙어 있는 연결의 메시지를 받지 않습니다");
        }
        // A가 닫히기를 기다리는 그 1초 안에 다른 망에서 돌아간다. 떼어 낸 옛 연결로 늦게 닿은 leave는 돌아간 A를 다시 떠난 것으로 적지 않는다(자체 리뷰 1).
        Guest? back = host.EnterSquad(Alpha, new EntryRequest("a", null, EntryRequest.QuietLayout), null, a.Token, null, out failure);
        Check(back != null && back.Id == a.Id, $"나갔던 A가 돌아가지 못했습니다: {failure}");
        host.MarkLeft(room, playerA, peerA);
        lock (room.Gate)
        {
            Check(!playerA.Left, "떼어 낸 연결의 늦은 leave가 돌아간 대원을 다시 떠난 것으로 적었습니다");
        }
        // C는 살아 있는데 같은 토큰의 다른 탭에서 HTTP 나가기가 닿았다. 연결이 닫히고 C의 탭이 곧 다시 붙는다. 그 뒤에 쓰러져도 자리는 그대로다.
        host.MarkLeft(c.Room, c.Token);
        Check(!peerC.Outgoing.Writer.TryWrite(new OutgoingMessage(new byte[0], -1, false)), "살아 있던 탭의 연결도 닫혀야 다시 붙습니다");
        (Room again, Player playerAgain, Peer peerAgain) = host.Attach(c.Room, c.Token)!.Value;
        lock (again.Gate)
        {
            Check(!playerAgain.Left, "다시 붙었는데 나간 표시가 남았습니다");
            again.Match.Hurt(playerAgain, 1000);
        }
        host.StepRoom(again.Match.Code, again, 2, false);
        lock (again.Gate)
        {
            Equal(playerAgain.Seat, 2);
        }
        host.Detach(again, playerAgain, peerAgain);
        Check(sameRoom == room, "두 대원이 다른 방에 들었습니다");
    }

    private static void FreeSeats()
    {
        Match match = NewRoom();
        Player a = Person(match, "a");
        Player b = Person(match, "b");
        DeployAtCamp(match, a);
        DeployAtCamp(match, b);
        Land(match);
        Player third = Person(match, "third");
        // 위치가 틀려 거절된 투입은 자리를 갖지 않는다.
        DeployRefusal refused;
        Check(!match.Deploy(third, double.NaN, 0, out refused), "틀린 위치의 투입을 받았습니다");
        Equal(refused, DeployRefusal.Position);
        Equal(third.Seat, 0);
        DeployAtCamp(match, third);
        Equal(third.Seat, 3);
        // 들어온 차례가 아니라 투입한 차례다. 먼저 들어왔지만 투입하지 않은 사람은 자리를 갖지 않는다.
        Player early = Person(match, "early");
        Player late = Person(match, "late");
        DeployAtCamp(match, late);
        Equal(late.Seat, 4);
        Equal(early.Seat, 0);
        DeployRefusal refusal;
        Check(!DeployAtCamp(match, early, out refusal));
        Equal(refusal, DeployRefusal.Seats);
    }

    private static void WipeWithSpectators()
    {
        Match match = NewRoom();
        Player[] fighters = FourFighters(match);
        Person(match, "w1");
        Person(match, "w2");
        for (int i = 0; i < fighters.Length - 1; i++)
        {
            match.Hurt(fighters[i], 1000);
        }
        Advance(match, 0.1);
        Equal(match.Phase, "active");
        match.Hurt(fighters[3], 1000);
        Advance(match, 0.1);
        Equal(match.Phase, "ended");
        Equal(match.Result, "failure");
    }

    private static void RoomFull()
    {
        Match match = NewRoom();
        for (int i = 0; i < Rules.MaxPlayers; i++)
        {
            Person(match, "p" + i);
        }
        Check(match.Join("ninth", "ninth") == null, "아홉째가 방에 들어왔습니다");

        using RoomHost host = NewHost(null, true);
        Guest[] members = new Guest[Rules.MaxPlayers];
        for (int i = 0; i < members.Length; i++)
        {
            EntryFailure entered;
            Guest? guest = host.EnterSquad(Alpha, new EntryRequest("p" + i, null, EntryRequest.QuietLayout), null, null, out entered);
            Check(guest != null, $"{i + 1}째가 분대의 작전에 들어가지 못했습니다: {entered}");
            members[i] = guest!;
        }
        EntryFailure failure;
        Check(host.EnterSquad(Alpha, new EntryRequest("ninth", null, EntryRequest.QuietLayout), null, null, out failure) == null);
        Equal(failure, EntryFailure.SquadFull);
        Check(host.Join(members[0].Room, new EntryRequest("ninth", null, EntryRequest.QuietLayout), out failure) == null);
        Equal(failure, EntryFailure.Unavailable);
    }

    private static void ReturnKeepsSeat()
    {
        using RoomHost host = NewHost(null, true);
        EntryFailure failure;
        Guest guest = host.EnterSquad(Alpha, new EntryRequest("a", null, EntryRequest.QuietLayout), null, null, out failure)!;
        (Room room, Player player, Peer peer) = host.Attach(guest.Room, guest.Token)!.Value;
        lock (room.Gate)
        {
            Check(room.Match.Deploy(player, room.Match.Layout.Camp.X.ToDouble(), room.Match.Layout.Camp.Y.ToDouble()));
        }
        host.StepRoom(room.Match.Code, room, (int)Rules.ToTicks(room.Match.Rules.DeploySeconds) + 2, false);
        host.MarkLeft(room, player, peer);
        host.Detach(room, player, peer);
        lock (room.Gate)
        {
            Check(player.Left, "나가기를 Match에 적지 않았습니다");
        }
        Guest? back = host.EnterSquad(Alpha, new EntryRequest("a", null, EntryRequest.QuietLayout), null, guest.Token, null, out failure);
        Check(back != null, $"싸우다 나온 사람이 돌아가지 못했습니다: {failure}");
        Equal(back!.Id, player.Id);
        lock (room.Gate)
        {
            Check(!player.Left, "돌아간 사람을 아직 나간 사람으로 둡니다");
            // 돌아간 뒤에 쓰러져도 빠지지 않고 자리를 그대로 가진다.
            room.Match.Hurt(player, 1000);
        }
        host.StepRoom(room.Match.Code, room, 2, false);
        lock (room.Gate)
        {
            Check(room.Match.Players.Contains(player), "돌아간 사람이 쓰러지자 빠졌습니다");
            Equal(player.Seat, 1);
        }
    }

    private sealed class MemoryRecorder : IMatchRecorder
    {
        public List<MatchRecord> Records { get; } = new List<MatchRecord>();

        public void Write(MatchRecord record)
        {
            Records.Add(record);
        }
    }

    private static void SeatsRecorded()
    {
        // 자리 번호 하나나 나간 표시 하나만 다른 두 방은 요약이 다르다.
        Match a = NewRoom();
        Match b = NewRoom();
        Player pa = Person(a, "x");
        Player pb = Person(b, "x");
        Equal(a.StateHash(), b.StateHash());
        pb.Seat = 1;
        Check(a.StateHash() != b.StateHash(), "자리 번호가 요약에 들지 않습니다");
        pb.Seat = 0;
        pb.Left = true;
        Check(a.StateHash() != b.StateHash(), "나간 표시가 요약에 들지 않습니다");
        pa.Left = true;
        Equal(a.StateHash(), b.StateHash());

        // 자리 내놓기, 나가기, 돌아가기를 기록하고 다시 돌린다.
        Rules rules = new Rules { MaxEnemies = 0, ReconnectSeconds = 1 };
        byte[] seed = SeededRandom.SeedFromNumber(73);
        Match match = new Match("SEAT02", rules, seed);
        MemoryRecorder recorder = new MemoryRecorder();
        match.Recorder = recorder;
        Player[] fighters = new Player[Rules.Seats];
        for (int i = 0; i < fighters.Length; i++)
        {
            fighters[i] = match.Join("f" + i, "f" + i)!;
            match.Connect(fighters[i]);
            match.Deploy(fighters[i], match.Layout.Camp.X.ToDouble(), match.Layout.Camp.Y.ToDouble());
        }
        Player watcher = match.Join("w", "w")!;
        match.Connect(watcher);
        Land(match);
        // 피해는 바깥 요청이 아니라 기록되지 않으므로 쓰러뜨리지 않는다. 자리를 가진 사람이 나갔다 돌아오고, 구경하던 사람이 찬 자리에 투입을 눌러
        // 거절되고, 살아 있는 사람의 내놓기가 거절되고, 자리를 가진 사람이 끊긴 채 유예가 지나 빠지면 구경하던 사람이 그 자리로 투입한다.
        match.Leave(fighters[0]);
        match.Return(fighters[0]);
        match.Deploy(watcher, match.Layout.Camp.X.ToDouble(), match.Layout.Camp.Y.ToDouble());
        match.YieldSeat(fighters[1]);
        Advance(match, 1);
        match.Leave(fighters[2]);
        match.Leave(watcher);
        match.Return(watcher);
        // 끊긴 대원이 유예가 지나 빠지면 그 자리가 빈다(진행 안의 일). 구경하던 사람이 다시 누르면 그 자리로 투입한다.
        match.Disconnect(fighters[3]);
        Advance(match, rules.ReconnectSeconds + 0.2);
        Check(!match.Players.Contains(fighters[3]), "유예가 지난 대원이 남았습니다");
        Check(match.Deploy(watcher, match.Layout.Camp.X.ToDouble(), match.Layout.Camp.Y.ToDouble()), "빈 자리로 투입하지 못했습니다");
        Equal(watcher.Seat, 4);

        RecordingHeader header = new RecordingHeader();
        header.Version = "test";
        header.Room = "SEAT02";
        header.Seed = Convert.ToHexString(seed);
        header.Rules = rules;
        header.Layout = LayoutRecord.From(match.Layout);
        ReplayResult result = MatchReplay.Run(header, recorder.Records);
        Check(!result.DivergedAt.HasValue, $"자리 기록이 {result.DivergedAt}틱에서 갈라졌습니다");
        Check(result.Problems.Count == 0, $"재생이 모르는 줄이 있습니다: {string.Join(", ", result.Problems)}");
        Equal(result.Match.StateHash(), match.StateHash());
        bool sawYield = false;
        bool sawLeave = false;
        bool sawReturn = false;
        for (int i = 0; i < recorder.Records.Count; i++)
        {
            string type = recorder.Records[i].Type;
            if (type == "yield")
            {
                sawYield = true;
            }
            else if (type == "leave")
            {
                sawLeave = true;
            }
            else if (type == "return")
            {
                sawReturn = true;
            }
        }
        Check(sawYield && sawLeave && sawReturn, "자리 내놓기·나가기·돌아가기를 기록에 적지 않았습니다");
    }

    // 적이 있는 방(손으로 만든 맵, 기본 규칙)에서 서 있는 넷 가운데 하나가 쓰러지면 그 사람이 자리를 내놓고 구경하던 사람이 그 자리로 투입한다. 쓰러짐은 진행 안의 일이라
    // 기록만으로 같은 곳에서 다시 일어난다. 위 SeatsRecorded의 내놓기는 살아 있는 대원의 것이라 늘 거절되어, 재생이 내놓기 줄을 버려도 몰랐다.
    private static void YieldReplays()
    {
        // 흩어 서도 같은 순간에 모두 쓰러지는 시드가 있을 수 있다. 하나만 먼저 쓰러지는 첫 시드를 쓴다(시드마다 결과가 정해져 있어 늘 같은 시드다).
        for (int number = 1; number <= 20; number++)
        {
            if (YieldReplays(number))
            {
                return;
            }
        }
        Check(false, "시드 20개에서 하나만 먼저 쓰러지는 장면을 찾지 못했습니다");
    }

    private static bool YieldReplays(int number)
    {
        Rules rules = new Rules();
        byte[] seed = SeededRandom.SeedFromNumber(number);
        Match match = new Match("SEAT03", rules, seed);
        MemoryRecorder recorder = new MemoryRecorder();
        match.Recorder = recorder;
        Player[] fighters = new Player[Rules.Seats];
        for (int i = 0; i < fighters.Length; i++)
        {
            fighters[i] = match.Join("f" + i, "f" + i)!;
            match.Connect(fighters[i]);
            // 넷이 한 자리에 서면 똑같이 맞아 같은 순간에 모두 쓰러진다. 캠프 둘레에 흩어 둔다.
            double x = match.Layout.Camp.X.ToDouble() + (i % 2) * 60 - 30;
            double y = match.Layout.Camp.Y.ToDouble() + (i / 2) * 60 - 30;
            Check(match.Deploy(fighters[i], x, y), "캠프 둘레에 투입하지 못했습니다");
        }
        Player watcher = match.Join("w", "w")!;
        match.Connect(watcher);
        Player? fallen = null;
        for (int tick = 0; tick < Rules.ToTicks(180) && fallen == null && match.Phase != "ended"; tick++)
        {
            match.Step();
            for (int i = 0; i < fighters.Length; i++)
            {
                if (fighters[i].HasDeployed && fighters[i].State == "waiting")
                {
                    fallen = fighters[i];
                }
            }
        }
        if (fallen == null || match.Phase != "active")
        {
            return false;
        }
        int seat = fallen.Seat;
        Check(match.YieldSeat(fallen), "쓰러진 사람이 자리를 내놓지 못했습니다");
        Check(match.Deploy(watcher, match.Layout.Camp.X.ToDouble(), match.Layout.Camp.Y.ToDouble()), "구경하던 사람이 내놓은 자리로 투입하지 못했습니다");
        Equal(watcher.Seat, seat);
        match.Disconnect(fallen);

        RecordingHeader header = new RecordingHeader();
        header.Version = "test";
        header.Room = "SEAT03";
        header.Seed = Convert.ToHexString(seed);
        header.Rules = rules;
        header.Layout = LayoutRecord.From(match.Layout);
        ReplayResult result = MatchReplay.Run(header, recorder.Records);
        Check(!result.DivergedAt.HasValue, $"내놓기 기록이 {result.DivergedAt}틱에서 갈라졌습니다");
        Equal(result.Match.StateHash(), match.StateHash());
        Equal(result.Match.FindPlayer("w")!.Seat, seat);
        return true;
    }

    private static void SquadStatusSeats()
    {
        using RoomHost host = NewHost(null, true);
        EntryFailure failure;
        Guest first = host.EnterSquad(Alpha, new EntryRequest("a", null, EntryRequest.QuietLayout), null, null, out failure)!;
        host.EnterSquad(Alpha, new EntryRequest("b", null, EntryRequest.QuietLayout), null, null, out failure);
        (Room room, Player player, Peer peer) = host.Attach(first.Room, first.Token)!.Value;
        lock (room.Gate)
        {
            Check(room.Match.Deploy(player, room.Match.Layout.Camp.X.ToDouble(), room.Match.Layout.Camp.Y.ToDouble()));
        }
        SquadOperation operation = host.DescribeSquad(Alpha)!.Operation!;
        Equal(operation.Players, 2);
        Equal(operation.Seated, 1);
        Equal(operation.Seats, Rules.Seats);
        Equal(operation.MaxPlayers, Rules.MaxPlayers);
        host.Detach(room, player, peer);
    }
}
