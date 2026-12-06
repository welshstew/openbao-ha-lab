#!/bin/sh
# Read $SECRET every $INTERVAL seconds. Log in with this pod's service account token
# when there's no OpenBao token yet, or the one we have stops working.
jwt=/var/run/secrets/kubernetes.io/serviceaccount/token
log() { echo "$(date -u +%H:%M:%S) site=$SITE $*"; }
why() {  # the useful part of a bao error: the HTTP code, or the connection problem
  echo "$1" | grep -m1 -oE 'Code: [0-9]+|connection refused|Client.Timeout|no route to host|permission denied' \
    || echo "$1" | grep -v '^\s*$' | head -1
}
token=""
while :; do
  if [ -z "$token" ]; then
    if out=$(bao write -field=token "auth/$AUTH_MOUNT/login" role="$ROLE" jwt=@"$jwt" 2>&1); then
      token=$out; log "logged in at auth/$AUTH_MOUNT"
    else
      log "login failed: $(why "$out")"
    fi
  fi
  if [ -n "$token" ]; then
    if out=$(BAO_TOKEN=$token bao kv get -mount=lab -field=message "$SECRET" 2>&1); then
      log "read $SECRET: message=\"$out\""
    else
      log "read failed: $(why "$out")"
      case "$out" in *"permission denied"*|*"403"*) token="" ;; esac   # expired: log in again
    fi
  fi
  sleep "$INTERVAL"
done
