package bibmap

import org.slf4j.LoggerFactory
import sttp.tapir.server.netty.sync.NettySyncServer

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
    val webDir = env("WEB_DIR", "../web")
    val port = env("PORT", "8080").toInt
    log.info(s"BibMap backend on http://0.0.0.0:$port (map: /index.html, web dir: $webDir)")
    try
      NettySyncServer()
        .host("0.0.0.0")
        .port(port)
        .addEndpoints(Routes(db, LiveHub(), webDir).all)
        .startAndWait()
    finally db.close()
