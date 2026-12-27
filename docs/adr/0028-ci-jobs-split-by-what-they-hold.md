# Separate CI jobs by what they can access

A package or Gradle plugin can affect later steps in its job. Keep it
away from feed secrets and push tokens. Combining jobs or retaining
checkout credentials would give every dependency that access.

## Data and dependencies

Pass files between jobs as artefacts. Verify against hashes from the
producing job’s outputs so another job cannot substitute its files.

| Workflow | Reads or generates | Verifies and publishes |
| --- | --- | --- |
| [Weekly scrape](../../.github/workflows/scrape.yml) | Standard-library Python with NUS, DataMall and scrape credentials. Compare data before installing dependencies. | Test with npm without secrets. Commit only on a pass, without npm. A separate curl job holds only `HC_SCRAPE_URL`. |
| [Android dependencies](../../.github/workflows/android-deps.yml) | Gradle runs new plugin code with a read-only token. | No Gradle. Keep the branch’s checker aside before downloading. Allow only the four dependency files, unchanged known hashes, verified new checksums and complete `aapt2` jars. |

Only Dependabot pushes start dependency updates. `DEPS_TOKEN` is a
Dependabot secret with Contents read/write for this repository alone.
Its owner's push does not start another run.

## Push the tested commit

1. Set `persist-credentials: false`. Fingerprint `.git/config` after
   checkout and compare before pushing to detect changed destinations,
   proxies or filters.
2. Disable hooks and global and system git configuration. Supply the token
   through `http.extraheader` for the push alone.
3. Fast-forward by commit hash. If the branch moved, rerun or let the newer
   push take over. Rebasing would publish untested code under new data.

## Other trust boundaries

- [Map tiles](../../.github/workflows/map-tiles.yml) use a reviewer-gated
  `release` environment. Build and verify the map before passing the R2
  token to the upload step. These steps share a job.
- Probe workflows split input into arguments. Accept only plain stop or
  service codes, with no options or globs. Validate again after `--`.
- [Android](../../.github/workflows/android.yml) and
  [Apple](../../.github/workflows/apple.yml) builds may reuse a pass
  keyed by input hash. Any job on a branch can write a cache entry.
  Trust the same branch, `main` or a human’s in-repo PR. A bot or fork
  cannot establish a pass for other branches.
  On `main`, Android trusts only `main`, whose runs write the Gradle cache.
