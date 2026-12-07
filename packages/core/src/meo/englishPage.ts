/**
 * お店のウェブサイトのトップページ（HTML）に、英語のページかその入口があるかを判定する。
 * 純粋関数。取得は apps/web/lib/englishPage.ts が行う。
 *
 * 見るもの（どれか1つで「ある」）:
 * - <html lang="en…">（トップ自体が英語）
 * - <link rel="alternate" hreflang="en…">（英語版の宣言）
 * - 英語ページへのリンク（/en/・?lang=en・/english・en.〇〇 のホスト・文字が「English」「EN」）
 *
 * 翻訳ウィジェット（Google 翻訳のボタンなど）だけのサイトは「ない」として扱う。
 */

export type EnglishPageStatus = "found" | "notFound";

const HTML_LANG_EN = /<html\b[^>]*\blang\s*=\s*["']?en\b/i;
const HREFLANG_EN = /<link\b[^>]*\bhreflang\s*=\s*["']?en\b/i;
const ANCHOR = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
const HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const EN_PATH = /(?:^|\/)(?:en|eng|english)(?:\/|$|\.html?$)|[?&](?:lang|hl|language|locale)=en\b/i;
const EN_TEXT = /^(?:english|en|eng)$|\benglish\b/i;

function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
}

function isEnglishHref(href: string, base: URL): boolean {
  if (!href || /^(?:javascript|mailto|tel):/i.test(href)) return false;
  let u: URL;
  try {
    u = new URL(href, base);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  // 翻訳サービス経由のリンクは英語ページとみなさない。
  if (/(^|\.)translate\.(google|goog)\b/i.test(u.hostname) || /translate\.goog$/i.test(u.hostname)) {
    return false;
  }
  if (/^en\./i.test(u.hostname)) return true;
  return EN_PATH.test(u.pathname + u.search);
}

export function detectEnglishPage(html: string, pageUrl: string): EnglishPageStatus {
  if (HTML_LANG_EN.test(html) || HREFLANG_EN.test(html)) return "found";
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    return "notFound";
  }
  for (const m of html.matchAll(ANCHOR)) {
    const attrs = m[1] ?? "";
    const h = attrs.match(HREF);
    const href = h ? (h[1] ?? h[2] ?? h[3] ?? "") : "";
    if (isEnglishHref(href, base)) return "found";
    const text = stripTags(m[2] ?? "");
    if (text && text.length <= 40 && EN_TEXT.test(text) && href && !href.startsWith("#")) {
      if (!isTranslateLink(href, base)) return "found";
    }
  }
  return "notFound";
}

function isTranslateLink(href: string, base: URL): boolean {
  try {
    const u = new URL(href, base);
    return /translate/i.test(u.hostname);
  } catch {
    return true;
  }
}
