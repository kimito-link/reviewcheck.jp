import { NextResponse } from "next/server";
import {
  analyzeReviews,
  diagnose,
  fetchCompetitors,
  fetchStore,
  getEnabledProviders,
  withPublicPoint,
  guardMessage,
  InvalidInputError,
  MockStoreProvider,
  normalizeStoreQueryKey,
  cacheGet,
  cacheSet,
  PLACES_COST_YEN,
  type FetchStoreResult,
  type Competitor,
  type ReviewItem,
  type StoreContext,
  type StoreInput,
} from "@reviewcheck/core";
import { incrementDiagnosisCount } from "@/lib/diagnosisCounter";
import { checkEnglishPage } from "@/lib/englishPage";
import { publishCohort, shouldRecordCohort } from "@/lib/cohort/service";
import type { CohortPublic } from "@/lib/cohort/public";
import { corsHeaders, getCacheStore, guardPlacesCall } from "@/lib/costGuard";
import { saveShareResult } from "@/lib/share/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// 公開診断API。CORS は自社ドメインだけ（Chrome拡張は host_permissions で CORS の外から呼ぶ）。
const CORS_METHODS = "GET, POST, OPTIONS";

export function OPTIONS(request: Request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request, CORS_METHODS) });
}

// 永続キャッシュ（L3）。★2026-12-23: 保存するのは「問い合わせ → Place ID」だけ。
// 星・口コミ数・店名・住所・同業の一覧は Google のコンテンツなので保存しない（Google Maps Platform 規約 3.2.3(a)(b)。
// Place ID は保存してよい＝Service Specific Terms A.3）。詳細は毎回 Place ID で取り直す（店の検索の分だけ費用が浮く）。
const PLACE_ID_CACHE_TTL_SEC = 30 * 24 * 60 * 60;
// 「見つからなかった」も覚える（同じ打ち間違いで二度払わない）。
const NOT_FOUND_CACHE_TTL_SEC = 6 * 60 * 60;
// 英語ページの有無。サイトの作りはそう頻繁に変わらないので1週間。読めなかったときは6時間。
const ENGLISH_PAGE_CACHE_TTL_SEC = 7 * 24 * 60 * 60;
type CachedEnglishPage = { status: "found" | "notFound" | null };
type CachedPlaceId = { notFound: true } | { notFound?: false; placeId: string };

interface DiagnoseBody {
  query?: { text?: string; mapsUrl?: string; placeId?: string };
  /** 自店舗の手入力上書き（rating / reviewCount / hasOwnerReplies 等） */
  store?: Partial<StoreInput>;
  competitors?: Competitor[];
  targetRating?: number;
  /** デモ体験（明示）。true のときだけ架空のサンプル値で診断する。 */
  demo?: boolean;
  /** 競合を自動検出しない（手動入力のみ使う）場合 true。既定は自動検出する。 */
  noAutoCompetitors?: boolean;
  /**
   * 共有リンク（/r/<id>/）を開いた人の取り直し。新しい診断ではないので、
   * 診断件数・業種別の集計に数えず、共有リンクも作り直さない。
   */
  fromShare?: boolean;
}

