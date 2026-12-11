# Production plugin catalog

The public catalog repository owns approved release receipts, the TUF public root and the
publisher workflow. The signed origin is `plugins.atd.best`. The Vercel mirror routes to a
separate GitHub Pages deployment containing the same signed bytes. Atd pins the public
root and uses these two origins by default. Catalog installs and updates use the same
signed source. A development service uses its local website catalog when present at
startup. Explicit catalog overrides are available for testing.

## Signing and review

The offline root signer stays outside CI. Its encrypted backup lives in the ignored local
catalog key directory and can be recovered with its dedicated macOS Keychain entry. Back it
up separately before shipping the public trust root with Atd. Never put the root private
key, the backup password or platform credentials in the public registry, source tree or
release artifacts.

The `catalog-production` environment exposes the targets, snapshot and timestamp signers
only after approval by the catalog maintainer. It accepts only `main`, with admin bypass
disabled and changes to `main` going through pull requests. The `catalog-renewal` environment
accepts only `main` and receives just the timestamp signer. It renews every six hours once
`CATALOG_ACTIVE` is `true`. A fresh timestamp lives for three days. Renewal verifies the
signed targets and snapshot and requests an approved republish before they expire.

Set `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` directly in each GitHub environment using
bucket-scoped Object Read & Write credentials for `atd-plugin-catalog`. Use separate tokens
so each environment can be revoked independently. The R2 account ID is stored in the
environments. The public paths have no credentials and immutable objects are cacheable.
On Cloudflare, disable Browser Integrity Check for `GET` and `HEAD` under `/metadata/`
and `/targets/` on `plugins.atd.best` so the publisher and other non-browser clients can
read the signed objects.
Pull request checks lint the release workflow and probe the public origin with the
publisher's HTTP client. Production repeats that probe before loading signing keys.

## Migrate the existing market

The migration generator freezes exactly 338 existing entries, with each artifact pinned to
the same Atd source commit and its archive checksum. It produces six cumulative batches
of 60, 120, 180, 240, 300 and 338 entries. Existing bundle versions, origin notices, and
marketplace copy are carried through. Use the current bundle bytes for the bootstrap
instead of substituting fresh packages from upstream.

```sh
pnpm --filter @atd/plugin-kit build
node ops/plugin-catalog/freeze-migration.mjs --output tmp/official-plugin-migration
```

Uploader input is an unsigned archive asset identified by a checked-in receipt. The
registry workflow validates the archive digest, member paths, full active count and each
package digest before signing. It requires the preceding batch's active count, uploads only
missing immutable objects, and deploys the mirror. After checking both public copies, it
advances R2 `timestamp.json` with an ETag precondition.

Dispatch the registry's **Publish signed plugin catalog** workflow with `operation=publish`,
the approved receipt name and a batch number. Review the job in the protected environment.
After the first batch, dispatch `operation=renew` once and verify that the timestamp version
advances while the snapshot remains unchanged. Enable `CATALOG_ACTIVE` once this succeeds.
Verify each published index and its active count before dispatching the next batch.

If staging completed but promotion failed, rerun the same GitHub run. Its signing time is
bound to the original run so immutable staged bytes can be reused. Never overwrite a
versioned TUF object to recover a failed release.
