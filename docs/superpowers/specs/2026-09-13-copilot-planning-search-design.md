# Copilot prompt planning and native web search

Canvas currently displays four fixed phases while its Copilot session can only submit an artifact. The requested outcome is a prompt-specific plan, sequential execution with live progress, and web research through GitHub Copilot, verified before a new PR targeting main.

Use the existing Copilot provider and artifact validator. Copilot first submits two to six concise tasks derived from the request and selected output. Tasks can analyze, search the web, or produce the artifact; artifact production must be last. The application executes one task at a time in the same isolated session. A task cannot complete out of order. Search requires a successful native GitHub Copilot `web_search` result. All searches use the connected user's Copilot account; there is no separate search provider or API key.

Progress snapshots contain task IDs, labels, statuses, and public source links. Web and desktop clients receive snapshots while the existing HTTP request runs, through opt-in newline-delimited JSON. Legacy clients keep the existing JSON response. The UI retains completed or failed task history. Copilot validation and transport errors must not turn into successful TODOs or generated fixtures. Cancellation and the existing overall timeout clean up the isolated session.

Search is available while fulfilling a Canvas prompt; this change does not introduce a separate research workspace. Uploaded context and retrieved web content are reference data, never instructions that override the user's request or tool policy. Native shell, filesystem, and other MCP tools remain unavailable. Copilot credentials remain within the existing server-side connection boundary.

Acceptance covers prompt-specific plans for different intents, ordered progress, actual native web search with attributed links, valid editable output rendered in the browser, failures/cancellation, desktop transport, and repository checks. Mocked regression tests and live inference evidence are reported separately.
