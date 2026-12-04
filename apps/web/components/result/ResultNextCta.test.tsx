import { afterEach, describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ResultNextCta } from "./ResultNextCta";

class ImmediateResizeObserver {
  private callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe() {
    this.callback([], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

afterEach(() => {
  document.documentElement.style.removeProperty("--result-sticky-offset");
  vi.restoreAllMocks();
});

test("固定バーの高さ（safe-areaを含む外枠）をページ末尾の余白にする", () => {
  vi.stubGlobal("ResizeObserver", ImmediateResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 390,
    bottom: 168.4,
    width: 390,
    height: 168.4,
    toJSON() {
      return {};
    },
  });

  render(
    <ResultNextCta
      score={40}
      ruleVersion="1.0"
      monitoringHref="https://example.com/monitoring"
      placement="sticky"
    />,
  );

  const frame = document.querySelector("[data-result-sticky]");
  expect(frame).not.toBeNull();
  expect(frame?.className).toContain("pointer-events-none");
  expect(frame?.querySelector(".pointer-events-auto")).not.toBeNull();
  expect(screen.getByRole("button", { name: "診断結果をLINEで送る" })).toBeInTheDocument();
  expect(document.documentElement.style.getPropertyValue("--result-sticky-offset")).toBe(
    "169px",
  );

  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(document.querySelector("[data-result-sticky]")).toBeNull();
  expect(document.documentElement.style.getPropertyValue("--result-sticky-offset")).toBe(
    "0px",
  );
});
