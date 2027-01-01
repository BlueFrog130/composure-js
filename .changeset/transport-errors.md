---
"composurejs": minor
---

A REST request that fails on the network throws `TransportError`, with the route template, the runtime's code and its message, so an error you log never holds the request's URL or the Interaction token. It replaces the runtime's own error (`TypeError: fetch failed`) and whatever a custom Transport throws: check `error.code` instead of `error.cause.code`.
