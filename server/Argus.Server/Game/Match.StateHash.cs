namespace Argus.Server.Game;

public sealed partial class Match
{
    // 진행 상태 전체를 SHA-256 하나로 요약한다. 같은 시드로 만들고 같은 틱마다 같은 입력을 넣은 두 방은
    // 틱마다 같은 값을 가져야 한다. 결정론 검사와, 기록을 다시 돌렸을 때 같은 길을 가는지 확인하는 데 쓴다.
    // 방 코드와 규칙도 적는다. 규칙만 다른 두 방이 처음 몇 초 동안 같은 값을 내면, 재생할 때 규칙을 잘못 넣은 실수를 늦게 잡는다.
    // 규칙은 JSON으로 적어 새 규칙 값을 추가해도 따로 챙기지 않아도 된다. 기술·적 정의는 코드에 정해진 것이므로
    // 대원 기술은 id, 적 기술은 정의 안의 순서만 적는다. 시드는 상태가 아니라 처음에 받은 값이므로 적지 않고,
    // 난수를 얼마나 뽑았는지만 적는다. 연결 번호(Player.Connection)는 접속 처리가 쓰는 값이고 진행에 영향을 주지 않으므로
    // 넣지 않는다. 시야 밖 적까지 담은 값이므로 클라이언트에 보내지 않는다.
    public string StateHash()
    {
        using StateHasher hasher = new StateHasher();
        hasher.AddText(Code);
        hasher.AddBytes(_rulesJson);
        // 지금 시각(Now)은 틱에서 바로 구하므로 틱만 적는다.
        hasher.AddLong(Tick);
        hasher.AddLong(StartedTick);
        hasher.AddOptionalLong(EndedTick);
        hasher.AddText(Phase);
        hasher.AddOptionalText(Result);
        hasher.AddLong(_extractionHalfTicks);
        // 본 칸은 공개 벽 배열에서 모름이 아닌 칸이라 공개 벽 배열만 적는다. 판 번호(바뀐 수)는 같은 배열이라도 거쳐 온 길에 따라 다르다.
        // 본 칸을 맞춘 벽 판 번호(_exploredMapRevision)는 틱이 끝날 때마다 벽 판 번호(Map이 적음)와 같아지므로 적지 않는다.
        hasher.AddBytes(_publicTiles);
        hasher.AddInt(WallsRevision);
        hasher.AddInt(Departures);
        hasher.AddInt(SquadKills);
        hasher.AddLong(_nextSpawnTick);
        hasher.AddInt(_nextId);
        hasher.AddInt(_nextNoticeId);
        hasher.AddLong(_nextFlowTick);
        hasher.AddIntArray(_flow);
        hasher.AddLong(_random.Position);
        Layout.AddState(hasher);
        Map.AddState(hasher);

        hasher.AddInt(Players.Count);
        for (int i = 0; i < Players.Count; i++)
        {
            AddPlayerState(hasher, Players[i]);
        }
        hasher.AddInt(Enemies.Count);
        for (int i = 0; i < Enemies.Count; i++)
        {
            AddEnemyState(hasher, Enemies[i]);
        }
        hasher.AddInt(Facilities.Count);
        for (int i = 0; i < Facilities.Count; i++)
        {
            Facility facility = Facilities[i];
            hasher.AddInt(facility.Id);
            hasher.AddPoint(facility.Position);
            hasher.AddDouble(facility.Hp);
            hasher.AddDouble(facility.MaxHp);
        }
        hasher.AddInt(Supplies.Count);
        for (int i = 0; i < Supplies.Count; i++)
        {
            Supply supply = Supplies[i];
            hasher.AddInt(supply.Id);
            hasher.AddPoint(supply.Position);
            hasher.AddText(SupplyRecord.KindName(supply.Kind));
            hasher.AddBool(supply.Collected);
            hasher.AddInt(supply.UsesLeft);
            hasher.AddTextLongMap(supply.ReadyTicks);
        }
        hasher.AddInt(Effects.Count);
        for (int i = 0; i < Effects.Count; i++)
        {
            Effect effect = Effects[i];
            hasher.AddInt(effect.Id);
            hasher.AddPoint(effect.Position);
            hasher.AddText(effect.Kind);
            hasher.AddLong(effect.UntilTick);
            // 대원에게 난 효과가 아니면 빈 글로 적는다.
            string owner = "";
            if (effect.PlayerId != null)
            {
                owner = effect.PlayerId;
            }
            hasher.AddText(owner);
        }
        hasher.AddInt(Notices.Count);
        for (int i = 0; i < Notices.Count; i++)
        {
            hasher.AddInt(Notices[i].Id);
            hasher.AddLong(Notices[i].AtTick);
            hasher.AddText(Notices[i].Text);
        }
        return hasher.Finish();
    }

