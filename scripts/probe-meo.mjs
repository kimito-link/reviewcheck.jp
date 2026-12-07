/**
 * MEO の所見（packages/core/src/meo）の probe。
 * features.json の behavior から呼ばれ、決まった入力で selectMeoFindings を動かし、見えたものを JSON で出す。
 * 実行: node --experimental-strip-types --import ./packages/core/test-loader.mjs scripts/probe-meo.mjs <木の根>
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] || ".");
const { selectMeoFindings } = await import(
  pathToFileURL(resolve(root, "packages/core/src/meo/index.ts")).href
);

const competitors = [
  { name: "A", rating: 4.5, reviewCount: 2400, placeId: "a" },
  { name: "B", rating: 4.4, reviewCount: 1500, placeId: "b" },
  { name: "C", rating: 4.3, reviewCount: 1000, placeId: "c" },
];
const base = { rating: 4.8, reviewCount: 15, source: "places", placeId: "own" };
const cases = {
  all: { ...base, name: "鮨門 京都店 Sushi Mon Kyoto", reviewLanguageCounts: { ja: 3, en: 2 } },
  japaneseOnly: { ...base, name: "鮨門 京都店", reviewLanguageCounts: { ja: 5 } },
  mock: { ...base, name: "鮨門 Sushi Mon", source: "mock" },
  sushiNoForeignSample: {
    ...base,
    name: "寿しの店",
    category: "寿司店",
    website: "https://sushi.example/",
    websiteEnglish: "notFound",
    reviewLanguageCounts: { ja: 5 },
  },
  englishRankOut: {
    ...base,
    name: "鮨門 京都店",
    englishSearch: { query: "sushi kyoto", rank: null },
  },
  noEnglishPage: {
    ...base,
    name: "鮨門 京都店",
    website: "https://www.sushimon.example/",
    websiteEnglish: "notFound",
    reviewLanguageCounts: { ja: 3, en: 2 },
  },
};

const out = {};
for (const [label, store] of Object.entries(cases)) {
  out[label] = selectMeoFindings({ input: { store, competitors } }).map((f) => ({
    key: f.key,
    name: f.name,
    finding: f.finding,
    sources: f.sources.map((s) => s.url),
  }));
}
console.log(JSON.stringify(out, null, 2));
