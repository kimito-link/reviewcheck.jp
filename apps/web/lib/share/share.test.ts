import { afterEach, describe, expect, test } from "vitest";
import { diagnose, type DiagnosisResult } from "@reviewcheck/core";
import {
  BANNED_SHARE_WORDS,
  buildLineSummary,
  buildSharePreview,
  earlyShopLines,
  leadWithEarlyGoal,
} from "./copy";
import {
  SHARE_TTL_SEC,
  buildStoredShare,
  parseStoredShare,
  sanitizeShareResult,
  shareIdForResult,
} from "./snapshot";
import {
  MemoryShareStore,
  loadShareResult,
  resetShareStoreForTests,
  saveShareResult,
  setShareStoreForTests,
  shareStoreFromClient,
} from "./store";
import { buildShareUrl, originFromHost } from "./url";

const sample = diagnose({
  store: {
    name: "鮨門 京都店",
    address: "京都市",
    category: "寿司",
    rating: 4.2,
    reviewCount: 38,
    phone: "+81 75-000-0000",
    mapsUrl: "https://maps.google.com/?cid=1",
    hasOpeningHours: false,
    source: "places",
  },
  competitors: [
    { name: "隣の店", rating: 4.4, reviewCount: 180 },
    { name: "向かい", rating: 4.1, reviewCount: 90 },
  ],
  diagnosedAt: "2026-12-03T00:00:00.000Z",
  ruleVersion: "1.0",
});

// 手入力の結果（利用者自身の入力なので中身ごと保存してよい）
const manual = diagnose({
  store: { ...sample.input.store, source: "manual" },
  competitors: sample.input.competitors,
  diagnosedAt: "2026-12-03T00:00:00.000Z",
  ruleVersion: "1.0",
});

// Googleマップから取った店（Place ID あり）
const fromPlaces = diagnose({
  store: { ...sample.input.store, placeId: "ChIJ_sushi-01" },
  competitors: sample.input.competitors.map((c, i) => ({ ...c, placeId: `ChIJcomp${i}` })),
  targetRating: 4.5,
  diagnosedAt: "2026-12-03T00:00:00.000Z",
  ruleVersion: "1.0",
});

function fakeRedis() {
  const calls: Array<{ key: string; ex: number; nx: boolean }> = [];
  const rows = new Map<string, unknown>();
  setShareStoreForTests(
    shareStoreFromClient({
      async get(key) {
        return (rows.get(key) as never) ?? null;
      },
      async set(key, value, opts) {
        calls.push({ key, ex: opts.ex, nx: opts.nx });
        if (opts.nx && rows.has(key)) return null;
        rows.set(key, JSON.parse(JSON.stringify(value)));
        return "OK";
      },
    }),
  );
  return { calls, rows };
}

afterEach(() => {
  resetShareStoreForTests();
});

