import { competitorPlacesRequest } from "../catchment/index";
import type { Competitor, StoreInput } from "../types/index";
import type { ReviewItem } from "../reviews/index";
import { readPoint } from "../utils/geo";
import {
  parseMapsUrl,
  isShortMapsUrl,
  looksLikeUrl,
  isAllowedMapsHost,
} from "../utils/mapsUrl";
import { normalizeRating, toCount } from "../utils/number";
import type { StoreDataProvider, StoreQuery } from "./types";

/** 店舗取得の付帯情報（競合検索に使う座標・業種） */
export interface StoreContext {
  lat?: number;
  lng?: number;
  /** Places の primaryType（例: "ramen_restaurant"）。業種の検索語に使う。 */
  primaryType?: string;
  placeId?: string;
  /** 日本語の業種表示名。店名に業種が無いときの検索語。 */
  category?: string;
  /** 店舗名。業種語（ラーメン等）が含まれるときの検索語。 */
  name?: string;
}

export interface FetchCompetitorsOptions {
  /** 検索半径（メートル）。省略時は業種ごとの商圏。 */
  radius?: number;
  /** 返す競合の最大件数。省略時は1回の検索が返す最大20件。 */
  limit?: number;
}

/**
 * 周辺競合の FieldMask。
 * rating / userRatingCount で Nearby Search は Enterprise になる。
 * location はそれより下の Essentials なので、この1項目を足しても SKU は上がらない。
 * 呼び出し回数も増えない（同じ searchNearby の応答に座標が入る）。
 * reviews は足さない（SKU が上がるため）。
 */
export const COMPETITOR_SEARCH_FIELD_MASK =
  "places.id,places.displayName,places.rating,places.userRatingCount,places.googleMapsUri,places.location";

/** 英語検索での位置。places.id だけ（IDs Only SKU・無料）。ほかの項目を足すと有料になる。 */
export const ENGLISH_RANK_FIELD_MASK = "places.id";

/**
 * 店舗本体の Place Details FieldMask。
 * 1回の Place Details に載せる。項目を足しても呼び出し回数は増えない。
 * regularOpeningHours と currentOpeningHours は、rating と同じ
 * Place Details Enterprise。reviews が既に Enterprise + Atmosphere なので、
 * 営業時間を足しても SKU は上がらない。
 *
 * currentOpeningHours は、これから7日分（特別営業を含む）と nextOpenTime。
 * Googleマップの「営業開始 17:00」はこちらだけに入り、regularOpeningHours
 * （通常の週次スケジュール）が欠けることがある。
 * openingDate は「これから開く店」（FUTURE_OPENING）にしか返らない。
 * 過去の開店日ではないので、ここには入れない。
 */
export const PLACE_DETAILS_FIELD_MASK = [
  "id",
  "displayName",
  "formattedAddress",
  "rating",
  "userRatingCount",
  "primaryType",
  "primaryTypeDisplayName",
  "internationalPhoneNumber",
  "websiteUri",
  "googleMapsUri",
  "regularOpeningHours",
  "currentOpeningHours",
  "location",
  "reviews",
].join(",");

/**
 * 営業時間が登録されているか。
 * 空オブジェクト `{}` や openNow だけでは「登録あり」にしない。
 * 期間・曜日の説明・次に開く/閉まる時刻・特別日のいずれかがあるときだけ true。
 * regular と current のどちらに入っていても true。
 */
export function hasRegisteredOpeningHours(...sources: unknown[]): boolean {
  return sources.some(openingHoursPresent);
}

