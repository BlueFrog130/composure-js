---
"composurejs": patch
---

REST calls throw when a path parameter is empty, `.` or `..`, instead of sending the request to another endpoint.
