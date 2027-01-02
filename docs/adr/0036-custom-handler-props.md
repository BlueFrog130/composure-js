# A component's own `on*` props take handlers, and stay functions

Extends [ADR 0015](./0015-inline-handlers-everywhere.md), which compiled `onClick`, `onSelect` and `onSubmit` only.

`<Confirm onConfirm={(c) => ..} />` type-checks with `onConfirm: ClickHandler` and is how React code is written, but the plugin did not look at `onConfirm`, so the function reached `<Button onClick={onConfirm}>` uncompiled and failed at render. The author had to name every handler prop `onClick`, which allows one per component.

**What.** A function on any prop named `on` and a capital letter, on any component, is tagged the way a local handler is: `ref.local(fn, () => [values])`, with its code also hoisted under a generated id. It stays a function, because the plugin cannot know what the component does with it: a list may call `onItem(item)` while it renders. When it is placed on a tag, render takes the reference and reads its captures then, however many components it passed through. A module-level or imported function is wrapped in one that calls it, so the same function on two components keeps two ids, as it does on two buttons. A local function is tagged at its declaration, as before.

**No compile errors.** What would be an error on `onClick` (reading a function declared inside a function, `this`, a local component) is fine in a callback that only runs at render. Such a function is tagged with the reason instead, `__unhoistable(fn, why)`, which throws, with the file, line and column, only when it is placed as a handler. Capturing an object already failed only there. Values that are not a function written there (a call, a `let`, a member) are left as they are.

**Ids** hash the prop's name and the position among these functions in the owner, counted apart from the other handlers, so adding one never moves the id of an `onClick`. They are in the Handler Lock, callbacks included, since nothing tells them apart; a callback that should not be can have a name without `on`.

Lowercase tags are left out: composurejs has none, so `<input onInput>` is another library's.

**Rejected.** Replacing the function with its reference, as on `onClick`: a component that calls the prop would call a string. Following props into components to see which reach a tag: it needs types or whole-program analysis, and a spread defeats both. Marking handler props by hand (`onConfirm={handler((c) => ..)}`): the function would type-check without it and fail later, which is the problem again. Compiling functions on every prop: the `on*` name is the convention that says what a prop is for, and `render={(x) => ..}` is never a handler.
