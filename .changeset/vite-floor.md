---
"@composurejs/vite": patch
"@composurejs/cli": patch
"create-composurejs": patch
---

Require Vite 8.3.7 or later, which fixes [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), remote code execution through a dev server exposed to a network. Update Vite in existing bots.
