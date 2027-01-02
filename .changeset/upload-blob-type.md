---
"composurejs": patch
---

`upload(name, blob, { contentType })` uses `contentType` for a `Blob` too, instead of the Blob's own type.
