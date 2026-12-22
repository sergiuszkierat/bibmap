package bibmap

import io.circe.Codec
import sttp.tapir.Schema

/** One GPS fix as sent by the phone. `ts` is epoch milliseconds (UTC).
  * `stationary`: iOS reported the phone is not moving and paused GPS updates until it moves again.
  * `finished`: the participant tapped Stop; this is the last position until they start again.
  */
case class PositionIn(
    ts: Long,
    lat: Double,
    lon: Double,
    acc: Option[Double],
    speed: Option[Double],
    battery: Option[Double],
    stationary: Option[Boolean] = None,
    finished: Option[Boolean] = None
) derives Codec.AsObject, Schema

/** A batch of fixes buffered on the phone. `token` identifies the participant (for now: the code typed in the app). */
case class PositionBatch(token: String, positions: List[PositionIn]) derives Codec.AsObject, Schema

case class BatchResult(received: Int, accepted: Int) derives Codec.AsObject, Schema

/** A position as shown on the map. */
case class LivePosition(
    token: String,
    ts: Long,
    lat: Double,
    lon: Double,
    acc: Option[Double],
    battery: Option[Double],
    stationary: Boolean,
    finished: Boolean
) derives Codec.AsObject, Schema

object Validation:
  private val TokenPattern = "^[A-Za-z0-9_-]{1,64}$".r
  val MaxBatch = 1000

  def validate(b: PositionBatch): Either[String, PositionBatch] =
    if !TokenPattern.matches(b.token) then Left("token must be 1-64 chars: letters, digits, '-' or '_'")
    else if b.positions.size > MaxBatch then Left(s"too many positions in one batch (max $MaxBatch)")
    else
      b.positions.find(p => p.lat < -90 || p.lat > 90 || p.lon < -180 || p.lon > 180) match
        case Some(p) => Left(s"invalid coordinates at ts=${p.ts}")
        case None    => Right(b)
