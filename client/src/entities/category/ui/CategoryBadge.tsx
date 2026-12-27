import { Link } from "react-router";
import { Badge } from "@/shared/ui";
import { cn } from "@/shared/lib/cn";

export function CategoryBadge({
  slug,
  name,
  isActive = false,
}: {
  slug: string;
  name: string;
  isActive?: boolean;
}) {
  return (
    <Link to={slug === "all" ? "/" : `/?category=${slug}`}>
      {/* Refined pill styling with clear active contrast across light and dark themes */}
      <Badge
        variant={isActive ? "default" : "outline"}
        className={cn(
          "cursor-pointer px-3 py-1 text-xs font-semibold transition-all",
          isActive
            ? "border-transparent bg-[var(--color-primary)] text-white shadow-xs"
            : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-primary)]/50 hover:text-[var(--color-primary)]",
        )}
      >
        {name}
      </Badge>
    </Link>
  );
}
