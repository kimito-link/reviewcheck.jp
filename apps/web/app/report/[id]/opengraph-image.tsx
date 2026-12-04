import { diagnose, decodeReportId } from "@reviewcheck/core";
import { buildSharePreview, fallbackSharePreview } from "@/lib/share/copy";
import { renderShareOgImage } from "@/lib/share/ogImage";

export const runtime = "nodejs";
export const alt = "口コミ診断の共有画像";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/**
 * 従来の長い /report/ URL 用。入力はURLの中にあり、再計算は純粋関数。
 * Places API は呼ばない。
 */
export default async function Image({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const input = decodeReportId(id);
  if (!input) return renderShareOgImage(fallbackSharePreview());
  try {
    const result = diagnose(input, {
      providers: input.store.source === "places" ? ["google-places"] : [],
    });
    return renderShareOgImage(buildSharePreview(result));
  } catch {
    return renderShareOgImage(fallbackSharePreview());
  }
}
