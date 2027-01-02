# Work outside a request runs through the App

A cron trigger or a timer has no request, so bots built their own Bot Client for it, without the App's Logger, Transport, rate limit options, Credentials loader or cached Bot Data. `app.run(env, platform, fn)` runs `fn` with the Context Webhook Events get (`EventContext`), made from the same cached loaders requests use, and resolves to what `fn` returns. It takes env and platform in `app.fetch`'s order, so a Workers `scheduled` handler passes its own arguments on. Nothing that belongs to an Interaction is on that Context, and Middleware and the Error Renderer do not run: both are about answering one.

- **A failure is logged once and rejects**, loaders' included. Swallowing it, as an Event Handler's is, would show a failed cron run as a success; rejecting without the log would leave a `setInterval` with an error nobody formats. A caller that does not care adds `.catch(() => {})`.
- **Background Work is waited for when the platform has no `waitUntil`.** No answer is due in 3 seconds, so unlike for a request there is nothing to gain from returning early, and a script that exits after `await app.run(..)` loses nothing.
- **Tests use `runApp(app, fn, options)`** from `composurejs/testing`, as `answer` stands in for `app.fetch`: the App is usually a module's constant without a mock Transport, and a test must never reach Discord.

Rejected: `app.scheduled`, a handler listed on the App as Webhook Events are, since platforms disagree on what a schedule is and composurejs would have to own cron expressions; a public `app.context(env)`, which leaves logging failures and waiting for Background Work to every caller.

The test kit follows what Background Work sends the same way Discord does: `res.final()` and `res.messages()` apply the edits, follow-ups and deletions recorded for one answer to what it showed, and return them as responses to click. They are methods next to `settle()`, which keeps returning the requests. They apply only what Discord accepted (a scripted 400 changes nothing) but do not judge the requests themselves: a fake Discord with its own rules would have to keep up with the real one.
