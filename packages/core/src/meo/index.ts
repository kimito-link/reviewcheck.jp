/**
 * MEO の所見（M系）。Googleマップでの見つかりやすさについて、
 * コンサルタントが店ごとに出していた助言を、測れた事実から決定的に出す。
 *
 * 元になった助言（2026-12-04、京都の寿司店への助言）:
 * - 順位は「関連性・距離・知名度」で決まり、英語かどうかは入っていない。
 * - 知名度には口コミの数と評価が入る。上位店との件数の差を見る。
 * - 日本語は残して英語を書き足す。店名を日本語と英語で並べない。
 * - 多言語ではなく英語ページを1つ。ほかの言語は来店客の国を見てから。
 *
 * 決まりごと（findings/index.ts の K系と同じ）:
 * - 追加の API 呼び出しはしない。診断がすでに持っている値だけを使う。
 * - 値が無い・少なすぎるときは所見を出さない（fail-closed）。
 * - 順位が上がる・効果が出る、とは書かない。現在形の事実と、今日できることだけ。
 * - Google のルールは変わるので、根拠ごとに出典 URL と確認日を持たせる。
 *   見直すときは MEO_SOURCES の checkedAt を更新する。
 */

import type { Competitor, DiagnosisResult } from "../types/index";

export type MeoFindingKey = "M1" | "M2" | "M3" | "M4" | "M5";

export * from "./englishPage";
export * from "./englishQuery";

export interface MeoSource {
  label: string;
  url: string;
  /** 内容を最後に確かめた日（YYYY-MM-DD）。 */
  checkedAt: string;
}

export interface MeoFinding {
  key: MeoFindingKey;
  name: string;
  finding: string;
  structure: string;
  selfCare: string;
  sources: MeoSource[];
}

/** 根拠の出典。ルールが変わったらここだけを直す。 */
export const MEO_SOURCES = {
  localRanking: {
    label: "Google ビジネス プロフィール ヘルプ「ローカル検索結果のランキングを改善する方法」",
    url: "https://support.google.com/business/answer/7091?hl=ja",
    checkedAt: "2026-12-07",
  },
  nameGuidelines: {
    label: "Google ビジネス プロフィール ヘルプ「Google でのビジネス情報に関するガイドライン」",
    url: "https://support.google.com/business/answer/3038177?hl=ja",
    checkedAt: "2026-12-07",
  },
} as const satisfies Record<string, MeoSource>;

export const MEO_TEXTS = {
  heading: "Googleマップでの見つかりやすさ",
  lead: "Googleは、検索結果の順位が「検索した言葉との関連性」「検索した人からの距離」「知名度（口コミの数と評価を含む）」で決まると説明しています。今回の値から、このうち確かめられたことを並べています。",
  sourcesLabel: "根拠",
  checkedAtLabel: "確認日",
} as const;

/** 日本語の文字（ひらがな・カタカナ・漢字）。 */
const JAPANESE_CHAR = /[぀-ゟ゠-ヿ㐀-鿿ｦ-ﾟ]/g;
/** ローマ字の語（2文字以上）。 */
const LATIN_WORD = /[A-Za-z][A-Za-z'’&.-]*[A-Za-z]/g;

/**
 * 店名に日本語とローマ字の両方が、それなりの長さで入っているか。
 * 「BAR」「CAFE」のような短い語だけなら対象にしない（ローマ字が合計4文字未満）。
 * 正式な店名がもともと両方を含む店もあるので、出す文面は「ご確認ください」にとどめる。
 */
export function hasBilingualStoreName(name: string | undefined): boolean {
  if (!name) return false;
  const jp = name.match(JAPANESE_CHAR) ?? [];
  if (jp.length < 2) return false;
  const latinWords = name.match(LATIN_WORD) ?? [];
  const latinLength = latinWords.reduce((n, w) => n + w.replace(/[^A-Za-z]/g, "").length, 0);
  return latinLength >= 4;
}

/** 上位3店（口コミ数の多い順）。自店は除く。件数の無い店は除く。 */
export function topCompetitorsByReviews(
  competitors: Competitor[],
  ownPlaceId?: string,
  limit = 3,
): Competitor[] {
  return competitors
    .filter((c) => !(ownPlaceId && c.placeId === ownPlaceId))
    .filter((c) => Number.isFinite(c.reviewCount) && c.reviewCount > 0)
    .slice()
    .sort((a, b) => b.reviewCount - a.reviewCount)
    .slice(0, limit);
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: "英語",
  zh: "中国語",
  ko: "韓国語",
  fr: "フランス語",
  de: "ドイツ語",
  es: "スペイン語",
  it: "イタリア語",
  th: "タイ語",
  vi: "ベトナム語",
  id: "インドネシア語",
  pt: "ポルトガル語",
  ru: "ロシア語",
};

/** 口コミ言語の件数を、共有URL経由の不正な値から守りつつ読む。 */
export function readReviewLanguageCounts(
  raw: unknown,
): Record<string, number> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, number> = {};
  let total = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z]{2,3}$/.test(key)) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 50) continue;
    out[key] = value;
    total += value;
  }
  return total > 0 ? out : null;
}

