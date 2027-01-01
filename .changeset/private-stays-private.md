---
"composurejs": minor
---

Keep private answers private, however they are written and delivered. `<Message ephemeral>` returned from a public `c.defer` is now the same error as `c.ephemeral(..)`, and the REST functions refuse an ephemeral message they would send publicly (`createMessage`, or editing a message that is not ephemeral). An Error Renderer that returns an ephemeral message after a public `c.defer` is shown privately instead of in the public reply. An ephemeral View can now re-render itself from its own click.
