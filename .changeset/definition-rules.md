---
"composurejs": minor
---

Command Definitions that Discord refuses now throw when they are defined, naming the Option. Newly rejected:

- two Choices of one Option with the same name
- Choice values of the wrong type: not a number, or not a whole number within 2^53 for an integer Option
- `min` and `max` that are not finite, or not whole and within 2^53 for an integer Option
- `minLength` above `maxLength`, or either not a whole number
- `contexts` or `integrationTypes` that are empty or repeat a value
- `defaultMemberPermissions` that is not a bit set (`"admin"`)

Sync (and the Dev Loop's Sync) now stops before sending a Command with more than 8,000 characters of names, descriptions and Choice values, or more than 100 chat input, 15 user or 15 message Commands to one place. The error for a badly named Option no longer prints the name twice.
