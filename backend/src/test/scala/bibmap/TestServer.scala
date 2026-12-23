package bibmap

import org.testcontainers.containers.GenericContainer
import org.testcontainers.containers.wait.strategy.Wait
import org.testcontainers.utility.{DockerImageName, MountableFile}
import ox.supervised
import sttp.tapir.server.netty.sync.NettySyncServer

import java.nio.file.{Files, Path}
import java.time.Duration
import java.util.concurrent.{CompletableFuture, CountDownLatch, TimeUnit}
import scala.util.control.NonFatal

/** GenericContainer's self type (`SELF extends GenericContainer<SELF>`) needs a named subclass in Scala. */
private class PostgisContainer(image: String) extends GenericContainer[PostgisContainer](DockerImageName.parse(image))

/** A throwaway PostGIS in Docker, created from the real infra/db/init.sql. Never touches the dev database. */
class TestPostgres extends AutoCloseable:
  private val container = PostgisContainer(TestPostgres.composeImage)
  container.withEnv("POSTGRES_DB", "bibmap").withEnv("POSTGRES_USER", "bibmap").withEnv("POSTGRES_PASSWORD", "bibmap")
  container.withCopyFileToContainer(
    MountableFile.forHostPath(Path.of("../infra/db/init.sql").toAbsolutePath.normalize),
    "/docker-entrypoint-initdb.d/20-bibmap.sql"
  )
  container.withExposedPorts(5432)
  // Postgres starts twice: once for the init scripts, then for real.
  container.waitingFor(
    Wait.forLogMessage(".*database system is ready to accept connections.*\\n", 2).withStartupTimeout(Duration.ofMinutes(2))
  )
  container.start()

  val url = s"jdbc:postgresql://${container.getHost}:${container.getMappedPort(5432)}/bibmap"

  def newDb(): Db = Db(url, "bibmap", "bibmap")

  def execute(sql: String): Unit =
    val c = java.sql.DriverManager.getConnection(url, "bibmap", "bibmap")
    try c.createStatement().execute(sql): Unit
    finally c.close()

  override def close(): Unit = container.stop()

object TestPostgres:
  /** The image from infra/docker-compose.yml, so the tests always run on the version used there. */
  private def composeImage: String =
    val file = Path.of("../infra/docker-compose.yml").toAbsolutePath.normalize
    """(?m)^\s*image:\s*["']?(postgis/postgis:[^\s"'#]+)""".r
      .findFirstMatchIn(Files.readString(file))
      .map(_.group(1))
      .getOrElse(throw IllegalStateException(s"No postgis/postgis image in $file"))

/** The real server on a free port, running until closed. */
class TestServer(routes: Routes) extends AutoCloseable:
  private val started = CompletableFuture[Int]()
  private val stop = CountDownLatch(1)
  private val thread = Thread.ofVirtual().start: () =>
    try
      supervised:
        val binding = NettySyncServer().host("localhost").port(0).addEndpoints(routes.all).start()
        started.complete(binding.port)
        stop.await()
        binding.stop()
    catch case NonFatal(e) => started.completeExceptionally(e): Unit

  val port: Int = started.get(20, TimeUnit.SECONDS)

  override def close(): Unit =
    stop.countDown()
    thread.join(5000): Unit
