import { NextResponse } from "next/server";
import {
  analyzeReviews,
  diagnose,
  competitorSearchPlan,
  fetchCompetitors,
  fetchEnglishSearchRank,
  fetchStore,
  buildEnglishSearchQuery,
  isPaidCallsDisabled,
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

// 永続キャッシュ（L3）。星評価・口コミ数は日次でほぼ変わらない。
const STORE_CACHE_TTL_SEC = 24 * 60 * 60;
// 「見つからなかった」も覚える（同じ打ち間違いで二度払わない）。
const NOT_FOUND_CACHE_TTL_SEC = 6 * 60 * 60;
// 英語ページの有無。サイトの作りはそう頻繁に変わらないので1週間。読めなかったときは6時間。
const ENGLISH_PAGE_CACHE_TTL_SEC = 7 * 24 * 60 * 60;
type CachedEnglishPage = { status: "found" | "notFound" | null };
// 英語検索での位置。順位は日々動くので1日。
const ENGLISH_RANK_CACHE_TTL_SEC = 24 * 60 * 60;
type CachedEnglishRank = { rank: number | null };
type CachedStore = { notFound: true } | { notFound?: false; result: FetchStoreResult };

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
}

async function handle(request: Request, body: DiagnoseBody) {
  const CORS_HEADERS = corsHeaders(request, CORS_METHODS);
  const demo = body.demo === true;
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
    const cacheKey = normKey ? `rc:store:v1:${normKey}` : null;
    const cached =
      placesEnabled && cacheKey ? await cacheGet<CachedStore>(cache, cacheKey) : null;

    let fetched: FetchStoreResult | null = null;
    if (cached && !cached.notFound) {
      fetched = cached.result;
    } else if (cached?.notFound) {
      fetched = { store: null, providers: [], isMock: false };
    } else {
      const guard = placesEnabled
        ? await guardPlacesCall(request, "diagnose", PLACES_COST_YEN.store)
        : ({ ok: true } as const);
      if (guard.ok) {
        fetched = await fetchStore(storeQuery, { allowMock: demo });
        if (placesEnabled && cacheKey && !fetched.isMock) {
          const value: CachedStore = fetched.store
            ? { result: fetched }
            : { notFound: true };
          await cacheSet(
            cache,
            cacheKey,
            value,
            fetched.store ? STORE_CACHE_TTL_SEC : NOT_FOUND_CACHE_TTL_SEC,
          );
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

  // 3.6) 英語検索での位置（MEO の所見 M5）。IDs Only の Text Search 1回＝Google の価格表で無料。
  //      費用が出ないので日次予算は使わないが、止めるスイッチ（PAID_CALLS_DISABLED）には従う。
  const englishQuery =
    placesEnabled && !demo && context?.placeId && !isPaidCallsDisabled(process.env.PAID_CALLS_DISABLED)
      ? buildEnglishSearchQuery(context.primaryType, base?.address)
      : null;
  const englishRankPromise: Promise<{ query: string; rank: number | null } | null> =
    englishQuery && context?.placeId && store.englishSearch === undefined
      ? (async () => {
          const placeId = context.placeId!;
          const key = `rc:enrank:v1:${placeId}:${englishQuery}`;
          const hit = await cacheGet<CachedEnglishRank>(cache, key);
          if (hit) return { query: englishQuery, rank: hit.rank };
          const rank = await fetchEnglishSearchRank(englishQuery, placeId);
          if (rank === undefined) return null;
          await cacheSet(cache, key, { rank } satisfies CachedEnglishRank, ENGLISH_RANK_CACHE_TTL_SEC);
          return { query: englishQuery, rank };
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
    const plan = competitorSearchPlan(context);
    const compKey = context.placeId
      ? `rc:comp:v3:${context.placeId}:${plan.mode}:${plan.radiusMeters}:${plan.textQuery ?? plan.includedPrimaryTypes?.[0] ?? "none"}`
      : null;
    const cachedComp = compKey ? await cacheGet<Competitor[]>(cache, compKey) : null;
    if (cachedComp) {
      competitors = cachedComp;
    } else {
      const guard = await guardPlacesCall(request, "diagnose", PLACES_COST_YEN.competitors);
      if (guard.ok) {
        try {
          competitors = await fetchCompetitors(context);
          if (compKey && competitors.length > 0) {
            await cacheSet(cache, compKey, competitors, STORE_CACHE_TTL_SEC);
          }
        } catch {
          competitors = [];
        }
      } else {
        // 取得しなかった。競合比較は「無し」ではなく「未取得」と伝える。
        notices.push(
          "本日の自動取得の上限に達したため、周辺競合との比較は取得していません（未取得）。",
        );
      }
    }
  }

  const englishPage = await englishPagePromise;
  if (englishPage) store.websiteEnglish = englishPage;
  const englishSearch = await englishRankPromise;
  if (englishSearch) store.englishSearch = englishSearch;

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
    if (!demo) {
      incrementDiagnosisCount().catch(() => {});
    }
    const saved = await saveShareResult(result);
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
        record: shouldRecordCohort({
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
