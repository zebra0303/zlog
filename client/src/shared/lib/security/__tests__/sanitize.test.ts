import { describe, it, expect } from "vitest";
import { sanitizeHtml, sanitizeSvg } from "../sanitize";

describe("sanitizeHtml", () => {
  it("allows trusted embed iframes (youtube-nocookie, codepen, codesandbox)", () => {
    const html = [
      '<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>',
      '<iframe src="https://codepen.io/team/embed/abc"></iframe>',
      '<iframe src="https://codesandbox.io/embed/xyz"></iframe>',
    ].join("");
    const sanitized = sanitizeHtml(html);
    expect(sanitized).toContain("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(sanitized).toContain("https://codepen.io/team/embed/abc");
    expect(sanitized).toContain("https://codesandbox.io/embed/xyz");
  });

  it("removes untrusted or phishing iframes including non-embed codepen paths", () => {
    const dirty =
      '<p>Hello</p><iframe src="https://evil.example.com/phish"></iframe><iframe src="https://codepen.io/team/pen/abc"></iframe>';
    const sanitized = sanitizeHtml(dirty);
    expect(sanitized).toContain("<p>Hello</p>");
    expect(sanitized).not.toContain("<iframe");
    expect(sanitized).not.toContain("evil.example.com");
  });

  it("enforces strict CSS property allowlist and blocks overlay clickjacking styles", () => {
    const dirty =
      '<div style="position: fixed; inset: 0; z-index: 999999; background: url(javascript:alert(1)); color: blue">Text</div>';
    const sanitized = sanitizeHtml(dirty);
    expect(sanitized).not.toContain("position");
    expect(sanitized).not.toContain("z-index");
    expect(sanitized).not.toContain("javascript:");
    expect(sanitized).not.toContain("url(");
    expect(sanitized).toContain("color: blue");
  });
});

describe("sanitizeSvg", () => {
  it("preserves Mermaid SVG markers and text labels without interference from HTML hooks", () => {
    // Run sanitizeHtml first to ensure its hooks are isolated from sanitizeSvg
    sanitizeHtml('<div style="color: red">hello</div>');
    const svg =
      '<svg viewBox="0 0 100 100"><defs><marker id="arrow"><path d="M0,0 L10,5 L0,10 z"/></marker></defs><line x1="0" y1="0" x2="50" y2="50" marker-end="url(#arrow)"/><text x="10" y="20">Node A</text><script>alert(1)</script></svg>';
    const cleaned = sanitizeSvg(svg);
    expect(cleaned).toContain("Node A");
    expect(cleaned).toContain('marker-end="url(#arrow)"');
    expect(cleaned).not.toContain("<script");
  });
});
