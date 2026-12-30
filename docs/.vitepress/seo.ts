import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createContentLoader, type HeadConfig, type SiteConfig, type TransformContext } from "vitepress";

export const SITE = "https://bluefrog130.github.io/composure-js/";
const REPO = "https://github.com/BlueFrog130/composure-js";
const OG_ALT = "composurejs: Discord bots in JSX. A button with its click handler written on it.";

/** Canonical URL, link previews and JSON-LD for each page. Titles and descriptions come from its frontmatter. */
export function pageHead({ page, title, description, pageData }: TransformContext): HeadConfig[] {
  if (page === "404.md") return [];
  const home = page === "index.md";
  const url = SITE + page.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
  const image = `${SITE}og.png`;
  const meta = (key: "name" | "property", id: string, content: string): HeadConfig => ["meta", { [key]: id, content }];
  const head: HeadConfig[] = [
    ["link", { rel: "canonical", href: url }],
    meta("property", "og:type", home ? "website" : "article"),
    meta("property", "og:site_name", "composurejs"),
    meta("property", "og:title", title),
    meta("property", "og:description", description),
    meta("property", "og:url", url),
    meta("property", "og:image", image),
    meta("property", "og:image:width", "1200"),
    meta("property", "og:image:height", "630"),
    meta("property", "og:image:alt", OG_ALT),
    meta("name", "twitter:card", "summary_large_image"),
  ];
  if (!home) head.push(["link", { rel: "alternate", type: "text/markdown", href: SITE + page }]);

  const graph = home
    ? [
        { "@type": "WebSite", name: "composurejs", url, description },
        {
          "@type": "SoftwareSourceCode",
          name: "composurejs",
          url,
          description,
          image,
          codeRepository: REPO,
          programmingLanguage: "TypeScript",
          runtimePlatform: ["Cloudflare Workers", "Node.js", "Bun"],
          license: "https://www.apache.org/licenses/LICENSE-2.0",
          sameAs: [REPO, "https://www.npmjs.com/package/composurejs"],
        },
      ]
    : [
        {
          "@type": "TechArticle",
          headline: pageData.title,
          description,
          url,
          image,
          ...(pageData.lastUpdated && { dateModified: new Date(pageData.lastUpdated).toISOString() }),
          isPartOf: { "@type": "WebSite", name: "composurejs", url: SITE },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "composurejs", item: SITE },
            { "@type": "ListItem", position: 2, name: pageData.title, item: url },
          ],
        },
      ];
  // `<` is escaped so that no title or description can close the script element.
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replaceAll("<", "\\u003c");
  head.push(["script", { type: "application/ld+json" }, json]);
  return head;
}

const INTRO = `# composurejs

> A TypeScript and JSX framework for Discord bots that receive HTTP Interactions. Runs on Cloudflare Workers, Node 22.12+ and Bun.

- Create a bot with \`pnpm create composurejs my-bot\`. The npm packages are \`composurejs\` (the framework), \`@composurejs/vite\` (required: it compiles inline handlers), \`@composurejs/cli\` and \`@composurejs/eslint-plugin\`.
- Handlers are functions written on the component (\`onClick\`, \`onSelect\`, \`onSubmit\`). The Vite plugin compiles them, and the values they read travel in the \`custom_id\`. Don't invent custom ids or register handlers.
- JSX renders to Discord's Components V2 JSON. It is not React: there are no hooks and no state. A handler returns new JSX to update the message.
- There is no gateway connection, so a bot can't read ordinary messages, join voice or show as online. Use a gateway library such as discord.js for those.
- composurejs is 0.x: the API may change between minor versions.
`;

/** Guide source as plain Markdown: snippets keep the setup that the site hides, so each one is complete. */
export function plainMarkdown(src: string): string {
  return src
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .replaceAll("\r\n", "\n")
    .split(/(^```[\s\S]*?^```$)/m)
    .map((part) =>
      part.startsWith("```")
        ? part.replace(/^(```\w+) twoslash/, "$1").replace(/^\s*\/\/ (---cut.*---|@noErrors.*)\n/gm, "")
        : part
            .replace(/^<DiscordMessage[^>]*>[\s\S]*?<\/DiscordMessage>\n?/gm, "")
            .replace(/^<\w+Demo \/>\n?/gm, "")
            .replace(/^::: \w+ ?(.*)$/gm, "**$1**\n")
            .replace(/^:::$\n?/gm, "")
            .replace(/\]\(\.\/([\w-]+)(#[\w-]+)?\)/g, (_, name: string, hash = "") => `](${SITE}guide/${name}.md${hash})`),
    )
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type SidebarGroup = { text: string; items: { text: string; link: string }[] };

/** Writes `llms.txt`, `llms-full.txt` and each chapter's `.md`, in the sidebar's order. */
export async function writeLlms({ outDir, site }: SiteConfig): Promise<void> {
  const pages = await createContentLoader("guide/*.md", { includeSrc: true }).load();
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  const groups: SidebarGroup[] = site.themeConfig.sidebar["/guide/"];

  let index = `${INTRO}\nThe whole guide in one file: ${SITE}llms-full.txt\n`;
  let full = INTRO;
  for (const { text, items } of groups) {
    index += `\n## ${text}\n\n`;
    for (const item of items) {
      const page = byUrl.get(item.link);
      if (!page?.src || !page.frontmatter.description) throw new Error(`${item.link}: in the sidebar without a page and a description, which llms.txt needs`);
      byUrl.delete(item.link);
      const path = `${item.link.slice(1)}.md`;
      const markdown = plainMarkdown(page.src);
      writeFileSync(join(outDir, path), `${markdown}\n`);
      index += `- [${item.text}](${SITE}${path}): ${page.frontmatter.description}\n`;
      full += `\n---\n\nSource: ${SITE}${item.link.slice(1)}\n\n${markdown}\n`;
    }
  }
  if (byUrl.size > 0) throw new Error(`Missing from the sidebar, so from llms.txt: ${[...byUrl.keys()].join(", ")}`);
  index += `\n## Optional\n\n- [Source and examples](${REPO}): the packages, an example bot and composurejs's own bot\n- [Design decisions](${REPO}/tree/main/docs/adr): why it works this way\n`;
  writeFileSync(join(outDir, "llms.txt"), index);
  writeFileSync(join(outDir, "llms-full.txt"), full);
}