function openingHoursPresent(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const hours = value as {
    periods?: unknown;
    weekdayDescriptions?: unknown;
    specialDays?: unknown;
    nextOpenTime?: unknown;
    nextCloseTime?: unknown;
  };
  if (Array.isArray(hours.periods) && hours.periods.length > 0) return true;
  if (Array.isArray(hours.specialDays) && hours.specialDays.length > 0) return true;
  if (
    Array.isArray(hours.weekdayDescriptions) &&
    hours.weekdayDescriptions.some(
      (line) => typeof line === "string" && line.trim() !== "",
    )
  ) {
    return true;
  }
  if (typeof hours.nextOpenTime === "string" && hours.nextOpenTime.trim() !== "") {
    return true;
  }
  if (typeof hours.nextCloseTime === "string" && hours.nextCloseTime.trim() !== "") {
    return true;
  }
  return false;
}

/**
 * Google Places API (v1 / Places API New) adapter。
 * 環境変数 GOOGLE_PLACES_API_KEY が設定されているときのみ有効。
 *
 * 取得方針（Places APIの制限内）:
 *   - Text Search で place を特定 → Place Details で rating / userRatingCount /
 *     座標・業種・基本情報を取得する。
 *   - 競合は業種の語で Text Search を1回（飲食は半径12kmを上限にした関連度）。
 *     表に無い業種だけ searchNearby。評価・口コミ数はその1回の応答で取る。
 *   - reviews は最大5件程度しか返らないため、口コミの完全取得は前提にしない。
 *
 * 詳細な接続手順は docs/api-design.md を参照。
 */
export class GooglePlacesProvider implements StoreDataProvider {
  name = "google-places";

  private get apiKey(): string | undefined {
    return typeof process !== "undefined"
      ? process.env?.GOOGLE_PLACES_API_KEY
      : undefined;
  }

  isEnabled(): boolean {
    return Boolean(this.apiKey);
  }

  async fetchStore(query: StoreQuery): Promise<StoreInput | null> {
    const detailed = await this.fetchStoreDetailed(query);
    return detailed?.store ?? null;
  }

  /** 店舗本体＋座標・業種（競合検索の起点）＋代表口コミをまとめて取得 */
  async fetchStoreDetailed(
    query: StoreQuery,
  ): Promise<{
    store: StoreInput;
    context: StoreContext;
    reviews: ReviewItem[];
  } | null> {
    const key = this.apiKey;
    if (!key) return null;
    try {
      const placeId = await this.resolvePlaceId(query, key);
      if (!placeId) return null;
      return await this.fetchDetails(placeId, key);
    } catch {
      return null;
    }
  }

