# Setup is checked early: credentials before the tunnel, `composure doctor`, `composure endpoint`

Amends [ADR 0016](./0016-sync-cli.md) (two more commands, and what Sync says about a server the bot is not in), [ADR 0018](./0018-templates.md) (the generated README), [ADR 0025](./0025-no-build-target.md) (what `composure()` says when it is alone) and [ADR 0031](./0031-dev-loop-rebuilt.md) (the credentials stage).

A bot answers only when about seven things are right at once, in three places (env files, the Developer Portal, the platform), and each mistake used to show up far from its cause: a public key of another application as Discord's 400 on the endpoint, after the tunnel; a token's as nothing at all. So each is now checked where it is first known, with the fix in the message.

**In `vite dev`** the first stage is `credentials`. With a token and `dev.application` it reads the token's application, once for dev Sync, this check and Repoint. A rejected token, or a `DISCORD_PUBLIC_KEY` that is not that application's, fails the stage before any tunnel opens, and the message names where each of the two is set (a file, or the environment), because the usual cause is one of them coming from somewhere unexpected. A wrong key is never replaced by the right one: the developer believes something false about their setup, and production would repeat it. A missing key is different, since nothing contradicts it: `server()` serves the App with the application's key, passed through `composure()`'s plugin `api`. For a Worker the plugin has no way in, as `@cloudflare/vite-plugin` reads the variables itself, so the line to add is logged. Nothing is derived from, or compared with, an application that is not `dev.application`, and no env file is ever written. What the check compares is what the App will see: for a Worker (a Wrangler config, no `server()`) that is `.dev.vars` alone when it exists, else `.env.local`, and never the shell. Both surprises are warned about.

**`composure doctor`** runs the same checks and the rest on demand: env files, token, key, server access (by asking for the server's Commands, as Sync does), the endpoint, and loading the App. It is read-only, goes on after a problem so one run shows them all, and exits 1 when there is one. It takes `--mode` with Sync's default, production, because that is the setup nothing else checks. A deployed Worker's secrets cannot be read back, so there a missing local key is a warning that shows the value it must have. Public keys are printed, as they are public; the token never is, nor is a malformed key, which may be the token pasted in the wrong place.

**`composure endpoint <url>`** sets the Interactions Endpoint URL, the one step of a first deploy that had no command. It changes a live application, so like Sync it shows what it will do (the application's name, the old and the new URL), asks, and needs `--yes` without a terminal. When Discord refuses the URL, the message has the public key the bot must answer with.

Discord's `50001 Missing Access` on a server's Commands became an error of Sync that says so and links to add the bot to that server. The link asks for `bot` and `applications.commands`, with no permissions: what a bot may do is its author's choice.

`composure()` with no other plugin fails `vite build` and warns in `vite dev`, naming `server()` and `cloudflare()`. It looks only for its own name among the config's plugins, so 0025 stands: any other plugin may be the one that builds the bot, and a config that sets its own input is left alone. `server()` fails the build when the App's module is missing or does not export the App, which used to build and then crash on start.

The generated README is the checklist from nothing to an answering `/ping`, in the commands of the package manager that ran the starter. Scripts are always written with `run`, since `pnpm deploy`, `bun test` and `bun build` are commands of their own. A test checks each command in it against the generated `package.json` and the CLI.

Rejected:
- Writing a derived key into `.env.local`: a tool should not edit the file holding someone's secrets.
- Passing a Worker the key with `CLOUDFLARE_INCLUDE_PROCESS_ENV`, which hands it the developer's whole environment.
- `doctor` sending the endpoint a request of its own: Discord verified it when it was set, and a failure from here would not say what Discord sees.
- `doctor --fix`: every fix is either a secret only the developer has or a change to a live application, which has its own command.
- Setting the endpoint from `composure sync`: it runs in every deploy, the endpoint changes once.
