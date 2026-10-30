# Historical July 2026 acceptance evidence

These timestamped JSON files record runs from 2026-07-20 against the then-current
A26 demo. They are not current performance results or current release acceptance.
The four `*-latest.json` copies were byte-identical to retained timestamped files
and have been removed from source control.

The old full-workspace `restart-baseline.json` was tied to a particular demo
database and fixed artifact IDs. It is no longer an input to any current script.
Its historical bytes remain available in Git at
`3c03350:artifacts/a24-acceptance/restart-baseline.json`; new comparisons must
create a fresh baseline with explicitly selected identities.

Manual checkpoint/recovery results now go under ignored
`output/a26-acceptance/`. The independently maintained renderer benchmark writes
to `output/performance/canvas/` and remains part of project validation. See the
[evidence lifecycle and restart instructions](../../docs/EVIDENCE.md) for scope,
reproduction, and current verification entry points.
