---
"composurejs": minor
---

Views that Discord refuses now throw when they render, with an error naming the tag and the rule, instead of "This interaction failed". Newly rejected:

- `accentColor` outside `0x000000`-`0xffffff`, and a component `id` that is not a whole number from 0 to 2147483647 or is used twice
- an `emoji` with neither a name nor an id, an id that is not digits, or a name over 32 characters
- `url` and `src` that are not full URLs (`example.com`, `/cat.png`), and a `src` over 2048 characters
- an empty `description` on `<Thumbnail>`, `<Item>` and `<Label>`
- `<FileUpload fileTypes>` other than `image`, `video`, `audio` or an extension with its dot, or more than 10
- `<RadioGroup>` with one option
- `minValues` above 1 without a `maxValues`, whose default is 1 (except in `<CheckboxGroup>`)
- `defaultValues` that are not ids, or more or fewer than the select takes
- more than 4000 characters of text in a modal
- `allowedMentions` with more than 100 users or roles, with something other than ids, or with a list next to `parse` of the same kind
- `onClick` on a `<Button>` with `url` or `skuId`, and a `skuId` that is not an id

A modal input with `minValues={0}` is now sent with `required: false`, which Discord needs to accept it. The errors for a Button without an action, for two identical handlers in a loop and for an object or function as a child (`child is not iterable`) say how to fix them, and some counts are worded differently (`A <Row> holds 1-5 <Button>s, this one has 6`).
