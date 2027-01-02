// Built-in tags by where they go, for the render walk and the placement table: a module of its own,
// so that bots, which only render, do not bundle the table.
export const SELECTS: readonly string[] = ["StringSelect", "UserSelect", "RoleSelect", "MentionableSelect", "ChannelSelect"];
export const INPUTS: readonly string[] = [...SELECTS, "TextInput", "RadioGroup", "CheckboxGroup", "Checkbox", "FileUpload"];

/** What `<Section accessory={..}>` takes. */
export const ACCESSORY: readonly string[] = ["Button", "Thumbnail"];