function formatCount(n: number): string {
  return Math.round(n).toLocaleString("ja-JP");
}

const M1: { matches: (r: DiagnosisResult) => boolean; build: (r: DiagnosisResult) => MeoFinding } = {
  matches: (r) => hasBilingualStoreName(r.input.store.name),
  build: (r) => ({
    key: "M1",
    name: "店名の書き方の確認",
    finding: `Googleマップの店名「${r.input.store.name}」には、日本語とローマ字の両方が入っています。`,
    structure:
      "Googleのガイドラインでは、同じ店名を日本語と英語のように複数の言語・文字で繰り返す書き方は認められていません。店の看板にそう書いてある場合も同じ扱いです。ガイドラインに合わない店名は、Google側での修正やプロフィール停止の対象になります。",
    selfCare:
      "ローマ字の部分が店名の読みや英訳の繰り返しであれば、日本語の店名だけに戻すところから始められます。英語で探す方への案内は、店名ではなく説明文や英語のページで行えます。",
    sources: [MEO_SOURCES.nameGuidelines],
  }),
};

const M2_MIN_TOP_COUNT = 30;
const M2_GAP_FACTOR = 3;

const M2 = {
  matches: (r: DiagnosisResult) => {
    const top = topCompetitorsByReviews(r.input.competitors ?? [], r.input.store.placeId);
    if (top.length < 3) return false;
    const third = top[2]!.reviewCount;
    return third >= M2_MIN_TOP_COUNT && r.input.store.reviewCount * M2_GAP_FACTOR <= third;
  },
  build: (r: DiagnosisResult): MeoFinding => {
    const top = topCompetitorsByReviews(r.input.competitors ?? [], r.input.store.placeId);
    const counts = top.map((c) => `${formatCount(c.reviewCount)}件`).join("・");
    const own = formatCount(r.input.store.reviewCount);
    return {
      key: "M2",
      name: "知名度の差",
      finding: `周辺の同業で口コミ数が多い上位3店は${counts}、あなたのお店は${own}件です。`,
      structure:
        "Googleが順位の決まり方として挙げているのは、検索した言葉との関連性、検索した人からの距離、知名度の3つです。知名度には口コミの数と評価が含まれます。表示する言語（日本語か英語か）は、この3つには入っていません。",
      selfCare:
        "感想を書いてもらう入口（会計時のひと言・レジ横のQR・LINEでのご案内など）を1つだけ決め、全スタッフで同じ案内をするところから始められます。謝礼と引き換えの依頼や高評価の指定は、Googleのポリシーで認められていません。",
      sources: [MEO_SOURCES.localRanking],
    };
  },
};

const M3 = {
  matches: (r: DiagnosisResult) => {
    const counts = readReviewLanguageCounts(r.input.store.reviewLanguageCounts);
    if (!counts) return false;
    return Object.entries(counts).some(([code, n]) => code !== "ja" && n > 0);
  },
  build: (r: DiagnosisResult): MeoFinding => {
    const counts = readReviewLanguageCounts(r.input.store.reviewLanguageCounts)!;
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const foreign = Object.entries(counts)
      .filter(([code]) => code !== "ja")
      .sort((a, b) => b[1] - a[1]);
    const foreignTotal = foreign.reduce((n, [, c]) => n + c, 0);
    const breakdown = foreign
      .map(([code, n]) => `${LANGUAGE_NAMES[code] ?? "その他の言語"}${n}件`)
      .join("・");
    return {
      key: "M3",
      name: "日本語以外の口コミ",
      finding: `Googleが表示した口コミ${total}件のうち${foreignTotal}件が、日本語以外（${breakdown}）で書かれています。表示された一部の口コミから数えた目安です。`,
      structure:
        "英語で「地名＋料理名」と検索する方が読むのは、英語で書かれた情報です。日本語の説明を英語に書き換えると、日本のお客様が読みにくくなります。ほかの言語のページは、その言語で検索する方に向けたものです。",
      selfCare:
        "ビジネスプロフィールの説明文は日本語を残したまま、その下に英語で要点（料理・価格帯・予約方法）を書き足すところから始められます。英語のメニューがあれば、その写真を1枚追加できます。" +
        // 英語ページの有無を確かめられた店は M4（または不要）に任せ、ここでは繰り返さない。
        (r.input.store.websiteEnglish
          ? ""
          : "ウェブサイトは、まず英語のページを1つ（メニューと価格・営業時間・行き方・予約方法）用意する形が考えられます。"),
      sources: [MEO_SOURCES.localRanking],
    };
  },
};

function websiteHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * 旅行者が探しに来やすい業種（飲食・宿）。Google の業種表示名（日本語）で見る。
 * 口コミの言語は、日本語で問い合わせると日本語の口コミが優先して返るため、
 * 外国人客の多い店でも数えられないことがある（2026-12-07 本番で確認）。
 */
