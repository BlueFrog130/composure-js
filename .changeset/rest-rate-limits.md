---
"composurejs": minor
---

Parallel REST requests no longer run into rate limits: requests in flight count against their bucket, and the rest wait their turn, in order. The first request to a bucket goes alone, to learn the limit. A global rate limit now pauses all of a client's requests. `maxRateLimitWait` bounds each wait for a window to end, so a large burst takes several windows instead of failing.

The request timeout now covers the response's body too.
