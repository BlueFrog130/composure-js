---
"composurejs": minor
---

`route()` and `request()` are typed from Discord's spec: a method, path, path parameter, query or body that isn't the operation's no longer compiles. The `RequestInit` type of `composurejs/rest` now takes the operation: `RequestInit<"create_message">`.
