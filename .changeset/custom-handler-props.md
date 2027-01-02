---
"@composurejs/vite": minor
"composurejs": minor
---

Components can have handler props of their own. A function on any `on..` prop is now compiled as a handler, so `<Confirm onConfirm={(c) => ..} />` works when `Confirm` renders `<Button onClick={onConfirm}>`, also across files and through several components. It stays an ordinary function, so a component can still call such a prop while it renders. These functions are listed in `composure.handlers.json` too; ids of existing handlers do not change.
