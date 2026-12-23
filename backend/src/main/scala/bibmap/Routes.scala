package bibmap

import org.slf4j.LoggerFactory
import ox.flow.Flow
import sttp.capabilities.WebSockets
import sttp.model.{Header, HeaderNames, StatusCode}
import sttp.shared.Identity
import sttp.tapir.files.staticFilesGetServerEndpoint
import sttp.tapir.server.ServerEndpoint
import sttp.tapir.server.netty.sync.OxStreams

import scala.util.Try

/** The API and the web panel wired to the database and the live hub. Used by Main and by the tests. */
class Routes(db: Db, hub: LiveHub, webDir: String):
  private val log = LoggerFactory.getLogger("bibmap")

  private val postPositions = Api.postPositions.handle: batch =>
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

  private val latest = Api.latest.handleSuccess(hours => db.latest(hours))
  private val track = Api.track.handleSuccess((token, hours) => db.track(token, hours))
  private val getRace = Api.getRace.handleSuccess(_ => db.race())
  private val putRace = Api.putRace.handle: race =>
    Validation.validate(race).left.map(err => (StatusCode.BadRequest, err)).map: r =>
      db.setRace(r)
      log.info(s"race clock: startedAt=${r.startedAt.getOrElse("-")} speed=${r.speed}")
      r
  private val health = Api.health.handleSuccess(_ => "ok")

  private val live = Api.live.handleSuccess: _ =>
    incoming =>
      val ch = hub.subscribe()
      // Ends when the browser disconnects (incoming completes); then the subscription is dropped.
      incoming.drain().merge(Flow.fromSource(ch), propagateDoneLeft = true).onComplete(hub.unsubscribe(ch))

  // no-cache: the browser revalidates every time (ETag), so a changed map page is never served stale.
  private val web = staticFilesGetServerEndpoint[Identity](sttp.tapir.emptyInput)(
    webDir,
    extraHeaders = List(Header(HeaderNames.CacheControl, "no-cache"))
  )

  val all: List[ServerEndpoint[OxStreams & WebSockets, Identity]] =
    List(postPositions, latest, track, live, getRace, putRace, health, web)
