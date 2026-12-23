import type { Metadata } from "next";
import Link from "next/link";
import { SITE } from "@reviewcheck/config";
import { Container } from "@/components/Container";
import { ReportView } from "@/components/ReportView";
import { SharedPlaceReport } from "@/components/SharedPlaceReport";
import { AffiliateRefCapture } from "@/components/AffiliateRefCapture";
import { JsonLd } from "@/components/JsonLd";
import { breadcrumbJsonLd } from "@/lib/jsonld";
import { publishCohort } from "@/lib/cohort/service";
import {
  buildPlaceSharePreview,
  buildSharePreview,
  fallbackSharePreview,
} from "@/lib/share/copy";
import { requestOrigin } from "@/lib/share/origin";
import { loadShareResult } from "@/lib/share/store";
import { isShareId } from "@/lib/share/url";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Params = { id: string };
type SearchParams = { ref?: string; ref_line?: string };

/**
 * 短い共有URL。
 * - 手入力・デモの結果は、保存済みの中身をそのまま表示する。
 * - Googleマップの店は Place ID と点数しか保存していないので、開いた人のブラウザで
 *   計算し直す（SharedPlaceReport）。リンクプレビュー（metadata・OG画像）は点数だけで、Places API は呼ばない。
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { id } = await params;
  const origin = await requestOrigin();
  const path = `/r/${id}/`;
  const pageUrl = `${origin}${path}`;
  const imageUrl = `${origin}/r/${id}/opengraph-image/`;
  if (!isShareId(id)) {
    return genericMetadata(pageUrl);
  }
  const loaded = await loadShareResult(id);
  if (!loaded.ok) return genericMetadata(pageUrl);
  const preview =
    loaded.kind === "place"
      ? buildPlaceSharePreview(loaded.place.score)
      : buildSharePreview(loaded.result);
  return {
    metadataBase: new URL(origin),
    title: preview.title,
    description: preview.description,
    alternates: { canonical: pageUrl },
    openGraph: {
      type: "article",
      url: pageUrl,
      siteName: SITE.name,
      title: preview.title,
      description: preview.description,
      locale: SITE.locale,
      images: [
        {
          url: imageUrl,
          width: 1200,
          height: 630,
          alt: preview.title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: preview.title,
      description: preview.description,
      images: [imageUrl],
    },
  };
}

function genericMetadata(pageUrl: string): Metadata {
  const preview = fallbackSharePreview();
  return {
    title: preview.title,
    description: preview.description,
    alternates: { canonical: pageUrl },
    openGraph: {
      type: "article",
      url: pageUrl,
      siteName: SITE.name,
      title: preview.title,
      description: preview.description,
      locale: SITE.locale,
    },
  };
}

export default async function ShortReportPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const { ref, ref_line: refLine } = await searchParams;
  const loaded = isShareId(id) ? await loadShareResult(id) : { ok: false as const, reason: "invalid" as const };

  if (!loaded.ok) {
    const missing = loaded.reason !== "unavailable";
    return (
      <Container className="py-16 text-center">
        <h1 className="text-xl font-bold text-slate-900">
          {missing ? "レポートが見つかりませんでした" : "共有結果を読み込めませんでした"}
        </h1>
        <p className="mt-2 text-base text-slate-600">
          {missing
            ? "URLの期限が切れているか、正しくない可能性があります。もう一度診断してください。"
            : "時間をおいて、もう一度開いてください。"}
        </p>
        <Link
          href="/check/"
          className="mt-6 inline-flex rounded-xl bg-blue-600 px-5 py-3 text-base font-bold text-white hover:bg-blue-700"
        >
          口コミ診断へ
        </Link>
      </Container>
    );
  }

  const origin = await requestOrigin();
  const shareUrl = `${origin}/r/${id}/`;
  const crumbs = (
    <JsonLd
      data={breadcrumbJsonLd([
        { name: "トップ", path: "/" },
        { name: "口コミ診断", path: "/check/" },
        { name: "診断結果", path: `/r/${id}/` },
      ])}
    />
  );

  if (loaded.kind === "place") {
    const place = loaded.place;
    return (
      <Container className="pb-12 pt-4 sm:pt-6">
        <AffiliateRefCapture />
        {crumbs}
        <h1 className="sr-only">選ばれやすさ {place.score}点（目安）</h1>
        <SharedPlaceReport
          placeId={place.placeId}
          targetRating={place.targetRating}
          sharedScore={place.score}
          shareUrl={shareUrl}
          refCode={ref}
          refLine={refLine}
          loadedRuleVersion={place.ruleVersion}
        />
      </Container>
    );
  }

  const result = loaded.result;
  const fetchedAtRecorded = !Number.isNaN(Date.parse(result.diagnosedAt));
  let cohort = null;
  try {
    cohort = await publishCohort({
      category: result.input.store.category,
      address: result.input.store.address,
      score: result.score,
      rating: result.input.store.rating,
      reviewCount: result.input.store.reviewCount,
      hasOwnerReplies: result.input.store.hasOwnerReplies,
      ruleVersion: result.ruleVersion,
      record: false,
    });
  } catch {
    cohort = null;
  }

  return (
    <Container className="pb-12 pt-4 sm:pt-6">
      <AffiliateRefCapture />
      {crumbs}
      <h1 className="sr-only">
        選ばれやすさ {result.score}点（目安）
        {result.input.store.name ? `｜${result.input.store.name}` : ""}
      </h1>
      <ReportView
        result={result}
        shareUrl={shareUrl}
        refCode={ref}
        refLine={refLine}
        shareContext={{
          loadedRuleVersion: result.input.ruleVersion,
          fetchedAtRecorded,
        }}
        cohort={cohort}
      />
    </Container>
  );
}
