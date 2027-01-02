---
"composurejs": minor
"@composurejs/vite": patch
"create-composurejs": patch
---

`c.env`, `c.data` and `c.var` are typed in every handler, `onClick`, `onSelect`, `onSubmit` and autocomplete included, once the bot declares its Env:

```ts
declare module "composurejs" {
  interface Register {
    Env: { Bindings: Env; Data: BotData };
  }
}
```

`App`, `command`, `ComponentContext` and the others then need no type argument. Without it nothing changes, and `createFactory<BotEnv>()` still works. New bots show this way in `src/app.tsx`.
