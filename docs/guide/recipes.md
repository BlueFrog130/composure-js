---
title: "Discord bot recipes: pagination, confirmation, files, polls"
description: "Working code for common Discord bot messages: pages with previous and next buttons, a confirmation that expires, several files, embeds, polls and Activities."
---

# Messages and buttons

Each recipe is complete: copy it, and replace the `declare`d functions with your own. [Storage and cooldowns](./storage) has the ones that need a database.

## Pagination

The page number travels in the buttons, so there is nothing to store and nothing expires:

```tsx twoslash
declare const scores: { count(): Promise<number>; list(offset: number, limit: number): Promise<{ name: string; points: number }[]> }
// ---cut---
import { Button, command, Container, Row, Text } from "composurejs"

const PER_PAGE = 10

const Arrow = ({ to, pages, owner, label }: { to: number; pages: number; owner: string; label: string }) => (
  <Button
    disabled={to < 0 || to >= pages}
    onClick={(c) => (c.user.id === owner ? <Leaderboard page={to} owner={owner} /> : c.ephemeral("Run /leaderboard to browse it yourself."))}
  >
    {label}
  </Button>
)

const Leaderboard = async ({ page, owner }: { page: number; owner: string }) => {
  const pages = Math.max(1, Math.ceil((await scores.count()) / PER_PAGE))
  const at = Math.min(page, pages - 1) // the list may have shrunk since the button was sent
  const rows = await scores.list(at * PER_PAGE, PER_PAGE)
  return (
    <Container>
      <Text>## Leaderboard</Text>
      <Text>{rows.map((r, i) => `${at * PER_PAGE + i + 1}. ${r.name}: ${r.points}`).join("\n") || "Nobody yet."}</Text>
      <Row>
        <Arrow to={at - 1} pages={pages} owner={owner} label="Previous" />
        <Arrow to={at + 1} pages={pages} owner={owner} label="Next" />
      </Row>
      <Text>
        -# Page {at + 1} of {pages}
      </Text>
    </Container>
  )
}

export const leaderboard = command({
  name: "leaderboard",
  description: "Who has the most points",
  handler: (c) => <Leaderboard page={0} owner={c.user.id} />,
})
```

Without the `owner` check anyone in the channel can turn the page for everyone. Answering with `c.ephemeral(<Leaderboard .. />)` makes the check unnecessary, since only that user sees the buttons.

For a list that changes quickly, carry the last row's id instead of a page number and list what comes after it. Rows then don't repeat or go missing between pages.

## Confirmation

Ask in a message only the user can see, and do the work in the button:

```tsx twoslash
declare const tags: { remove(guild: string, name: string): Promise<boolean> }
// ---cut---
import { Button, command, Container, option, Permission, Row, Text } from "composurejs"

const MINUTE = 60_000

const ConfirmDelete = ({ name, asked }: { name: string; asked: number }) => (
  <Container accentColor={0xed4245}>
    <Text>Delete the tag `{name}`? This cannot be undone.</Text>
    <Row>
      <Button
        style="danger"
        onClick={async (c) => {
          if (Date.now() - asked > MINUTE) return <Text>That took a while. Run the command again.</Text>
          if (!c.can(Permission.ManageMessages)) return <Text>You can no longer delete tags.</Text>
          const removed = await tags.remove(c.guildId!, name)
          return <Text>{removed ? `Deleted \`${name}\`.` : `\`${name}\` was already gone.`}</Text>
        }}
      >
        Delete
      </Button>
      <Button onClick={() => <Text>Nothing was deleted.</Text>}>Keep it</Button>
    </Row>
  </Container>
)

export const deleteTag = command({
  name: "delete-tag",
  description: "Delete a tag",
  contexts: ["guild"],
  defaultMemberPermissions: Permission.ManageMessages,
  options: { name: option.string("Which tag", { maxLength: 32 }) },
  handler: (c, { name }) => c.ephemeral(<ConfirmDelete name={name} asked={Date.now()} />),
})
```

- `asked` travels in the button and makes it expire. Nothing else does: a button works for as long as its message exists.
- Check again in the button. The member may have lost the permission since.
- A double click runs the handler twice, possibly at the same moment. `tags.remove` must be safe to run twice and say which run did it, as a `DELETE` that returns the number of rows does. For work that isn't naturally so, see [doing something once](./storage#doing-something-once).
- `name` must fit in the button's `custom_id` with everything else, hence `maxLength`. For longer names, carry an id.

## Several files

A message takes up to 10 files. Show images in a `<Gallery>`, and offer anything as a download with `<File>`:

```tsx twoslash
declare function drawChart(kind: string): Promise<Uint8Array>
declare function exportCsv(): Promise<string>
// ---cut---
import { command, File, Gallery, Item, Text, upload } from "composurejs"

