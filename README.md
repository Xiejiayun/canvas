# canvas

## Product versions

Canvas starts at **1.0.0** and shows its version beside the Canvas name in the
home sidebar. The root `package.json` is the version source; Web and desktop
package versions are kept in sync.

Before each new release, run exactly one command and commit the three updated
`package.json` files with the release changes:

| Release | Command | Example |
| --- | --- | --- |
| Ordinary release | `pnpm version:patch` | `1.0.0` → `1.0.1` → `1.0.2` |
| Stage release | `pnpm version:minor` | `1.0.9` → `1.1.0` |
| Milestone release | `pnpm version:major` | `1.4.2` → `2.0.0` |

The initial release uses `1.0.0` without a bump. A minor release resets the patch
number; a major release resets both minor and patch. Rebuilding, retrying, or
rolling back a release uses that release's existing version. After `1.0.9`, an
ordinary release becomes `1.0.10`.

`pnpm version:check` rejects invalid or inconsistent versions and runs at the
start of `pnpm verify`, including the existing CI and deployment workflows.
Version commands only prepare the version files; follow the existing release
workflow to publish. Web deployments still run when changes reach `main`, so
include the version bump with each new release. Desktop tags must match the
product version: `desktop-v1.0.0` on Windows and `desktop-mac-v1.0.0` on macOS.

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
