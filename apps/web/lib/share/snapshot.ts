import { createHash } from "node:crypto";
import type {
  Competitor,
  CompetitorComparison,
  DiagnosisInput,
  DiagnosisResult,
  ImprovementPoint,
  RatingSimulation,
  ReviewAnalysis,
  ScoreFactor,
  StoreInput,
} from "@reviewcheck/core";
import { isShareId } from "./url";

/**
 * 共有スナップショットの保存期間は90日（Redis の TTL。見るたびに延ばさない）。
 *
 * - LINEで送ったリンクは、その場で開かれず、店主がスタッフと話す数週間後に
 *   開かれることがある。30日だと相談の途中で切れる。
 * - 星と口コミ数は動く。90日（四半期）を超えた数値は「いまの店」として
 *   見せるには古い。切れたあとは、もう一度診断すれば新しい短いURLになる。
 * - 保存するのは店舗の公開情報と診断結果だけ。診断した人の連絡先や端末情報は入れない。
 */
export const SHARE_TTL_SEC = 90 * 24 * 60 * 60;

export const SHARE_KEY_PREFIX = "rc:share:v1:";

export interface StoredShare {
  v: 1;
  id: string;
  savedAt: string;
  result: DiagnosisResult;
}

/** 診断した人の情報や、店舗の公開情報でないキーは残さない。 */
const DENY_KEYS = new Set([
  "email",
  "mail",
  "ip",
  "visitorip",
  "useragent",
  "ref",
  "refline",
  "authorname",
  "userid",
  "cookie",
  "token",
  "password",
  "session",
]);

export function shareKey(id: string): string {
  return `${SHARE_KEY_PREFIX}${id}`;
}

export function shareIdForResult(result: DiagnosisResult): string | null {
  const clean = sanitizeShareResult(result);
  if (!clean) return null;
  const id = createHash("sha256").update(stableStringify(clean)).digest("hex").slice(0, 12);
  return isShareId(id) ? id : null;
}

export function sanitizeShareResult(result: DiagnosisResult): DiagnosisResult | null {
  if (!result || typeof result !== "object") return null;
  const input = sanitizeInput(result.input);
  if (!input) return null;
  const score = finite(result.score, 0, 100);
  if (score == null) return null;
  const diagnosedAt = iso(result.diagnosedAt) ?? input.diagnosedAt;
  if (!diagnosedAt) return null;
  const ruleVersion = text(result.ruleVersion, 40);
  if (!ruleVersion) return null;
  const band = result.band;
  if (band !== "good" && band !== "fair" && band !== "weak" && band !== "poor") {
    return null;
  }

  const cleaned: DiagnosisResult = {
    input,
    diagnosedAt,
    ruleVersion,
    score: Math.round(score),
    band,
    summary: text(result.summary, 500) ?? "",
    factors: sanitizeFactors(result.factors),
    comparison: sanitizeComparison(result.comparison),
    simulation: sanitizeSimulation(result.simulation, input.store),
    improvements: sanitizeImprovements(result.improvements),
    disclaimer: text(result.disclaimer, 800) ?? "",
    providers: sanitizeProviders(result.providers),
  };
  const reviewAnalysis = sanitizeReviewAnalysis(result.reviewAnalysis);
  if (reviewAnalysis) cleaned.reviewAnalysis = reviewAnalysis;
  return cleaned;
}

export function parseStoredShare(raw: unknown): StoredShare | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Partial<StoredShare>;
  if (row.v !== 1 || !isShareId(row.id)) return null;
  const savedAt = iso(row.savedAt);
  const result = sanitizeShareResult(row.result as DiagnosisResult);
  if (!savedAt || !result) return null;
  return { v: 1, id: row.id, savedAt, result };
}

function sanitizeInput(input: DiagnosisInput | undefined): DiagnosisInput | null {
  const store = sanitizeStore(input?.store);
  if (!store || !input) return null;
  const diagnosedAt = iso(input.diagnosedAt);
  const next: DiagnosisInput = {
    store,
    competitors: sanitizeCompetitors(input.competitors),
  };
  const target = finite(input.targetRating, 1, 5);
  if (target != null) next.targetRating = round1(target);
  const ruleVersion = text(input.ruleVersion, 40);
  if (ruleVersion) next.ruleVersion = ruleVersion;
  if (diagnosedAt) next.diagnosedAt = diagnosedAt;
  return next;
}

