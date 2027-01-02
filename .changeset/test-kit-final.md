---
"composurejs": minor
---

`composurejs/testing`:

- `await res.final()` runs the Background Work and returns the message the user sees last (the edited original, a follow-up, or the clicked message), so its buttons and selects can be clicked. `await res.messages()` returns all of them.
- `res.submit()` sends every input of the modal, as Discord does: one left out has its prefilled value or is empty, and the handler gets it under its name. Values keep their input's type, so ids for user, role and channel Fields arrive resolved.
- `.permissions(..)` on every builder sets what the member may do, and `.appPermissions(..)` takes several flags.
- `sendEvent` uses the Transport you pass, and `settle()` works with one too.
- A click carries the message's id, text and embeds, not only its components.