  /**
   * 起点店舗の商圏から同業を1回で取る。
   * 飲食は Text Search（関連度）。半径1.5kmの Nearby だと諏訪の同業が落ちる。
   * 件数ぶんの追加リクエストはしない。
   */
  async fetchCompetitors(
    context: StoreContext,
    options: FetchCompetitorsOptions = {},
  ): Promise<Competitor[]> {
    const key = this.apiKey;
    if (!key) return [];
    const request = competitorPlacesRequest(context, options);
    if (!request) return [];

    try {
      const res = await fetch(
        `https://places.googleapis.com/v1/places:${request.endpoint}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": key,
            "X-Goog-FieldMask": COMPETITOR_SEARCH_FIELD_MASK,
          },
          body: JSON.stringify(request.body),
        },
      );
      if (!res.ok) return [];

      const data = (await res.json()) as { places?: NearbyPlace[] };
      return toCompetitors(data.places ?? [], context.placeId, request.limit);
    } catch {
      return [];
    }
  }

  /**
   * 現在地周辺の店舗候補を取得する（摩擦ゼロの入口用）。
   * ユーザーが店名やURLを入力しなくても、近い順に候補を出してワンタップ診断につなげる。
   * 1回の searchNearby で各店舗の評価・口コミ数まで取得（追加リクエストなし）。
   */
  async searchNearbyStores(
    lat: number,
    lng: number,
    options: { radius?: number; limit?: number } = {},
  ): Promise<NearbyStore[]> {
    const key = this.apiKey;
    if (!key) return [];
    if (typeof lat !== "number" || typeof lng !== "number") return [];

    const radius = options.radius ?? 500;
    const limit = options.limit ?? 12;

    try {
      const res = await fetch(
        "https://places.googleapis.com/v1/places:searchNearby",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": key,
            "X-Goog-FieldMask":
              "places.id,places.displayName,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.formattedAddress,places.googleMapsUri",
          },
          body: JSON.stringify({
            maxResultCount: 20,
            // 現在地に近い順（自分の店を見つけやすくする）
            rankPreference: "DISTANCE",
            languageCode: "ja",
            regionCode: "JP",
            locationRestriction: {
              circle: { center: { latitude: lat, longitude: lng }, radius },
            },
          }),
        },
      );
      if (!res.ok) return [];
      const data = (await res.json()) as { places?: NearbyDetailPlace[] };
      return (data.places ?? [])
        .filter((p) => p.id)
        .slice(0, limit)
        .map((p) => ({
          placeId: p.id as string,
          name: p.displayName?.text,
          rating:
            typeof p.rating === "number" ? normalizeRating(p.rating) : undefined,
          reviewCount:
            typeof p.userRatingCount === "number"
              ? toCount(p.userRatingCount)
              : undefined,
          category: p.primaryTypeDisplayName?.text,
          address: p.formattedAddress,
          mapsUrl: p.googleMapsUri,
        }));
    } catch {
      return [];
    }
  }

  /** クエリから place_id を特定する */
  private async resolvePlaceId(
    query: StoreQuery,
    key: string,
  ): Promise<string | null> {
    if (query.placeId) return query.placeId;

    let parsed = query.mapsUrl ? parseMapsUrl(query.mapsUrl) : null;

    // 短縮URL（share.google / maps.app.goo.gl 等）や、名前・place_id を
    // 取り出せないURLは、リダイレクトを追って展開してから再解析する。
    // SSRF対策: Googleマップ系URLと確認できた場合（isMapsUrl）のみ展開する。
    // 任意ホストへのfetchを避けるため、Maps系と判定できないURLは展開しない。
    if (
      query.mapsUrl &&
      parsed?.isMapsUrl &&
      (isShortMapsUrl(query.mapsUrl) || !parsed?.placeId) &&
      !parsed?.nameGuess
    ) {
      const expanded = await this.expandUrl(query.mapsUrl);
      if (expanded) {
        const reparsed = parseMapsUrl(expanded.url);
        parsed = {
          isMapsUrl: true,
          placeId: reparsed.placeId ?? parsed?.placeId,
          nameGuess:
            reparsed.nameGuess ??
            extractTitleName(expanded.body) ??
            parsed?.nameGuess,
          lat: reparsed.lat ?? parsed?.lat,
          lng: reparsed.lng ?? parsed?.lng,
          cid: reparsed.cid ?? parsed?.cid,
        };
      }
    }

    if (parsed?.placeId) return parsed.placeId;

    // URL文字列そのものは検索語にしない（誤検索の防止）。
    const rawText = query.text?.trim();
    const text =
      rawText && !looksLikeUrl(rawText) ? rawText : parsed?.nameGuess;
    if (!text) return null;

    const body: Record<string, unknown> = {
      textQuery: text,
      languageCode: "ja",
      regionCode: "JP",
    };
    if (typeof parsed?.lat === "number" && typeof parsed?.lng === "number") {
      body.locationBias = {
        circle: {
          center: { latitude: parsed.lat, longitude: parsed.lng },
          radius: 500,
        },
      };
    }

    const res = await fetch(
      "https://places.googleapis.com/v1/places:searchText",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": "places.id,places.displayName",
        },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      places?: { id?: string }[];
    };
    return data.places?.[0]?.id ?? null;
  }

  /**
   * 英語の検索語で Text Search し、自店が何番目か（1始まり）を返す。20件に無ければ null。
   * FieldMask は places.id だけ＝「Text Search Essentials (IDs Only)」で、
   * Google の価格表では無料・上限なし（2026-12-07 確認）。失敗したら undefined（未測定）。
   */
  async englishSearchRank(
    textQuery: string,
    placeId: string,
  ): Promise<number | null | undefined> {
    const key = this.apiKey;
    if (!key) return undefined;
    try {
      const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": ENGLISH_RANK_FIELD_MASK,
        },
        body: JSON.stringify({ textQuery, languageCode: "en", regionCode: "JP", pageSize: 20 }),
      });
      if (!res.ok) return undefined;
      const data = (await res.json()) as { places?: { id?: string }[] };
      const ids = (data.places ?? []).map((p) => p.id);
      const own = placeId.replace(/^places\//, "");
      const i = ids.indexOf(own);
      return i >= 0 ? i + 1 : null;
    } catch {
      return undefined;
    }
  }

  /** 短縮URLをリダイレクト追跡で展開し、最終URLとHTML本文を返す */
  private async expandUrl(
    raw: string,
  ): Promise<{ url: string; body: string } | null> {
    // SSRF対策: 各ホップでGoogleマップ系ホストであることを再確認しながら
    // リダイレクトを手動追跡する（redirect: "follow" は転送先を検証できないため使わない）。
    const MAX_REDIRECTS = 5;
    let currentUrl = raw;
    try {
      for (let i = 0; i < MAX_REDIRECTS; i++) {
        if (!isAllowedMapsHost(currentUrl)) return null;
        const res = await fetch(currentUrl, {
          redirect: "manual",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
            "Accept-Language": "ja",
          },
        });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) return null;
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        if (!res.ok) return null;
        const body = await res.text().catch(() => "");
        return { url: res.url || currentUrl, body };
      }
      return null;
    } catch {
      return null;
    }
  }

  /** Place Details を取得して StoreInput＋座標・業種＋代表口コミに変換 */
  private async fetchDetails(
    placeId: string,
    key: string,
  ): Promise<{
    store: StoreInput;
    context: StoreContext;
    reviews: ReviewItem[];
  } | null> {
    const fields = PLACE_DETAILS_FIELD_MASK;

    // languageCode=ja を付けないと displayName / primaryTypeDisplayName が英語で返る
    // （例: "Ramen restaurant"）。カテゴリ等を日本語にするため必須。
    const res = await fetch(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=ja&regionCode=JP`,
      {
        headers: {
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": fields,
        },
      },
    );
    if (!res.ok) return null;

    const p = (await res.json()) as PlaceDetails;
    if (typeof p.rating !== "number") return null;

    // 注: Places API では「最新口コミの鮮度」「オーナー返信の網羅」「低評価比率」は
    // 安定して取得できないため未確認（undefined）のままにし、スコア側で推定値扱いにする。
    const point = readPoint(p.location?.latitude, p.location?.longitude);
    const languageCounts = countReviewLanguages(p.reviews);
    const store: StoreInput = {
      name: p.displayName?.text,
      address: p.formattedAddress,
      category: p.primaryTypeDisplayName?.text,
      rating: normalizeRating(p.rating),
      reviewCount: toCount(p.userRatingCount ?? 0),
      mapsUrl: p.googleMapsUri,
      placeId: p.id ?? placeId,
      phone: p.internationalPhoneNumber,
      website: p.websiteUri,
      hasOpeningHours: hasRegisteredOpeningHours(
        p.regularOpeningHours,
        p.currentOpeningHours,
      ),
      source: "places",
      ...(point ? { lat: point.lat, lng: point.lng } : {}),
      ...(languageCounts ? { reviewLanguageCounts: languageCounts } : {}),
    };

    const context: StoreContext = {
      lat: point?.lat,
      lng: point?.lng,
      primaryType: p.primaryType,
      placeId: p.id ?? placeId,
      category: p.primaryTypeDisplayName?.text,
      name: p.displayName?.text,
    };

    const reviews: ReviewItem[] = (p.reviews ?? [])
      .map((r) => ({
        rating: typeof r.rating === "number" ? r.rating : undefined,
        text: r.text?.text ?? r.originalText?.text,
        authorName: r.authorAttribution?.displayName,
        relativeTime: r.relativePublishTimeDescription,
      }))
      .filter((r) => typeof r.rating === "number" || (r.text && r.text.trim() !== ""));

    return { store, context, reviews };
  }
}

/**
 * 口コミの原文の言語を数える。text は表示言語（ja）へ訳されたものなので使わず、
 * originalText.languageCode だけを見る。言語が1件も分からなければ undefined。
 * 同じ応答に入っている値を数えるだけなので、呼び出しも SKU も増えない。
 */
export function countReviewLanguages(
  reviews: PlaceReview[] | undefined,
): Record<string, number> | undefined {
  const counts: Record<string, number> = {};
  let total = 0;
  for (const r of reviews ?? []) {
    const code = r.originalText?.languageCode?.trim();
    if (!code) continue;
    const base = code.toLowerCase().split("-")[0];
    if (!base || !/^[a-z]{2,3}$/.test(base)) continue;
    counts[base] = (counts[base] ?? 0) + 1;
    total += 1;
  }
  return total > 0 ? counts : undefined;
}

interface PlaceDetails {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  rating?: number;
  userRatingCount?: number;
  primaryType?: string;
  primaryTypeDisplayName?: { text?: string };
  internationalPhoneNumber?: string;
  websiteUri?: string;
  googleMapsUri?: string;
  regularOpeningHours?: unknown;
  currentOpeningHours?: unknown;
  location?: { latitude?: number; longitude?: number };
  reviews?: PlaceReview[];
}

export interface PlaceReview {
  rating?: number;
  text?: { text?: string; languageCode?: string };
  originalText?: { text?: string; languageCode?: string };
  authorAttribution?: { displayName?: string };
  relativePublishTimeDescription?: string;
  publishTime?: string;
}

function toCompetitors(
  places: NearbyPlace[],
  selfId: string | undefined,
  limit: number,
): Competitor[] {
  return places
    .filter(
      (place) =>
        place.id &&
        place.id !== selfId &&
        typeof place.rating === "number" &&
        typeof place.userRatingCount === "number",
    )
    .sort((a, b) => (b.userRatingCount ?? 0) - (a.userRatingCount ?? 0))
    .slice(0, limit)
    .map((place) => {
      const point = readPoint(place.location?.latitude, place.location?.longitude);
      return {
        name: place.displayName?.text,
        rating: normalizeRating(place.rating as number),
        reviewCount: toCount(place.userRatingCount ?? 0),
        mapsUrl: place.googleMapsUri,
        placeId: place.id,
        ...(point ? { lat: point.lat, lng: point.lng } : {}),
      };
    });
}

interface NearbyPlace {
  id?: string;
  displayName?: { text?: string };
  rating?: number;
  userRatingCount?: number;
  googleMapsUri?: string;
  location?: { latitude?: number; longitude?: number };
}

interface NearbyDetailPlace extends NearbyPlace {
  primaryTypeDisplayName?: { text?: string };
  formattedAddress?: string;
}

/** 現在地周辺の店舗候補（摩擦ゼロ入口用） */
export interface NearbyStore {
  placeId: string;
  name?: string;
  rating?: number;
  reviewCount?: number;
  category?: string;
  address?: string;
  mapsUrl?: string;
}

/**
 * 展開したGoogleマップページのHTMLから店舗名を推測する。
 * og:title / <title> は「<店舗名> · 住所」「<店舗名> - Google マップ」等の形式。
 */
function extractTitleName(html: string): string | undefined {
  if (!html) return undefined;
  const og = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
  );
  const title = og?.[1] ?? html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1];
  if (!title) return undefined;
  const cleaned = title
    .replace(/\s*[-–|·•]\s*Google\s*(マップ|Maps).*$/i, "")
    .replace(/\s*[·•].*$/, "")
    .trim();
  return cleaned || undefined;
}
