# Signed plugin catalog pilot

The pilot covers two Git submissions. `safe-commands` uses the current Atd bundle and a
test-only version bump to 1.0.1. `superpowers` uses Jesse Vincent's original MIT-licensed
4.3.0 and 4.3.1 releases at pinned commits. The Claude adapter reports that it skips the
upstream hooks. Inspect that diagnostic as part of the package review.

The pilot feed is enabled per service launch with `ATD_PLUGIN_CATALOG_TUF_URL`,
`ATD_PLUGIN_CATALOG_TUF_ROOT` (path to the independently supplied public root JSON), and
the optional `ATD_PLUGIN_CATALOG_TUF_MIRROR_URL`. The service uses the same repository for
listing, preview, update and confirmation. Confirmation refreshes the signed index and
requires the package reviewed in preview to still be current. Unlisting a plugin stops
new installs and updates. Installed revisions remain under the user's control.

## Reproduce

From the Atd checkout, build the installer and the service, then use Node 24 and `uv`.
The verification uses temporary profiles and a loopback repository. `--output` is
optional and must name a new directory. It exports the public signed snapshots, public
root, review evidence and first-party test Git bundle. Signing keys are generated in a
temporary directory and are discarded after the run.

```sh
pnpm --filter @atd/plugin-kit build
pnpm --filter @atd/agent-service build
node ops/plugin-catalog/pilot.mjs --output tmp/plugin-catalog-pilot
```

The four snapshots contain the original versions, the updated versions, the first-party
plugin alone, and an empty catalog. The pilot checks the actual installer and service API,
including a stale preview at confirmation, withdrawal, mirror failover, replayed metadata,
and altered catalog bytes.

## Review and sign another pilot submission

Put the fixed GitHub repository URL, full commit, optional bundle subdirectory, plugin
ID, manifest version, maintainer, license, category, setup kind, layer, update date, and
localized title and summary in the submission JSON. See the examples exported under
`reviews/`. The validator clones the pinned input and uses the installer to normalize
the bundle and build its review. It does not run plugin code or dependency scripts.

```sh
node ops/plugin-catalog/submission.mjs prepare --input submission.json --output candidate
node ops/plugin-catalog/submission.mjs assemble --input approvals.json --output snapshot
uv run --python 3.12 ops/plugin-catalog/sign.py sign keys --repo snapshot --version 1
```

Give the reviewer `review.json`, including the archive digest and any skipped upstream
features. An approval records `id`, `version`, `directory` and `reviewSha512` for the
exact candidate. `approvals.json` is an array of the approved active catalog entries.
To remove a version, omit it from the next release, retain the existing immutable
objects, and pass the prior signed snapshot with `--previous`. Publish only the `metadata/`
and `targets/` directories. Keep credentials separate from PR validation and signing
material outside Git and web build outputs.

## Hosted validation

The `hosted-pilot.mjs` driver publishes the four snapshots in order to the dedicated
trial R2 bucket and runs the service API over HTTPS. It requires the workspace Wrangler
login with access to that bucket. The publisher verifies every immutable object before
writing `timestamp.json`, keeps prior objects and rejects jumps or decreases in metadata
version. Run it once against an empty trial feed. There is one publisher during the pilot.

```sh
node ops/plugin-catalog/hosted-pilot.mjs --snapshots tmp/plugin-catalog-pilot
```

Mirror the same signed files in a separate Vercel project. Retain immutable targets and
keep `timestamp.json` uncached or short-lived so updates and removals propagate. A mirror
uses the same pinned root and trusted version history. Production rollout needs durable
signing roles and timestamp renewal, protected review and publishing jobs, and the
account budget guard to cover the chosen public R2 endpoint. The pilot root is for testing.

- [The Update Framework specification](https://theupdateframework.github.io/specification/latest/)
- [Cloudflare R2 cache and custom domains](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/)
