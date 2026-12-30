import TwoslashFloatingVue from "@shikijs/vitepress-twoslash/client";
import "@shikijs/vitepress-twoslash/style.css";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/onest";
import type { EnhanceAppContext } from "vitepress";
import Theme from "vitepress/theme-without-fonts";
import CounterDemo from "./components/CounterDemo.vue";
import CreateCommand from "./components/CreateCommand.vue";
import DiscordMessage from "./components/DiscordMessage.vue";
import ReviewDemo from "./components/ReviewDemo.vue";
import "./style.css";
import "./home.css";

export default {
  extends: Theme,
  enhanceApp({ app }: EnhanceAppContext) {
    app.use(TwoslashFloatingVue);
    app.component("CounterDemo", CounterDemo);
    app.component("CreateCommand", CreateCommand);
    app.component("DiscordMessage", DiscordMessage);
    app.component("ReviewDemo", ReviewDemo);
  },
};
