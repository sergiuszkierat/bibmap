package bibmap

import org.slf4j.LoggerFactory
import ox.flow.Flow
import sttp.model.{Header, HeaderNames, StatusCode}
import sttp.tapir.files.staticFilesGetServerEndpoint
import sttp.tapir.server.netty.sync.NettySyncServer
import sttp.shared.Identity

import scala.util.Try

object Main:
  private val log = LoggerFactory.getLogger("bibmap")

  private def env(name: String, default: String): String = sys.env.getOrElse(name, default)

  def main(args: Array[String]): Unit =
    val db = Db(
      url = env("DB_URL", "jdbc:postgresql://localhost:5432/bibmap"),
      user = env("DB_USER", "bibmap"),
      password = env("DB_PASSWORD", "bibmap")
    )
    db.migrate()
    val hub = LiveHub()

    val postPositions = Api.postPositions.handle: batch =>
      Validation.validate(batch) match
        case Left(err) => Left((StatusCode.BadRequest, err))
        case Right(b) =>
          Try(db.insert(b)).toEither.left.map: e =>
            log.error("insert failed", e)
            (StatusCode.InternalServerError, "could not store positions")
          .map: accepted =>
            // Only the newest fix matters for the live map; the full track is fetched on demand.
            // A pure retry (nothing new stored) is not re-broadcast.
            if accepted > 0 then
              b.positions.maxByOption(_.ts).foreach: p =>
                hub.publish(LivePosition(b.token, p.ts, p.lat, p.lon, p.acc, p.battery, p.stationary.getOrElse(false), p.finished.getOrElse(false)))
            log.info(s"token=${b.token} received=${b.positions.size} accepted=$accepted maps=${hub.subscriberCount}")
            BatchResult(received = b.positions.size, accepted = accepted)

    val latest = Api.latest.handleSuccess(hours => db.latest(hours))
    val track = Api.track.handleSuccess((token, hours) => db.track(token, hours))
    val getRace = Api.getRace.handleSuccess(_ => db.race())
    val putRace = Api.putRace.handle: race =>
      Validation.validate(race).left.map(err => (StatusCode.BadRequest, err)).map: r =>
        db.setRace(r)
        log.info(s"race clock: startedAt=${r.startedAt.getOrElse("-")} speed=${r.speed}")
        r
    val health = Api.health.handleSuccess(_ => "ok")

    val live = Api.live.handleSuccess: _ =>
      incoming =>
        val ch = hub.subscribe()
        // Ends when the browser disconnects (incoming completes); then the subscription is dropped.
        incoming.drain().merge(Flow.fromSource(ch), propagateDoneLeft = true).onComplete(hub.unsubscribe(ch))

    val webDir = env("WEB_DIR", "../web")
    // no-cache: the browser revalidates every time (ETag), so a changed map page is never served stale.
    val web = staticFilesGetServerEndpoint[Identity](sttp.tapir.emptyInput)(
      webDir,
      extraHeaders = List(Header(HeaderNames.CacheControl, "no-cache"))
    )

    val port = env("PORT", "8080").toInt
    log.info(s"BibMap backend on http://0.0.0.0:$port (map: /index.html, web dir: $webDir)")
    try
      NettySyncServer()
        .host("0.0.0.0")
        .port(port)
        .addEndpoints(List(postPositions, latest, track, live, getRace, putRace, health, web))
        .startAndWait()
    finally db.close()
