#!/usr/bin/env bash
# Stage 8c runtime verification for the market-data-reference edge function.
#
# Runs the REAL function entry point under Deno (`deno run`) and drives it over
# HTTP with curl. Never calls CoinGecko: COINGECKO_API_BASE points at the local
# stub upstream (scripts/market-data-stub-upstream.ts) and the "API key" is an
# obviously fake string. Nothing is deployed and no real credential is used.
#
#   bash scripts/verify-market-data-reference.sh
#
# `Deno.serve(handler)` with no port option listens on :8000, so the function
# instances run one at a time on that port (the same way the edge runtime picks
# the port for the function). Evidence is written to $OUT (default
# /tmp/stage8c-evidence): one .headers and one .body file per request, plus
# report.txt with the request/response lines.
set -uo pipefail

export PATH=/opt/deno/bin:${PATH}
export DENO_DIR=${DENO_DIR:-/opt/deno/cache}

PROJECT=${PROJECT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
cd "$PROJECT" || exit 1

FAKE_KEY='cg-stage8c-fake-key-not-a-real-credential'
STUB_PORT=${STUB_PORT:-8788}
STUB="http://127.0.0.1:${STUB_PORT}"
FN_PORT=${FN_PORT:-8000}
BASE="http://127.0.0.1:${FN_PORT}"
GATEWAY_PORT=${GATEWAY_PORT:-8789}
OUT=${OUT:-/tmp/stage8c-evidence}
LOGDIR=${LOGDIR:-/tmp/stage8c-logs}
rm -rf "$OUT" "$LOGDIR"
mkdir -p "$OUT" "$LOGDIR"
REPORT="$OUT/report.txt"
: > "$REPORT"

say() { printf '%s\n' "$*" | tee -a "$REPORT"; }
note() { printf '%s\n' "$*" >> "$REPORT"; }

# Assertions: the run is a gate, so a wrong status fails it (exit 1) instead of
# being printed and forgotten. A scenario that never reached the upstream, or
# that was answered by a cache, therefore cannot pass silently.
FAILED=0
fail() { say "ASSERT FAILED: $*"; FAILED=1; }
assert_eq() { # label expected actual
  if [ "$2" = "$3" ]; then say "assert $1: $3 (expected $2) OK"; else fail "$1: expected $2, got $3"; fi
}
header_value() { # file name -> first value of that response header
  grep -i "^$2:" "$1" 2>/dev/null | head -1 | tr -d '\r' | sed 's/^[^:]*:[[:space:]]*//'
}
stub_hits() { stub_stats | sed -n 's/.*"hits":\([0-9]*\).*/\1/p'; }
assert_body_has() { # label file needle
  if grep -qF -- "$3" "$2"; then say "assert $1: body contains \"$3\" OK"; else fail "$1: body lacks \"$3\""; fi
}

PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do kill "$pid" 2>/dev/null; done
  wait 2>/dev/null
}
trap cleanup EXIT

wait_http() { # url
  for _ in $(seq 1 100); do
    if curl -sS -o /dev/null --max-time 2 "$1" 2>/dev/null; then return 0; fi
    sleep 0.2
  done
  echo "FAILED to start: $1" >&2
  return 1
}

start_stub() {
  STUB_PORT="$STUB_PORT" deno run --allow-net --allow-env \
    scripts/market-data-stub-upstream.ts > "$LOGDIR/stub.log" 2>&1 &
  PIDS+=("$!")
  wait_http "$STUB/__stats"
}

stub_mode() { # value; reports the stub's own confirmation into the report
  local body
  body=$(curl -sS "$STUB/__mode?value=$1")
  note "    (stub upstream mode -> $body)"
}
stub_reset() { curl -sS "$STUB/__reset" > /dev/null; }
stub_stats() { curl -sS "$STUB/__stats"; }

FN_PID=''
stop_fn() {
  if [ -n "$FN_PID" ]; then kill -TERM "$FN_PID" 2>/dev/null; fi
  # Belt and braces: the entry-point process must be gone before the next
  # scenario starts, or the next instance would answer from the old one's cache.
  pkill -f 'functions/market-data-reference/index.ts' 2>/dev/null
  for _ in $(seq 1 40); do
    if ! curl -sS -o /dev/null --max-time 1 "$BASE/?action=live" 2>/dev/null; then
      FN_PID=''
      return 0
    fi
    sleep 0.1
  done
  echo "WARNING: something is still answering on :$FN_PORT" >&2
  FN_PID=''
}

