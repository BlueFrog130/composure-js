---
"composurejs": minor
"@composurejs/vite": minor
---

A submitted Form is checked against its definition before `onSubmit` runs, so the values are what their types say, also when the modal was opened before a deploy that changed the Form. A Choice that is no longer offered, a missing required Field, or a count, length or number out of range is answered privately with a message naming the Field, such as `"Mood" has changed since you opened this form. Open it again.` This applies to Forms defined at module scope and named in `<Modal form={..}>`; a Form made while the modal renders works as before. Modals already open and handler ids are not affected.

`form()` throws when a number or entity Field's key, label and range are too long for Discord's 100-character `custom_id`, which used to fail only when the modal opened.
