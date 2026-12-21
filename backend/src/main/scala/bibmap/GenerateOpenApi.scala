package bibmap

import sttp.apispec.openapi.circe.yaml.*
import sttp.tapir.docs.openapi.OpenAPIDocsInterpreter

import java.nio.file.{Files, Path}

/** `sbt "runMain bibmap.GenerateOpenApi"` writes ../api/openapi.yaml – the contract the apps follow. */
object GenerateOpenApi:
  def main(args: Array[String]): Unit =
    val yaml = OpenAPIDocsInterpreter().toOpenAPI(Api.all, "BibMap API", "0.1.0").toYaml
    val out = Path.of(args.headOption.getOrElse("../api/openapi.yaml"))
    Files.writeString(out, yaml)
    println(s"Wrote $out")
