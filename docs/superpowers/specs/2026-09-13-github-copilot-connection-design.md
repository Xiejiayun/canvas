# GitHub Copilot connection

Canvas Web users keep their existing Canvas identity and explicitly authorize a GitHub account to use their Copilot subscription. A separate connection preserves their existing OpenAI-compatible settings. Selecting a tested Copilot model uses the shared prototype-generation contract for editable Web, Mobile, and Diagram documents.

The Node backend hosts `@github/copilot-sdk` 1.0.13. Each operation uses the requesting actor's credential and an isolated runtime with no ambient tools. The only generation tool submits a document for the existing Canvas validator. SDK cleanup and timeout handling apply to every operation. Background research/image providers and desktop-local execution are outside this change.

OAuth starts with an authenticated, same-origin POST and uses state, an HttpOnly browser-binding cookie, PKCE, an actor-bound one-use database attempt, a ten-minute expiration, and the connection version captured at start. The callback remains `/api/auth/github-copilot/callback`; production uses the configured public HTTPS origin. GitHub account authorization is separate from Canvas Google login. Only fixed GitHub endpoints receive the app secret and user tokens.

Tokens are encrypted using the existing model-credential cipher and actor/tenant-specific Copilot associated data. Automatic refresh uses a separate credential revision and cannot recreate a disconnected connection. Public API responses expose authorization status, GitHub account label, selected model, settings version, and timeout, never credentials. The backend can use the authorized user credentials; encryption does not remove that trust boundary.

The UI provides Connect/Reconnect, model listing, a real inference probe, Save and select, switch back to OpenAI, and Disconnect. A callback returns only a bounded status code in the URL. Error responses and logs omit GitHub response bodies, codes, tokens, and secrets.

Acceptance: existing OpenAI settings and stored Canvas documents remain valid; OAuth state cannot be replayed or transferred to another actor; model selection requires successful inference; generated documents pass existing validation; timeouts and disconnect races release resources without restoring credentials. Actual GitHub browser authorization and production deployment must be reported separately from mock-backed tests.

Delivery includes a pull request targeting main and automatic deployment after a push to main. Use a dedicated branch-bound OIDC managed identity with roles scoped to the existing Canvas app and ACR. Update the existing application template while retaining manually configured volumes, domains, and identities. The unrelated Supabase infrastructure migration remains outside this pull request. Production rollout validates exact revision readiness and routes and restores the previous template on failure.
