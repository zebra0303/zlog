import { ArrowUp, ChevronDown, List, MessageCircle } from "lucide-react";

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
  commentsLabel?: string;
  onScrollToComments?: () => void;
  scrollTopLabel?: string;
}

/**
 * Desktop sticky right-hand TOC card shown from lg (1024px) to balance the wider reading rail.
 */
export function TableOfContentsSidebar({
  items,
  activeId,
  title,
  commentsLabel,
  onScrollToComments,
  scrollTopLabel,
}: TableOfContentsProps) {
  if (items.length < 2) return null;

  const hasQuickActions = Boolean(commentsLabel && onScrollToComments) || Boolean(scrollTopLabel);

  return (
    <aside
      className="sticky top-24 hidden w-64 shrink-0 self-start lg:block"
      aria-label={title}
      data-print-hide
    >
      {/* Surface card gives the right rail visual weight matching the main article card */}
      <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-[var(--color-text-secondary)] uppercase">
            <List className="h-3.5 w-3.5 text-[var(--color-primary)]" aria-hidden="true" />
            {title}
          </p>
          <span className="rounded-full bg-[var(--color-muted)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]">
            {items.length}
          </span>
        </div>

        <nav aria-label={title} className="max-h-[calc(100vh-15rem)] overflow-y-auto pr-1">
          <ul className="flex flex-col border-l border-[var(--color-border)]">
            {items.map((item) => {
              const isActive = activeId === item.id;
              return (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    aria-current={isActive ? "location" : undefined}
                    className={`-ml-px block truncate rounded-r-md border-l-2 py-1.5 text-xs transition-colors ${
                      item.level === 3 ? "pl-5" : "pl-3"
                    } ${
                      isActive
                        ? "border-[var(--color-primary)] bg-[var(--color-primary)]/8 font-semibold text-[var(--color-primary)]"
                        : "border-transparent text-[var(--color-text-secondary)] hover:border-[var(--color-border)] hover:bg-[var(--color-muted)]/60 hover:text-[var(--color-text)]"
                    }`}
                  >
                    {item.text}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>

        {hasQuickActions && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)]/70 pt-3.5">
            {commentsLabel && onScrollToComments && (
              <button
                type="button"
                onClick={onScrollToComments}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)]/60 px-2.5 py-1.5 text-xs font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-primary)]/50 hover:text-[var(--color-primary)]"
              >
                <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="truncate">{commentsLabel}</span>
              </button>
            )}
            {scrollTopLabel && (
              <button
                type="button"
                onClick={() => {
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-background)]/60 px-2.5 py-1.5 text-xs font-medium text-[var(--color-text-secondary)] transition-colors hover:border-[var(--color-primary)]/50 hover:text-[var(--color-primary)]"
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="truncate">{scrollTopLabel}</span>
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

/**
 * Mobile/tablet native collapsible disclosure TOC hidden from lg breakpoint where sidebar TOC appears.
 */
export function MobileTableOfContents({ items, activeId, title }: TableOfContentsProps) {
  if (items.length < 2) return null;

  return (
    <details
      className="group mb-6 rounded-xl border border-[var(--color-border)]/80 bg-[var(--color-muted)]/60 px-4 py-3 lg:hidden"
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
