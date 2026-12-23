import type { DiagnosisResult } from "@reviewcheck/core";

/**
 * 口コミ100件未満を「件数が少ない店」とする。
 *
 * Places API (New) の openingDate は、businessStatus が FUTURE_OPENING
 * （これから開く店）のときだけ入る。過去の開店日は返らない。
 * だから「新しい店」はオープン日では分けない。
 *
 * 100件は Google の公式なしきい値ではない。周辺の老舗は数百件あることが多く、
 * その差だけを見ると次の一歩が遠すぎる。まず届く中間の目標として 100 件を置く。
 * 差そのもの（あと何件で競合に並ぶか）は、結果画面ではこの目標の下に残す。
 * OGPは、100件未満の店では中間目標を先に出す。
 *
 * 件数が少ないことは「新しい店」の証拠にならない（何年も続く店でも100件未満はある）。
 * だから文面に「オープン直後」「新しい店」などと書かない。開店日が分かる情報が無いため。
 */
export const EARLY_REVIEW_COUNT = 100;

/** 結果・共有文・OGPに置かない言葉。 */
export const BANNED_SHARE_WORDS = ["無料", "必ず", "保証", "今すぐ", "緊急"] as const;

export function isEarlyReviewShop(reviewCount: number): boolean {
  return Number.isFinite(reviewCount) && reviewCount >= 0 && reviewCount < EARLY_REVIEW_COUNT;
}

export interface EarlyGoalCopy {
  /** 100件までの残り。小数の口コミ数は切り捨ててから引く。 */
  rest: number;
  /** まずは100件へ、あとN件 */
  lead: string;
  timing: string;
  /** OGP・OG画像・要約で使う1文。 */
  text: string;
}

/**
 * 100件未満の中間目標。OGP、結果画面、LINE要約が同じしきい値と文面を使う。
 * 100件以上は null。
 */
export function earlyGoalCopy(reviewCount: number): EarlyGoalCopy | null {
  if (!isEarlyReviewShop(reviewCount)) return null;
  const rest = EARLY_REVIEW_COUNT - Math.floor(reviewCount);
  const lead = `まずは100件へ、あと${rest}件`;
  const timing = "件数が少ないうちは、1件ごとの差が大きく出ます";
  return { rest, lead, timing, text: `${lead}。${timing}` };
}

export function earlyShopLines(reviewCount: number): string[] | null {
  const goal = earlyGoalCopy(reviewCount);
  if (!goal) return null;
  return [`${goal.lead}。`, goal.timing];
}

/**
 * 100件未満の本文は、競合との差より先に中間目標を置く。
 * 100件以上、または既に目標の文で始まっているときはそのまま。
 */
export function leadWithEarlyGoal(reviewCount: number, text: string): string {
  const goal = earlyGoalCopy(reviewCount);
  if (!goal) return text;
  const lead = `${goal.text}。`;
  if (text.startsWith(goal.lead)) return text;
  return `${lead}${text}`;
}

export interface SharePreview {
  title: string;
  description: string;
  shopName: string;
  ratingText: string;
  ratingValue: number | null;
  reviewText: string;
  gapText: string;
  scoreText: string | null;
}

export function fallbackSharePreview(): SharePreview {
  return {
    title: "口コミ診断",
    description: "Googleマップの公開情報から計算した口コミの目安です。口コミチェック.jp",
    shopName: "口コミ診断",
    ratingText: "星 —",
    ratingValue: null,
    reviewText: "口コミ —",
    gapText: "公開情報からの目安です",
    scoreText: null,
  };
}

/**
 * Googleマップの店の共有リンク（Place ID だけ保存）のプレビュー。
 * 店名・星・口コミ数は保存していないので出さない。出すのは、うちが計算した点数だけ。
 * リンクプレビューのたびに Places API を呼ばない（LINE等の読み取りで費用が出ないように）。
 */
