val tapirVersion = "1.14.5"

lazy val root = (project in file("."))
  .settings(
    name := "bibmap-backend",
    scalaVersion := "3.10.1",
    libraryDependencies ++= Seq(
      "com.softwaremill.sttp.tapir" %% "tapir-netty-server-sync" % tapirVersion,
      "com.softwaremill.sttp.tapir" %% "tapir-json-circe" % tapirVersion,
      "com.softwaremill.sttp.tapir" %% "tapir-files" % tapirVersion,
      "com.softwaremill.sttp.tapir" %% "tapir-openapi-docs" % tapirVersion,
      "com.softwaremill.sttp.apispec" %% "openapi-circe-yaml" % "0.12.1",
      "org.postgresql" % "postgresql" % "42.7.15",
      "com.zaxxer" % "HikariCP" % "7.1.0",
      "ch.qos.logback" % "logback-classic" % "1.6.10",
      "org.scalameta" %% "munit" % "1.3.7" % Test,
      "org.testcontainers" % "testcontainers" % "2.0.5" % Test
    ),
    Compile / mainClass := Some("bibmap.Main"),
    run / fork := true,
    Test / fork := true,
    Test / baseDirectory := (ThisBuild / baseDirectory).value,
    run / baseDirectory := (ThisBuild / baseDirectory).value,
    scalacOptions ++= Seq("-deprecation", "-feature", "-Wunused:imports")
  )
