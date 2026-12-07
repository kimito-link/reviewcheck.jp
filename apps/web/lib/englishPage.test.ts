import { describe, expect, test } from "vitest";
import { checkEnglishPage, isPrivateAddress } from "./englishPage";

function htmlResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    ...init,
  });
}

describe("内部アドレスを読まない", () => {
  test("内部・ループバック・リンクローカルを弾く", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
  });

  test("内部アドレスへのリダイレクトは追わない", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    }) as unknown as typeof fetch;
    expect(await checkEnglishPage("http://93.184.216.34/", fake)).toBeNull();
    expect(calls).toBe(1);
  });

  test("http(s) 以外・内部アドレスの URL は読まない", async () => {
    const fake = (async () => htmlResponse("<html lang='en'>")) as unknown as typeof fetch;
    expect(await checkEnglishPage("file:///etc/passwd", fake)).toBeNull();
    expect(await checkEnglishPage("http://127.0.0.1/", fake)).toBeNull();
    expect(await checkEnglishPage("http://93.184.216.34:8080/", fake)).toBeNull();
  });
});

describe("英語ページの判定", () => {
  test("HTML を読んで判定する。HTML 以外・失敗は null", async () => {
    const found = (async () => htmlResponse('<html lang="ja"><a href="/en/">English</a>')) as unknown as typeof fetch;
    expect(await checkEnglishPage("http://93.184.216.34/", found)).toBe("found");
    const none = (async () => htmlResponse('<html lang="ja"><a href="/menu">メニュー</a>')) as unknown as typeof fetch;
    expect(await checkEnglishPage("http://93.184.216.34/", none)).toBe("notFound");
    const pdf = (async () => new Response("x", { headers: { "content-type": "application/pdf" } })) as unknown as typeof fetch;
    expect(await checkEnglishPage("http://93.184.216.34/", pdf)).toBeNull();
    const boom = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    expect(await checkEnglishPage("http://93.184.216.34/", boom)).toBeNull();
    expect(await checkEnglishPage(undefined, found)).toBeNull();
  });
});