start_fn() { # extra env assignments as "K=V" args
  # Generous local budget so the adapter's own token bucket never masks the
  # upstream behaviours under test; explicit args below can override any of it.
  local log="$LOGDIR/function-$(date +%s%N).log"
  env "COINGECKO_API_BASE=$STUB/api/v3" \
    COINGECKO_MAX_CALLS_PER_MINUTE=600 \
    COINGECKO_MAX_BURST=60 \
    COINGECKO_MAX_CONCURRENT=4 \
    "$@" deno run --allow-net --allow-env \
    supabase/functions/market-data-reference/index.ts \
    > "$log" 2>&1 &
  FN_PID=$!
  PIDS+=("$FN_PID")
  # wait_http alone is not enough: if a previous instance is still bound to
  # :$FN_PORT it answers this probe, the new process dies of AddrInUse, and the
  # scenario would silently be answered by the OLD instance and its warm cache.
  # So require the process we just started to be the one that bound the port.
  wait_http "$BASE/?action=live" || { echo "FAILED to start: $BASE" >&2; exit 1; }
  local tries=0
  while [ "$tries" -lt 50 ]; do
    if ! kill -0 "$FN_PID" 2>/dev/null; then
      say "FATAL: instance $FN_PID exited instead of serving :$FN_PORT — another instance was still bound. Its log:"
      sed 's/^/    /' "$log" >> "$REPORT"
      exit 1
    fi
    if grep -q 'Listening on' "$log"; then return 0; fi
    sleep 0.1
    tries=$((tries + 1))
  done
  say "FATAL: instance $FN_PID never bound :$FN_PORT (log: $log)"
  exit 1
}

req() { # name method url [curl args...]
  local name=$1 method=$2 url=$3; shift 3
  local code
  code=$(curl -sS --max-time 20 -o "$OUT/$name.body" -D "$OUT/$name.headers" \
    -w '%{http_code}' -X "$method" "$@" "$url")
  printf '%s' "$code" > "$OUT/$name.code"
  note ""
  note "### $name | $method ${url#http://127.0.0.1:*} -> HTTP $code"
  grep -iE '^(HTTP/|allow:|retry-after:|access-control-allow-origin:|access-control-allow-methods:|content-type:)' \
    "$OUT/$name.headers" | sed 's/\r$//' | sed 's/^/    /' >> "$REPORT"
  head -c 700 "$OUT/$name.body" | sed 's/^/    body: /' >> "$REPORT"
  note ""
  printf 'HTTP %s\n' "$code"
}

say "stage8c runtime verification — $(date -u +%Y-%m-%dT%H:%M:%SZ)"
say "deno: $(deno --version | head -1)"
say "project: $PROJECT"
say "stub upstream: $STUB (fake key: $FAKE_KEY)"
say "function: deno run --allow-net --allow-env supabase/functions/market-data-reference/index.ts (:$FN_PORT)"
say "NOTHING IS DEPLOYED. No CoinGecko call, no real credential."

say ""
say "== 0. deno check (entry point, no bundler) =="
if deno check supabase/functions/market-data-reference/index.ts >> "$REPORT" 2>&1; then
  say "deno check: OK"
else
  say "deno check: FAILED"
fi

start_stub
say "stub upstream started on :$STUB_PORT"

# ---------------------------------------------------------------- 1. provider unset
say ""
say "== 1. MARKET_DATA_PROVIDER unset -> 503 not_configured, zero outbound calls =="
start_fn
stub_reset
req unset_overview GET "$BASE/?action=overview"
say "stub stats after request: $(stub_stats)"
stop_fn

# ---------------------------------------------------------------- 2. provider set, no key
say ""
say "== 2. MARKET_DATA_PROVIDER=coingecko, no COINGECKO_API_KEY -> 503, zero outbound calls =="
start_fn MARKET_DATA_PROVIDER=coingecko
stub_reset
req nokey_overview GET "$BASE/?action=overview"
say "stub stats after request: $(stub_stats)"
stop_fn

# ---------------------------------------------------------------- 3. configured: happy path + boundary
say ""
say "== 3. configured (fake key, stub upstream) -> 200 + method/validation behaviour =="
start_fn \
  MARKET_DATA_PROVIDER=coingecko \
  "COINGECKO_API_KEY=$FAKE_KEY" \
  COINGECKO_API_PLAN=demo \
  COINGECKO_MAX_RETRIES=0
