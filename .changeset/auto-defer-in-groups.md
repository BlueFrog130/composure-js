---
"composurejs": patch
---

Honour `autoDefer` on a nested Group, and apply a subcommand's or nested Group's setting to the buttons and modals it renders, such as `autoDefer: false` on a subcommand whose button opens a modal. Their `custom_id`s carry one more character. Buttons already sent keep working.