export const stats = command({
  name: "stats",
  description: "Charts and the numbers behind them",
  handler: (c) =>
    c.defer(async () => {
      const [joins, messages, csv] = await Promise.all([drawChart("joins"), drawChart("messages"), exportCsv()])
      return (
        <>
          <Text>## This week</Text>
          <Gallery>
            <Item src={upload("joins.png", joins, { contentType: "image/png" })} description="Members joining per day" />
            <Item src={upload("messages.png", messages, { contentType: "image/png" })} description="Messages per day" />
          </Gallery>
          <File src={upload("stats.csv", csv, { contentType: "text/csv" })} />
        </>
      )
    }),
})
```

Each file needs a name of its own. `c.interaction.attachment_size_limit` is the largest file Discord takes here, in bytes.

To receive files, ask for them in a [Form](./views#forms):

```tsx twoslash
import { command, field, form, Modal } from "composurejs"
// ---cut---
const report = form({
  what: field.text({ label: "What happened?", paragraph: true }),
  screenshots: field.files({ label: "Screenshots", max: 5, types: ["image"] }).optional(),
})

export const bug = command({
  name: "bug",
  description: "Report a bug",
  handler: () => (
    <Modal
      title="Report a bug"
      form={report}
      onSubmit={(c, { what, screenshots }) =>
        c.defer(
          async () => {
            const images = await Promise.all(screenshots.map(async (s) => (await fetch(s.url)).arrayBuffer()))
            return `Thanks! Received ${what.length} characters and ${images.length} images.`
          },
          { ephemeral: true },
        )
      }
    />
  ),
})
```

Discord's links to the files expire, so download what you want to keep.

## Embeds

Components V2 replace embeds: a [`<Container>`](./components#layout) has the colored border, and holds images, buttons and selects as well.

| Embed | Components |
|---|---|
| `color` | `<Container accentColor={0x5865f2}>` |
| `title`, `description`, `footer` | `<Text>## Title</Text>`, `<Text>..</Text>`, `<Text>-# footer</Text>` |
| `fields` | `<Text>**Name**<br />value</Text>` |
| `thumbnail` | `<Section accessory={<Thumbnail src=".." />}>` |
| `image` | `<Gallery><Item src=".." /></Gallery>` |
| `timestamp` | `{timestamp(Date.now())}` in a `<Text>` |

When something you have already makes embeds, answer with the raw response:

```ts twoslash
import { command } from "composurejs"
// ---cut---
export const legacy = command({
  name: "legacy",
  description: "An embed",
  handler: () => ({ type: 4, data: { embeds: [{ title: "Hello", description: "From an embed", color: 0x5865f2 }] } }),
})
```

Discord doesn't take embeds and Components V2 in one message, so there is no tag for them. A click that answers with JSX turns such a message into Components V2, and its embeds are removed.

## Polls

A poll is a raw response too. It can't go in a message with Components V2:

```ts twoslash
import { command, option } from "composurejs"
// ---cut---
export const poll = command({
  name: "poll",
  description: "Ask the channel",
  options: { question: option.string("Question", { maxLength: 300 }) },
  handler: (c, { question }) => ({
    type: 4,
    data: {
      poll: {
        question: { text: question },
        answers: [{ poll_media: { text: "Yes" } }, { poll_media: { text: "No" } }],
        duration: 24, // hours
        allow_multiselect: false,
        layout_type: 1,
      },
    },
  }),
})
```

Votes arrive only over the gateway, so the bot isn't told about them. Read the results when you need them with `getMessage(c.bot, channelId, messageId)`, which has `poll.results`, list who voted with `getPollVoters`, or end the poll early with `endPoll`.

When each vote should do something, such as give a role, use buttons and [store the votes](./storage#d1) yourself.

## Launching an Activity

An app with Activities enabled can open its [Activity](./commands#activities) from any button:

```tsx twoslash
import { Button, command, Row, Text } from "composurejs"
// ---cut---
export const play = command({
  name: "play",
  description: "Start a game",
  handler: (c) => (
    <>
      <Text>{c.user.username} wants to play.</Text>
      <Row>
        <Button style="success" onClick={(c) => c.launchActivity()}>
          Join
        </Button>
      </Row>
    </>
  ),
})
```

It must be the first answer to the click. Look up whatever you need to decide before it quickly: after an [Auto Defer](./deferring#auto-defer) it can no longer launch.
