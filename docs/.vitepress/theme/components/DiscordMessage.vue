<script setup lang="ts">
import { withBase } from "vitepress";

// A Discord message as the guide shows it: the Command a user ran, then the bot's answer.
defineProps<{ command?: string; ephemeral?: boolean; edited?: boolean }>();
</script>

<template>
  <div class="dc-message">
    <div v-if="command" class="dc-used">
      <b>ada</b> used <span class="dc-command">/{{ command }}</span>
    </div>
    <div class="dc-body">
      <img class="dc-avatar" :src="withBase('/logo.svg')" alt="" width="40" height="40" />
      <div class="dc-content">
        <div class="dc-author"><b>my-bot</b> <span class="dc-tag">APP</span></div>
        <slot />
        <div v-if="edited" class="dc-small">(edited)</div>
        <div v-if="ephemeral" class="dc-small">Only you can see this</div>
      </div>
    </div>
  </div>
</template>
