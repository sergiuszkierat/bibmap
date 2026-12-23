package bibmap

import io.circe.Decoder
import io.circe.parser.decode
import io.circe.syntax.*

import java.net.URI
import java.net.http.HttpRequest.BodyPublishers
import java.net.http.HttpResponse.BodyHandlers
import java.net.http.{HttpClient, HttpRequest, HttpResponse, WebSocket}
import java.time.Duration
import java.util.concurrent.{CompletionStage, LinkedBlockingQueue, TimeUnit}
import scala.collection.mutable.ListBuffer
import scala.compiletime.uninitialized

/** The API over real HTTP and WebSocket, with a real PostGIS. Needs Docker. */
class ApiTest extends munit.FunSuite:
  private var postgres: TestPostgres = uninitialized
  private var db: Db = uninitialized
  private var hub: LiveHub = uninitialized
  private var server: TestServer = uninitialized
  private val http = HttpClient.newHttpClient()

  override def beforeAll(): Unit =
    postgres = TestPostgres()
    db = postgres.newDb()
    db.migrate()
    hub = LiveHub()
    server = TestServer(Routes(db, hub, "../web"))

  override def afterAll(): Unit =
    http.shutdownNow() // close() would wait for connections left open by a failed test
    if server != null then server.close()
    if db != null then db.close()
    if postgres != null then postgres.close()

  override def beforeEach(context: BeforeEach): Unit = postgres.execute("truncate positions, race")

  /** Also after a failed test, so its open maps do not disturb the next ones. */
  override def afterEach(context: AfterEach): Unit =
    openMaps.foreach(_.abort())
    openMaps.clear()
    eventually("all maps unsubscribed")(hub.subscriberCount == 0)

  // ---- helpers

  private val openMaps = ListBuffer.empty[WebSocket]

  private val now = System.currentTimeMillis()

  private def fix(secondsAgo: Int, lat: Double = 52.2, stationary: Option[Boolean] = None, finished: Option[Boolean] = None) =
    PositionIn(now - secondsAgo * 1000L, lat, 21.0, Some(5), Some(3), Some(0.8), stationary, finished)

  private def send(method: String, path: String, body: String = "", port: Int = server.port): HttpResponse[String] =
    val request = HttpRequest.newBuilder(URI(s"http://localhost:$port$path"))
      .timeout(Duration.ofSeconds(15)) // a silent server fails the test instead of hanging it
      .header("Content-Type", "application/json")
      .method(method, if body.isEmpty then BodyPublishers.noBody else BodyPublishers.ofString(body))
      .build()
    http.send(request, BodyHandlers.ofString())

  private def json[T: Decoder](r: HttpResponse[String]): T =
    assertEquals(r.statusCode, 200, r.body)
    decode[T](r.body).fold(e => fail(s"$e in ${r.body}"), identity)

  private def upload(token: String, fixes: PositionIn*): BatchResult =
    json[BatchResult](send("POST", "/api/positions", PositionBatch(token, fixes.toList).asJson.noSpaces))

  private def latest(): List[LivePosition] = json[List[LivePosition]](send("GET", "/api/positions/latest"))
  private def track(token: String): List[LivePosition] = json[List[LivePosition]](send("GET", s"/api/track/$token"))

  private def eventually(what: String)(condition: => Boolean): Unit =
    val deadline = System.nanoTime() + 5_000_000_000L
    while !condition && System.nanoTime() < deadline do Thread.sleep(20)
    assert(condition, what)

  /** An open map. */
  private class LiveMap:
    val received = LinkedBlockingQueue[LivePosition]()
    private val before = hub.subscriberCount
    private val text = StringBuilder()
    private val socket = http.newWebSocketBuilder().buildAsync(
      URI(s"ws://localhost:${server.port}/api/live"),
      new WebSocket.Listener:
        override def onText(ws: WebSocket, data: CharSequence, last: Boolean): CompletionStage[?] =
          text.append(data)
          if last then
            decode[LivePosition](text.toString).foreach(received.add)
            text.clear()
          ws.request(1)
          null
    ).get(5, TimeUnit.SECONDS)
    openMaps += socket
    eventually("map subscribed")(hub.subscriberCount == before + 1)

    def next(): LivePosition =
      val p = received.poll(5, TimeUnit.SECONDS)
      assert(p != null, "nothing arrived on the live map")
      p
    def close(): Unit = socket.sendClose(WebSocket.NORMAL_CLOSURE, "").get(5, TimeUnit.SECONDS): Unit

  // ---- positions

  test("an uploaded fix is the newest position and part of the track"):
    assertEquals(upload("A1", fix(20), fix(10, lat = 52.3)), BatchResult(2, 2))
    assertEquals(latest(), List(LivePosition("A1", now - 10_000, 52.3, 21.0, Some(5), Some(0.8), false, false)))
    assertEquals(track("A1").map(_.lat), List(52.2, 52.3))

  test("the same batch sent again is stored once"):
    upload("A1", fix(20), fix(10))
    assertEquals(upload("A1", fix(20), fix(10)), BatchResult(2, 0))
    assertEquals(upload("A1", fix(10), fix(0)), BatchResult(2, 1))
    assertEquals(track("A1").size, 3)

  test("a late batch fills the track but does not move the runner back"):
    upload("A1", fix(5, lat = 52.5))
    upload("A1", fix(300, lat = 52.1), fix(200, lat = 52.2))
    assertEquals(latest().map(_.lat), List(52.5))
    assertEquals(track("A1").map(_.lat), List(52.1, 52.2, 52.5))

  test("standing and finished go from the phone to the map"):
    upload("STANDS", fix(20), fix(10, stationary = Some(true)))
    upload("DONE", fix(20), fix(10, finished = Some(true)))
    upload("RUNS", fix(20, stationary = Some(true)), fix(10))
    assertEquals(
      latest().map(p => (p.token, p.stationary, p.finished)).toSet,
      Set(("STANDS", true, false), ("DONE", false, true), ("RUNS", false, false))
    )

  test("a finish sent later from the buffer keeps the time it happened"):
    upload("A1", fix(600))
    upload("A1", fix(500, finished = Some(true)))
    assertEquals(latest().map(p => (p.ts, p.finished)), List((now - 500_000, true)))

  test("optional fields may be missing"):
    assertEquals(send("POST", "/api/positions", s"""{"token":"A1","positions":[{"ts":$now,"lat":52.2,"lon":21.0}]}""").statusCode, 200)
    assertEquals(latest(), List(LivePosition("A1", now, 52.2, 21.0, None, None, false, false)))

  test("positions older than the requested hours are left out"):
    upload("OLD", fix(13 * 3600))
    upload("NEW", fix(60))
    assertEquals(latest().map(_.token), List("NEW"))
    assertEquals(json[List[LivePosition]](send("GET", "/api/positions/latest?hours=24")).size, 2)
    assertEquals(track("OLD"), Nil)

  // ---- bad input: the phone drops a batch answered with 4xx and keeps one answered with 5xx

  test("invalid batches are rejected with 400 and nothing is stored"):
    def status(token: String, fixes: PositionIn*) =
      send("POST", "/api/positions", PositionBatch(token, fixes.toList).asJson.noSpaces).statusCode
    assertEquals(status("", fix(0)), 400)
    assertEquals(status("a b", fix(0)), 400)
    assertEquals(status("x" * 65, fix(0)), 400)
    assertEquals(status("A1", fix(0), fix(1, lat = 90.1)), 400)
    assertEquals(status("A1", fix(0).copy(lon = -180.1)), 400)
    assertEquals(status("A1", (0 to 1000).map(fix(_))*), 400)
    assertEquals(send("POST", "/api/positions", "{not json").statusCode, 400)
    assertEquals(latest(), Nil)

  test("the largest allowed batch and token are accepted"):
    assertEquals(upload("x" * 64, (1 to 1000).map(fix(_))*), BatchResult(1000, 1000))

  test("when the database fails the phone gets 5xx, so it keeps the batch"):
    val closed = postgres.newDb()
    closed.close()
    val broken = TestServer(Routes(closed, LiveHub(), "../web"))
    try
      val r = send("POST", "/api/positions", PositionBatch("A1", List(fix(0))).asJson.noSpaces, broken.port)
      assertEquals(r.statusCode, 500)
    finally broken.close()

  // ---- live map

  test("an open map gets the newest fix of each new batch, and nothing for a retry"):
    val map = LiveMap()
    upload("A1", fix(20, lat = 52.1), fix(10, lat = 52.2))
    assertEquals(map.next().lat, 52.2)
    upload("A1", fix(20, lat = 52.1), fix(10, lat = 52.2)) // retry
    upload("A1", fix(0, lat = 52.3, finished = Some(true)))
    val p = map.next()
    assertEquals((p.token, p.lat, p.finished), ("A1", 52.3, true))
    map.close()

  test("every open map gets the fix; a closed one is forgotten"):
    val before = hub.subscriberCount
    val (first, second) = (LiveMap(), LiveMap())
    upload("A1", fix(10))
    assertEquals(first.next(), second.next())
    first.close()
    eventually("closed map unsubscribed")(hub.subscriberCount == before + 1)
    upload("A1", fix(0))
    assertEquals(second.next().ts, now)
    second.close()

  // ---- race clock

  test("race clock: not started, started, survives a restart, reset"):
    def race() = json[RaceClock](send("GET", "/api/race"))
    assertEquals(race(), RaceClock(None))
    assertEquals(json[RaceClock](send("PUT", "/api/race", s"""{"startedAt":$now,"speed":1}""")), RaceClock(Some(now)))
    assertEquals(race(), RaceClock(Some(now)))
    val restarted = postgres.newDb()
    try assertEquals(restarted.race(), RaceClock(Some(now)))
    finally restarted.close()
    send("PUT", "/api/race", """{"startedAt":null,"speed":1}""")
    assertEquals(race(), RaceClock(None))

  test("race clock: a wrong speed is rejected and changes nothing"):
    send("PUT", "/api/race", s"""{"startedAt":$now,"speed":20}""")
    assertEquals(send("PUT", "/api/race", s"""{"startedAt":$now,"speed":0}""").statusCode, 400)
    assertEquals(send("PUT", "/api/race", s"""{"startedAt":$now,"speed":1001}""").statusCode, 400)
    assertEquals(db.race(), RaceClock(Some(now), 20))

  // ---- the rest

  test("the panel is served and never cached without checking"):
    val r = send("GET", "/index.html")
    assertEquals(r.statusCode, 200)
    assertEquals(r.headers.firstValue("Cache-Control").orElse(""), "no-cache")
    assertEquals(send("GET", "/api/health").body, "ok")

  test("a database from before standing, finished and the race clock is upgraded without losing data"):
    upload("A1", fix(10))
    postgres.execute("alter table positions drop column stationary, drop column finished; drop table race")
    db.migrate()
    db.migrate() // every backend start runs it
    assertEquals(latest().map(p => (p.token, p.stationary, p.finished)), List(("A1", false, false)))
    assertEquals(db.race(), RaceClock(None))
