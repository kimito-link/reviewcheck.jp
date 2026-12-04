import type { Metadata } from "next";
import Link from "next/link";
import {
  diagnose,
  decodeReportId,
  SCORE_RULE_VERSION,
} from "@reviewcheck/core";
import { Container } from "@/components/Container";
import { ReportView } from "@/components/ReportView";
import { AffiliateRefCapture } from "@/components/AffiliateRefCapture";
import { JsonLd } from "@/components/JsonLd";
import { buildMetadata } from "@/lib/seo";
import { breadcrumbJsonLd } from "@/lib/jsonld";
import { publishCohort } from "@/lib/cohort/service";
import { buildSharePreview } from "@/lib/share/copy";
import { requestOrigin } from "@/lib/share/origin";
import { saveShareResult } from "@/lib/share/store";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Params = { id: string };
type SearchParams = { ref?: string; ref_line?: string };

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { id } = await params;
  const input = decodeReportId(id);
  if (!input) {
    return buildMetadata({
      title: "Google口コミ診断結果",
      description:
        "Googleマップの公開情報から計算した選ばれやすさの目安です。",
      path: `/report/${id}/`,
      ogType: "article",
      omitOgImage: true,
    });
  }
  let title = "Google口コミ診断結果";
  let description =
    "Googleマップの公開情報（星・口コミ数・返信・新しさ・プロフィール）を、決まった採点ルールで計算した目安です。";
  try {
    const result = diagnose(input, {
      providers: input.store.source === "places" ? ["google-places"] : [],
    });
    const preview = buildSharePreview(result);
    title = preview.title;
    description = `${preview.description} 採点ルール v${SCORE_RULE_VERSION}。断定ではありません。`;
  } catch {
    /* タイトルは汎用のまま */
  }
  const origin = await requestOrigin();
  return {
    ...buildMetadata({
      title,
      description,
      path: `/report/${id}/`,
      ogType: "article",
      omitOgImage: true,
    }),
    // 画像のURLを、今開いているホストにする。プレビューでも本番でも同じホストから取れる。
    metadataBase: new URL(origin),
  };
}

export default async function ReportPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const { ref, ref_line: refLine } = await searchParams;
  const input = decodeReportId(id);

  if (!input) {
    return (
      <Container className="py-16 text-center">
        <h1 className="text-xl font-bold text-slate-900">
          レポートが見つかりませんでした
        </h1>
        <p className="mt-2 text-slate-600">
          URLが正しくない可能性があります。もう一度診断してください。
        </p>
        <Link
          href="/check/"
          className="mt-6 inline-flex rounded-xl bg-blue-600 px-5 py-3 font-bold text-white hover:bg-blue-700"
        >
          口コミ診断へ
        </Link>
      </Container>
    );
  }

  let result;
  let failed = false;
  try {
    result = diagnose(input, {
      providers: input.store.source === "places" ? ["google-places"] : [],
    });
  } catch {
    failed = true;
  }

  if (failed || !result) {
    return (
      <Container className="py-16 text-center">
        <h1 className="text-xl font-bold text-slate-900">診断に失敗しました</h1>
        <Link
          href="/check/"
          className="mt-6 inline-flex rounded-xl bg-blue-600 px-5 py-3 font-bold text-white hover:bg-blue-700"
        >
          もう一度診断する
        </Link>
      </Container>
    );
  }

  const origin = await requestOrigin();
  const saved = await saveShareResult(result);
  const shareUrl = saved ? `${origin}/r/${saved.id}/` : `${origin}/report/${id}/`;
  const fetchedAtRecorded =
    typeof input.diagnosedAt === "string" &&
    !Number.isNaN(Date.parse(input.diagnosedAt));
  const cohort = await publishCohort({
    category: result.input.store.category,
    address: result.input.store.address,
    score: result.score,
    rating: result.input.store.rating,
    reviewCount: result.input.store.reviewCount,
    hasOwnerReplies: result.input.store.hasOwnerReplies,
    ruleVersion: result.ruleVersion,
    record: false,
  });

  return (
    <Container className="pb-12 pt-4 sm:pt-6">
      <AffiliateRefCapture />
      <JsonLd
        data={breadcrumbJsonLd([
          { name: "トップ", path: "/" },
          { name: "口コミ診断", path: "/check/" },
          { name: "診断結果", path: `/report/${id}/` },
        ])}
      />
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
          loadedRuleVersion: input.ruleVersion,
          fetchedAtRecorded,
        }}
        cohort={cohort}
      />
    </Container>
  );
}
