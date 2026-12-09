import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { diagnose } from "@reviewcheck/core";
import { ReportView } from "../ReportView";

const few = diagnose({
  store: {
    name: "テスト食堂",
    category: "食堂",
    address: "長野県岡谷市",
    rating: 4,
    reviewCount: 45,
    source: "manual",
    lat: 36.05,
    lng: 138.05,
  },
  competitors: [
    { name: "競合A", rating: 4.7, reviewCount: 320, lat: 36.06, lng: 138.06 },
  ],
  diagnosedAt: "2026-10-24T08:41:00.000Z",
  ruleVersion: "1.0",
});

const many = diagnose({
  store: {
    name: "老舗食堂",
    rating: 4.5,
    reviewCount: 240,
    source: "manual",
    lat: 36.05,
    lng: 138.05,
  },
  competitors: [
    { name: "競合A", rating: 4.6, reviewCount: 260, lat: 36.06, lng: 138.06 },
  ],
  diagnosedAt: "2026-10-24T08:41:00.000Z",
  ruleVersion: "1.0",
});

describe("結果画面の共有と件数が少ない店", () => {
  test("要約をコピーでき、地図・差・あと何件は残る", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(
      <ReportView result={few} shareUrl="https://reviewcheck.jp/r/abcdef012345/" />,
    );
    const goal = screen.getByRole("heading", { name: "まずは100件へ" });
    const area = screen.getByRole("heading", { name: "このエリアで比べたお店" });
    const factor = screen.getByText("競合平均との比較");
    const gap = screen.getByRole("heading", { name: "周辺との比較" });
    const catchUp = screen.getByRole("heading", { name: "目標まで、あと何件か" });
    expect(goal.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(goal.compareDocumentPosition(factor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(goal.compareDocumentPosition(gap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(gap.compareDocumentPosition(catchUp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const body = container.textContent ?? "";
    const goalAt = body.indexOf("まずは100件へ");
    for (const marker of ["下回っている", "競合平均との比較", "比べて差があります", "中央値に届く"]) {
      const at = body.indexOf(marker);
      if (at >= 0) expect(goalAt).toBeLessThan(at);
    }
    expect(screen.getByText("まずは100件へ、あと55件。")).toBeInTheDocument();
    expect(screen.getByText("件数が少ないうちは、1件ごとの差が大きく出ます")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "このエリアで比べたお店" }),
    ).toBeInTheDocument();
    expect(container.querySelector("[data-result-section='score']")).toBeTruthy();
    const summary = screen.getByLabelText("LINEで送る用の要約") as HTMLTextAreaElement;
    expect(summary.value.split("\n")).toHaveLength(4);
    expect(summary.value.split("\n")[1]).toContain("少ない");
    expect(summary.value.split("\n")[2]).toContain("まずは100件へ、あと55件");
    expect(summary.value).toContain("https://reviewcheck.jp/r/abcdef012345/");
    expect(summary.value).not.toMatch(/無料|必ず|保証|今すぐ|緊急/);
    fireEvent.click(screen.getByRole("button", { name: "LINEで送る用の要約をコピー" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(summary.value);
    });
    expect(screen.getByRole("status")).toHaveTextContent("コピーしました");
  });

  test("100件以上の店には中間目標を出さない", () => {
    render(
      <ReportView result={many} shareUrl="https://reviewcheck.jp/r/0123456789ab/" />,
    );
    expect(screen.queryByRole("heading", { name: "まずは100件へ" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "目標まで、あと何件か" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "このエリアで比べたお店" }),
    ).toBeInTheDocument();
  });
});