export function buildPlaceSharePreview(score: number): SharePreview {
  const base = fallbackSharePreview();
  const rounded = Number.isFinite(score) ? Math.round(score) : null;
  const scoreText = rounded == null ? null : `選ばれやすさ ${rounded}点（目安）`;
  return {
    ...base,
    title: scoreText ? `${scoreText}｜口コミ診断` : base.title,
    description: "開くと、いまのGoogleマップの情報で計算し直します。口コミチェック.jp",
    shopName: "Googleマップのお店",
    gapText: "開くと、いまの情報で計算し直します",
    scoreText,
  };
}

/** LINEのリンクプレビューとOG画像に出す文。数値は診断結果だけを使う。 */
export function buildSharePreview(result: DiagnosisResult): SharePreview {
  const store = result.input.store;
  const name = store.name?.trim() || "店舗";
  const ratingText = `星${store.rating.toFixed(1)}`;
  const reviewText = `口コミ${store.reviewCount}件`;
  const goal = earlyGoalCopy(store.reviewCount);
  const gapText = goal?.text ?? gapPreviewText(result);
  const score = Number.isFinite(result.score) ? Math.round(result.score) : null;
  return {
    title: `${name}｜★${store.rating.toFixed(1)}・${reviewText}`,
    description: `${gapText}。口コミチェック.jp`,
    shopName: name,
    ratingText,
    ratingValue: store.rating,
    reviewText,
    gapText,
    scoreText: score == null ? null : `選ばれやすさ ${score}点（目安）`,
  };
}

/**
 * 競合の口コミ数に並ぶまでの件数。
 * 星を上げるシミュレーション（画面の「あと何件」）とは別で、件数の差そのもの。
 */
export function gapPreviewText(result: DiagnosisResult): string {
  const diff = result.comparison?.reviewCountDiff;
  if (diff == null) {
    return "周辺のお店との比較は、今回の結果には含まれていません";
  }
  if (diff < 0) {
    return `競合に並ぶまであと約${Math.abs(diff)}件（目安）`;
  }
  if (diff > 0) {
    return "口コミ数は周辺の平均以上です（目安）";
  }
  return "口コミ数は周辺の平均と同じです（目安）";
}

/** LINEに貼る3行＋短いURL。 */
export function buildLineSummary(result: DiagnosisResult, shareUrl: string): string {
  return [ownLine(result), gapLine(result), nextActionLine(result), shareUrl].join("\n");
}

function ownLine(result: DiagnosisResult): string {
  const store = result.input.store;
  const name = store.name?.trim();
  const head = name ? `${name}：` : "";
  return `${head}星${store.rating.toFixed(1)}・口コミ${store.reviewCount}件`;
}

function gapLine(result: DiagnosisResult): string {
  const diff = result.comparison?.reviewCountDiff;
  if (diff == null) {
    return "周辺のお店との比較は、今回の結果には含まれていません";
  }
  if (diff < 0) {
    return `周辺の平均より口コミが約${Math.abs(diff)}件少ない状態です`;
  }
  if (diff > 0) {
    return `周辺の平均より口コミが約${diff}件多い状態です`;
  }
  return "口コミ数は周辺の平均と同じです";
}

function nextActionLine(result: DiagnosisResult): string {
  const goal = earlyGoalCopy(result.input.store.reviewCount);
  if (goal) {
    return `次にやること：${goal.text}`;
  }
  const five = result.simulation.scenarios.find((s) => s.id === "five-only");
  if (five && five.reviewsNeeded != null && five.reviewsNeeded > 0) {
    return `次にやること：星5の口コミがあと約${five.reviewsNeeded}件で、目標の星に近づく目安です`;
  }
  const diff = result.comparison?.reviewCountDiff;
  if (diff != null && diff < 0) {
    return "次にやること：周辺の口コミ数に近づける";
  }
  return "次にやること：いまの星と件数を維持する";
}
