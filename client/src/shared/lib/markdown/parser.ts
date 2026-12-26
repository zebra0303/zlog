// Escape HTML special characters to prevent XSS in pre-sanitization contexts
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Lazy-loaded unified processor (loaded once on first call)
let processorPromise: Promise<{
  process: (input: string) => Promise<{ toString: () => string }>;
}> | null = null;

function getProcessor() {
  processorPromise ??= (async () => {
    const [
      { unified },
      remarkParse,
      remarkGfm,
      remarkCjkFriendly,
      remarkCjkFriendlyGfmStrikethrough,
      remarkRehype,
      rehypeHighlight,
      rehypeRaw,
      rehypeSanitize,
      rehypeStringify,
    ] = await Promise.all([
      import("unified"),
      import("remark-parse").then((m) => m.default),
      import("remark-gfm").then((m) => m.default),
      // Use parseOnly CJK extensions to support punctuation adjacent to Korean/CJK characters without bundling serializers
      import("remark-cjk-friendly/parseOnly").then((m) => m.default),
      import("remark-cjk-friendly-gfm-strikethrough/parseOnly").then((m) => m.default),
      import("remark-rehype").then((m) => m.default),
      import("rehype-highlight").then((m) => m.default),
      import("rehype-raw").then((m) => m.default),
      import("rehype-sanitize").then((m) => m.default),
      import("rehype-stringify").then((m) => m.default),
    ]);

    const { defaultSchema } = await import("rehype-sanitize");

    const sanitizeSchema = {
      ...defaultSchema,
      tagNames: [...(defaultSchema.tagNames ?? []), "iframe"],
      attributes: {
        ...defaultSchema.attributes,
        iframe: [
          "src",
          "width",
          "height",
          "frameBorder",
          "allowFullScreen",
          "allow",
          "sandbox",
          "style",
        ],
        div: ["className", "class"],
        // Allow inline styles on span/td/th for text/background color
        span: ["style"],
        td: ["style"],
        th: ["style"],
        img: ["src", "alt", "title", "width", "height", "style", "class", "className"],
      },
    };

    return (
      unified()
        .use(remarkParse)
        .use(remarkGfm)
        // Register after remarkGfm and before remarkRehype so CJK emphasis and GFM strikethrough rules apply
        .use(remarkCjkFriendly)
        .use(remarkCjkFriendlyGfmStrikethrough)
        .use(remarkRehype, { allowDangerousHtml: true })
        .use(rehypeRaw)
        .use(rehypeSanitize, sanitizeSchema)
        .use(rehypeHighlight, { detect: true })
        .use(rehypeStringify)
    );
  })();
  return processorPromise;
}

