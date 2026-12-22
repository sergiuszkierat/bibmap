#!/usr/bin/env bash
# Build the backend with sbt, then run it with plain `java`.
#
# Why not `sbt run`: sbt 2 runs the app from copies of the jars in target/bg-jobs, which can
# disappear under a running server (static files then fail with 500). Here the JVM reads the
# jars straight from the Coursier cache and target/out.
#
# Usage: backend/run.sh            (env: PORT, DB_URL, DB_USER, DB_PASSWORD, WEB_DIR - see Main.scala)
set -euo pipefail
cd "$(dirname "$0")"

# JDK 21+ is required (sbt 2, Ox virtual threads); a JAVA_HOME pointing at an older JDK is ignored on macOS.
if [[ -x /usr/libexec/java_home ]] && J21="$(/usr/libexec/java_home -v 21+ 2>/dev/null)"; then
  JAVA_HOME="$J21"
fi
JAVA="${JAVA_HOME:+$JAVA_HOME/bin/}java"
JAVA_MAJOR="$("$JAVA" -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.specification.version = //p')"
if [[ "${JAVA_MAJOR%%.*}" -lt 21 ]]; then
  echo "JDK 21 or newer is required, found: ${JAVA_MAJOR:-none} ($JAVA)" >&2
  exit 1
fi
export JAVA_HOME

# Where sbt 2 says dependencies live (${CSR_CACHE}) and where it puts our own jar (${OUT}).
if [[ -n "${COURSIER_CACHE:-}" ]]; then
  CSR_CACHE="$COURSIER_CACHE"
elif [[ "$(uname)" == "Darwin" ]]; then
  CSR_CACHE="$HOME/Library/Caches/Coursier/v1"
else
  CSR_CACHE="$HOME/.cache/coursier/v1"
fi
OUT="$PWD/target/out"

echo "Building..." >&2
# Compiles and packages, then prints the runtime classpath as lines like:
#   [info] * Attributed(${CSR_CACHE}/.../foo.jar)
#   [info] * Attributed(${OUT}/.../bibmap-backend_3-0.1.0-SNAPSHOT.jar>sha256-...)
SHOW="$(sbt ${JAVA_HOME:+-java-home "$JAVA_HOME"} "show Runtime/fullClasspathAsJars")"
CP="$(printf '%s\n' "$SHOW" \
  | sed -n 's/.*Attributed(\(.*\))$/\1/p' \
  | sed 's/>sha256-.*$//' \
  | sed "s|\${CSR_CACHE}|$CSR_CACHE|; s|\${OUT}|$OUT|" \
  | paste -sd: -)"

if [[ -z "$CP" ]]; then
  echo "Could not read the classpath from sbt. Output was:" >&2
  printf '%s\n' "$SHOW" >&2
  exit 1
fi
IFS=: read -ra ENTRIES <<< "$CP"
for f in "${ENTRIES[@]}"; do
  [[ -e "$f" ]] || { echo "Missing classpath entry: $f" >&2; exit 1; }
done

echo "Starting bibmap.Main (${#ENTRIES[@]} jars)..." >&2
exec "$JAVA" -cp "$CP" bibmap.Main
