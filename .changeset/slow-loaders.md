---
"composurejs": minor
---

Cover a slow `data` loader with Auto Defer, so the first Command after a cold start is answered: Bot Data now loads after the request is verified, as part of the work that is deferred. A Ping and requests that are not from Discord no longer run it, and a request without signature headers runs no loader at all.

- When `data` fails, the user sees "Something went wrong." instead of "The application did not respond". A Webhook Event is still answered 500, which makes Discord send it again.
- A loader that takes longer than the new `loadTimeout` option (default 10 seconds) fails and is run again by the next request, instead of hanging every request.
- `handleInteraction` accepts loaders: `credentials` as a function, and `loadData` in place of `data`. Passing values works as before.