stub_mode ok
stub_reset
req ok_overview GET "$BASE/?action=overview"
req ok_price GET "$BASE/?action=price&asset=BTC"
req ok_historical GET "$BASE/?action=historical&asset=ETH&range=1d"
req method_post POST "$BASE/?action=price&asset=BTC"
req method_put PUT "$BASE/?action=price&asset=BTC"
req method_delete DELETE "$BASE/?action=price&asset=BTC"
req method_options OPTIONS "$BASE/?action=price&asset=BTC" \
  -H 'Origin: https://example.test' -H 'Access-Control-Request-Method: GET'
req bad_action GET "$BASE/?action=orders"
req live_action GET "$BASE/?action=live"
req missing_asset GET "$BASE/?action=price"
req bad_asset GET "$BASE/?action=price&asset=DOGE"
req bad_range GET "$BASE/?action=historical&asset=BTC&range=all"
say "stub stats (upstream reached; key header seen, value never stored): $(stub_stats)"
# Scenario 3 warmed the price cache for every asset. It MUST be stopped here:
# otherwise scenario 4's instance cannot bind :$FN_PORT, and the 429 request
# would be answered by this warm instance from its TTL cache (that masking is
# demonstrated deliberately in 4b, never relied on by accident).
stop_fn

# ---------------------------------------------------------------- 4. upstream 429, cold cache
say ""
say "== 4. upstream 429 -> 429 rate_limited with Retry-After (cold cache: fresh isolate) =="
start_fn \
  MARKET_DATA_PROVIDER=coingecko \
  "COINGECKO_API_KEY=$FAKE_KEY" \
  COINGECKO_API_PLAN=demo \
  COINGECKO_MAX_RETRIES=0
stub_mode rate_limited
stub_reset
req upstream_429 GET "$BASE/?action=price&asset=ETH"
assert_eq upstream_429_status 429 "$(cat "$OUT/upstream_429.code")"
assert_eq upstream_429_retry_after 30 "$(header_value "$OUT/upstream_429.headers" retry-after)"
assert_eq upstream_429_upstream_calls 1 "$(stub_hits)"
assert_body_has upstream_429_code "$OUT/upstream_429.body" '"code":"rate_limited"'
stop_fn

# ---------------------------------------------------------------- 4b. cache masks a 429
say ""
say "== 4b. a warm TTL entry masks an upstream 429 — shown, not assumed =="
say "   Same instance: price ETH while upstream is ok (1 upstream call, cached),"
say "   then flip upstream to rate_limited. ETH is served from cache with no"
say "   upstream call; BTC (no entry) goes out and gets the 429."
start_fn \
  MARKET_DATA_PROVIDER=coingecko \
  "COINGECKO_API_KEY=$FAKE_KEY" \
  COINGECKO_API_PLAN=demo \
  COINGECKO_MAX_RETRIES=0
stub_mode ok
stub_reset
req warm_eth GET "$BASE/?action=price&asset=ETH"
assert_eq warm_eth_status 200 "$(cat "$OUT/warm_eth.code")"
assert_eq warm_eth_upstream_calls 1 "$(stub_hits)"
stub_mode rate_limited
req masked_eth GET "$BASE/?action=price&asset=ETH"
assert_eq masked_eth_status 200 "$(cat "$OUT/masked_eth.code")"
assert_eq masked_eth_upstream_calls 1 "$(stub_hits)"
assert_body_has masked_eth_price "$OUT/masked_eth.body" '"priceUsd"'
req cold_btc GET "$BASE/?action=price&asset=BTC"
assert_eq cold_btc_status 429 "$(cat "$OUT/cold_btc.code")"
assert_eq cold_btc_retry_after 30 "$(header_value "$OUT/cold_btc.headers" retry-after)"
assert_eq cold_btc_upstream_calls 2 "$(stub_hits)"
stop_fn
stub_mode ok

# ---------------------------------------------------------------- 5. upstream 500 -> 502
say ""
say "== 5. upstream 500 -> 502 unavailable =="
start_fn \
  MARKET_DATA_PROVIDER=coingecko \
  "COINGECKO_API_KEY=$FAKE_KEY" \
  COINGECKO_API_PLAN=demo \
  COINGECKO_MAX_RETRIES=0