function sanitizeStore(store: StoreInput | undefined): StoreInput | null {
  if (!store) return null;
  const rating = finite(store.rating, 0, 5);
  const reviewCount = finite(store.reviewCount, 0, 50_000_000);
  if (rating == null || reviewCount == null) return null;
  const next: StoreInput = {
    rating: round1(rating),
    reviewCount: Math.round(reviewCount),
  };
  const name = text(store.name, 120);
  const address = text(store.address, 200);
  const category = text(store.category, 80);
  const mapsUrl = httpUrl(store.mapsUrl);
  const placeId = text(store.placeId, 200);
  const phone = text(store.phone, 40);
  const website = httpUrl(store.website);
  if (name) next.name = name;
  if (address) next.address = address;
  if (category) next.category = category;
  if (mapsUrl) next.mapsUrl = mapsUrl;
  if (placeId) next.placeId = placeId;
  if (phone) next.phone = phone;
  if (website) next.website = website;
  if (typeof store.hasOpeningHours === "boolean") next.hasOpeningHours = store.hasOpeningHours;
  if (typeof store.hasPhotos === "boolean") next.hasPhotos = store.hasPhotos;
  if (typeof store.hasOwnerReplies === "boolean") next.hasOwnerReplies = store.hasOwnerReplies;
  const low = finite(store.lowRatingRatio, 0, 1);
  if (low != null) next.lowRatingRatio = low;
  const days = finite(store.daysSinceLastReview, 0, 36500);
  if (days != null) next.daysSinceLastReview = Math.round(days);
  const lat = finite(store.lat, -90, 90);
  const lng = finite(store.lng, -180, 180);
  if (lat != null && lng != null) {
    next.lat = lat;
    next.lng = lng;
  }
  if (store.source === "places" || store.source === "mock" || store.source === "manual") {
    next.source = store.source;
  }
  return next;
}

function sanitizeCompetitors(list: Competitor[] | undefined): Competitor[] {
  if (!Array.isArray(list)) return [];
  const out: Competitor[] = [];
  for (const item of list.slice(0, 20)) {
    const rating = finite(item?.rating, 0, 5);
    const reviewCount = finite(item?.reviewCount, 0, 50_000_000);
    if (rating == null || reviewCount == null) continue;
    const next: Competitor = {
      rating: round1(rating),
      reviewCount: Math.round(reviewCount),
    };
    const name = text(item.name, 120);
    const mapsUrl = httpUrl(item.mapsUrl);
    const placeId = text(item.placeId, 200);
    const lat = finite(item.lat, -90, 90);
    const lng = finite(item.lng, -180, 180);
    if (name) next.name = name;
    if (mapsUrl) next.mapsUrl = mapsUrl;
    if (placeId) next.placeId = placeId;
    if (lat != null && lng != null) {
      next.lat = lat;
      next.lng = lng;
    }
    out.push(next);
  }
  return out;
}

function sanitizeFactors(list: ScoreFactor[] | undefined): ScoreFactor[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).flatMap((item) => {
    const id = text(item?.id, 60);
    const title = text(item?.title, 80);
    const message = text(item?.message, 400);
    const points = finite(item?.points, 0, 100);
    const max = finite(item?.max, 0, 100);
    const status = item?.status;
    if (!id || !title || !message || points == null || max == null) return [];
    if (status !== "good" && status !== "warn" && status !== "bad" && status !== "info") {
      return [];
    }
    return [
      {
        id,
        title,
        status,
        message,
        points,
        max,
        estimated: item.estimated === true,
      },
    ];
  });
}

function sanitizeComparison(
  comparison: CompetitorComparison | null | undefined,
): CompetitorComparison | null {
  if (!comparison) return null;
  const avgRating = finite(comparison.avgRating, 0, 5);
  const avgReviewCount = finite(comparison.avgReviewCount, 0, 50_000_000);
  const ratingDiff = finite(comparison.ratingDiff, -5, 5);
  const reviewCountDiff = finite(comparison.reviewCountDiff, -50_000_000, 50_000_000);
  const ratingRank = finite(comparison.ratingRank, 1, 100);
  const reviewCountRank = finite(comparison.reviewCountRank, 1, 100);
  const total = finite(comparison.total, 1, 100);
  if (
    avgRating == null ||
    avgReviewCount == null ||
    ratingDiff == null ||
    reviewCountDiff == null ||
    ratingRank == null ||
    reviewCountRank == null ||
    total == null
  ) {
    return null;
  }
  return {
    avgRating: round1(avgRating),
    avgReviewCount: Math.round(avgReviewCount),
    ratingDiff: round1(ratingDiff),
    reviewCountDiff: Math.round(reviewCountDiff),
    ratingRank: Math.round(ratingRank),
    reviewCountRank: Math.round(reviewCountRank),
    total: Math.round(total),
  };
}