describe("共有スナップショット", () => {
  test("90日で切れ、店舗の公開情報と診断結果だけを残す", () => {
    expect(SHARE_TTL_SEC).toBe(90 * 24 * 60 * 60);
    const dirty = structuredClone(sample) as DiagnosisResult & {
      visitorIp?: string;
    };
    (dirty.input.store as DiagnosisResult["input"]["store"] & { email?: string }).email =
      "owner@example.com";
    dirty.input.store.mapsUrl = "javascript:alert(1)";
    dirty.visitorIp = "203.0.113.8";
    const clean = sanitizeShareResult(dirty);
    const json = JSON.stringify(clean);
    expect(json).not.toContain("owner@example.com");
    expect(json).not.toContain("203.0.113.8");
    expect(json).not.toContain("javascript:");
    expect(clean?.input.store.phone).toBe("+81 75-000-0000");
    expect(clean?.input.store.name).toBe("鮨門 京都店");
    expect(clean?.comparison?.reviewCountDiff).toBe(sample.comparison?.reviewCountDiff);
    expect(clean?.score).toBe(sample.score);
    expect(clean?.simulation.scenarios.length).toBeGreaterThan(0);
    const id = shareIdForResult(sample);
    expect(id).toMatch(/^[a-f0-9]{12}$/);
    expect(shareIdForResult(sanitizeShareResult(sample) as DiagnosisResult)).toBe(id);
    expect(shareIdForResult(clean as DiagnosisResult)).toBe(shareIdForResult(dirty));
  });

  test("Redis には90日の TTL で一度だけ書き、短いURLで読み戻す（手入力は中身ごと）", async () => {
    const { calls, rows } = fakeRedis();
    const saved = await saveShareResult(manual);
    expect(saved?.id).toMatch(/^[a-f0-9]{12}$/);
    expect(calls).toEqual([
      { key: `rc:share:v1:${saved?.id}`, ex: SHARE_TTL_SEC, nx: true },
    ]);
    const loaded = await loadShareResult(saved?.id ?? "");
    expect(loaded.ok && loaded.kind).toBe("full");
    if (loaded.ok && loaded.kind === "full") {
      expect(loaded.result.input.store.name).toBe("鮨門 京都店");
    }
    await saveShareResult(manual);
    expect(calls).toHaveLength(2);
    expect(rows.size).toBe(1);
  });

  test("Googleマップの店は Place ID・目標の星・点数だけを保存し、店名・星・同業は残さない", async () => {
    const { rows } = fakeRedis();
    const saved = await saveShareResult(fromPlaces);
    expect(saved?.id).toMatch(/^[a-f0-9]{12}$/);
    const json = JSON.stringify([...rows.values()]);
    for (const word of ["鮨門", "京都", "隣の店", "向かい", "+81", "maps.google", "ChIJcomp", '"rating"', "reviewCount"]) {
      expect(json).not.toContain(word);
    }
    expect(json).toContain("ChIJ_sushi-01");
    const loaded = await loadShareResult(saved?.id ?? "");
    expect(loaded).toEqual({
      ok: true,
      kind: "place",
      place: {
        placeId: "ChIJ_sushi-01",
        targetRating: 4.5,
        score: fromPlaces.score,
        band: fromPlaces.band,
        ruleVersion: fromPlaces.ruleVersion,
        diagnosedAt: fromPlaces.diagnosedAt,
      },
    });
  });

  test("Place ID の無い Googleマップの店は短いURLを作らない", () => {
    expect(buildStoredShare(sample, "2026-12-23T00:00:00.000Z")).toBeNull();
  });

  test("前に中身ごと保存した Googleマップの店は、読むときに Place ID と点数だけにする", () => {
    const oldRow = {
      v: 1,
      id: "abcdef012345",
      savedAt: "2026-12-01T00:00:00.000Z",
      result: fromPlaces,
    };
    const parsed = parseStoredShare(oldRow);
    expect(parsed?.v).toBe(2);
    expect(JSON.stringify(parsed)).not.toContain("鮨門");
    expect(parseStoredShare({ ...oldRow, result: sample })).toBeNull();
  });

  test("保存先が無いときは短いURLを作らず、期限が来たら消える", async () => {
    setShareStoreForTests(null);
    expect(await saveShareResult(manual)).toBeNull();
    expect(await loadShareResult("abcdef012345")).toEqual({
      ok: false,
      reason: "unavailable",
    });

    let now = 1_000;
    const memory = new MemoryShareStore(() => now);
    setShareStoreForTests(memory);
    const saved = await saveShareResult(manual);
    expect(saved).not.toBeNull();
    now += SHARE_TTL_SEC * 1000;
    expect(await loadShareResult(saved?.id ?? "")).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(await loadShareResult("../secret")).toEqual({
      ok: false,
      reason: "invalid",
    });
  });
});

