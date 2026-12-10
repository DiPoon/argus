using System.Globalization;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading.RateLimiting;
using Argus.Server.Game;
using Argus.Server.Networking;
using Argus.Server.Recording;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Server.Kestrel.Core;

namespace Argus.Server;

internal static class Program
{
    public static void Main(string[] args)
    {
        WebApplicationBuilder builder = WebApplication.CreateBuilder(args);
        builder.Services.AddSingleton<RecordingStore>(CreateRecordingStore);
        // 방 수 상한은 시작할 때 한 번 읽는다. 잘못 적었으면 서버를 띄우지 않는다(참가 한도와 같다).
        int maxRooms = ReadLimit(builder.Configuration, "Argus:Limits:MaxRooms", RoomHost.DefaultMaxRooms);
        builder.Services.AddSingleton<RoomHost>(services => CreateRoomHost(services, maxRooms));
        builder.Services.AddHostedService(GetRoomHost);
        int entriesPerMinute = ReadEntriesPerMinute(builder.Configuration);
        builder.Services.AddRateLimiter(options => ConfigureRateLimiter(options, entriesPerMinute));
        builder.WebHost.ConfigureKestrel(ConfigureKestrel);

        WebApplication app = builder.Build();
        app.UseRateLimiter();
        WebSocketOptions socketOptions = new WebSocketOptions();
        socketOptions.KeepAliveInterval = TimeSpan.FromSeconds(20);
        app.UseWebSockets(socketOptions);
        app.UseDefaultFiles();
        app.UseStaticFiles();

        // 접속 경로마다 아래에 정의한 처리 함수를 연결한다.
        app.MapGet("/health", Health);
        app.MapPost("/api/rooms", CreateRoom).RequireRateLimiting("entry");
        app.MapPost("/api/rooms/{code}/join", JoinRoom).RequireRateLimiting("entry");
        // 연결 없이 나가기를 알린다. 방을 만들거나 자리를 차지하지 않으므로 참가 제한을 먹지 않는다. 분대 상태 조회와도 따로 센다(정책 leave).
        app.MapPost("/api/rooms/{code}/leave", LeaveRoom).RequireRateLimiting("leave");
        // 분대 주소(이슈 #46). 들어가기는 방 만들기·참가와 같은 제한을 받고, 로비가 되풀이해 묻는 상태는 따로 센다.
        app.MapPost("/api/squads/status", GetSquadStatus).RequireRateLimiting("squad");
        app.MapPost("/api/squads/enter", EnterSquad).RequireRateLimiting("entry");
        app.Map("/ws", HandleWebSocket);
        app.Run();
    }

    private static RoomHost GetRoomHost(IServiceProvider services)
    {
        return services.GetRequiredService<RoomHost>();
    }

    // 재현용 기록을 남길 폴더와 보관 개수다. 설정(Argus:Recordings:Folder, Argus:Recordings:MaxFiles)이 없으면
    // 앱 폴더 아래 recordings에 최근 200개 방까지 남긴다. MaxFiles를 0으로 두면 기록하지 않는다.
    private static RecordingStore CreateRecordingStore(IServiceProvider services)
    {
        IConfiguration configuration = services.GetRequiredService<IConfiguration>();
        IHostEnvironment environment = services.GetRequiredService<IHostEnvironment>();
        string? folder = configuration["Argus:Recordings:Folder"];
        if (string.IsNullOrWhiteSpace(folder))
        {
            folder = Path.Combine(environment.ContentRootPath, "recordings");
        }
        int maxFiles = configuration.GetValue("Argus:Recordings:MaxFiles", 200);
        ILogger<RecordingStore> logger = services.GetRequiredService<ILogger<RecordingStore>>();
        return new RecordingStore(folder, maxFiles, logger);
    }

    // 방을 진행하는 곳이다. 설정 Argus:Missions:AllowHandmade가 켜져 있으면 방을 만들 때 손으로 만든 맵을 고를 수 있다.
    // 정해진 맵이 필요한 검사(브라우저 검사의 임무 봇)만 쓴다. 운영에서는 끈다(기본값).
    // 서버 전체의 방 수 상한은 설정 Argus:Limits:MaxRooms(기본 32, RoomHost.DefaultMaxRooms)다. 브라우저 검사의 서버만 올린다.
    private static RoomHost CreateRoomHost(IServiceProvider services, int maxRooms)
    {
        IConfiguration configuration = services.GetRequiredService<IConfiguration>();
        ILogger<RoomHost> logger = services.GetRequiredService<ILogger<RoomHost>>();
        RecordingStore recordings = services.GetRequiredService<RecordingStore>();
        bool allowHandmade = configuration.GetValue("Argus:Missions:AllowHandmade", false);
        return new RoomHost(logger, recordings, allowHandmade, null, maxRooms);
    }

