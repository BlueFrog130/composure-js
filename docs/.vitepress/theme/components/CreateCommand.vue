<script setup lang="ts">
import { ref } from "vue";

const COMMAND = "pnpm create composurejs my-bot";
const state = ref<"idle" | "copied" | "failed">("idle");

async function copy() {
  try {
    await navigator.clipboard.writeText(COMMAND);
    state.value = "copied";
  } catch {
    state.value = "failed";
  }
  setTimeout(() => (state.value = "idle"), 2000);
}
</script>

<template>
  <div class="create-command">
    <code>{{ COMMAND }}</code>
    <button type="button" aria-label="Copy the create command" @click="copy">
      <span aria-live="polite">{{ state === "copied" ? "Copied" : state === "failed" ? "Select it" : "Copy" }}</span>
    </button>
  </div>
</template>
