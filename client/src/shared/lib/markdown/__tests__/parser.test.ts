import { describe, it, expect } from "vitest";
import { parseMarkdown } from "@/shared/lib/markdown/parser";

describe("Markdown Parser", () => {
  it("should parse normal markdown", async () => {
    const markdown = "# Hello\n\n**bold** text";
    const html = await parseMarkdown(markdown);
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).toContain("<strong>bold</strong> text");
  });

  it("should support image dimensions syntax: ![alt](url?width=W&height=H)", async () => {
    const markdown =
      "![My Image](/path/to/img.png?width=200)\\n![Hero](/hero.jpg?width=100%25&height=300px)";
    const html = await parseMarkdown(markdown);
    expect(html).toContain(
      '<img src="/path/to/img.png?width=200" alt="My Image" width="200" style="width: 200px">',
    );
    expect(html).toContain(
      '<img src="/hero.jpg?width=100%25&#x26;height=300px" alt="Hero" width="100%" height="300px" style="width: 100%; height: 300px">',
    );
  });

  it("should support image align syntax: ![alt](url?align=left|right|center)", async () => {
    const markdown =
      "![Left](/img.png?align=left)\\n![Right](/img.png?align=right)\\n![Center](/img.png?align=center)";
    const html = await parseMarkdown(markdown);
    expect(html).toContain(
      '<img src="/img.png?align=left" alt="Left" style="float: left; margin: 0 1rem 1rem 0">',
    );
    expect(html).toContain(
      '<img src="/img.png?align=right" alt="Right" style="float: right; margin: 0 0 1rem 1rem">',
    );
    expect(html).toContain(
      '<img src="/img.png?align=center" alt="Center" style="display: block; margin: 0 auto">',
    );
  });

  it("should support github-style alerts/callouts", async () => {
    // Replace literal '\n' as line break
    const actualMarkdown = "> [!NOTE]\n> This is a note";
    const html = await parseMarkdown(actualMarkdown);
    expect(html).toContain('class="callout callout-note"');
    expect(html).toContain('<div class="callout-title">Note</div>');
    expect(html).toContain("This is a note");
  });

  it("should escape XSS payloads in callout body (img onerror)", async () => {
    const markdown = "> [!NOTE]\n> <img src=x onerror=\"alert('XSS')\">";
    const html = await parseMarkdown(markdown);
    // Verify the onerror attribute is not executable (escaped as part of a string)
    expect(html).not.toContain("<img src=x onerror");
    // Content should be HTML-escaped (&#x3C; or &lt; depending on pipeline)
    expect(html).toContain("callout-note");
  });

  it("should escape XSS payloads in callout body (script tag)", async () => {
    const markdown = "> [!WARNING]\n> <script>alert(1)</script>";
    const html = await parseMarkdown(markdown);
    // Verify raw <script> tag is not present
    expect(html).not.toContain("<script>");
    expect(html).toContain("callout-warning");
  });

  it("should not format standard images with width/height attributes if not provided in url query", async () => {
    const markdown = "![standard](img.png)";
    const html = await parseMarkdown(markdown);
    expect(html).toContain('<img src="img.png" alt="standard"');
  });

  it("should render code blocks with syntax highlighting and preserve original formatting", async () => {
    // Use irregular spacing to verify no auto-formatting (Prettier would normalize it)
    const code = "const   x=1;\n  if(x){console.log( x )}";
    const markdown = "```javascript\n" + code + "\n```";
    const html = await parseMarkdown(markdown);

    // Should have highlight.js language class
    expect(html).toContain('class="hljs language-javascript"');
    // Should have code block wrapper with copy button
    expect(html).toContain("code-block-wrapper");
    expect(html).toContain("code-block-copy");
    // highlight.js wraps tokens in <span> but preserves whitespace between them
    // Verify the irregular spacing is preserved (Prettier would normalize "const   x=1" to "const x = 1")
    expect(html).toContain("const</span>   x=");
  });

  it("should render code blocks for multiple languages without errors", async () => {
    const markdown = [
      "```typescript",
      "const x: number = 1;",
      "```",
      "",
      "```css",
      ".foo { color: red; }",
      "```",
    ].join("\n");
    const html = await parseMarkdown(markdown);

    expect(html).toContain('language-typescript"');
    expect(html).toContain('language-css"');
    // Content is present with highlight.js spans wrapping tokens
    expect(html).toContain("number");
    expect(html).toContain("color");
  });

  // Verify CJK-friendly emphasis parsing when punctuation touches Korean particles without spaces
  it("should parse bold emphasis wrapping quoted text followed directly by Korean particles", async () => {
    const markdown = [
      '**"외부 인터넷 정보나 업계의 유행어를 전혀 참고하지 말고, 오직 컴퓨터 공학의 제1원리(First Principles)와 자체 추론 엔진만으로 미래의 운영체제(OS)가 어떻게 진화할지 예측해 달라"**고 요청했다.',
      "",
      "**'정적인 자원 관리자'에서 '인간의 의도를 코드로 굳혀나가는 살아있는 개인 런타임'**으로 탈바꿈한다.",
    ].join("\n");
    const html = await parseMarkdown(markdown);

    expect(html).toContain(
      '<strong>"외부 인터넷 정보나 업계의 유행어를 전혀 참고하지 말고, 오직 컴퓨터 공학의 제1원리(First Principles)와 자체 추론 엔진만으로 미래의 운영체제(OS)가 어떻게 진화할지 예측해 달라"</strong>고',
    );
    expect(html).toContain(
      "<strong>'정적인 자원 관리자'에서 '인간의 의도를 코드로 굳혀나가는 살아있는 개인 런타임'</strong>으로",
    );
    expect(html).not.toContain("**");
  });

  it("should parse bold, italic, and strikethrough with parentheses or quotes adjacent to Korean text", async () => {
    const markdown = [
      "**나만의 연속된 작업 공간(Personal Sovereign Mesh)**으로 존재한다.",
      '*"총 124만 원 결제할까요?"*라고 물으면',
      '~~"기존 방식"~~은 사라지고 ~~구버전(legacy)~~도 대체된다.',
      '한국어**"인용구"**와 함께 사용된다.',
    ].join("\n\n");
    const html = await parseMarkdown(markdown);

    expect(html).toContain("<strong>나만의 연속된 작업 공간(Personal Sovereign Mesh)</strong>으로");
    expect(html).toContain('<em>"총 124만 원 결제할까요?"</em>라고');
    expect(html).toContain('<del>"기존 방식"</del>은');
    expect(html).toContain("<del>구버전(legacy)</del>도");
    expect(html).toContain('한국어<strong>"인용구"</strong>와');
  });

  it("should preserve literal emphasis markers inside inline code and fenced code blocks", async () => {
    const markdown = [
      '인라인 코드 `**"코드 안 강조"**고`는 그대로 유지된다.',
      "",
      "```markdown",
      '**"코드 블록 내부"**으로',
      "```",
    ].join("\n");
    const html = await parseMarkdown(markdown);

    expect(html).toContain('<code>**"코드 안 강조"**고</code>');
    expect(html).not.toContain('<strong>"코드 안 강조"</strong>');
    expect(html).not.toContain('<strong>"코드 블록 내부"</strong>');
  });
});
