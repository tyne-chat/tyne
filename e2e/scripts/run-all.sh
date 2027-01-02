#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
E2E_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$E2E_DIR"

CLEANUP=true
TEST_ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--no-cleanup" ]; then
    CLEANUP=false
  else
    TEST_ARGS+=("$arg")
  fi
done

cleanup() {
  if [ "$CLEANUP" = true ]; then
    "$SCRIPT_DIR/down.sh"
  else
    echo "ℹ️  --no-cleanup specified; leaving fluxer-e2e stack running on http://127.0.0.1:9188"
  fi
}
trap cleanup EXIT

# 1. Start stack
"$SCRIPT_DIR/up.sh"

# 2. Seed data
"$SCRIPT_DIR/seed.sh"

# 3. Run Playwright tests inside test-runner container
echo "🧪 Running Playwright E2E tests inside Docker test-runner..."
TEST_EXIT=0
docker compose -p fluxer-e2e -f docker-compose.e2e.yml exec -T test-runner \
  npx playwright test "${TEST_ARGS[@]}" || TEST_EXIT=$?

# 4. What the servers complained about, while the stack and its logs still exist (tyne-chat/tyne#1518).
#    Only reported so far, also after a failed run, where it may say why.
echo "🔎 Looking for errors in the servers' logs..."
STOPPED="$(docker compose -p fluxer-e2e -f docker-compose.e2e.yml ps -a --status exited \
  --format '{{.Service}} {{.ExitCode}}' | awk '$2 != 0 {print "⚠️  " $1 " stopped with exit code " $2}')"
if [ -n "$STOPPED" ]; then
  echo "$STOPPED"
fi
if docker compose -p fluxer-e2e -f docker-compose.e2e.yml logs --no-color 2>&1 \
  | docker compose -p fluxer-e2e -f docker-compose.e2e.yml exec -T test-runner npx tsx api-helpers/server-errors.ts; then
  echo "✅ No errors in the servers' logs."
else
  echo "⚠️  The servers logged the errors above."
fi

if [ "$TEST_EXIT" -ne 0 ]; then
  exit "$TEST_EXIT"
fi
echo "🎉 All E2E tests passed successfully!"