async function handle(request: Request, body: DiagnoseBody) {
  const CORS_HEADERS = corsHeaders(request, CORS_METHODS);
  const demo = body.demo === true;
  const fromShare = body.fromShare === true;
  const query = body.query ?? {};
  const hasQuery = Boolean(
    query.text?.trim() || query.mapsUrl?.trim() || query.placeId?.trim(),
  );
  const override = body.store ?? {};
  const hasManualRating = typeof override.rating === "number";

  let base: StoreInput | null = null;
  let providers: string[] = [];
  let context: StoreContext | undefined;
  let reviews: ReviewItem[] = [];
  // 原価の守りで取得しなかった理由（利用者に正直に見せる。L6）。
  let storeGuardReason: Parameters<typeof guardMessage>[0] | null = null;
  const notices: string[] = [];
  // Places の鍵が無い環境（開発・mock）は費用が出ないので関所を通さない。
  const placesEnabled = getEnabledProviders().length > 0;
  const cache = getCacheStore();

  // 1) クエリがあれば実プロバイダで店舗データを取得。
  //    実データが取れず手入力もない場合、デモ指定のときだけ mock を許可する。
  if (hasQuery) {
    const storeQuery = {
      text: query.text,
      mapsUrl: query.mapsUrl,
      placeId: query.placeId,
    };
    const normKey = normalizeStoreQueryKey(storeQuery);
    const cacheKey = normKey ? `rc:pid:v1:${normKey}` : null;
    const cached =
      placesEnabled && cacheKey ? await cacheGet<CachedPlaceId>(cache, cacheKey) : null;

    let fetched: FetchStoreResult | null = null;
    if (cached?.notFound) {
      fetched = { store: null, providers: [], isMock: false };
    } else {
      const guard = placesEnabled
        ? await guardPlacesCall(request, "diagnose", PLACES_COST_YEN.store, "store")
        : ({ ok: true } as const);
      if (guard.ok) {
        // Place ID を覚えていれば、店の検索を飛ばして詳細だけ取り直す
        const q = cached && !cached.notFound ? { placeId: cached.placeId } : storeQuery;
        fetched = await fetchStore(q, { allowMock: demo });
        if (placesEnabled && cacheKey && !fetched.isMock) {
          const pid = fetched.context?.placeId ?? fetched.store?.placeId;
          if (pid) {
            await cacheSet(cache, cacheKey, { placeId: pid } satisfies CachedPlaceId, PLACE_ID_CACHE_TTL_SEC);
          } else if (!fetched.store) {
            await cacheSet(cache, cacheKey, { notFound: true } satisfies CachedPlaceId, NOT_FOUND_CACHE_TTL_SEC);
          }
        }
      } else {
        storeGuardReason = guard.reason;
        if (demo) {
          // デモは架空の値と明示した体験なので、Places を呼ばずに mock で見せる。
          const store = await new MockStoreProvider().fetchStore(storeQuery);
          fetched = { store, providers: [], isMock: true };
        }
      }
    }
    if (fetched) {
      // KV の v1 は store 本体に座標が無く、context にだけ残っている。
      base = fetched.store ? withPublicPoint(fetched.store, fetched.context) : null;
      providers = fetched.providers;
      context = fetched.context;
      reviews = fetched.reviews ?? [];
    }
  }

  // 1.5) 予算切れ等で取得しなかった。手入力が無ければ、取れなかったことを正直に伝えて手入力へ。
  //      （「見つかりません」とも「良好」とも言わない。）
  if (storeGuardReason && !base && !hasManualRating) {
    return NextResponse.json(
      {
        needsManualInput: true,
        reason: storeGuardReason,
        message: guardMessage(storeGuardReason, "store"),
        storeNameGuess: query.text?.trim() || null,
        mapsUrl: query.mapsUrl?.trim() || null,
      },
      { status: 200, headers: CORS_HEADERS },
    );
  }

  // 2) 実データが取得できず、手入力の星評価もない
  //    → 架空の数値は出さず、実数値の入力を促す（正直な診断）。
  if (!base && !hasManualRating) {
    // クエリ種別に応じて、原因が伝わる正確なメッセージを返す（“準備中”という誤解を避ける）。
    const triedMapsUrl = Boolean(query.mapsUrl?.trim());
    const message = triedMapsUrl
      ? "このURLからはお店を特定できませんでした。Googleマップでお店を開いた際のURL（maps.app.goo.gl/… や maps.google.com/…）を貼り付けるか、店舗名（例：渋谷 ○○整体院）で検索してください。Googleマップ以外のURLには対応していません。"
      : "お店を特定できませんでした。店舗名（例：渋谷 ○○整体院）またはGoogleマップの店舗URLで入力してください。すぐに診断したい場合は、下に星評価・口コミ数を入力して「この条件で再診断する」を押してください。";
    return NextResponse.json(
      {
        needsManualInput: true,
        message,
        storeNameGuess: query.text?.trim() || null,
        mapsUrl: query.mapsUrl?.trim() || null,
      },
      { status: 200, headers: CORS_HEADERS },
    );
  }

  // 3) ベース（取得 or 空）に手入力を上書き
  const store: StoreInput = {
    ...(base ?? {
      source: "manual" as const,
      rating: 0,
      reviewCount: 0,
      name: query.text?.trim() || undefined,
      mapsUrl: query.mapsUrl?.trim() || undefined,
    }),
    ...stripUndefined(override),
  };

  // 3.5) 英語ページの有無（MEO の所見 M4）。Google が返したサイトだけを1回読む。
  //      手入力の URL は読まない。Places の課金は無く、競合の取得と並べて走らせる。
  const placesWebsite =
    base?.source === "places" && !demo ? base.website : undefined;
  const englishPagePromise: Promise<"found" | "notFound" | null> =
    placesWebsite && store.websiteEnglish === undefined
      ? (async () => {
          const key = `rc:enpage:v1:${placesWebsite}`;
          const hit = await cacheGet<CachedEnglishPage>(cache, key);
          if (hit) return hit.status;
          const status = await checkEnglishPage(placesWebsite);
          await cacheSet(
            cache,
            key,
            { status } satisfies CachedEnglishPage,
            status ? ENGLISH_PAGE_CACHE_TTL_SEC : NOT_FOUND_CACHE_TTL_SEC,
          );
          return status;
        })().catch(() => null)
      : Promise.resolve(null);

  // 4) 競合：手動入力があればそれを優先。無ければ周辺競合を自動検出（実データ取得時のみ）。
  let competitors: Competitor[] = body.competitors ?? [];
  if (
    competitors.length === 0 &&
    !body.noAutoCompetitors &&
    !demo &&
    context
  ) {
    // v3 は業種の商圏（飲食はテキスト検索・最大20件）。v2 は半径1.5kmの5件なので使わない。
    // 店ごとに競合の検索が1回だけ増える。
    // ★同業の星・件数は Google のコンテンツなので保存しない（2026-12-23）。毎回取り直す。
    const guard = await guardPlacesCall(request, "diagnose", PLACES_COST_YEN.competitors, "competitors");
    if (guard.ok) {
      try {
        competitors = await fetchCompetitors(context);
      } catch {
        competitors = [];
      }
    } else {
      // 取得しなかった。競合比較は「無し」ではなく「未取得」と伝える。
      notices.push(
        guard.reason === "free_tier_exhausted"
          ? "今月の無料で自動取得できる回数に達したため、周辺競合との比較は取得していません（未取得）。"
          : "本日の自動取得の上限に達したため、周辺競合との比較は取得していません（未取得）。",
      );
    }
  }

  const englishPage = await englishPagePromise;
  if (englishPage) store.websiteEnglish = englishPage;

  try {
    const result = diagnose(
      {
        store,
        competitors,
        targetRating: body.targetRating,
      },
      { providers },
    );
    // 5) 取得できた代表口コミを簡易分析して付与（共有用IDには含めない）。
    //    デモ時は雰囲気が伝わるようサンプル口コミで分析を見せる（価値の先出し）。
    const reviewSource = demo ? DEMO_REVIEWS : reviews;
    result.reviewAnalysis = analyzeReviews(reviewSource);
    // 累計診断件数のカウント（石川氏の指摘対応）。デモ診断は実利用でないため数えない。
    if (!demo && !fromShare) {
      incrementDiagnosisCount().catch(() => {});
    }
    const saved = fromShare ? null : await saveShareResult(result);
    let cohort: CohortPublic = { show: false };
    if (!demo && store.source !== "mock") {
      const touched =
        typeof override.rating === "number" ||
        typeof override.reviewCount === "number" ||
        typeof override.hasOwnerReplies === "boolean" ||
        typeof override.category === "string" ||
        typeof override.address === "string" ||
        typeof override.name === "string";
      cohort = await publishCohort({
        category: store.category,
        address: store.address,
        score: result.score,
        rating: store.rating,
        reviewCount: store.reviewCount,
        hasOwnerReplies: store.hasOwnerReplies,
        ruleVersion: result.ruleVersion,
        record: !fromShare && shouldRecordCohort({
          demo,
          source: store.source,
          manualTouch: touched,
        }),
      });
    }
    return NextResponse.json(
      {
        ...result,
        ...(saved ? { shareId: saved.id } : {}),
        ...(notices.length > 0 ? { notices } : {}),
        cohort,
      },
      { headers: CORS_HEADERS },
    );
  } catch (e) {
    if (e instanceof InvalidInputError) {
      return NextResponse.json(
        { error: e.message },
        { status: 400, headers: CORS_HEADERS },
      );
    }
    return NextResponse.json(
      { error: "診断中にエラーが発生しました。時間をおいて再度お試しください。" },
      { status: 500, headers: CORS_HEADERS },
    );
  }
}

