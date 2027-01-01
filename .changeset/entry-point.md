---
"composurejs": minor
---

Support [Activities](https://discord.com/developers/docs/activities/overview): `entryPoint({ name, description, handler })` defines the Command that opens an app's Activity from the App Launcher, answered by your handler or, with `handler: "discord"`, by Discord. `c.launchActivity()` launches the Activity from any Command, click or modal submit. `composurejs/testing` has `entryPoint(name)`.
