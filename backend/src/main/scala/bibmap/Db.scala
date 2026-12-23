package bibmap

import com.zaxxer.hikari.{HikariConfig, HikariDataSource}

import java.sql.{Connection, ResultSet, Timestamp}
import scala.collection.mutable.ListBuffer
import scala.util.Using

/** Plain JDBC on purpose: the prototype has only a few queries. */
class Db(url: String, user: String, password: String) extends AutoCloseable:
  private val ds =
    val cfg = HikariConfig()
    cfg.setJdbcUrl(url)
    cfg.setUsername(user)
    cfg.setPassword(password)
    cfg.setMaximumPoolSize(8)
    HikariDataSource(cfg)

  private def withConn[T](f: Connection => T): T = Using.resource(ds.getConnection)(f)

  /** Idempotent schema changes made after init.sql, so an existing dev database keeps working. */
  def migrate(): Unit = withConn: c =>
    Using.resource(c.createStatement()): st =>
      st.execute("alter table positions add column if not exists stationary boolean not null default false")
      st.execute("alter table positions add column if not exists finished boolean not null default false")
      // One race at a time for now, so at most one row.
      st.execute("create table if not exists race (id int primary key check (id = 1), started_at timestamptz, speed double precision not null)")

  /** Inserts the batch, skipping fixes already stored (same token + ts). Returns how many were new. */
  def insert(batch: PositionBatch): Int = withConn: c =>
    val sql =
      """insert into positions (token, ts, geom, accuracy_m, speed_mps, battery, stationary, finished)
        |values (?, ?, ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography, ?, ?, ?, ?, ?)
        |on conflict (token, ts) do nothing""".stripMargin
    Using.resource(c.prepareStatement(sql)): st =>
      batch.positions.foreach: p =>
        st.setString(1, batch.token)
        st.setTimestamp(2, Timestamp(p.ts))
        st.setDouble(3, p.lon)
        st.setDouble(4, p.lat)
        st.setObject(5, p.acc.orNull)
        st.setObject(6, p.speed.orNull)
        st.setObject(7, p.battery.orNull)
        st.setBoolean(8, p.stationary.getOrElse(false))
        st.setBoolean(9, p.finished.getOrElse(false))
        st.addBatch()
      st.executeBatch().count(_ > 0)

  /** Newest position of every participant seen in the last `hours`. */
  def latest(hours: Int): List[LivePosition] = withConn: c =>
    val sql =
      """select distinct on (token) token, ts, ST_Y(geom::geometry) lat, ST_X(geom::geometry) lon, accuracy_m, battery, stationary, finished
        |from positions where ts > now() - make_interval(hours => ?)
        |order by token, ts desc""".stripMargin
    Using.resource(c.prepareStatement(sql)): st =>
      st.setInt(1, hours)
      readAll(st.executeQuery())

  /** The track of one participant in the last `hours`, oldest first. */
  def track(token: String, hours: Int): List[LivePosition] = withConn: c =>
    val sql =
      """select token, ts, ST_Y(geom::geometry) lat, ST_X(geom::geometry) lon, accuracy_m, battery, stationary, finished
        |from positions where token = ? and ts > now() - make_interval(hours => ?)
        |order by ts""".stripMargin
    Using.resource(c.prepareStatement(sql)): st =>
      st.setString(1, token)
      st.setInt(2, hours)
      readAll(st.executeQuery())

  def race(): RaceClock = withConn: c =>
    Using.resource(c.createStatement()): st =>
      val rs = st.executeQuery("select started_at, speed from race")
      if rs.next() then RaceClock(Option(rs.getTimestamp("started_at")).map(_.getTime), rs.getDouble("speed"))
      else RaceClock(None)

  def setRace(r: RaceClock): Unit = withConn: c =>
    val sql =
      """insert into race (id, started_at, speed) values (1, ?, ?)
        |on conflict (id) do update set started_at = excluded.started_at, speed = excluded.speed""".stripMargin
    Using.resource(c.prepareStatement(sql)): st =>
      st.setTimestamp(1, r.startedAt.map(Timestamp(_)).orNull)
      st.setDouble(2, r.speed)
      st.executeUpdate()

  private def readAll(rs: ResultSet): List[LivePosition] =
    val out = ListBuffer.empty[LivePosition]
    while rs.next() do
      out += LivePosition(
        token = rs.getString("token"),
        ts = rs.getTimestamp("ts").getTime,
        lat = rs.getDouble("lat"),
        lon = rs.getDouble("lon"),
        acc = Option(rs.getObject("accuracy_m")).map(_.toString.toDouble),
        battery = Option(rs.getObject("battery")).map(_.toString.toDouble),
        stationary = rs.getBoolean("stationary"),
        finished = rs.getBoolean("finished")
      )
    out.toList

  override def close(): Unit = ds.close()