const HOSPITALITY_CATEGORY =
  /料理|食堂|レストラン|寿司|鮨|すし|ラーメン|そば|蕎麦|うどん|カフェ|喫茶|居酒屋|バー|焼肉|焼き鳥|焼鳥|天ぷら|とんかつ|定食|ダイニング|ビストロ|割烹|料亭|お好み焼|たこ焼|丼|ホテル|旅館|宿|ゲストハウス|ホステル|民泊/;

export function isHospitalityCategory(category: string | undefined): boolean {
  return Boolean(category && HOSPITALITY_CATEGORY.test(category));
}

/**
 * M4「英語のページ」: 登録サイトに英語の入口が見つからなかった店のうち、
 * 日本語以外の口コミがある店か、飲食・宿の店。
 */
const M4 = {
  matches: (r: DiagnosisResult) =>
    r.input.store.websiteEnglish === "notFound" &&
    websiteHost(r.input.store.website) != null &&
    (M3.matches(r) || isHospitalityCategory(r.input.store.category)),
  build: (r: DiagnosisResult): MeoFinding => ({
    key: "M4",
    name: "英語のページ",
    finding: `登録されているウェブサイト（${websiteHost(r.input.store.website)}）のトップページには、英語のページやその入口が見当たりませんでした。${
      M3.matches(r) ? "" : "英語で探して来店される方がいるお店に向けた内容です。"
    }`,
    structure:
      "英語で検索する方に合うのは、英語で書かれたページです。英語のページがあるだけで上位に出るとは言えませんが、英語で探す方に見つけてもらうための前提になります。ほかの言語に広げるかどうかは、来店される方の国を見てから決める形で足ります。",
    selfCare:
      "メニューと価格・営業時間・行き方・予約方法の4つを英語で書いたページを1つ用意し、トップページから「English」のリンクでつなぐところから始められます。日本語のページは書き換えずに残します。",
    sources: [MEO_SOURCES.localRanking],
  }),
};

/** 英語検索の結果を、共有URL経由の不正な値から守りつつ読む。 */
export function readEnglishSearch(
  raw: unknown,
): { query: string; rank: number | null } | null {
  if (!raw || typeof raw !== "object") return null;
  const { query, rank } = raw as { query?: unknown; rank?: unknown };
  if (typeof query !== "string" || !/^[a-z][a-z ]{1,60}$/.test(query)) return null;
  if (rank === null) return { query, rank: null };
  if (typeof rank === "number" && Number.isInteger(rank) && rank >= 1 && rank <= 20) {
    return { query, rank };
  }
  return null;
}

/** M5「英語での検索」: 英語の検索語で、自店が何番目に出るか（測れたときだけ）。 */
const M5 = {
  matches: (r: DiagnosisResult) => readEnglishSearch(r.input.store.englishSearch) != null,
  build: (r: DiagnosisResult): MeoFinding => {
    const { query, rank } = readEnglishSearch(r.input.store.englishSearch)!;
    const where =
      rank == null
        ? `20番目までに、あなたのお店は入っていませんでした。`
        : `あなたのお店は${rank}番目に出ました。`;
    return {
      key: "M5",
      name: "英語での検索",
      finding: `英語で「${query}」と検索したときのGoogleの結果（20件まで）では、${where}`,
      structure:
        "Googleマップの順位は、検索した人のいる場所や端末で変わるので、この順番は目安です。順位を決めるのは、検索した言葉との関連性・距離・知名度で、英語で書かれているかどうかはその中に入っていません。英語で探す方にお店の内容が伝わる材料（英語の説明・英語のページ）と、口コミの数と評価が関わります。",
      selfCare:
        rank != null && rank <= 3
          ? "月に一度、同じ言葉で検索して、この順番が動いていないかを見る習慣で、変化に自分で気づけます。"
          : "ビジネスプロフィールの説明文の日本語の下に、料理名や地名を含む英語の要点を書き足すところから始められます。店名は日本語のまま変えません。",
      sources: [MEO_SOURCES.localRanking],
    };
  },
};

/** 優先順: 店名（停止の対象になり得る）→ 英語での検索 → 知名度の差 → 言語 → 英語のページ。 */
const MEO_FINDING_DEFS = [M1, M5, M2, M3, M4];

/**
 * MEO の所見を優先順にすべて返す。デモ（mock）や口コミ0件のときは空。
 * あてはまる所見が無ければ空配列（無理に何かを言わない）。
 */
export function selectMeoFindings(result: DiagnosisResult): MeoFinding[] {
  const store = result?.input?.store;
  if (!store) return [];
  if (store.source === "mock") return [];
  if (!(store.reviewCount >= 1)) return [];
  return MEO_FINDING_DEFS.filter((d) => d.matches(result)).map((d) => d.build(result));
}
