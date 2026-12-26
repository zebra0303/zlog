import { useState, useEffect, useRef } from "react";
import { Link, useLocation } from "react-router";
import { Menu, X, Sun, Moon, PenSquare, Settings, LogOut, Home, User, LogIn } from "lucide-react";
import { Button, ZlogLogo } from "@/shared/ui";
import { useAuthStore } from "@/features/auth/model/store";
import { useThemeStore } from "@/features/toggle-theme/model/store";
import { useSiteSettingsStore } from "@/features/site-settings/model/store";
import { useI18n } from "@/shared/i18n";
import { useProfile } from "@/shared/api/queries";

const glass = "backdrop-blur-md bg-surface/70 rounded-xl px-3 py-1";

export function Header() {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  // Shared hook — deduplicates /profile request with Sidebar via react-query cache
  const { data: profile } = useProfile();
  const { isAuthenticated, logout } = useAuthStore();
  const { isDark, toggle } = useThemeStore();
  const { getHeaderStyle, settings } = useSiteSettingsStore();
  const { t } = useI18n();
  const { pathname } = useLocation();
  const isMinimal = pathname.startsWith("/write") || pathname === "/login";
  const handleLogout = () => {
    void logout();
  };
  const headerRef = useRef<HTMLElement>(null);

  // Close mobile menu on Escape key or pointer interaction outside header
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsMobileMenuOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (headerRef.current && e.target instanceof Node && !headerRef.current.contains(e.target)) {
        setIsMobileMenuOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [isMobileMenuOpen]);

  const blogTitle = profile?.blogTitle ?? settings.blog_title ?? "zlog";

  const customStyle = getHeaderStyle(isDark);
  const hasCustom = Boolean(
    (customStyle.backgroundColor ?? "") || (customStyle.backgroundImage ?? ""),
  );
  const hasCustomHeight = !!customStyle.minHeight;

  // Parse custom height value (px)
  const parsedMinHeight = hasCustomHeight
    ? Number.parseInt(customStyle.minHeight as string, 10)
    : 0;
  const fullHeightPx = Number.isNaN(parsedMinHeight) ? 0 : parsedMinHeight;

  /**
   * Scroll detection — toggle DOM dataset directly (no React re-render)
   *
   * Key to preventing flickering:
   *  - compact entry threshold = fullHeightPx (full header height)
   *    → even if scrollY decreases by ~186px due to header height reduction,
   *      it won't reach the expand threshold (10px)
   *  - expand threshold = 10px (nearly at the top)
   */
  useEffect(() => {
    if (!hasCustomHeight || fullHeightPx === 0) return;
    const el = headerRef.current;
    if (!el) return;

    let isCompact = false;
    let rafId = 0;

    const onScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const y = window.scrollY;
        if (!isCompact && y > fullHeightPx) {
          isCompact = true;
          el.dataset.compact = "true";
        } else if (isCompact && y < 10) {
          isCompact = false;
          delete el.dataset.compact;
        }
      });
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(rafId);
    };
  }, [hasCustomHeight, fullHeightPx]);

  const headerStyle: React.CSSProperties | undefined =
    hasCustom || hasCustomHeight
      ? {
          ...customStyle,
          maxHeight: isMobileMenuOpen ? undefined : (customStyle.minHeight ?? undefined),
          overflow: isMobileMenuOpen ? "visible" : "hidden",
        }
      : undefined;

  return (
    <>
      <header
        ref={headerRef}
        className={`border-border header-animated sticky top-0 z-60 border-b ${!isMinimal && hasCustom ? "" : "bg-surface/80 backdrop-blur-md"}`}
        style={isMinimal ? undefined : headerStyle}
      >
        <div
          className={`header-inner relative mx-auto flex max-w-6xl items-start justify-between gap-4 px-4 ${isMinimal ? "min-h-10 py-1.5" : hasCustomHeight ? "py-4" : "min-h-16 py-3"}`}
        >
          <Link to="/" className={`flex min-w-0 items-center gap-2 ${hasCustom ? glass : ""}`}>
            {profile?.avatarUrl ? (
              <img
                src={profile.avatarUrl}
                alt={blogTitle}
                width={32}
                height={32}
                className="h-8 w-8 shrink-0 rounded-full object-cover"
              />
            ) : (
              <span className="shrink-0">
                <ZlogLogo size={32} />
              </span>
            )}
            <span className="header-title text-text text-lg font-bold">{blogTitle}</span>
          </Link>
          <nav className={`hidden shrink-0 items-center gap-2 md:flex ${hasCustom ? glass : ""}`}>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/">{t("nav_home")}</Link>
            </Button>
            <Button variant="ghost" size="sm" asChild>
              <Link to="/profile">{t("nav_profile")}</Link>
            </Button>
            {isAuthenticated && (
              <>
                <Button variant="ghost" size="sm" asChild>
                  <Link to="/write">
                    <PenSquare className="mr-1 h-4 w-4" />
                    {t("nav_write")}
                  </Link>
                </Button>
                <Button variant="ghost" size="sm" asChild>
                  <Link to="/admin">
                    <Settings className="mr-1 h-4 w-4" />
                    {t("nav_admin")}
                  </Link>
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={() => {
                toggle();
              }}
              aria-label={t("nav_theme_toggle")}
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
            {isAuthenticated ? (
              <Button variant="ghost" size="sm" onClick={handleLogout}>
                <LogOut className="mr-1 h-4 w-4" />
                {t("nav_logout")}
              </Button>
            ) : (
              <Button variant="outline" size="sm" asChild>
                <Link to="/login">{t("nav_login")}</Link>
              </Button>
            )}
          </nav>
          <div className={`flex shrink-0 items-center gap-1 md:hidden ${hasCustom ? glass : ""}`}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={() => {
                toggle();
              }}
              aria-label={t("nav_theme_toggle")}
            >
              {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={() => {
                setIsMobileMenuOpen(!isMobileMenuOpen);
              }}
              aria-label={t("nav_menu")}
              aria-expanded={isMobileMenuOpen}
              aria-controls="mobile-nav-menu"
            >
              {isMobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
          </div>
          {isMobileMenuOpen && (
            <div
              id="mobile-nav-menu"
              className="border-border bg-surface/95 absolute top-full right-2 z-70 mt-0.5 w-44 rounded-xl border shadow-lg backdrop-blur-md md:hidden"
            >
              <nav className="flex flex-col py-1.5">
                <Link
                  to="/"
                  className="text-text hover:bg-background/80 flex items-center gap-2 px-4 py-2 text-sm font-medium"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                  }}
                >
                  <Home className="text-text-secondary h-4 w-4" />
                  {t("nav_home")}
                </Link>
                <Link
                  to="/profile"
                  className="text-text hover:bg-background/80 flex items-center gap-2 px-4 py-2 text-sm font-medium"
                  onClick={() => {
                    setIsMobileMenuOpen(false);
                  }}
                >
                  <User className="text-text-secondary h-4 w-4" />
                  {t("nav_profile")}
                </Link>
                {isAuthenticated && (
                  <>
                    <Link
                      to="/write"
                      className="text-text hover:bg-background/80 flex items-center gap-2 px-4 py-2 text-sm font-medium"
                      onClick={() => {
                        setIsMobileMenuOpen(false);
                      }}
                    >
                      <PenSquare className="text-text-secondary h-4 w-4" />
                      {t("nav_write")}
                    </Link>
                    <Link
                      to="/admin"
                      className="text-text hover:bg-background/80 flex items-center gap-2 px-4 py-2 text-sm font-medium"
                      onClick={() => {
                        setIsMobileMenuOpen(false);
                      }}
                    >
                      <Settings className="text-text-secondary h-4 w-4" />
                      {t("nav_admin")}
                    </Link>
                    <div className="border-border/50 mx-3 my-1 border-t" />
                    <button
                      type="button"
                      className="hover:bg-background/80 flex w-full items-center gap-2 px-4 py-2 text-sm font-medium text-[var(--color-destructive)]"
                      onClick={() => {
                        handleLogout();
                        setIsMobileMenuOpen(false);
                      }}
                    >
                      <LogOut className="h-4 w-4" />
                      {t("nav_logout")}
                    </button>
                  </>
                )}
                {!isAuthenticated && (
                  <Link
                    to="/login"
                    className="text-primary hover:bg-background/80 flex items-center gap-2 px-4 py-2 text-sm font-medium"
                    onClick={() => {
                      setIsMobileMenuOpen(false);
                    }}
                  >
                    <LogIn className="h-4 w-4" />
                    {t("nav_login")}
                  </Link>
                )}
              </nav>
            </div>
          )}
        </div>
      </header>
      <style>{`
        .header-animated {
          transition: min-height 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                      max-height 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .header-animated .header-inner {
          transition: padding-top 0.3s cubic-bezier(0.4, 0, 0.2, 1),
                      padding-bottom 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }
        .header-title {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .header-animated[data-compact="true"] {
          min-height: 0 !important;
          max-height: 4rem !important;
        }
        .header-animated[data-compact="true"] .header-inner {
          padding-top: 0.35rem !important;
          padding-bottom: 0.35rem !important;
        }
        .header-animated[data-compact="true"] .header-title {
          -webkit-line-clamp: 1;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          display: block;
        }
        @media (min-width: 768px) {
          .header-animated[data-compact="true"] {
            max-height: 4.15rem !important;
          }
          .header-animated[data-compact="true"] .header-inner {
            padding-top: 0.45rem !important;
            padding-bottom: 0.45rem !important;
          }
        }
        @media (min-width: 1024px) {
          .header-animated[data-compact="true"] {
            max-height: 4.25rem !important;
          }
          .header-animated[data-compact="true"] .header-inner {
            padding-top: 0.5rem !important;
            padding-bottom: 0.5rem !important;
          }
        }
      `}</style>
    </>
  );
}
