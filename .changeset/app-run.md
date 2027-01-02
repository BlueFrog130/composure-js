---
"composurejs": minor
---

Add `app.run(env, platform, fn)` for work outside a request, such as a cron trigger or a timer. `fn` gets the `c` Webhook Events get (`c.env`, `c.data`, `c.bot`, `c.log`, `c.waitUntil`), with the App's Logger, Transport, Credentials and Bot Data. A failure is logged once and rejects. In tests, `runApp(app, fn)` from `composurejs/testing` runs it without reaching Discord.
