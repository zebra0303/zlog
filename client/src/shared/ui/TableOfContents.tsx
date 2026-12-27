import { ChevronDown, List } from "lucide-react";

export interface TocItem {
  id: string;
  text: string;
  level: number;
}

/**
 * Extract h2/h3 headings with anchor IDs from rendered article HTML.
 */
export function extractTocItems(html: string): TocItem[] {
  if (!html) return [];
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const headings = doc.querySelectorAll("h2[id], h3[id]");
  const items: TocItem[] = [];
  headings.forEach((heading) => {
    const id = heading.getAttribute("id")?.trim();
    const text = heading.textContent.trim();
    if (id && text) {
      items.push({ id, text, level: heading.tagName === "H2" ? 2 : 3 });
    }
  });
  return items;
}

interface TableOfContentsProps {
  items: TocItem[];
  activeId: string;
  title: string;
}

/**
 * Desktop sticky right-hand table of contents placed in its own flex column so it never overlaps prose.
 */
export function TableOfContentsSidebar({ items, activeId, title }: TableOfContentsProps) {
  if (items.length < 2) return null;

  return (
    <nav
      className="sticky top-24 hidden max-h-[calc(100vh-8rem)] w-56 shrink-0 self-start overflow-y-auto xl:block"
      aria-label={title}
      data-print-hide
    >
      <p className="mb-3 flex items-center gap-1.5 text-xs font-bold tracking-wider text-[var(--color-text-secondary)] uppercase">
        <List className="h-3.5 w-3.5" aria-hidden="true" />
        {title}
      </p>
      <ul className="flex flex-col border-l border-[var(--color-border)]">
        {items.map((item) => {
          const isActive = activeId === item.id;
          return (
            <li key={item.id}>
              <a
                href={`#${item.id}`}
                aria-current={isActive ? "location" : undefined}
                className={`-ml-px block truncate border-l-2 py-1 text-xs transition-colors ${
                  item.level === 3 ? "pl-5" : "pl-3"
                } ${
                  isActive
                    ? "border-[var(--color-primary)] font-semibold text-[var(--color-primary)]"
                    : "border-transparent text-[var(--color-text-secondary)] hover:border-[var(--color-border)] hover:text-[var(--color-text)]"
                }`}
              >
                {item.text}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * Mobile/tablet native collapsible disclosure TOC requiring zero toggle state.
 */
export function MobileTableOfContents({ items, activeId, title }: TableOfContentsProps) {
  if (items.length < 2) return null;

  return (
    <details
      className="group mb-7 rounded-xl border border-[var(--color-border)]/80 bg-[var(--color-muted)]/60 px-4 py-3 xl:hidden"
      data-print-hide
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-[var(--color-text)] select-none [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <List className="h-4 w-4 text-[var(--color-primary)]" aria-hidden="true" />
          <span>{title}</span>
          <span className="rounded-full bg-[var(--color-surface)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
            {items.length}
          </span>
        </span>
        <ChevronDown
          className="h-4 w-4 text-[var(--color-text-secondary)] transition-transform duration-200 group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <nav aria-label={title} className="mt-3 border-t border-[var(--color-border)]/70 pt-2.5">
        <ul className="flex flex-col gap-1">
          {items.map((item) => {
            const isActive = activeId === item.id;
            return (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  aria-current={isActive ? "location" : undefined}
                  className={`block truncate rounded-md py-1 text-xs transition-colors ${
                    item.level === 3 ? "pl-4" : "pl-1"
                  } ${
                    isActive
                      ? "font-semibold text-[var(--color-primary)]"
                      : "text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"
                  }`}
                >
                  {item.text}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
    </details>
  );
}
