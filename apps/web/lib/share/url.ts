import { encodeReportId, type DiagnosisInput } from "@reviewcheck/core";
import { SITE } from "@reviewcheck/config";

/** sha256 の先頭12文字（16進数）。URLに載せる短いID。 */
export const SHARE_ID_RE = /^[a-f0-9]{12}$/;

export function isShareId(value: unknown): value is string {
  return typeof value === "string" && SHARE_ID_RE.test(value);
}

/**
 * 共有ボタンが使うURL。短いIDがあれば /r/<id>/、無ければ従来の /report/。
 * origin はページを開いているホスト。本番は https://reviewcheck.jp。
 */
export function buildShareUrl(
  origin: string,
  shareId: string | null | undefined,
  input: DiagnosisInput,
): string {
  const base = origin.replace(/\/$/, "");
  if (isShareId(shareId)) return `${base}/r/${shareId}/`;
  return `${base}/report/${encodeReportId(input)}/`;
}

/** リクエストのホストから、共有URLに使ってよいオリジンを決める。 */
export function originFromHost(
  hostHeader: string | null | undefined,
  protoHeader: string | null | undefined,
): string {
  const host = hostHeader?.split(",")[0]?.trim().toLowerCase() ?? "";
  const hostname = host.replace(/:\d+$/, "");
  if (hostname === "reviewcheck.jp" || hostname === "www.reviewcheck.jp") {
    return "https://reviewcheck.jp";
  }
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    const proto = protoHeader?.split(",")[0]?.trim() === "https" ? "https" : "http";
    return `${proto}://${host}`;
  }
  if (
    hostname.endsWith(".vercel.app") &&
    hostname.length > ".vercel.app".length &&
    !hostname.includes("..")
  ) {
    return `https://${hostname}`;
  }
  return SITE.baseUrl;
}