export async function parseMarkdown(markdown: string): Promise<string> {
  // Normalize CRLF line endings so mermaid fences and callout blocks parse identically across OSes
  let processed = markdown.replace(/\r\n?/g, "\n");

  // Extract mermaid code blocks as placeholders (excluded from Prettier/highlight)
  // HTML comments are stripped by rehype-sanitize, so use plain text markers
  const mermaidBlocks: string[] = [];
  processed = processed.replace(/```mermaid\n([\s\S]*?)```/g, (_match, code: string) => {
    const idx = mermaidBlocks.length;
    mermaidBlocks.push(code.trim());
    return `MERMAID_BLOCK_${idx}_PLACEHOLDER`;
  });

  // Custom image syntax: ![alt](url?width=W&height=H)
  // Replaces the markdown image with an HTML <img> tag if width or height is present in URL
  processed = processed.replace(
    /!\[([^\]]*)\]\(([^)]+)\)/g,
    (match: string, alt: string, rawUrl: string) => {
      try {
        const urlObj = new URL(rawUrl, "http://localhost");
        const width = urlObj.searchParams.get("width");
        const height = urlObj.searchParams.get("height");
        const align = urlObj.searchParams.get("align");

        if (width || height || align) {
          let imgTag = `<img src="${rawUrl}" alt="${alt.trim()}"`;
          const styles: string[] = [];
          if (width) {
            imgTag += ` width="${width}"`;
            styles.push(`width: ${width}${/^[0-9]+$/.test(width) ? "px" : ""}`);
          }
          if (height) {
            imgTag += ` height="${height}"`;
            styles.push(`height: ${height}${/^[0-9]+$/.test(height) ? "px" : ""}`);
          }
          if (align === "left") {
            styles.push("float: left", "margin: 0 1rem 1rem 0");
          } else if (align === "right") {
            styles.push("float: right", "margin: 0 0 1rem 1rem");
          } else if (align === "center") {
            styles.push("display: block", "margin: 0 auto");
          }
          if (styles.length > 0) {
            imgTag += ` style="${styles.join("; ")}"`;
          }
          imgTag += ` />`;
          return imgTag;
        }
      } catch {
        // ignore
      }
      return match;
    },
  );

  // GitHub-style alerts: > [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION]
  const calloutLabels: Record<string, string> = {
    NOTE: "Note",
    TIP: "Tip",
    IMPORTANT: "Important",
    WARNING: "Warning",
    CAUTION: "Caution",
  };
  processed = processed.replace(
    /^(?:> *)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\n((?:^>.*\n?)*)/gim,
    (_match, type: string, body: string) => {
      const key = type.toUpperCase();
      const label = calloutLabels[key] ?? key;
      // Escape body to prevent XSS, then convert newlines to <br/>
      const content = escapeHtml(body.replace(/^> ?/gm, "").trim()).replace(/\n/g, "<br/>");
      return `<div class="callout callout-${key.toLowerCase()}"><div class="callout-title">${label}</div><div class="callout-body">${content}</div></div>\n`;
    },
  );

  processed = processed.replace(/@\[youtube\]\(([^)]+)\)/g, (_match, url: string) => {
    let videoId = url;
    try {
      const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
      const host = parsed.hostname.toLowerCase();
      // Strict hostname check
      if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "www.youtube.com") {
        videoId = parsed.searchParams.get("v") ?? videoId;
      } else if (host === "youtu.be") {
        videoId = parsed.pathname.substring(1) || videoId;
      } else if (host === "youtube-nocookie.com" || host.endsWith(".youtube-nocookie.com")) {
        // Already a nocookie URL, extract ID from path if needed, but usually it's just the ID
        const parts = parsed.pathname.split("/");
        videoId = parts[parts.length - 1] ?? videoId;
      }
    } catch {
      // If URL parsing fails, treat as raw ID
    }
    // Final check for safe ID format (alphanumeric, dashes, underscores only)
    if (!/^[\w-]+$/.test(videoId)) return _match;

    return `<iframe width="100%" height="400" src="https://www.youtube-nocookie.com/embed/${videoId}" frameborder="0" allowfullscreen style="border-radius:8px;aspect-ratio:16/9;"></iframe>`;
  });

  // Auto-embed standalone YouTube URLs (plain URL on its own line)
  // Refined regex to ensure we only capture legitimate youtube domains
  processed = processed.replace(
    /^[ \t]*(?:<)?https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([\w-]+)(?:[^\s)]*?)>?[ \t]*$/gm,
    (_match, videoId: string) => {
      return `<iframe width="100%" height="400" src="https://www.youtube-nocookie.com/embed/${videoId}" frameborder="0" allowfullscreen style="border-radius:8px;aspect-ratio:16/9;"></iframe>`;
    },
  );

  processed = processed.replace(/@\[codepen\]\(([^)]+)\)/g, (_match, url: string) => {
    try {
      const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
      const host = parsed.hostname.toLowerCase();
      if (host !== "codepen.io" && !host.endsWith(".codepen.io")) return _match;

      const path = parsed.pathname.replace(/^\/|\/$/g, "");
      const parts = path.split("/");
      // Expected path: user/pen/id or user/embed/id -> emit https://codepen.io/{user}/embed/{id}
      const user = parts[0];
      const penId = parts[2];
      if (!user || !penId || !/^[\w-]+$/.test(user) || !/^[\w-]+$/.test(penId)) return _match;
      return `<iframe height="400" style="width:100%;border-radius:8px;" scrolling="no" src="https://codepen.io/${user}/embed/${penId}?default-tab=result" frameborder="no" allowfullscreen></iframe>`;
    } catch {
      return _match;
    }
  });

  processed = processed.replace(/@\[codesandbox\]\(([^)]+)\)/g, (_match, url: string) => {
    try {
      const parsed = new URL(url.startsWith("http") ? url : `https://${url}`);
      const host = parsed.hostname.toLowerCase();
      if (host !== "codesandbox.io" && !host.endsWith(".codesandbox.io")) return _match;

      const id = parsed.pathname.split("/").pop() ?? "";
      if (!/^[\w-]+$/.test(id)) return _match;

      return `<iframe src="https://codesandbox.io/embed/${id}" style="width:100%;height:500px;border:0;border-radius:8px;overflow:hidden;" allow="accelerometer; ambient-light-sensor; camera; encrypted-media; geolocation; gyroscope; hid; microphone; midi; payment; usb; vr; xr-spatial-tracking" sandbox="allow-forms allow-modals allow-popups allow-presentation allow-same-origin allow-scripts"></iframe>`;
    } catch {
      return _match;
    }
  });

  const processor = await getProcessor();
  const result = await processor.process(processed);
  let html = String(result);

  // Add language label + copy button header to code blocks (supports c++, c#, objective-c, etc.)
  html = html.replace(/<pre><code class="hljs language-([\w+#.-]+)">/g, (_match, lang: string) => {
    const displayLang = lang.toLowerCase();
    return `<div class="code-block-wrapper"><div class="code-block-header"><span class="code-block-lang">${displayLang}</span><button type="button" class="code-block-copy" aria-label="Copy code"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button></div><pre><code class="hljs language-${lang}">`;
  });

  // Handle closing tags for wrapped code blocks
  // Append </div> after </code></pre> for <pre> wrapped in code-block-wrapper
  html = html.replace(/(<div class="code-block-wrapper">[\s\S]*?<\/code><\/pre>)/g, "$1</div>");

  // Open only external http(s) links in a new tab; keep internal #anchors and relative routes in-tab
  html = html.replace(
    /<a\s+(href="https?:\/\/[^"]*")/g,
    '<a target="_blank" rel="noopener noreferrer" $1',
  );

  // Add unique slugified id attributes to h2/h3 for TOC anchors (deduplicate repeated headings)
  const headingSlugCounts = new Map<string, number>();
  html = html.replace(/<(h[23])>(.*?)<\/\1>/g, (_match, tag: string, content: string) => {
    // Strip HTML tags iteratively to handle incomplete/nested tags safely
    let text = content;
    let prev = "";
    while (text !== prev) {
      prev = text;
      text = text.replace(/<[^>]*>/g, "");
    }
    text = text.trim();
    const baseSlug =
      text
        .toLowerCase()
        .replace(/[^\w\s가-힣-]/g, "")
        .replace(/\s+/g, "-")
        .replace(/-+/g, "-") || "section";
    const count = headingSlugCounts.get(baseSlug) ?? 0;
    headingSlugCounts.set(baseSlug, count + 1);
    const uniqueSlug = count === 0 ? baseSlug : `${baseSlug}-${count + 1}`;
    return `<${tag} id="${uniqueSlug}">${content}</${tag}>`;
  });

  // Replace mermaid placeholders with rendering divs
  // After passing through the unified pipeline, they remain as <p>MERMAID_BLOCK_0_PLACEHOLDER</p>
  for (let i = 0; i < mermaidBlocks.length; i++) {
    const raw = mermaidBlocks[i] ?? "";
    const encoded = encodeURIComponent(raw);
    html = html.replace(
      new RegExp(`<p>MERMAID_BLOCK_${i}_PLACEHOLDER</p>|MERMAID_BLOCK_${i}_PLACEHOLDER`, "g"),
      `<div class="mermaid-block" data-mermaid="${encoded}"><div class="mermaid-loading">Loading diagram...</div></div>`,
    );
  }

  return html;
}
