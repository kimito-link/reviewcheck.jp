import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SharePreview } from "./copy";

export const OG_SIZE = { width: 1200, height: 630 };

const FONT_URL =
  "https://cdn.jsdelivr.net/fontsource/fonts/noto-sans-jp@5.2.8/japanese-700-normal.ttf";

async function loadFont(): Promise<ArrayBuffer | null> {
  const local = path.join(process.cwd(), "assets/fonts/NotoSansJP-Bold.ttf");
  try {
    const buf = await readFile(local);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  } catch {
    try {
      const res = await fetch(FONT_URL);
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }
}

function shorten(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return `${chars.slice(0, max).join("")}…`;
}

/** LINEのクローラがJSなしで取る、共有カード。 */
export async function renderShareOgImage(preview: SharePreview): Promise<ImageResponse> {
  const font = await loadFont();
  const shop = shorten(preview.shopName, 22);
  const gap = shorten(preview.gapText, 36);
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "#F8FAFC",
          color: "#0F172A",
          padding: "56px 68px",
          fontFamily: font ? "Noto Sans JP" : "sans-serif",
        }}
      >
        <div style={{ display: "flex", fontSize: 28, fontWeight: 700, color: "#1A365D" }}>
          口コミチェック.jp
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div
            style={{
              display: "flex",
              fontSize: 64,
              fontWeight: 700,
              lineHeight: 1.25,
            }}
          >
            {shop}
          </div>
          <div style={{ display: "flex", marginTop: 28, alignItems: "baseline" }}>
            <div style={{ display: "flex", fontSize: 52, fontWeight: 700 }}>
              {preview.ratingText}
            </div>
            <div
              style={{
                display: "flex",
                marginLeft: 40,
                fontSize: 52,
                fontWeight: 700,
              }}
            >
              {preview.reviewText}
            </div>
          </div>
          <div
            style={{
              display: "flex",
              marginTop: 28,
              fontSize: 40,
              fontWeight: 700,
              color: "#1E3A8A",
            }}
          >
            {gap}
          </div>
        </div>
        <div style={{ display: "flex", fontSize: 28, fontWeight: 700, color: "#334155" }}>
          {preview.scoreText ?? "公開情報からの目安"}
        </div>
      </div>
    ),
    {
      ...OG_SIZE,
      fonts: font
        ? [{ name: "Noto Sans JP", data: font, weight: 700, style: "normal" }]
        : undefined,
    },
  );
}
