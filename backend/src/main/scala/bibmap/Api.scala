package bibmap

import sttp.capabilities.WebSockets
import sttp.model.StatusCode
import sttp.tapir.*
import sttp.tapir.json.circe.*
import sttp.tapir.server.netty.sync.OxStreams

/** Endpoint descriptions only: the contract shared with the apps (see api/openapi.yaml). */
object Api:
  private val base = endpoint.in("api")

  val postPositions: PublicEndpoint[PositionBatch, (StatusCode, String), BatchResult, Any] =
    base.post
      .in("positions")
      .in(jsonBody[PositionBatch])
      .out(jsonBody[BatchResult])
      .errorOut(statusCode.and(stringBody))
      .description("Phone uploads a batch of buffered GPS fixes. Duplicates (same token + ts) are ignored, so retries are safe.")

  val latest: PublicEndpoint[Int, Unit, List[LivePosition], Any] =
    base.get
      .in("positions" / "latest")
      .in(query[Int]("hours").default(12))
      .out(jsonBody[List[LivePosition]])
      .description("Newest position of every participant (initial state for the map).")

  val track: PublicEndpoint[(String, Int), Unit, List[LivePosition], Any] =
    base.get
      .in("track" / path[String]("token"))
      .in(query[Int]("hours").default(12))
      .out(jsonBody[List[LivePosition]])
      .description("Track of one participant, oldest first.")

  val live: PublicEndpoint[Unit, Unit, OxStreams.Pipe[String, LivePosition], OxStreams & WebSockets] =
    base.get
      .in("live")
      .out(webSocketBody[String, CodecFormat.TextPlain, LivePosition, CodecFormat.Json](OxStreams))
      .description("WebSocket: every newly accepted position, as JSON. Messages from the client are ignored.")

  val health: PublicEndpoint[Unit, Unit, String, Any] =
    base.get.in("health").out(stringBody)

  val all = List(postPositions, latest, track, live, health)
