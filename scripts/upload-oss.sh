#!/usr/bin/env bash
set -euo pipefail

# Bound each ossutil process, including its own network retries and cleanup.
limit=${1:?Missing per-attempt timeout}
shift
attempts=3
for ((attempt = 1; attempt <= attempts; attempt++)); do
  echo "OSS upload attempt $attempt/$attempts (timeout $limit)"
  if timeout --kill-after=10s "$limit" ossutil cp "$@" \
      -c "${OSSUTIL_CONFIG:?Missing ossutil config}" --force --no-progress; then
    exit 0
  else
    result=$?
  fi

  case "$result" in
    124|137) reason="timed out after $limit" ;;
    *) reason="failed with exit code $result" ;;
  esac
  if ((attempt == attempts)); then
    echo "::error::OSS upload $reason on final attempt"
    exit "$result"
  fi
  delay=$((10 * attempt))
  echo "::warning::OSS upload $reason. Retrying in ${delay}s."
  sleep "$delay"
done
