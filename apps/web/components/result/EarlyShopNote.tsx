import { earlyShopLines } from "@/lib/share/copy";

/**
 * 口コミが少ない店向けの中間目標。
 * 呼び出し側は、この直後に競合との件数差を置く。
 */
export function EarlyShopNote({ reviewCount }: { reviewCount: number }) {
  const lines = earlyShopLines(reviewCount);
  if (!lines) return null;
  return (
    <aside
      data-early-shop=""
      className="rounded-2xl border border-amber-300 bg-amber-50 p-5 sm:p-6"
    >
      <h3 className="text-base font-bold text-slate-900 sm:text-lg">まずは100件へ</h3>
      {lines.map((line) => (
        <p key={line} className="mt-2 text-base leading-relaxed text-slate-800">
          {line}
        </p>
      ))}
    </aside>
  );
}
