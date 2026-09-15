# canvas

## Product versions

Canvas starts at **1.0.0** and shows its version beside the Canvas name in the
home sidebar. The root `package.json` is the version source; Web and desktop
package versions are kept in sync.

New releases are prepared automatically when changes reach `main`. The
**Prepare Canvas release** workflow compares the version with the main commit
before that push. If unchanged, it increments patch; if the push already contains
a higher version, it keeps that version. Lower or inconsistent versions fail.
The workflow creates a preparation commit containing the three synchronized
versions, records the source and baseline commits, and explicitly starts CI for
that commit. A separate job waits for that exact CI run to succeed, then starts
Deploy Canvas if the prepared commit is still current. Waiting does not hold
the version-preparation lock. A manually bumped version needs only an empty
preparation commit.

Ordinary releases need no manual version command. To select a stage or milestone
version, include the corresponding version change in the PR:

| Release | Command | Example |
| --- | --- | --- |
| Ordinary release | Automatic patch (or explicit `pnpm version:patch`) | `1.0.0` → `1.0.1` → `1.0.2` |
| Stage release | `pnpm version:minor` | `1.0.9` → `1.1.0` |
| Milestone release | `pnpm version:major` | `1.4.2` → `2.0.0` |

A minor release resets patch; a major release resets minor and patch. After
`1.0.9`, an ordinary release becomes `1.0.10`. Retrying the preparation workflow
reuses its already-pushed version commit. CI reruns, deployment retries, and
rollbacks reuse the release's existing version.

`pnpm version:check` still checks format and consistency for local work and PRs.
Main CI additionally requires a valid prepared version commit and the exact SHA
requested by the preparation workflow before starting its parallel checks and
image builds. Preparation has `contents: write` and `actions: write`; PR checks
retain read-only repository permissions. Non-fast-forward pushes never overwrite
another main update, and superseded releases do not deploy.

Successful main CI publishes the product version with its verified image
digests. Deployment checks that version against the source package and the
homepage's `canvas-version` meta tag, which uses the same root version as the
visible Canvas brand. A stale or missing version fails deployment verification
and follows the existing rollback path. The deployment summary reports version,
source commit, and revision.

For retries, rerun the failed **Prepare Canvas release** run (including its CI
wait/deployment job), or select a successful CI run in **Deploy Canvas**. A new
manual CI run on main requires `expected_source_sha`
to match the prepared main commit. Desktop tags must match the product version:
`desktop-v1.0.0` on Windows and `desktop-mac-v1.0.0` on macOS.

New Web/Mobile Apps use native HTML/CSS/JavaScript with source editing, sandboxed
preview and source exports. See [docs/HTML_APPS.md](docs/HTML_APPS.md).

Web/Mobile prototype examples, design standards, responsive interactions and
verification are documented in [docs/WEB_MOBILE_PROTOTYPES.md](docs/WEB_MOBILE_PROTOTYPES.md).

Google account authentication and production configuration are documented in
[docs/GOOGLE_AUTH.md](docs/GOOGLE_AUTH.md).

Authenticated outbound automation, signing, verification, and retry behavior are
documented in [docs/WEBHOOKS.md](docs/WEBHOOKS.md).

Azure infrastructure, OIDC deployment, secret bootstrap, verification, rollback,
and owner actions are documented in [infra/azure/README.md](infra/azure/README.md).

For the illustrated Cloudflare DNS, Azure custom domain/HTTPS, and Google callback
setup guide in Chinese, see
[docs/CUSTOM_DOMAIN_CLOUDFLARE_AZURE.zh-CN.md](docs/CUSTOM_DOMAIN_CLOUDFLARE_AZURE.zh-CN.md).