    private static void ConfigureKestrel(KestrelServerOptions options)
    {
        options.Limits.MaxRequestBodySize = 4096;
    }

    private static void ConfigureRateLimiter(RateLimiterOptions options, int entriesPerMinute)
    {
        options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
        options.AddPolicy("entry", context => GetEntryPartition(context, entriesPerMinute));
        options.AddPolicy("squad", context => GetSquadPartition(context, SquadLimits.ChecksPerMinute(entriesPerMinute)));
        // 나가기는 분대 상태 조회와 같은 수를 받지만 따로 센다. 같이 세면 한 공인 주소 뒤에 로비가 열 개쯤 열려 있을 때(통신사 CGNAT 뒤의 휴대폰,
        // 한 집의 여러 탭) 5초마다의 상태 조회가 한도를 채워, 그동안 누른 나가기가 429로 버려졌다(PR #48 6차 리뷰 2). 클라이언트는 그 실패를 모르고,
        // 그 작전은 재접속 유예 동안 있는 대원 하나로 남는다. 나가기는 토큰이 맞아야만 효과가 있어 남용할 여지가 작다.
        options.AddPolicy("leave", context => GetSquadPartition(context, SquadLimits.ChecksPerMinute(entriesPerMinute)));
    }

    // 방 만들기와 참가를 합쳐 한 주소에서 1분에 받는 횟수다. 같은 기계(127.0.0.1)와 사설망도 센다. 같은 기계의 역방향 프록시
    // 뒤에서 전달 헤더를 켜지 않으면 모든 요청이 127.0.0.1로 들어오므로, 그 주소를 빼면 제한이 통째로 꺼진다.
    private const int DefaultEntriesPerMinute = 30;

    // 설정 Argus:Limits:EntriesPerMinute로 한도를 바꿀 수 있다. 브라우저 검사의 서버만 올린다. 검사는 모두 한 주소(127.0.0.1)에서
    // 방을 만들고 참가하므로, 검사가 빨리 돌면 1분에 30번을 넘어 429를 받았다(2026-11-22, PR #38의 CI에서 초대 검사가 실패).
    // 시작할 때 한 번 읽는다. 없으면 30이고, 1 이상의 정수가 아니면 서버를 띄우지 않는다. 요청마다 읽으면 정수가 아닌 값에서
    // 방 만들기와 참가가 모두 500이 되는데 /health는 정상이라 잘못 적은 것이 드러나지 않았다(PR #39 리뷰 1번). 또 주소마다 만든
    // 제한기는 처음 값으로 남아 실행 중에 바꿔도 일부 주소에만 들었다(2번). 그래서 실행 중에 바꾸는 것은 지원하지 않는다.
    private static int ReadEntriesPerMinute(IConfiguration configuration)
    {
        return ReadLimit(configuration, "Argus:Limits:EntriesPerMinute", DefaultEntriesPerMinute);
    }

