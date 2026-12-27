import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  extractTocItems,
  TableOfContentsSidebar,
  MobileTableOfContents,
} from "@/shared/ui/TableOfContents";

describe("TableOfContents", () => {
  it("extracts h2 and h3 headings with ids and ignores headings without ids", () => {
    const html = `
      <h1>Page Title</h1>
      <h2 id="intro">Introduction</h2>
      <p>Body text</p>
      <h3 id="details">Key Details</h3>
      <h2>No ID Heading</h2>
      <h2 id="summary">Summary</h2>
    `;

    expect(extractTocItems(html)).toEqual([
      { id: "intro", text: "Introduction", level: 2 },
      { id: "details", text: "Key Details", level: 3 },
      { id: "summary", text: "Summary", level: 2 },
    ]);
  });

  it("returns empty array for empty or heading-less HTML", () => {
    expect(extractTocItems("")).toEqual([]);
    expect(extractTocItems("<p>Just a paragraph</p>")).toEqual([]);
  });

  it("renders desktop sticky TOC with active aria-current and hides when fewer than 2 items", () => {
    const { container, rerender } = render(
      <TableOfContentsSidebar
        items={[{ id: "only-one", text: "Only One", level: 2 }]}
        activeId="only-one"
        title="Contents"
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <TableOfContentsSidebar
        items={[
          { id: "intro", text: "Introduction", level: 2 },
          { id: "details", text: "Key Details", level: 3 },
        ]}
        activeId="details"
        title="Contents"
      />,
    );

    const activeLink = screen.getByRole("link", { name: "Key Details" });
    expect(activeLink).toHaveAttribute("href", "#details");
    expect(activeLink).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("link", { name: "Introduction" })).not.toHaveAttribute("aria-current");
  });

  it("renders native collapsible details/summary mobile TOC with item count", () => {
    const { container } = render(
      <MobileTableOfContents
        items={[
          { id: "intro", text: "Introduction", level: 2 },
          { id: "summary", text: "Summary", level: 2 },
        ]}
        activeId="intro"
        title="Contents"
      />,
    );

    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(screen.getByText("Contents")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Summary" })).toHaveAttribute("href", "#summary");
  });
});