function sanitizeSimulation(
  simulation: RatingSimulation | undefined,
  store: StoreInput,
): RatingSimulation {
  const basis = simulation?.targetBasis;
  const targetBasis =
    basis === "competitor" || basis === "preset" || basis === "custom" ? basis : "preset";
  const scenarios = Array.isArray(simulation?.scenarios)
    ? simulation.scenarios.slice(0, 6).flatMap((item) => {
        const id = text(item?.id, 40);
        const label = text(item?.label, 80);
        const note = text(item?.note, 300);
        const newReviewStar = finite(item?.newReviewStar, 1, 5);
        if (!id || !label || !note || newReviewStar == null) return [];
        const needed =
          item.reviewsNeeded == null ? null : finite(item.reviewsNeeded, 0, 1_000_000);
        const resulting =
          item.resultingRating == null ? null : finite(item.resultingRating, 0, 5);
        if (item.reviewsNeeded != null && needed == null) return [];
        return [
          {
            id,
            label,
            newReviewStar: round1(newReviewStar),
            reviewsNeeded: needed == null ? null : Math.round(needed),
            resultingRating: resulting == null ? null : round1(resulting),
            note,
          },
        ];
      })
    : [];
  return {
    currentRating: store.rating,
    currentReviewCount: store.reviewCount,
    targetRating: finite(simulation?.targetRating, 0, 5) ?? store.rating,
    targetBasis,
    scenarios,
  };
}

function sanitizeImprovements(list: ImprovementPoint[] | undefined): ImprovementPoint[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 12).flatMap((item) => {
    const id = text(item?.id, 60);
    const title = text(item?.title, 80);
    const detail = text(item?.detail, 400);
    const priority = item?.priority;
    if (!id || !title || !detail) return [];
    if (priority !== "high" && priority !== "medium" && priority !== "low") return [];
    return [{ id, priority, title, detail }];
  });
}

function sanitizeReviewAnalysis(
  analysis: ReviewAnalysis | null | undefined,
): ReviewAnalysis | undefined {
  if (!analysis || typeof analysis !== "object") return undefined;
  const note = text(analysis.note, 400);
  if (!note) return undefined;
  const count = finite(analysis.count, 0, 20);
  if (count == null) return undefined;
  const cleaned = deepClean(analysis) as ReviewAnalysis;
  return {
    count: Math.round(count),
    positiveCount: Math.round(finite(cleaned.positiveCount, 0, 20) ?? 0),
    neutralCount: Math.round(finite(cleaned.neutralCount, 0, 20) ?? 0),
    negativeCount: Math.round(finite(cleaned.negativeCount, 0, 20) ?? 0),
    avgSampledRating:
      cleaned.avgSampledRating == null
        ? null
        : (finite(cleaned.avgSampledRating, 0, 5) ?? null),
    aspects: Array.isArray(cleaned.aspects) ? cleaned.aspects.slice(0, 8) : [],
    positiveAspects: stringList(cleaned.positiveAspects),
    concernAspects: stringList(cleaned.concernAspects),
    flaggedKeywords: stringList(cleaned.flaggedKeywords),
    ...(text(cleaned.sampleHighlight, 280)
      ? { sampleHighlight: text(cleaned.sampleHighlight, 280) }
      : {}),
    ...(text(cleaned.sampleConcern, 280)
      ? { sampleConcern: text(cleaned.sampleConcern, 280) }
      : {}),
    note,
  };
}

function sanitizeProviders(list: string[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => typeof item === "string" && /^[a-z0-9-]{1,40}$/.test(item))
    .slice(0, 4);
}

function deepClean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepClean);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (DENY_KEYS.has(key.toLowerCase())) continue;
    out[key] = deepClean(child);
  }
  return out;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const line = text(item, 40);
    return line ? [line] : [];
  });
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, max);
}

function finite(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function iso(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return undefined;
  return new Date(time).toISOString();
}

function httpUrl(value: unknown): string | undefined {
  const raw = text(value, 500);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = sortValue((value as Record<string, unknown>)[key]);
  }
  return out;
}
