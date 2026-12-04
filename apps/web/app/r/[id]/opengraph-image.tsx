import { buildSharePreview, fallbackSharePreview } from "@/lib/share/copy";
import { renderShareOgImage } from "@/lib/share/ogImage";
import { loadShareResult } from "@/lib/share/store";
import { isShareId } from "@/lib/share/url";

export const runtime = "nodejs";
export const alt = "口コミ診断の共有画像";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** 保存済みの結果だけで描く。Places API は呼ばない。 */
export default async function Image({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isShareId(id)) return renderShareOgImage(fallbackSharePreview());
  const loaded = await loadShareResult(id);
  const preview = loaded.ok ? buildSharePreview(loaded.result) : fallbackSharePreview();
  return renderShareOgImage(preview);
}