// デモ体験用のサンプル口コミ（「サンプル整体院（デモ）」に対応）。
const DEMO_REVIEWS: ReviewItem[] = [
  { rating: 5, text: "先生の施術がとても丁寧で、スタッフの対応も親切でした。説明もわかりやすく安心して通えます。", relativeTime: "2週間前" },
  { rating: 5, text: "腰痛が楽になりました。院内も清潔で雰囲気が良いです。また行きたいです。", relativeTime: "1か月前" },
  { rating: 4, text: "技術は満足ですが、人気で予約が取りにくく待ち時間が少し長いのが残念。", relativeTime: "1か月前" },
  { rating: 2, text: "受付の対応が少し冷たく感じました。料金もやや高い印象です。", relativeTime: "2か月前" },
  { rating: 5, text: "駐車場があり通いやすいです。リーズナブルでコスパが良いと思います。", relativeTime: "3か月前" },
];

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

export async function POST(request: Request) {
  let body: DiagnoseBody = {};
  try {
    body = (await request.json()) as DiagnoseBody;
  } catch {
    body = {};
  }
  return handle(request, body);
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const text = params.get("text") ?? params.get("q") ?? undefined;
  const mapsUrl = params.get("mapsUrl") ?? params.get("url") ?? undefined;
  const placeId = params.get("placeId") ?? undefined;
  const rating = params.get("rating");
  const reviewCount = params.get("reviewCount");
  return handle(request, {
    query: { text: text ?? undefined, mapsUrl: mapsUrl ?? undefined, placeId },
    store: {
      ...(rating ? { rating: Number(rating) } : {}),
      ...(reviewCount ? { reviewCount: Number(reviewCount) } : {}),
    },
  });
}