describe("共有文", () => {
  test("LINE要約は3行と短いURL。OGPは星・件数・並ぶまでの件数", () => {
    const url = "https://reviewcheck.jp/r/abcdef012345/";
    const lines = buildLineSummary(sample, url).split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("鮨門 京都店：星4.2・口コミ38件");
    expect(lines[1]).toContain("少ない");
    expect(lines[1]).toContain(`${Math.abs(sample.comparison?.reviewCountDiff ?? 0)}件`);
    expect(lines[2]).toContain("まずは100件へ、あと62件");
    expect(lines[2]).toContain("件数が少ないうちは、1件ごとの差が大きく出ます");
    expect(lines[3]).toBe(url);
    const preview = buildSharePreview(sample);
    expect(preview.title).toBe("鮨門 京都店｜★4.2・口コミ38件");
    expect(preview.description).toBe(
      "まずは100件へ、あと62件。件数が少ないうちは、1件ごとの差が大きく出ます。口コミチェック.jp",
    );
    expect(preview.description).not.toContain("競合に並ぶまで");
    expect(preview.gapText).toBe(
      "まずは100件へ、あと62件。件数が少ないうちは、1件ごとの差が大きく出ます",
    );
    expect(preview.scoreText).toContain(`${sample.score}点`);
    const text = `${lines.join("\n")}\n${preview.title}\n${preview.description}\n${earlyShopLines(38)?.join("\n")}`;
    for (const word of BANNED_SHARE_WORDS) {
      expect(text).not.toContain(word);
    }
  });

  test("100件未満だけ中間目標を出し、100件以上は出さない", () => {
    expect(earlyShopLines(99)?.join("")).toContain("あと1件");
    expect(earlyShopLines(0)?.join("")).toContain("あと100件");
    expect(earlyShopLines(100)).toBeNull();
    expect(earlyShopLines(101)).toBeNull();
    const established = diagnose({
      store: { name: "老舗", rating: 4.6, reviewCount: 420, source: "manual" },
      competitors: [{ name: "隣", rating: 4.2, reviewCount: 200 }],
      diagnosedAt: "2026-12-03T00:00:00.000Z",
      ruleVersion: "1.0",
    });
    const lines = buildLineSummary(established, "https://reviewcheck.jp/r/0123456789ab/");
    expect(lines).not.toContain("まずは100件へ");
    expect(lines).toContain("多い");
    const establishedPreview = buildSharePreview(established);
    expect(establishedPreview.description).toContain("平均以上");
    expect(establishedPreview.description).not.toContain("まずは100件へ");
    const behind = diagnose({
      store: { name: "百件店", rating: 4.1, reviewCount: 120, source: "manual" },
      competitors: [{ name: "隣", rating: 4.4, reviewCount: 300 }],
      diagnosedAt: "2026-12-03T00:00:00.000Z",
      ruleVersion: "1.0",
    });
    const behindPreview = buildSharePreview(behind);
    expect(behindPreview.description).toContain("競合に並ぶまであと約");
    expect(behindPreview.description).not.toContain("まずは100件へ");
    expect(behindPreview.title).toBe("百件店｜★4.1・口コミ120件");
    const led = leadWithEarlyGoal(
      15,
      "口コミ数が15件で、周辺21店の平均1635件を下回っている状態です。",
    );
    expect(led.startsWith("まずは100件へ、あと85件。件数が少ないうちは、1件ごとの差が大きく出ます。")).toBe(
      true,
    );
    expect(led).toContain("下回っている");
    expect(leadWithEarlyGoal(120, "競合に並ぶまで")).toBe("競合に並ぶまで");
    expect(leadWithEarlyGoal(15, led)).toBe(led);
  });

  test("口コミが少ないだけの店を「オープン直後」と書かない（老舗でも100件未満はある）", () => {
    const longRunning = diagnose({
      store: { name: "ぎをん藤", rating: 4.7, reviewCount: 91, source: "manual" },
      competitors: [{ name: "隣", rating: 4.3, reviewCount: 300 }],
      diagnosedAt: "2026-12-09T00:00:00.000Z",
      ruleVersion: "1.0",
    });
    const preview = buildSharePreview(longRunning);
    const text = [
      buildLineSummary(longRunning, "https://reviewcheck.jp/r/e19ff646558f/"),
      preview.description,
      preview.gapText,
      earlyShopLines(91)?.join("\n") ?? "",
      leadWithEarlyGoal(91, "本文"),
    ].join("\n");
    expect(text).toContain("まずは100件へ、あと9件");
    for (const word of ["オープン", "開店", "新しい店", "開業"]) {
      expect(text).not.toContain(word);
    }
  });

  test("共有URLは短いIDを優先し、wwwは付けない", () => {
    expect(originFromHost("www.reviewcheck.jp", "http")).toBe("https://reviewcheck.jp");
    expect(originFromHost("reviewcheck.jp", "http")).toBe("https://reviewcheck.jp");
    expect(originFromHost("preview.vercel.app", "http")).toBe("https://preview.vercel.app");
    expect(originFromHost("evil.example", "https")).toBe("https://reviewcheck.jp");
    expect(
      buildShareUrl("https://reviewcheck.jp", "abcdef012345", sample.input),
    ).toBe("https://reviewcheck.jp/r/abcdef012345/");
    expect(buildShareUrl("https://reviewcheck.jp", null, sample.input)).toContain(
      "/report/",
    );
  });
});
