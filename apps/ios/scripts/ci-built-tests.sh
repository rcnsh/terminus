#!/usr/bin/env bash
set -euo pipefail
into=$1
jobs="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100"
for _ in $(seq 1 240); do
  if gh run download "$GITHUB_RUN_ID" --repo "$GITHUB_REPOSITORY" --name ios-unit-tests --dir "$into" 2>/dev/null; then
    tar -xf "$into/tests.tar.gz" -C "$into"
    exit 0
  fi
  ended=$(gh api "$jobs" --jq '.jobs[] | select(.name | endswith("ios-unit-build")) | .conclusion // empty' || true)
  case "$ended" in
    failure | cancelled | timed_out)
      echo "the tests did not build: see ios-unit-build"
      exit 1
      ;;
  esac
  sleep 5
done
echo "no built tests after 20 minutes"
exit 1
