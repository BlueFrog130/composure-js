<script setup lang="ts">
import { ref, useId } from "vue";
import DiscordMessage from "./DiscordMessage.vue";

const MOODS = { great: "Great", fine: "Fine", meh: "Meh" };
const id = useId();
const mood = ref("great");
const stars = ref("5");
const answer = ref<string>();

// Answers as the Form in the snippet does: bad input never reaches onSubmit.
function submit() {
  const text = stars.value.trim();
  const n = Number(text);
  if (!/^[+-]?\d+$/.test(text)) answer.value = '"Stars" must be a whole number.';
  else if (n < 1) answer.value = '"Stars" must be at least 1.';
  else if (n > 5) answer.value = '"Stars" must be at most 5.';
  else answer.value = `${mood.value}, ${n} stars`;
}
</script>

<template>
  <div class="review-demo">
    <form class="dc-modal" @submit.prevent="submit">
      <div class="dc-modal-title">Review</div>
      <fieldset>
        <legend>How is it going?</legend>
        <label v-for="(name, value) in MOODS" :key="value"><input v-model="mood" type="radio" :name="`${id}-mood`" :value="value" /> {{ name }}</label>
      </fieldset>
      <label class="dc-label" :for="`${id}-stars`">Stars</label>
      <input :id="`${id}-stars`" v-model="stars" class="dc-input" inputmode="numeric" autocomplete="off" />
      <div class="dc-modal-actions"><button type="submit" class="dc-button dc-primary">Submit</button></div>
    </form>
    <div aria-live="polite">
      <DiscordMessage v-if="answer" ephemeral>{{ answer }}</DiscordMessage>
      <p v-else class="review-hint">Submit it, then try 9 stars.</p>
    </div>
  </div>
</template>
