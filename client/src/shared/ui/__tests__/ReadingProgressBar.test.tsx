import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { ReadingProgressBar } from "@/shared/ui/ReadingProgressBar";

describe("ReadingProgressBar", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders a purely decorative reading progress bar element", () => {
    const { container } = render(<ReadingProgressBar />);
    const bar = container.querySelector(".reading-progress-bar");
    expect(bar).not.toBeNull();
    expect(bar).toHaveAttribute("aria-hidden", "true");
  });

  it("falls back to compositor scaleX updates on scroll when scroll-driven animations are unsupported", () => {
    // Simulate browser without CSS animation-timeline support
    vi.stubGlobal("CSS", { supports: () => false });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 1000 });
    Object.defineProperty(window, "scrollY", { configurable: true, value: 500 });

    const { container } = render(<ReadingProgressBar />);
    const bar = container.querySelector<HTMLElement>(".reading-progress-bar");
    expect(bar).not.toBeNull();

    fireEvent.scroll(window);
    expect(bar?.style.transform).toBe("scaleX(0.5)");

    // Edge case: non-scrollable short document clamps safely to 0 without NaN/Infinity
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 800,
    });
    fireEvent.scroll(window);
    expect(bar?.style.transform).toBe("scaleX(0)");
  });
});
