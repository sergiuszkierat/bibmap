package bibmap

import java.nio.file.{Files, Path}

class OpenApiTest extends munit.FunSuite:
  test("api/openapi.yaml matches the endpoints"):
    val committed = Files.readString(Path.of("../api/openapi.yaml"))
    assert(committed == GenerateOpenApi.yaml, """outdated: cd backend && sbt "runMain bibmap.GenerateOpenApi"""")
