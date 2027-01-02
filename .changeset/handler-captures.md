---
"@composurejs/vite": minor
"composurejs": minor
---

Handlers capture more of ordinary code, and what they cannot is an error in the build instead of at the click.

- Now work: `user?.name` with no `user`, `user!.name`, `(user as User).name`, `text += item.name`, variables and functions of an unbraced `case`, `var` from a nested block, local enums, class fields, `import.meta` next to a prop named `meta`, `named<T>(..)`, `named` imported under another name, and `const { onClick } = props` in a component.
- Now compile errors: a handler that reads `this`, `super` or `arguments` of the function around it, renders a tag read from a local (`<lib.Text>`), or reads a name that is neither declared nor imported in the module. Read a global of your own as `globalThis.name`, or add `declare const name: ..` to the module.
- Compile errors say the file, line and column.

Ids of existing handlers do not change.
