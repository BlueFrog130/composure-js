<script setup lang="ts">
import { computed, ref } from "vue";
import DiscordMessage from "./DiscordMessage.vue";

const STEPS = [1, 5, 10];
// The id composurejs generates for this snippet as src/counter.tsx, and the Owning Route of /counter.
const HANDLER = "_oPanxt5~bbmk2";

const count = ref(0);
const step = ref(5);
const field = (n: number) => `n${n.toString(36)}`; // as core's codec writes an integer
const fields = computed(() => ({ count: field(count.value), step: field(step.value) }));

function press(by: number) {
  step.value = by;
  count.value += by;
}
</script>

<template>
  <div class="counter-demo">
    <DiscordMessage command="counter">
      <div class="dc-container dc-green">
        <div class="dc-heading" aria-live="polite">Count: {{ count }}</div>
        <div class="dc-row">
          <button v-for="n in STEPS" :key="n" type="button" class="dc-button" @click="press(n)" @focus="step = n" @pointerenter="step = n">+{{ n }}</button>
        </div>
      </div>
    </DiscordMessage>
    <div class="carries">
      <p>The +{{ step }} button's <code>custom_id</code>, which Discord sends back on a click:</p>
      <div class="custom-id">
        <span>{{ HANDLER }}</span
        >:<mark>{{ fields.count }}</mark
        >:<mark>{{ fields.step }}</mark>
      </div>
      <dl>
        <div>
          <dt>handler</dt>
          <dd>{{ HANDLER }}</dd>
        </div>
        <div>
          <dt>count</dt>
          <dd>{{ count }}</dd>
        </div>
        <div>
          <dt>step</dt>
          <dd>{{ step }}</dd>
        </div>
      </dl>
    </div>
  </div>
</template>
