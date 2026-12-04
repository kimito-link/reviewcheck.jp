import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  COMPETITOR_SEARCH_FIELD_MASK,
  PLACE_DETAILS_FIELD_MASK,
  hasRegisteredOpeningHours,
} from "./googlePlaces.ts";

describe("周辺競合の FieldMask", () => {
  test("既存の項目に公開座標を足し、口コミ本文は足さない", () => {
    const fields = COMPETITOR_SEARCH_FIELD_MASK.split(",");
    for (const field of [
      "places.id",
      "places.displayName",
      "places.rating",
      "places.userRatingCount",
      "places.googleMapsUri",
      "places.location",
    ]) {
      assert.ok(fields.includes(field), field);
    }
    assert.equal(fields.includes("places.reviews"), false);
    assert.equal(new Set(fields).size, fields.length);
  });
});

describe("店舗詳細の FieldMask", () => {
  test("営業時間は regular と current の両方を、同じ1回の詳細取得で取る", () => {
    const fields = PLACE_DETAILS_FIELD_MASK.split(",");
    assert.equal(PLACE_DETAILS_FIELD_MASK.includes(" "), false);
    for (const field of [
      "id",
      "displayName",
      "rating",
      "userRatingCount",
      "regularOpeningHours",
      "currentOpeningHours",
      "location",
      "reviews",
    ]) {
      assert.ok(fields.includes(field), field);
    }
    assert.equal(fields.includes("openingDate"), false);
    assert.equal(new Set(fields).size, fields.length);
  });
});

describe("営業時間の有無", () => {
  test("空や openNow だけでは登録ありにしない", () => {
    assert.equal(hasRegisteredOpeningHours(undefined, null, {}, { openNow: false }), false);
    assert.equal(hasRegisteredOpeningHours({ periods: [] }), false);
  });

  test("通常営業が無くても、現在の営業時間にあれば登録あり", () => {
    assert.equal(
      hasRegisteredOpeningHours(undefined, {
        periods: [{ open: { day: 1, hour: 17, minute: 0 } }],
        nextOpenTime: "2026-12-04T08:00:00Z",
      }),
      true,
    );
  });

  test("曜日の説明か、次に開く時刻だけでも登録あり", () => {
    assert.equal(
      hasRegisteredOpeningHours({
        weekdayDescriptions: ["月曜日: 17時00分～23時00分"],
      }),
      true,
    );
    assert.equal(
      hasRegisteredOpeningHours({ nextOpenTime: "2026-12-04T08:00:00Z" }),
      true,
    );
    assert.equal(hasRegisteredOpeningHours({ weekdayDescriptions: ["  "] }), false);
  });
});