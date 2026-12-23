#!/usr/bin/env bash
# All automated tests: panel and race model (Node), backend (sbt, needs Docker for a throwaway PostGIS).
# The two run side by side. The dev database and a running backend are not touched.
#
# Usage: ./test.sh
set -uo pipefail
cd "$(dirname "$0")"

# As in backend/run.sh: JDK 21+ is required, a JAVA_HOME pointing at an older JDK is ignored on macOS.
if [[ -x /usr/libexec/java_home ]] && J21="$(/usr/libexec/java_home -v 21+ 2>/dev/null)"; then
  export JAVA_HOME="$J21"
fi

# testFull, not test: sbt 2 caches test results and does not notice changes in web/, infra/ or api/.
LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT
(cd backend && sbt ${JAVA_HOME:+-java-home "$JAVA_HOME"} testFull) >"$LOG" 2>&1 &
BACKEND=$!

echo "== Panel and race model"
npm --prefix web --silent test; WEB_STATUS=$?

echo "== Backend"
wait "$BACKEND"; BACKEND_STATUS=$?
cat "$LOG"

echo
[[ $WEB_STATUS -eq 0 ]] && echo "PASS  panel and race model" || echo "FAIL  panel and race model"
[[ $BACKEND_STATUS -eq 0 ]] && echo "PASS  backend" || echo "FAIL  backend"
exit $((WEB_STATUS || BACKEND_STATUS))
