---
"@composurejs/vite": minor
"composurejs": minor
---

The Handler Lock now catches a button's id going to another handler. Adding, removing or reordering handlers in a component could give a generated id to a different handler, so buttons in old messages would run that one. `composure.handlers.json` now records a fingerprint of each handler: `vite build` fails in CI when an id changes hands, warns locally, and prints the fix.

- `named("_gSRbP8h", ..)` accepts a generated id the lock lists, so a handler that moved keeps its old buttons working.
- Run `vite build` once and commit the updated `composure.handlers.json`. Until then CI warns that it has no fingerprints. Ids do not change.
- A handler id used in two files now fails the build instead of the bot's start.
- Importing a module's source (`./counter.tsx?raw`) no longer drops its handlers from the lock.
