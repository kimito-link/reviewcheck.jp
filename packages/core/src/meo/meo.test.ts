/**
 * MEO の所見（M1〜M3）の回帰テスト
 *
 * 【なぜこのテストがあるか】
 * コンサルタントの助言（京都の寿司店・口コミ15件、周辺の上位店は1,000件超）を
 * 測れた値から同じ結論で出せることと、測れないとき・あてはまらないときは何も言わないことを固定する。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  hasBilingualStoreName,
  readReviewLanguageCounts,
  selectMeoFindings,
  topCompetitorsByReviews,
} from "./index.ts";
import { isFindingBannedFree } from "../findings/index.ts";
import { countReviewLanguages } from "../providers/googlePlaces.ts";
import type { Competitor, DiagnosisResult, StoreInput } from "../types/index.ts";

function makeResult(store: Partial<StoreInput>, competitors: Competitor[] = []): DiagnosisResult {
  const s: StoreInput = { rating: 4.8, reviewCount: 15, source: "places", placeId: "own", ...store };
  return {
    input: { store: s, competitors },
    diagnosedAt: "2026-12-07T00:00:00.000Z",
    ruleVersion: "1.0",
    score: 60,
    band: "fair",
    summary: "",
    factors: [],
    comparison: null,
    simulation: {
      currentRating: s.rating,
      currentReviewCount: s.reviewCount,
      targetRating: 4.6,
      targetBasis: "preset",
      scenarios: [],
    },
    improvements: [],
    disclaimer: "",
    providers: [],
  } as DiagnosisResult;
}

const KYOTO_TOP: Competitor[] = [
  { name: "A", rating: 4.5, reviewCount: 2400, placeId: "a" },
  { name: "B", rating: 4.4, reviewCount: 1500, placeId: "b" },
  { name: "C", rating: 4.3, reviewCount: 1000, placeId: "c" },
  { name: "D", rating: 4.1, reviewCount: 40, placeId: "d" },
];

describe("M1 店名の二言語併記", () => {
  test("日本語とローマ字の店名を見つける", () => {
    assert.equal(hasBilingualStoreName("鮨門 京都店 Sushi Mon Kyoto"), true);
    assert.equal(hasBilingualStoreName("バーガーキング Burger King"), true);
  });
  test("日本語だけ・短いローマ字だけの店名は対象にしない", () => {
    assert.equal(hasBilingualStoreName("鮨門 京都店"), false);
    assert.equal(hasBilingualStoreName("BAR 月"), false);
    assert.equal(hasBilingualStoreName("Sushi Mon"), false);
    assert.equal(hasBilingualStoreName(undefined), false);
  });
});

describe("M2 知名度の差", () => {
  test("上位3店と大きな差があるときに件数を並べる", () => {
    const f = selectMeoFindings(makeResult({}, KYOTO_TOP)).find((x) => x.key === "M2");
    assert.ok(f);
    assert.match(f.finding, /2,400件・1,500件・1,000件/);
    assert.match(f.finding, /15件/);
  });
  test("自店は上位3店から除く", () => {
    const top = topCompetitorsByReviews(
      [{ rating: 4, reviewCount: 9999, placeId: "own" }, ...KYOTO_TOP],
      "own",
    );
    assert.deepEqual(top.map((c) => c.placeId), ["a", "b", "c"]);
  });
  test("差が小さい・同業が3店ない・上位店も少ないときは出さない", () => {
    const keys = (r: DiagnosisResult) => selectMeoFindings(r).map((f) => f.key);
    assert.ok(!keys(makeResult({ reviewCount: 500 }, KYOTO_TOP)).includes("M2"));
    assert.ok(!keys(makeResult({}, KYOTO_TOP.slice(0, 2))).includes("M2"));
    const small = KYOTO_TOP.map((c) => ({ ...c, reviewCount: 20 }));
    assert.ok(!keys(makeResult({ reviewCount: 2 }, small)).includes("M2"));
  });
});

describe("M3 日本語以外の口コミ", () => {
  test("原文の言語だけを数える（訳文の言語は見ない）", () => {
    const counts = countReviewLanguages([
      { originalText: { languageCode: "en" }, text: { languageCode: "ja" } },
      { originalText: { languageCode: "zh-Hant" } },
      { originalText: { languageCode: "ja" } },
      { text: { languageCode: "ja" } },
    ]);
    assert.deepEqual(counts, { en: 1, zh: 1, ja: 1 });
    assert.equal(countReviewLanguages([]), undefined);
  });
  test("日本語以外があれば内訳を出す", () => {
    const f = selectMeoFindings(
      makeResult({ reviewLanguageCounts: { ja: 2, en: 2, ko: 1 } }),
    ).find((x) => x.key === "M3");
    assert.ok(f);
    assert.match(f.finding, /5件のうち3件/);
    assert.match(f.finding, /英語2件・韓国語1件/);
  });
  test("日本語だけ・値が無い・不正な値のときは出さない", () => {
    const keys = (s: Partial<StoreInput>) => selectMeoFindings(makeResult(s)).map((f) => f.key);
    assert.ok(!keys({ reviewLanguageCounts: { ja: 5 } }).includes("M3"));
    assert.ok(!keys({}).includes("M3"));
    assert.equal(
      readReviewLanguageCounts({ "<script>": 1, en: -1, fr: 1.5, de: "2" }),
      null,
    );
  });
});

describe("共通", () => {
  test("デモ・口コミ0件では何も出さない", () => {
    const store = { name: "鮨門 Sushi Mon", reviewLanguageCounts: { en: 3 } };
    assert.deepEqual(selectMeoFindings(makeResult({ ...store, source: "mock" }, KYOTO_TOP)), []);
    assert.deepEqual(selectMeoFindings(makeResult({ ...store, reviewCount: 0 }, KYOTO_TOP)), []);
  });
  test("優先順は M1 → M2 → M3、すべての文面が禁句を含まない", () => {
    const all = selectMeoFindings(
      makeResult(
        { name: "鮨門 京都店 Sushi Mon Kyoto", reviewLanguageCounts: { ja: 3, en: 2 } },
        KYOTO_TOP,
      ),
    );
    assert.deepEqual(all.map((f) => f.key), ["M1", "M2", "M3"]);
    for (const f of all) {
      for (const text of [f.name, f.finding, f.structure, f.selfCare]) {
        assert.ok(isFindingBannedFree(text), text);
        assert.doesNotMatch(text, /上位(に)?表示(され|でき)ます|順位が上が/);
      }
      assert.ok(f.sources.length > 0);
    }
  });
});

describe("英語ページの判定", () => {
  const url = "https://sushi.example.jp/";
  test("lang・hreflang・英語へのリンクを見つける", async () => {
    const { detectEnglishPage } = await import("./englishPage.ts");
    assert.equal(detectEnglishPage('<html lang="en-US"><body></body></html>', url), "found");
    assert.equal(
      detectEnglishPage('<html lang="ja"><link rel="alternate" hreflang="en" href="/en/">', url),
      "found",
    );
    assert.equal(detectEnglishPage('<html lang="ja"><a href="/en/menu">メニュー</a>', url), "found");
    assert.equal(detectEnglishPage('<html lang="ja"><a href="?lang=en">EN</a>', url), "found");
    assert.equal(detectEnglishPage('<a href="https://en.example.jp/">サイト</a>', url), "found");
    assert.equal(detectEnglishPage('<a href="/page2"><span>English</span></a>', url), "found");
  });
  test("日本語だけ・翻訳ウィジェットだけ・ページ内リンクだけは見つからない", async () => {
    const { detectEnglishPage } = await import("./englishPage.ts");
    assert.equal(detectEnglishPage('<html lang="ja"><a href="/menu">お品書き</a>', url), "notFound");
    assert.equal(
      detectEnglishPage(
        '<a href="https://translate.google.com/translate?sl=ja&tl=en&u=x">English</a>',
        url,
      ),
      "notFound",
    );
    assert.equal(detectEnglishPage('<a href="#top">English</a>', url), "notFound");
    assert.equal(detectEnglishPage('<a href="/entry">entry</a><a href="/energy">x</a>', url), "notFound");
  });
});

describe("M4 英語のページ", () => {
  const withForeign = {
    website: "https://www.sushimon.example/",
    reviewLanguageCounts: { ja: 3, en: 2 },
  };
  test("外国語の口コミがあり、英語の入口が無いときに出す。M3 は英語ページの文を繰り返さない", () => {
    const all = selectMeoFindings(makeResult({ ...withForeign, websiteEnglish: "notFound" }));
    const m4 = all.find((f) => f.key === "M4");
    assert.ok(m4);
    assert.match(m4.finding, /sushimon\.example/);
    const m3 = all.find((f) => f.key === "M3");
    assert.ok(m3);
    assert.doesNotMatch(m3.selfCare, /英語のページを1つ/);
    for (const text of [m4.name, m4.finding, m4.structure, m4.selfCare]) {
      assert.ok(isFindingBannedFree(text), text);
    }
  });
  test("英語の入口がある・未確認・外国語の口コミが無いときは出さない", () => {
    const keys = (s: Partial<StoreInput>) => selectMeoFindings(makeResult(s)).map((f) => f.key);
    assert.ok(!keys({ ...withForeign, websiteEnglish: "found" }).includes("M4"));
    assert.ok(!keys({ ...withForeign }).includes("M4"));
    assert.ok(
      !keys({ ...withForeign, reviewLanguageCounts: { ja: 5 }, websiteEnglish: "notFound" }).includes("M4"),
    );
    assert.ok(
      !keys({ ...withForeign, reviewLanguageCounts: { ja: 5 }, websiteEnglish: "notFound", category: "整体院" }).includes("M4"),
    );
    // 未確認のときは、M3 が英語ページの案内を出す
    const m3 = selectMeoFindings(makeResult(withForeign)).find((f) => f.key === "M3");
    assert.match(m3!.selfCare, /英語のページを1つ/);
  });
});

describe("M4 飲食・宿", () => {
  test("日本語の口コミしか取れなくても、飲食・宿で英語の入口が無ければ前置きつきで出す", () => {
    const all = selectMeoFindings(
      makeResult({
        category: "寿司店",
        website: "https://sushinomusashi.example/",
        websiteEnglish: "notFound",
        reviewLanguageCounts: { ja: 5 },
      }),
    );
    const m4 = all.find((f) => f.key === "M4");
    assert.ok(m4);
    assert.match(m4.finding, /英語で探して来店される方がいるお店に向けた内容です/);
    assert.ok(isFindingBannedFree(m4.finding));
  });
});

describe("英語の検索語", () => {
  test("業種と市（東京は区）から作る", async () => {
    const { buildEnglishSearchQuery } = await import("./englishQuery.ts");
    assert.equal(
      buildEnglishSearchQuery("sushi_restaurant", "〒604-8005 京都府京都市中京区河原町通り三条上ル恵比須町４４０"),
      "sushi kyoto",
    );
    assert.equal(buildEnglishSearchQuery("ramen_restaurant", "日本、〒160-0022 東京都新宿区新宿3丁目"), "ramen shinjuku");
    assert.equal(buildEnglishSearchQuery("italian_restaurant", "大阪府大阪市北区梅田1丁目"), "italian restaurant osaka");
    assert.equal(buildEnglishSearchQuery("cafe", "長野県下諏訪町"), "cafe nagano");
  });
  test("飲食・宿以外・住所が読めないときは作らない", async () => {
    const { buildEnglishSearchQuery } = await import("./englishQuery.ts");
    assert.equal(buildEnglishSearchQuery("dentist", "京都府京都市中京区"), null);
    assert.equal(buildEnglishSearchQuery("sushi_restaurant", "Somewhere"), null);
    assert.equal(buildEnglishSearchQuery(undefined, "京都府京都市"), null);
  });
  test("英語検索の FieldMask は places.id だけ（無料の SKU を外れない）", async () => {
    const { ENGLISH_RANK_FIELD_MASK } = await import("../providers/googlePlaces.ts");
    assert.equal(ENGLISH_RANK_FIELD_MASK, "places.id");
  });
});

describe("M5 英語での検索", () => {
  test("順位と20位圏外を出し分け、M1 の次に並ぶ", () => {
    const ranked = selectMeoFindings(makeResult({ englishSearch: { query: "sushi kyoto", rank: 7 } }));
    assert.equal(ranked[0]!.key, "M5");
    assert.match(ranked[0]!.finding, /「sushi kyoto」.*7番目/);
    const out = selectMeoFindings(
      makeResult({ name: "鮨門 Sushi Mon", englishSearch: { query: "sushi kyoto", rank: null } }),
    );
    assert.deepEqual(out.map((f) => f.key).slice(0, 2), ["M1", "M5"]);
    assert.match(out[1]!.finding, /20番目までに、あなたのお店は入っていませんでした/);
    for (const f of [ranked[0]!, out[1]!]) {
      for (const text of [f.name, f.finding, f.structure, f.selfCare]) {
        assert.ok(isFindingBannedFree(text), text);
      }
    }
  });
  test("不正な値・未測定では出さない", () => {
    const keys = (s: Partial<StoreInput>) => selectMeoFindings(makeResult(s)).map((f) => f.key);
    assert.ok(!keys({}).includes("M5"));
    assert.ok(!keys({ englishSearch: { query: "<b>x</b>", rank: 1 } }).includes("M5"));
    assert.ok(!keys({ englishSearch: { query: "sushi kyoto", rank: 99 } }).includes("M5"));
  });
});
