// What the render walk shares about the built-in tags with the placement rules and with what reads a
// submit: a module of its own, so that bots, which only render, do not bundle the placement table.

/** Discord's component type of each built-in tag that renders as one. */
export const ComponentType = {
  Row: 1,
  Button: 2,
  StringSelect: 3,
  TextInput: 4,
  UserSelect: 5,
  RoleSelect: 6,
  MentionableSelect: 7,
  ChannelSelect: 8,
  Section: 9,
  Text: 10,
  Thumbnail: 11,
  Gallery: 12,
  File: 13,
  Separator: 14,
  Container: 17,
  Label: 18,
  FileUpload: 19,
  RadioGroup: 21,
  CheckboxGroup: 22,
  Checkbox: 23,
} as const;

export const SELECTS: readonly string[] = ["StringSelect", "UserSelect", "RoleSelect", "MentionableSelect", "ChannelSelect"];
export const INPUTS: readonly string[] = [...SELECTS, "TextInput", "RadioGroup", "CheckboxGroup", "Checkbox", "FileUpload"];

/** What `<Section accessory={..}>` takes. */
export const ACCESSORY: readonly string[] = ["Button", "Thumbnail"];