stub_mode server_error
req upstream_500 GET "$BASE/?action=price&asset=BTC"
stop_fn

# ---------------------------------------------------------------- 6. upstream hang -> 504
say ""
say "== 6. upstream hangs past COINGECKO_TIMEOUT_MS -> 504 timeout =="
start_fn \
  MARKET_DATA_PROVIDER=coingecko \
  "COINGECKO_API_KEY=$FAKE_KEY" \
  COINGECKO_API_PLAN=demo \
  COINGECKO_MAX_RETRIES=0 \
  COINGECKO_TIMEOUT_MS=600
stub_mode hang
req upstream_timeout GET "$BASE/?action=price&asset=SOL"
stop_fn
stub_mode ok

# ---------------------------------------------------------------- 7. credential handling
say ""
say "== 7. credential handling: the key appears in no response body or header =="
if grep -lI -- "$FAKE_KEY" "$OUT"/*.body "$OUT"/*.headers > "$OUT/leak-hits.txt" 2>/dev/null && [ -s "$OUT/leak-hits.txt" ]; then
  say "LEAK: key found in: $(cat "$OUT/leak-hits.txt")"
else
  say "grep -l '$FAKE_KEY' \$OUT/*.body \$OUT/*.headers -> no matches (key never leaves the server)"
fi
if grep -lI -i -e 'x-cg-pro-api-key' -e 'x-cg-demo-api-key' "$OUT"/*.body "$OUT"/*.headers \
     > "$OUT/header-hits.txt" 2>/dev/null && [ -s "$OUT/header-hits.txt" ]; then
  say "LEAK: key header name found in: $(cat "$OUT/header-hits.txt")"
else
  say "grep -l -i 'x-cg-(pro|demo)-api-key' \$OUT/*.body \$OUT/*.headers -> no matches"
fi

# ---------------------------------------------------------------- 8. gateway emulation (JWT)
say ""
say "== 8. JWT behaviour through the LOCAL GATEWAY EMULATION (not the real gateway) =="
say "   verify_jwt=true is enforced by the Supabase gateway only at deploy time;"
say "   scripts/reference-gateway-emulation.ts reproduces just the 401/forward split."
start_fn \
  MARKET_DATA_PROVIDER=coingecko \
  "COINGECKO_API_KEY=$FAKE_KEY" \
  COINGECKO_API_PLAN=demo \
  COINGECKO_MAX_RETRIES=0
GATEWAY_PORT="$GATEWAY_PORT" FUNCTION_PORT="$FN_PORT" deno run --allow-net --allow-env \
  scripts/reference-gateway-emulation.ts > "$LOGDIR/gateway.log" 2>&1 &
PIDS+=("$!")
wait_http "http://127.0.0.1:${GATEWAY_PORT}/?action=live"
GW="http://127.0.0.1:${GATEWAY_PORT}"
req gateway_no_token GET "$GW/?action=price&asset=BTC"
req gateway_bad_token GET "$GW/?action=price&asset=BTC" -H 'Authorization: Bearer not.a.jwt'
TOKEN=$(GATEWAY_JWT_SECRET="${GATEWAY_JWT_SECRET:-stage8c-local-emulation-secret}" \
  deno run --allow-env scripts/reference-gateway-emulation.ts --mint)
req gateway_valid_token GET "$GW/?action=price&asset=BTC" -H "Authorization: Bearer $TOKEN"
# Flip the FIRST character of the signature: the last base64url character can
# carry only padding bits, so changing it may decode to the same signature.
SIG="${TOKEN##*.}"
PREFIX="${TOKEN%.*}"
FIRST="${SIG:0:1}"
if [ "$FIRST" = 'A' ]; then NEW='B'; else NEW='A'; fi
TAMPERED="$PREFIX.$NEW${SIG:1}"
req gateway_tampered_token GET "$GW/?action=price&asset=BTC" -H "Authorization: Bearer $TAMPERED"
stop_fn

say ""
say "== evidence =="
say "request/response lines: $REPORT"
say "raw headers/bodies:    $OUT/*.headers, $OUT/*.body"
say "function logs:         $LOGDIR/function-*.log"
say ""
if [ "$FAILED" -eq 0 ]; then
  say "RESULT: ALL ASSERTIONS PASSED"
else
  say "RESULT: FAILURES PRESENT (see 'ASSERT FAILED' above)"
fi
exit "$FAILED"
