import { transformerTwoslash } from "@shikijs/vitepress-twoslash";
import { defineConfig } from "vitepress";
import { pageHead, SITE, writeLlms } from "./seo";

// Every ```ts twoslash / ```tsx twoslash block is compiled against the built packages: a type
// error fails `pnpm -C docs build`, so the docs cannot drift from the API (kickoff lesson 19).
export default defineConfig({
  title: "composurejs",
  description: "A web framework for Discord bots, in TypeScript and JSX",
  base: "/composure-js/",
  cleanUrls: true,
  lastUpdated: true,
  sitemap: { hostname: SITE },
  transformHead: pageHead,
  buildEnd: writeLlms,
  head: [["link", { rel: "icon", type: "image/svg+xml", href: "/composure-js/logo.svg" }]],
  srcExclude: ["**/README.md", "PRODUCT.md", "DESIGN.md", "adr/**", "agents/**"],
  markdown: {
    codeTransformers: [
      transformerTwoslash({
        throws: true,
        twoslashOptions: {
          compilerOptions: {
            jsx: 4, // react-jsx
            jsxImportSource: "composurejs",
            module: 200, // preserve
            moduleResolution: 100, // bundler
            target: 10, // es2023
            lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
            strict: true,
            skipLibCheck: true,
            allowImportingTsExtensions: true,
            noEmit: true,
            types: ["node"],
          },
        },
      }),
    ],
    languages: ["js", "jsx", "ts", "tsx"],
  },
  themeConfig: {
    logo: "/logo.svg",
    nav: [
      { text: "Guide", link: "/guide/getting-started" },
      { text: "Components", link: "/guide/components" },
      { text: "Recipes", link: "/guide/recipes" },
      { text: "Reference", link: "/guide/reference" },
      { text: "Troubleshooting", link: "/guide/troubleshooting" },
    ],
    sidebar: {
      "/guide/": [
        {
          text: "Start",
          items: [
            { text: "Getting started", link: "/guide/getting-started" },
            { text: "Local development", link: "/guide/local-dev" },
            { text: "Deploying", link: "/guide/deploying" },
            { text: "Coming from discord.js", link: "/guide/from-discordjs" },
          ],
        },
        {
          text: "Build",
          items: [
            { text: "Commands", link: "/guide/commands" },
            { text: "The Context", link: "/guide/context" },
            { text: "Responses", link: "/guide/responses" },
            { text: "Components", link: "/guide/components" },
            { text: "Handlers and Views", link: "/guide/views" },
            { text: "Deferring", link: "/guide/deferring" },
            { text: "Middleware", link: "/guide/middleware" },
            { text: "Security", link: "/guide/security" },
          ],
        },
        {
          text: "Recipes",
          items: [
            { text: "Messages and buttons", link: "/guide/recipes" },
            { text: "Storage and cooldowns", link: "/guide/storage" },
            { text: "Scheduled work", link: "/guide/scheduled" },
          ],
        },
        {
          text: "Talk to Discord",
          items: [
            { text: "REST", link: "/guide/rest" },
            { text: "Webhook Events", link: "/guide/events" },
          ],
        },
        {
          text: "Run and maintain",
          items: [
            { text: "Platforms", link: "/guide/platforms" },
            { text: "Docker", link: "/guide/docker" },
            { text: "Deno and serverless", link: "/guide/serverless" },
            { text: "GitHub Actions", link: "/guide/github-actions" },
            { text: "Testing", link: "/guide/testing" },
            { text: "Logging", link: "/guide/logging" },
            { text: "Troubleshooting", link: "/guide/troubleshooting" },
            { text: "Reference", link: "/guide/reference" },
          ],
        },
      ],
    },
    outline: [2, 3],
    editLink: { pattern: "https://github.com/BlueFrog130/composure-js/edit/main/docs/:path", text: "Edit this page on GitHub" },
    search: { provider: "local" },
    socialLinks: [
      { icon: "github", link: "https://github.com/BlueFrog130/composure-js" },
      { icon: "discord", link: "https://discord.com/invite/8rWjWtp3pG" },
    ],
  },
});