    private static void AddPlayerState(StateHasher hasher, Player player)
    {
        hasher.AddText(player.Id);
        hasher.AddText(player.Name);
        hasher.AddTextArray(player.Slots);
        hasher.AddPoint(player.Position);
        hasher.AddInt(player.Aim.Units);
        hasher.AddText(player.State);
        hasher.AddBool(player.HasDeployed);
        hasher.AddInt(player.Seat);
        hasher.AddBool(player.Left);
        hasher.AddLong(player.DeployTick);
        hasher.AddPoint(player.Landing);
        hasher.AddDouble(player.Hp);
        hasher.AddDouble(player.MaxHp);
        hasher.AddInt(player.Mana);
        hasher.AddInt(player.MaxMana);
        hasher.AddInt(player.HurtCount);
        hasher.AddInt(player.PressOutcomes.Count);
        for (int i = 0; i < player.PressOutcomes.Count; i++)
        {
            PressOutcome outcome = player.PressOutcomes[i];
            hasher.AddLong(outcome.Sequence);
            hasher.AddInt(outcome.Slot);
            hasher.AddText(outcome.Result);
            hasher.AddLong(outcome.Tick);
        }
        // 기다리는 누름은 누른 차례대로 시작하므로 차례 그대로 적는다.
        hasher.AddInt(player.Waiting.Count);
        for (int i = 0; i < player.Waiting.Count; i++)
        {
            WaitingPress waiting = player.Waiting[i];
            hasher.AddInt(waiting.Slot);
            hasher.AddBool(waiting.Held);
            hasher.AddBool(waiting.Fresh);
            hasher.AddLong(waiting.Sequence);
        }
        hasher.AddInt(player.Actions.Count);
        for (int i = 0; i < player.Actions.Count; i++)
        {
            PlayerAction action = player.Actions[i];
            hasher.AddInt(action.Id);
            hasher.AddText(action.Skill.Id);
            hasher.AddInt(action.Slot);
            // 기술의 단계가 바뀌는 틱은 시작 틱과 버튼을 누르고 있어 밀린 틱 수, 기술 정의에서 구하므로 그 둘만 적는다.
            hasher.AddLong(action.StartedTick);
            hasher.AddLong(action.HeldTicks);
            hasher.AddBool(action.Released);
            hasher.AddPoint(action.Direction);
            hasher.AddOptionalInt(action.Target);
            hasher.AddBool(action.TargetLocked);
            hasher.AddIntSet(action.JudgedEnemies);
            hasher.AddIntSet(action.PlainHits);
            hasher.AddIntSet(action.HitFacilities);
            hasher.AddIntSet(action.HitWalls);
        }
        hasher.AddLong(player.LastInputTick);
        hasher.AddLong(player.LastSequence);
        hasher.AddPoint(player.Move);
        hasher.AddPoint(player.ExploreOrigin);
        hasher.AddBool(player.HasExploreOrigin);
        hasher.AddLong(player.ExploreTick);
        hasher.AddBool(player.Connected);
        hasher.AddOptionalLong(player.DisconnectedTick);
        hasher.AddBool(player.AwaitingFirstConnection);
        hasher.AddInt(player.Kills);
        hasher.AddInt(player.Deaths);
    }

    private static void AddEnemyState(StateHasher hasher, Enemy enemy)
    {
        hasher.AddInt(enemy.Id);
        hasher.AddPoint(enemy.Position);
        hasher.AddText(enemy.Definition.Id);
        hasher.AddDouble(enemy.Hp);
        hasher.AddInt(enemy.MaxHp);
        // 훈련용 적의 늘 쓰는 행동(정의 안의 순서, 없으면 -1)과 제자리에 서기다.
        int fixedSkill = -1;
        if (enemy.FixedSkill != null)
        {
            fixedSkill = Array.IndexOf(enemy.Definition.Skills, enemy.FixedSkill);
        }
        hasher.AddInt(fixedSkill);
        hasher.AddBool(enemy.Holds);
        hasher.AddLong(enemy.NextActionTick);
        // 움직이던 쪽은 기다리는 적의 다음 걸음을 가른다.
        hasher.AddPoint(enemy.LastMove);
        EnemyAction? action = enemy.Action;
        hasher.AddBool(action != null);
        if (action == null)
        {
            return;
        }
        hasher.AddInt(action.Id);
        // 적 기술에는 id가 없으므로 정의 안의 순서로 적는다. 값을 하나씩 적으면 나중에 추가한 값을 빠뜨리기 쉽다.
        // 정의에 없는 기술(검사가 직접 만든 기술)이면 -1을 적고 기술 값을 JSON으로 적는다.
        int skill = Array.IndexOf(enemy.Definition.Skills, action.Skill);
        hasher.AddInt(skill);
        if (skill < 0)
        {
            hasher.AddBytes(StateHasher.ToJson(action.Skill));
        }
        hasher.AddInt(action.Aim.Units);
        hasher.AddOptionalText(action.TargetId);
        hasher.AddLong(action.StartedTick);
        hasher.AddLong(action.ContactTick);
        hasher.AddLong(action.ActiveUntilTick);
        hasher.AddLong(action.EndsTick);
        hasher.AddTextSet(action.HitPlayers);
    }
}
