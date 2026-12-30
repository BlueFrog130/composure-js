---
layout: page
title: "composurejs: Discord bots in TypeScript and JSX"
titleTemplate: false
description: composurejs is a web framework for Discord. Write commands, messages and click handlers in TypeScript and JSX, and deploy to Cloudflare Workers, Node or Bun.
---

<div class="vp-doc home">

<header class="hero">
<h1>Discord bots in JSX</h1>
<p>composurejs is a web framework for Discord. Return JSX from a command, put the click handler on the button, and deploy to Cloudflare Workers, Node or Bun.</p>
<div class="hero-actions"><a class="action" href="./guide/getting-started">Get started</a><CreateCommand /></div>
</header>

<section class="panel" aria-label="A counter bot and the message it sends">
<div class="panel-code">

```tsx twoslash
import { App, Button, command, Container, Row, Text } from "composurejs"

const Counter = ({ count }: { count: number }) => (
  <Container accentColor={0x57f287}>
    <Text>## Count: {count}</Text>
    <Row>
      {[1, 5, 10].map((step) => (
        <Button onClick={() => <Counter count={count + step} />}>
          +{step}
        </Button>
      ))}
    </Row>
  </Container>
)

export const app = new App().command(
  command({
    name: "counter",
    description: "Count together",
    handler: () => <Counter count={0} />,
  }),
)
```

</div>
<CounterDemo />
</section>

<section class="split">
<div class="split-text">

## Options are typed from the command

Define the options once. Discord gets the definition, and your handler gets the values, with users and choices already resolved. `flavor` here is `"chocolate" | "oat"`, not `string`.

[Commands and options](./guide/commands)

<DiscordMessage command="cookie">Grace gets 3 oat cookies</DiscordMessage>

</div>
<div class="split-code">

```tsx twoslash
import { command, defineChoices, option } from "composurejs"

const Flavor = defineChoices({
  chocolate: "Chocolate chip",
  oat: "Oatmeal raisin",
})

export const cookie = command({
  name: "cookie",
  description: "Give someone a cookie",
  options: {
    user: option.user("Who gets it"),
    flavor: option.string("Flavor").choices(Flavor),
    count: option.integer("How many", { min: 1, max: 12 }),
  },
  handler: (c, { user, flavor, count }) => {
    //                 ^?


    return `${user.displayName} gets ${count} ${flavor} cookies`
  },
})
```

</div>
</section>

<section class="split flip">
<div class="split-text">

## Modals return parsed values

`form` describes the fields, `<Modal>` renders them, and `onSubmit` receives a string union and a number. When someone types something else, they are told what to fix and your handler doesn't run.

[Forms](./guide/views#forms)

<ReviewDemo />

</div>
<div class="split-code">

```tsx twoslash
import { command, defineChoices, field, form, Modal } from "composurejs"

const Mood = defineChoices({ great: "Great", fine: "Fine", meh: "Meh" })

const review = form({
  mood: field.radio(Mood, { label: "How is it going?" }),
  stars: field.integer({ label: "Stars", min: 1, max: 5 }),
})

export const reviewCommand = command({
  name: "review",
  description: "Leave a review",
  handler: () => (
    <Modal
      title="Review"
      form={review}
      onSubmit={(c, { mood, stars }) =>
        c.ephemeral(`${mood}, ${stars} stars`)}
    />
  ),
})
```

</div>
</section>

<section class="band">
<div class="band-inner">

## Find out why a message is broken

Discord allows five buttons in a row. Send six and it says the interaction failed, with no reason. composurejs checks every message as it renders and logs the rule it broke.

<div class="compare">
<div>

```tsx twoslash
import { Button, Row } from "composurejs"
// ---cut---
export const Seats = () => (
  <Row>
    {[1, 2, 3, 4, 5, 6].map((seat) => (
      <Button onClick={(c) => c.reply(`Seat ${seat}`)}>
        Seat {seat}
      </Button>
    ))}
  </Row>
)
```

</div>
<div class="outcomes">
<h3>Discord, if it were sent</h3>
<div class="failed">This interaction failed</div>
<h3>Your log, with composurejs</h3>

```txt
ERROR Handler failed command=seats
RenderError: A <Row> holds at most 5
<Button>s, this one has 6
```

</div>
</div>

The same check runs in tests, and a tag in the wrong place is also reported by `vite build` and [a lint rule](./guide/components#placement).

</div>
</section>

<section class="split">
<div class="split-text">

## Develop against real Discord

Give the Vite plugin a development application and a test server. `pnpm dev` opens a tunnel, points that application at your machine, and updates its commands each time you save.

[Local development](./guide/local-dev)

</div>
<div class="split-code">

::: code-group

```ts [Cloudflare Workers]
// vite.config.ts
import { cloudflare } from "@cloudflare/vite-plugin"
import composure from "@composurejs/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [
    composure({
      dev: {
        application: "1100146565504565411",
        guild: "798662131062931547",
      },
    }),
    cloudflare(),
  ],
})
```

```ts twoslash [Node and Bun]
// vite.config.ts
import composure, { server } from "@composurejs/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [
    composure({
      dev: {
        application: "1100146565504565411",
        guild: "798662131062931547",
      },
    }),
    server(),
  ],
})
```

:::

</div>
</section>

<section class="split limits">
<div class="split-text">

## What an HTTP bot can't do

</div>
<div>

Discord sends composurejs a request when someone uses a command, presses a button or submits a modal. There is no gateway connection, so a bot can't read ordinary messages, join voice or show as online. If you need those, use a gateway library such as [discord.js](https://discord.js.org).

composurejs is 0.x: it runs [its own bot](https://github.com/BlueFrog130/composure-js/tree/main/bots/composure) in production, but the API may still change between minor versions.

</div>
</section>

<section class="close">

## Make a bot

<div class="hero-actions"><a class="action" href="./guide/getting-started">Get started</a><CreateCommand /></div>

Questions go to the [Discord server](https://discord.com/invite/8rWjWtp3pG) or [GitHub issues](https://github.com/BlueFrog130/composure-js/issues).

</section>

</div>
