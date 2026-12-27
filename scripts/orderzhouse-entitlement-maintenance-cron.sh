#!/usr/bin/env bash
# Daily entitlement maintenance — wrapper around backend/scripts/entitlementMaintenance.js, run inside the
# backend container. Owner approval 2026-12-27: expired memberships, then ended bid-credit records.
# The only scheduler of this job: the in-process timer and the internal HTTP endpoints stay off.
#
# VPS install: /etc/cron.d/orderzhouse-entitlement-maintenance
#   MAILTO=""
#   45 2 * * * root bash /root/Orderz_House/scripts/orderzhouse-entitlement-maintenance-cron.sh >/dev/null 2>&1
# Results: /var/log/orderzhouse/entitlement-maintenance.log ; journalctl -t orderzhouse-entitlement-maintenance
# Exit: 0 done or already running, 1 failed, 2 a membership failed (bid credits skipped), 3 container not running.
# Stop it: remove the cron file.
set -uo pipefail
C=orderzhouse-backend
TAG=orderzhouse-entitlement-maintenance
LOG=/var/log/orderzhouse/entitlement-maintenance.log
install -d -m 750 /var/log/orderzhouse
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$LOG"; chmod 640 "$LOG"; }

exec 9>/run/orderzhouse-entitlement-maintenance.lock
if ! flock -n 9; then log "SKIP another run is active"; exit 0; fi
if [ "$(docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null)" != "true" ]; then
  log "FAIL container not running"; logger -t "$TAG" -p user.err "container not running"; exit 3
fi
OUT=$(timeout 900 docker exec "$C" node --no-warnings scripts/entitlementMaintenance.js --commit 2>&1 </dev/null)
CODE=$?
log "exit=$CODE $(printf '%s' "$OUT" | tail -n 5 | tr '\n' ' ')"
if [ "$CODE" -eq 0 ]; then logger -t "$TAG" "ok"; else logger -t "$TAG" -p user.err "failed exit=$CODE, see $LOG"; fi
[ "$CODE" -le 2 ] || CODE=1
exit "$CODE"
