# A bot declares its Env once, in `Register`

`c.env`, `c.data` and `c.var` were typed where an Env could be given: on the App, and in Commands made with `createFactory<BotEnv>()` (ADR 0010). Inline Handlers and autocomplete got `any`. An `onClick` is checked against the props of `<Button>`, which cannot know the App it will end up in, and a JSX tag cannot be bound to an Env without bots importing their own copy of every tag. So the handlers that change most, which ADR 0015 puts in the middle of the markup, were the ones without types, unless each was annotated `(c: ComponentContext<BotEnv>) => ..`.

**Decision.** `Register` is an empty interface a bot fills in by module augmentation: `declare module "composurejs" { interface Register { Env: BotEnv } }`. `RegisteredEnv` is the Env in it, and the default of every `E extends Env` type parameter: App, the definers, middleware, every Context type, and the handler props. Nothing changes at runtime. Bots, the templates and the guide no longer need a factory or an annotation.

Without it types stay as they were: the default is `Env`, and handler props and autocomplete keep `any`, so that handlers annotated with an Env still fit them. Two bots in one TypeScript program share a `Register`, which is why `createFactory<E>()` and the explicit type arguments stay, and take precedence.

Packages that work on any App name its Env (`App<Env>`) instead of relying on the default, which is the bot's once their source is checked in the bot's program.

Rejected: a key per part (`interface Register { Bindings: ..; Data: .. }`), since bots often have the Env as one type already, and one key leaves room for others; a global namespace (`declare global { namespace Composure { .. } }`), which any package could fill and no import explains; inferring the Env from `typeof app`, which is circular, since the App lists Commands whose handlers would need its type.
