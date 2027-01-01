---
"composurejs": patch
---

Fix text sent onto a Components V2 message, which Discord rejects as `content`: `Update("Closed")` from a click, a string from `c.deferUpdate`, `c.client.editOriginal("..")` or `editFollowup` after a View, and an error after a progress View are now sent as a Text Display. A View that replaces plain text clears the text first.
