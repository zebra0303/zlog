import DOMPurify from "dompurify";

// Restrict embedded iframes to vetted embed endpoints (including CodePen /embed/ path enforcement)
const ALLOWED_IFRAME_PATTERNS = [
  /^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]+(?:[/?#].*)?$/,
  /^https:\/\/codepen\.io\/[\w-]+\/embed\/[\w-]+(?:[/?#].*)?$/,
  /^https:\/\/codesandbox\.io\/embed\/[\w-]+(?:[/?#].*)?$/,
];

// Strict CSS property allowlist for inline style attributes (replaces fragile regex blocklist)
const ALLOWED_STYLE_PROPERTIES = new Set([
  "color",
  "background-color",
  "width",
  "height",
  "max-width",
  "float",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "display",
  "border-radius",
  "aspect-ratio",
  "overflow",
  "border",
  "text-align",
]);

const UNSAFE_CSS_VALUE_PATTERN =
  /(?:expression\s*\(|url\s*\(|@import|javascript:|vbscript:|behavior\s*:|data:)/i;

function sanitizeInlineStyle(rawStyle: string): string {
  const safeDeclarations: string[] = [];
  for (const decl of rawStyle.split(";")) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx === -1) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    const val = decl.slice(colonIdx + 1).trim();
    if (!prop || !val) continue;
    if (!ALLOWED_STYLE_PROPERTIES.has(prop)) continue;
    if (UNSAFE_CSS_VALUE_PATTERN.test(val)) continue;
    // Reject unbalanced braces/quotes/angle brackets that could break out of CSS context
    if (/[{}<>\\]/.test(val)) continue;
    safeDeclarations.push(`${prop}: ${val}`);
  }
  return safeDeclarations.join("; ");
}

// Keep HTML purifier and SVG purifier completely isolated so HTML hooks never strip Mermaid SVG attributes
let htmlPurifier: ReturnType<typeof DOMPurify> | null = null;
let svgPurifier: ReturnType<typeof DOMPurify> | null = null;

function getHtmlPurifier() {
  if (typeof window === "undefined") return null;
  if (!htmlPurifier) {
    htmlPurifier = DOMPurify(window);
    // Enforce strict iframe origin & embed-path allowlist
    htmlPurifier.addHook("uponSanitizeElement", (node, data) => {
      if (data.tagName === "iframe" && node instanceof Element) {
        const src = node.getAttribute("src") ?? "";
        const isAllowed = ALLOWED_IFRAME_PATTERNS.some((pattern) => pattern.test(src));
        if (!isAllowed) {
          node.remove();
        }
      }
    });

    // Enforce strict CSS property allowlist on inline style attributes
    htmlPurifier.addHook("uponSanitizeAttribute", (_node, data) => {
      if (data.attrName === "style") {
        const cleaned = sanitizeInlineStyle(data.attrValue);
        if (!cleaned) {
          data.keepAttr = false;
        } else {
          data.attrValue = cleaned;
        }
      }
    });
  }
  return htmlPurifier;
}

function getSvgPurifier() {
  if (typeof window === "undefined") return null;
  svgPurifier ??= DOMPurify(window);
  return svgPurifier;
}

/**
 * Sanitizes an HTML string to prevent XSS attacks.
 * Should be used before ANY dangerouslySetInnerHTML assignment.
 */
export function sanitizeHtml(html: string): string {
  const purifier = getHtmlPurifier();
  if (!purifier) {
    return html;
  }

  return purifier.sanitize(html, {
    // Keep target="_blank" and safe embed/markdown attributes
    ADD_ATTR: [
      "target",
      "rel",
      "class",
      "style",
      "aria-hidden",
      "tabindex",
      "allow",
      "allowfullscreen",
      "frameborder",
      "sandbox",
    ],
    // Allow iframes strictly filtered to trusted embed origins via isolated hook above
    ADD_TAGS: ["iframe"],
  });
}

/**
 * Sanitizes rendered Mermaid SVG markup using an isolated DOMPurify instance
 * so HTML style hooks never strip SVG arrow markers, defs, or diagram labels.
 */
export function sanitizeSvg(svg: string): string {
  const purifier = getSvgPurifier();
  if (!purifier) {
    return svg;
  }

  return purifier.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ["marker", "defs", "path", "polygon", "circle", "rect", "line", "text", "tspan"],
    ADD_ATTR: [
      "marker-end",
      "marker-start",
      "markerWidth",
      "markerHeight",
      "refX",
      "refY",
      "orient",
      "viewBox",
      "preserveAspectRatio",
      "dominant-baseline",
      "text-anchor",
    ],
  });
}