    // 설정의 한도 값 하나를 읽는다. 없으면 기본값이고, 1 이상의 정수가 아니면 서버를 띄우지 않는다(까닭은 위 ReadEntriesPerMinute).
    private static int ReadLimit(IConfiguration configuration, string key, int fallback)
    {
        string? text = configuration[key];
        if (string.IsNullOrWhiteSpace(text))
        {
            return fallback;
        }
        int limit;
        if (!int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out limit) || limit < 1)
        {
            throw new InvalidOperationException($"설정 {key}는 1 이상의 정수여야 합니다(지금 값: {text}).");
        }
        return limit;
    }

    private static RateLimitPartition<string> GetEntryPartition(HttpContext context, int entriesPerMinute)
    {
        // 역방향 프록시 뒤에서는 전달 헤더를 처리하도록 설정해야 사용자마다 따로 센다(CLAUDE.md).
        return RateLimitPartition.GetFixedWindowLimiter(AddressKeys.ForRateLimit(context.Connection.RemoteIpAddress),
            address => CreateEntryLimiterOptions(entriesPerMinute));
    }

    // 참가 제한과 같은 주소 단위로 따로 센다.
    private static RateLimitPartition<string> GetSquadPartition(HttpContext context, int checksPerMinute)
    {
        return RateLimitPartition.GetFixedWindowLimiter(AddressKeys.ForRateLimit(context.Connection.RemoteIpAddress),
            address => CreateEntryLimiterOptions(checksPerMinute));
    }

    private static FixedWindowRateLimiterOptions CreateEntryLimiterOptions(int limit)
    {
        FixedWindowRateLimiterOptions options = new FixedWindowRateLimiterOptions();
        options.PermitLimit = limit;
        options.Window = TimeSpan.FromMinutes(1);
        options.QueueLimit = 0;
        return options;
    }

    private static IResult Health()
    {
        return Results.Ok(new { status = "ok", protocol = 6 });
    }

    private static IResult CreateRoom(EntryRequest request, RoomHost host, HttpContext context)
    {
        EntryFailure failure;
        Guest? guest = host.Create(request, AddressKeys.ForRoomLimit(context.Connection.RemoteIpAddress), out failure);
        if (guest != null)
        {
            return Results.Json(guest);
        }
        // 방을 만든 직후 참가에 실패한 경우다. 지금 규칙으로는 생기지 않지만 서버가 가득 찼다고 잘못 알리지 않는다.
        if (failure == EntryFailure.Unavailable)
        {
            return Results.Json(new { error = "작전을 만들지 못했습니다. 잠시 뒤 다시 시도하세요." }, statusCode: 500);
        }
        return EntryError(failure);
    }

    private static IResult JoinRoom(string code, EntryRequest request, RoomHost host)
    {
        EntryFailure failure;
        Guest? guest = host.Join(code, request, out failure);
        if (guest != null)
        {
            return Results.Json(guest);
        }
        return EntryError(failure);
    }

    // 연결 없이 작전에서 나간다고 알린다. 클라이언트는 나갈 때 leave 메시지와 함께 늘 보낸다(끊긴 연결이 한동안 열려 보일 수 있다).
    // 답은 늘 204다. 토큰이 맞는지는 알려 주지 않는다.
    private static IResult LeaveRoom(string code, LeaveRequest request, RoomHost host)
    {
        host.MarkLeft(code, request.Token);
        return Results.NoContent();
    }

    // 분대 주소로 분대의 지금 작전을 묻는다. 비밀은 답에 담지 않는다. 진행 중인 작전이 없으면 {"operation":null}이다.
    private static IResult GetSquadStatus(SquadQuery query, RoomHost host)
    {
        SquadStatus? status = host.DescribeSquad(query.Squad);
        if (status == null)
        {
            return Results.Json(new { error = "분대 주소가 올바르지 않습니다." }, statusCode: 400);
        }
        return Results.Json(status);
    }

    // 분대 주소로 분대의 작전에 들어간다. 있으면 참가하고 없으면 새로 시작한다. 답은 방 만들기·참가와 같다(방 코드, 대원 id, 복구 토큰).
    private static IResult EnterSquad(SquadEntry entry, RoomHost host, HttpContext context)
    {
        EntryRequest request = new EntryRequest(entry.Name, entry.Slots, entry.Layout);
        EntryFailure failure;
        Guest? guest = host.EnterSquad(entry.Squad, request, entry.Replace, entry.Token,
            AddressKeys.ForRoomLimit(context.Connection.RemoteIpAddress), out failure);
        if (guest != null)
        {
            return Results.Json(guest);
        }
        if (failure == EntryFailure.Unavailable)
        {
            return Results.Json(new { error = "작전을 만들지 못했습니다. 잠시 뒤 다시 시도하세요." }, statusCode: 500);
        }
        return EntryError(failure);
    }

    // 방 만들기와 참가가 실패한 이유를 HTTP 응답으로 바꾼다. 장비 검증은 RoomHost가 한 곳에서 한다.
    private static IResult EntryError(EntryFailure failure)
    {
        if (failure == EntryFailure.InvalidRequest)
        {
            return Results.Json(new { error = "선택할 수 없는 장비입니다." }, statusCode: 400);
        }
        if (failure == EntryFailure.InvalidSquad)
        {
            return Results.Json(new { error = "분대 주소가 올바르지 않습니다." }, statusCode: 400);
        }
        if (failure == EntryFailure.SquadFull)
        {
            return Results.Json(new { error = "분대의 작전이 가득 찼습니다. 자리가 나면 다시 참가하세요." }, statusCode: 409);
        }
        if (failure == EntryFailure.AddressFull)
        {
            return Results.Json(new { error = "이 주소에서 연 작전이 너무 많습니다. 이전 작전이 정리된 뒤 다시 시도하세요." }, statusCode: 429);
        }
        if (failure == EntryFailure.ServerFull)
        {
            return Results.Json(new { error = "서버의 작전 공간이 가득 찼습니다." }, statusCode: 503);
        }
        if (failure == EntryFailure.LayoutUnavailable)
        {
            return Results.Json(new { error = "이 서버에서는 고를 수 없는 맵입니다." }, statusCode: 403);
        }
        return Results.Json(new { error = "방이 없거나, 가득 찼거나, 종료된 작전입니다." }, statusCode: 409);
    }

    private static async Task HandleWebSocket(HttpContext context, RoomHost host, ILoggerFactory loggers)
    {
        if (!context.WebSockets.IsWebSocketRequest)
        {
            context.Response.StatusCode = 400;
            return;
        }

        // 스냅샷은 매번 비슷한 JSON 텍스트라 압축 효과가 크다. 압축은 접속할 때 협상하며
        // 지원하지 않는 클라이언트는 압축 없이 받는다.
        // 이 옵션이 Dangerous인 이유는 비밀과 공격자가 바꿀 수 있는 값이 같은 압축 문맥에 들어가면
        // 압축된 크기로 비밀을 추측할 수 있기 때문이다(CRIME/BREACH). 서버 메시지에는 복구 토큰이 없고
        // 숨겨진 적은 직렬화 전에 빠지므로 수신자가 이미 볼 수 있는 정보만 압축된다.
        // 이후에도 서버가 보내는 메시지에 비밀을 넣지 않는다.
        WebSocketAcceptContext acceptContext = new WebSocketAcceptContext();
        acceptContext.DangerousEnableCompression = true;
        // using은 이 함수를 나갈 때 소켓과 취소 토큰의 자원을 정리한다.
        using WebSocket socket = await context.WebSockets.AcceptWebSocketAsync(acceptContext);
        using CancellationTokenSource lifetime = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
        Room? room = null;
        Player? player = null;
        Peer? peer = null;
        try
        {
            using CancellationTokenSource handshakeTimeout =
                CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
            handshakeTimeout.CancelAfter(TimeSpan.FromSeconds(8));
            using JsonDocument? hello = await ReadMessage(socket, handshakeTimeout.Token);
            if (hello == null || Text(hello.RootElement, "type") != "hello")
            {
                return;
            }

            (Room Room, Player Player, Peer Peer)? attached =
                host.Attach(Text(hello.RootElement, "room"), Text(hello.RootElement, "token"));
            if (!attached.HasValue)
            {
                // 상대의 종료 응답은 1초까지만 기다린다. 무기한 기다리면 종료에 답하지 않는 클라이언트가
                // 참가 정보 없이 연결을 붙잡아 둘 수 있다. keep-alive가 TCP 연결을 계속 살려 둔다.
                using CancellationTokenSource closeTimeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                closeTimeout.CancelAfter(TimeSpan.FromSeconds(1));
                await socket.CloseAsync(WebSocketCloseStatus.PolicyViolation, "참가 정보가 만료되었습니다", closeTimeout.Token);
                return;
            }
            room = attached.Value.Room;
            player = attached.Value.Player;
            peer = attached.Value.Peer;

            // 입력 수신과 상태 전송을 함께 시작하고, 어느 한쪽이 끝나면 연결을 정리한다.
            Task receive = Receive(socket, room, player, peer, host, lifetime.Token);
            Task send = peer.Send(socket, lifetime.Token);
            try
            {
                await Task.WhenAny(receive, send);
                // 수신이 아직 기다리는 중이면 송신 쪽이 먼저 끝난 것이다. 연결 교체나 방 닫힘처럼 서버가 먼저 닫는 경우다.
                // 종료 메시지를 먼저 보내고 상대의 응답을 기다린다. 기다리는 수신을 그냥 취소하면 소켓이 중단되어
                // 상대는 정상 종료 대신 1006을 받는다.
                if (!receive.IsCompleted)
                {
                    WebSocketCloseStatus status = WebSocketCloseStatus.NormalClosure;
                    string reason = "연결 종료";
                    if (peer.Replaced)
                    {
                        status = ReplacedStatus;
                        reason = ReplacedReason;
                    }
                    await CloseFirst(socket, receive, send, status, reason, lifetime.Token);
                }
                else
                {
                    // 수신이 먼저 끝났다. 클라이언트가 먼저 닫았거나(CloseReceived), 소켓이 열린 채 끝났다(교체된 뒤 다음 메시지를
                    // 받음, 잘못된 메시지). 어느 쪽이든 아래 finally에서 송신을 취소하기 전에 닫기를 마친다.
                    // 대원은 닫기를 마치기 전에 뗀다. 이 연결로는 더 받을 입력이 없다. 닫기는 남은 송신을 마치느라 느린 망에서 1초까지 걸리는데,
                    // 그동안 대원이 접속한 것으로 보이면 방에서 막 나온 로비가 분대 상태를 물을 때 자기가 아직 그 작전에 있는 것으로 보인다(PR #48 리뷰 4).
                    host.Detach(room, player, peer);
                    WebSocketCloseStatus status = WebSocketCloseStatus.NormalClosure;
                    string reason = "연결 종료";
                    if (peer.Replaced)
                    {
                        status = ReplacedStatus;
                        reason = ReplacedReason;
                    }
                    await CloseAfterReceive(socket, peer, send, status, reason, lifetime.Token);
                }
            }
            finally
            {
                // 어느 길로 나가든 송수신 작업을 멈추고 끝날 때까지 기다린다. 기다리지 않고 나가면 소켓이 해제된 뒤에도
                // 수신 작업이 남아 있다가 아무도 받지 않는 예외로 끝난다.
                await lifetime.CancelAsync();
                try
                {
                    await Task.WhenAll(receive, send);
                }
                catch (Exception error) when (IsConnectionError(error))
                {
                    // 위에서 취소한 송수신 작업이 끝날 때 발생할 수 있다.
                }
            }
        }
        catch (Exception error) when (IsConnectionError(error))
        {
            // 잘못된 메시지나 끊어진 연결은 아래 finally에서 정리한다.
        }
        catch (Exception error)
        {
            // 연결 문제가 아닌 예외는 입력 처리나 게임 로직의 결함이다. 기록한 뒤 아래 finally에서 연결을 정리한다.
            // 클라이언트가 보낸 값은 종류를 확인한 뒤 읽으므로, 잘못된 메시지로는 여기까지 오지 않는다.
            string code = "-";
            if (room != null)
            {
                code = room.Match.Code;
            }
            ILogger logger = loggers.CreateLogger("Argus.Server.WebSocket");
            logger.LogError(error, "WebSocket connection failed: {Room}", code);
        }
        finally
        {
            if (room != null && player != null && peer != null)
            {
                host.Detach(room, player, peer);
            }
            // 클라이언트가 먼저 닫았으면(CloseReceived) 종료 응답을 보내 닫기를 마친다. 응답 없이 소켓을 해제하면
            // 상대는 정상 종료 대신 비정상 종료(1006)를 받고, 이를 네트워크 장애로 보는 클라이언트는 다시 접속한다.
            if (socket.State == WebSocketState.Open || socket.State == WebSocketState.CloseReceived)
            {
                using CancellationTokenSource timeout = new CancellationTokenSource(TimeSpan.FromSeconds(1));
                WebSocketCloseStatus status = WebSocketCloseStatus.NormalClosure;
                string reason = "연결 종료";
                if (peer != null && peer.Replaced)
                {
                    status = ReplacedStatus;
                    reason = ReplacedReason;
                }
                try
                {
                    await socket.CloseOutputAsync(status, reason, timeout.Token);
                }
                catch (Exception error) when (error is WebSocketException || error is OperationCanceledException)
                {
                    // 이미 끊어진 소켓에는 종료 메시지를 보낼 수 없다.
                }
            }
        }
    }

    // 다른 연결로 교체된 연결을 닫을 때의 종료 코드와 이유다. 클라이언트는 4001을 받으면 다시 접속하지 않는다.
    private const WebSocketCloseStatus ReplacedStatus = (WebSocketCloseStatus)4001;
    private const string ReplacedReason = "다른 연결로 교체됨";

    // 서버가 먼저 닫을 때 종료 메시지를 보낸다. 수신을 먼저 취소하면 소켓이 바로 중단되어 정상 종료 대신
    // 비정상 종료(1006)로 보이므로, 남은 전송을 마치고 종료 메시지를 보낸 뒤 상대의 종료 응답까지 기다린다.
    // 1초 안에 끝나지 않으면 그만둔다.
    private static async Task CloseFirst(WebSocket socket, Task receive, Task send, WebSocketCloseStatus status, string reason,
        CancellationToken token)
    {
        using CancellationTokenSource closeTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        closeTimeout.CancelAfter(TimeSpan.FromSeconds(1));
        try
        {
            try
            {
                await send.WaitAsync(closeTimeout.Token);
            }
            catch (WebSocketException)
            {
                // 마지막 전송이 실패해도 소켓이 아직 열려 있으면 아래에서 종료 코드를 보내 본다.
            }
            if (socket.State != WebSocketState.Open)
            {
                return;
            }
            await socket.CloseOutputAsync(status, reason, closeTimeout.Token);
            await receive.WaitAsync(closeTimeout.Token);
            if (socket.State == WebSocketState.CloseSent)
            {
                await socket.CloseAsync(status, reason, closeTimeout.Token);
            }
        }
        catch (Exception error) when (IsConnectionError(error))
        {
            // 종료 메시지가 늦어지거나 연결이 이미 끊겼어도 연결 정리는 계속한다.
        }
    }

    // 수신이 송신보다 먼저 끝났을 때 닫기를 마친다. 송신 작업을 취소하지 않고 스냅샷 통로를 닫아, 보내던 메시지를 마치고
    // 스스로 끝나게 한 뒤에 닫는다. 보내는 중인 송신을 취소하면 .NET이 소켓을 중단해(Aborted) 종료 메시지를 보내지 못하고,
    // 상대는 정상 종료(1000)나 교체(4001) 대신 1006을 받는다.
    // - 클라이언트가 먼저 닫았으면(CloseReceived) 종료 응답을 보낸다. 2026-11-22에 접속하고 닫기를 1500번 되풀이하면 서버 쪽
    //   Aborted가 1~2번, Chromium이 받은 1006이 1번이었고, 고친 뒤에는 둘 다 0번이었다(PR #38의 CI에서 game.spec의
    //   "closes first" 검사가 실패해 찾음).
    // - 소켓이 열린 채 수신이 끝났으면(교체된 연결이 다음 메시지를 받음, 잘못된 메시지) 서버가 먼저 닫는다. 종료 메시지를 보내고
    //   상대의 응답까지 기다린다(CloseFirst와 같다). 교체된 옛 탭이 1006을 받으면 다시 접속해 새 탭을 밀어낸다. 클라이언트는
    //   4001일 때만 재접속을 멈추기 때문이다(PR #39 리뷰 3번. 2026-11-23에 교체를 600번 되풀이한 Chromium에서는 고치기 전에도
    //   모두 4001이었다. 교체되면 옛 연결의 송신이 곧바로 끝나 이 길로 오는 일이 드물다).
    // 1초 안에 끝나지 않으면 그만두고 아래 finally가 정리한다.
    private static async Task CloseAfterReceive(WebSocket socket, Peer peer, Task send, WebSocketCloseStatus status, string reason,
        CancellationToken token)
    {
        using CancellationTokenSource closeTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        closeTimeout.CancelAfter(TimeSpan.FromSeconds(1));
        // 통로를 닫으면 송신 작업은 이미 들어온 오류 안내와 pong까지 보낸 뒤 끝난다(Peer.Send). 방송이 이 연결에 더 넣는
        // 스냅샷은 버려진다. 대원은 이 함수 앞에서 이미 뗐으므로(Detach가 같은 통로를 닫았다) 여기서 다시 닫아도 아무 일이 없다.
        peer.Outgoing.Writer.TryComplete();
        try
        {
            try
            {
                await send.WaitAsync(closeTimeout.Token);
            }
            catch (WebSocketException)
            {
                // 마지막 전송이 실패해도 소켓이 아직 응답을 기다리면 아래에서 종료 응답을 보내 본다.
            }
            if (socket.State == WebSocketState.CloseReceived)
            {
                await socket.CloseOutputAsync(status, reason, closeTimeout.Token);
            }
            else if (socket.State == WebSocketState.Open)
            {
                // 수신 작업이 끝났으므로 상대의 종료 응답은 CloseAsync가 받는다.
                await socket.CloseAsync(status, reason, closeTimeout.Token);
            }
        }
        catch (Exception error) when (IsConnectionError(error))
        {
            // 송신이 늦어지거나 연결이 이미 끊겼어도 연결 정리는 계속한다.
        }
    }

    // 연결이 끊겼거나 클라이언트가 잘못된 메시지를 보낸 경우다. 기록하지 않고 연결만 정리한다.
    // InvalidOperationException과 ArgumentException은 넣지 않는다. 목록 범위 초과처럼 게임 로직의 결함도
    // 이 종류로 나오므로, 넣으면 결함이 기록 없이 사라진다.
    private static bool IsConnectionError(Exception error)
    {
        return error is WebSocketException ||
            error is OperationCanceledException ||
            error is JsonException;
    }

    private static async Task<JsonDocument?> ReadMessage(WebSocket socket, CancellationToken token)
    {
        byte[] buffer = new byte[4096];
        int length = 0;
        while (true)
        {
            if (length == buffer.Length)
            {
                throw new JsonException("Message too large");
            }

            ValueWebSocketReceiveResult result = await socket.ReceiveAsync(buffer.AsMemory(length), token);
            if (result.MessageType == WebSocketMessageType.Close)
            {
                return null;
            }
            if (result.MessageType != WebSocketMessageType.Text)
            {
                throw new JsonException("Text frames required");
            }

            length += result.Count;
            if (result.EndOfMessage)
            {
                return JsonDocument.Parse(buffer.AsMemory(0, length));
            }
        }
    }

    private static readonly int[] NoSlots = new int[0];

    // 입력의 슬롯 목록(held·pressed)을 읽는다. 없으면 빈 목록이다. 배열이 아니거나, 정수가 아닌 값이 들어 있거나,
    // 가장 긴 목록(Match.MaxPressesPerInput)보다 길면 null이다. 숫자가 아닌 값에 TryGetInt32를 부르면 예외가 나므로 종류부터 확인한다.
    private static int[]? SlotList(JsonElement root, string name)
    {
        if (!root.TryGetProperty(name, out JsonElement list))
        {
            return NoSlots;
        }
        if (list.ValueKind != JsonValueKind.Array)
        {
            return null;
        }
        int length = list.GetArrayLength();
        if (length == 0)
        {
            return NoSlots;
        }
        if (length > Match.MaxPressesPerInput)
        {
            return null;
        }
        int[] slots = new int[length];
        int index = 0;
        foreach (JsonElement item in list.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Number || !item.TryGetInt32(out int slot))
            {
                return null;
            }
            slots[index] = slot;
            index++;
        }
        return slots;
    }

    private static async Task Receive(WebSocket socket, Room room, Player player, Peer peer, RoomHost host, CancellationToken token)
    {
        DateTime window = DateTime.UtcNow;
        int count = 0;
        while (!token.IsCancellationRequested && socket.State == WebSocketState.Open)
        {
            using JsonDocument? document = await ReadMessage(socket, token);
            if (document == null)
            {
                return;
            }
            if ((DateTime.UtcNow - window).TotalSeconds >= 1)
            {
                window = DateTime.UtcNow;
                count = 0;
            }
            count++;
            if (count > 90)
            {
                throw new JsonException("Input rate exceeded");
            }

            JsonElement root = document.RootElement;
            lock (room.Gate)
            {
                // 교체된 연결과, HTTP 나가기가 떼어 내 닫히기를 기다리는 연결의 메시지는 받지 않는다(Room.Holds).
                if (player.Connection != peer.Connection || !room.Holds(player, peer))
                {
                    return;
                }

                string type = Text(root, "type");
                if (type == "input")
                {
                    // 숫자가 아닌 값에 TryGetInt64를 부르면 예외가 나므로 종류부터 확인한다.
                    if (root.TryGetProperty("seq", out JsonElement sequence) && sequence.ValueKind == JsonValueKind.Number &&
                        sequence.TryGetInt64(out long seq))
                    {
                        // held는 지금 누르고 있는 슬롯 전부, pressed는 지난 입력 뒤에 누른 슬롯을 누른 차례대로 적은 배열이다.
                        // 둘 다 없어도 되고 없으면 빈 것이다. 기술은 pressed로만 시작하고, held는 기운을 잇고 기다리는 누름을 남기는 데 쓰인다.
                        // 배열이 아니거나 정수가 아닌 값이 들어 있거나 너무 길면 그 입력을 무시한다. 슬롯의 범위와 겹침은 Match.Input이 본다.
                        int[]? held = SlotList(root, "held");
                        int[]? pressed = SlotList(root, "pressed");
                        if (held == null || pressed == null)
                        {
                            continue;
                        }
                        room.Match.Input(player, seq, Number(root, "moveX"), Number(root, "moveY"),
                            Number(root, "aim"), held, pressed);
                    }
                }
                else if (type == "deploy")
                {
                    double x = Number(root, "x", double.NaN);
                    double y = Number(root, "y", double.NaN);
                    if (!room.Match.Deploy(player, x, y, out DeployRefusal refusal))
                    {
                        // 자리가 찬 것은 명단에 공개된 사실이라 따로 알린다(이슈 #47). reason으로 화면이 안내를 고른다.
                        string reason = "position";
                        string text = "해당 위치에는 투입할 수 없습니다. 빈 지면을 선택하세요.";
                        if (refusal == DeployRefusal.Seats)
                        {
                            reason = "seats";
                            text = "투입 자리가 모두 찼습니다. 자리가 나면 투입할 수 있습니다.";
                        }
                        byte[] message = JsonSerializer.SerializeToUtf8Bytes(new
                        {
                            type = "error",
                            reason = reason,
                            message = text
                        }, RoomHost.Json);
                        peer.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
                    }
                }
                else if (type == "yield")
                {
                    // 쓰러져 다시 투입을 기다리는 대원이 투입 자리를 내놓는다(이슈 #47). 살아 있거나 투입 중이면 거절한다.
                    // 이미 자리가 없으면 알리지 않는다. 더블클릭한 둘째 누름이 첫 누름으로 된 양보를 실패처럼 알렸다(PR #53 2차 리뷰 3).
                    if (!room.Match.YieldSeat(player) && player.Seat > 0)
                    {
                        byte[] message = JsonSerializer.SerializeToUtf8Bytes(new
                        {
                            type = "error",
                            reason = "yield",
                            message = "쓰러져 투입을 기다리는 동안에만 자리를 내놓을 수 있습니다."
                        }, RoomHost.Json);
                        peer.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
                    }
                }
                else if (type == "loadout")
                {
                    SetLoadoutFromMessage(root, room, player);
                }
                else if (type == "leave")
                {
                    // 이 대원이 "작전에서 나가기"로 나온다(곧 연결을 닫는다). 분대의 작전에 지금 있는 대원에서 뺀다. 연결이 끊긴 것만으로는 빼지 않는다.
                    // 망이 바뀌어 잠깐 끊긴 대원을 떠난 것으로 치면 다른 분대원이 그 작전을 새 작전으로 바꿔 분대가 갈라졌다(PR #48 3차 리뷰 2).
                    host.MarkLeft(room, player, peer);
                }
                else if (type == "report")
                {
                    // 버그 제보는 그 방의 기록에 지금 틱과 함께 표시만 남긴다. 답은 제보한 대원에게만 간다.
                    long? tick = host.Report(room, player, Text(root, "text"), out string failure);
                    byte[] message;
                    if (tick.HasValue)
                    {
                        message = JsonSerializer.SerializeToUtf8Bytes(new
                        {
                            type = "reported",
                            tick = tick.Value
                        }, RoomHost.Json);
                    }
                    else
                    {
                        message = JsonSerializer.SerializeToUtf8Bytes(new
                        {
                            type = "error",
                            message = failure
                        }, RoomHost.Json);
                    }
                    peer.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
                }
                else if (type == "reportNote")
                {
                    // 제보 뒤에 적은 내용을 그 제보(틱)에 덧붙인다. 숫자가 아닌 틱은 받지 않는다.
                    string failure = "덧붙일 제보의 틱이 없습니다.";
                    bool noted = false;
                    long tick = -1;
                    if (root.TryGetProperty("tick", out JsonElement about) && about.ValueKind == JsonValueKind.Number &&
                        about.TryGetInt64(out tick))
                    {
                        noted = host.ReportNote(room, player, tick, Text(root, "text"), out failure);
                    }
                    byte[] message;
                    if (noted)
                    {
                        message = JsonSerializer.SerializeToUtf8Bytes(new
                        {
                            type = "reportNoted",
                            tick = tick
                        }, RoomHost.Json);
                    }
                    else
                    {
                        message = JsonSerializer.SerializeToUtf8Bytes(new
                        {
                            type = "error",
                            message = failure
                        }, RoomHost.Json);
                    }
                    peer.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
                }
                else if (type == "ping")
                {
                    byte[] message = JsonSerializer.SerializeToUtf8Bytes(new
                    {
                        type = "pong",
                        sent = Number(root, "sent")
                    }, RoomHost.Json);
                    peer.Control.Writer.TryWrite(new OutgoingMessage(message, -1, false));
                }
            }
        }
    }

    private static void SetLoadoutFromMessage(JsonElement root, Room room, Player player)
    {
        if (!root.TryGetProperty("slots", out JsonElement slots) || slots.ValueKind != JsonValueKind.Array || slots.GetArrayLength() != 4)
        {
            return;
        }
        string[] selected = new string[4];
        for (int i = 0; i < selected.Length; i++)
        {
            if (slots[i].ValueKind != JsonValueKind.String)
            {
                return;
            }
            selected[i] = slots[i].GetString() ?? "";
        }
        room.Match.SetLoadout(player, selected);
    }

    private static string Text(JsonElement element, string name)
    {
        if (element.ValueKind != JsonValueKind.Object ||
            !element.TryGetProperty(name, out JsonElement value) ||
            value.ValueKind != JsonValueKind.String)
        {
            return "";
        }

        string? text = value.GetString();
        if (text == null)
        {
            return "";
        }
        return text;
    }

    private static double Number(JsonElement element, string name, double fallback = 0)
    {
        if (element.TryGetProperty(name, out JsonElement value) &&
            value.ValueKind == JsonValueKind.Number &&
            value.TryGetDouble(out double number))
        {
            return number;
        }
        return fallback;
    }

}
