"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { DiagnosisResult } from "@reviewcheck/core";
import { ReportView } from "./ReportView";
import { parseCohortPublic, type CohortPublic } from "@/lib/cohort/public";

type State =
  | { kind: "loading" }
  | { kind: "ok"; result: DiagnosisResult; cohort: CohortPublic | null; notice: string | null }
  | { kind: "stopped"; message: string };

/**
 * Googleマップの店の共有リンク。保存しているのは Place ID と点数だけなので、
 * 開いた人のブラウザから診断APIを呼んで、いまの情報で計算し直す。
 * （サーバーで描くと LINE 等のリンクの読み取りのたびに Places API の費用が出るため、ブラウザで呼ぶ。）
 */
export function SharedPlaceReport({
  placeId,
  targetRating,
  sharedScore,
  shareUrl,
  refCode,
  refLine,
  loadedRuleVersion,
}: {
  placeId: string;
  targetRating?: number;
  sharedScore: number;
  shareUrl: string;
  refCode?: string;
  refLine?: string;
  loadedRuleVersion: string;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/diagnose/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: { placeId },
            ...(targetRating != null ? { targetRating } : {}),
            fromShare: true,
          }),
        });
        const data = await res.json();
        if (!alive) return;
        if (!res.ok || data?.needsManualInput || data?.error) {
          setState({
            kind: "stopped",
            message:
              typeof data?.message === "string"
                ? data.message
                : "いまのGoogleマップの情報を取り直せませんでした。時間をおいて開き直すか、もう一度診断してください。",
          });
          return;
        }
        setState({
          kind: "ok",
          result: data as DiagnosisResult,
          cohort: parseCohortPublic(data?.cohort),
          notice: Array.isArray(data?.notices) && data.notices.length > 0 ? data.notices.join(" ") : null,
        });
      } catch {
        if (alive) {
          setState({
            kind: "stopped",
            message: "通信できませんでした。時間をおいて開き直してください。",
          });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [placeId, targetRating]);

  if (state.kind === "loading") {
    return (
      <div className="py-16 text-center" aria-live="polite">
        <p className="text-base font-bold text-slate-900">
          いまのGoogleマップの情報で計算し直しています…
        </p>
        <p className="mt-2 text-sm text-slate-600">
          共有されたときの選ばれやすさは {sharedScore}点（目安）でした。
        </p>
      </div>
    );
  }

  if (state.kind === "stopped") {
    return (
      <div className="py-16 text-center" aria-live="polite">
        <p className="text-base font-bold text-slate-900">
          共有されたときの選ばれやすさは {sharedScore}点（目安）でした
        </p>
        <p className="mt-2 text-base text-slate-600">{state.message}</p>
        <Link
          href="/check/"
          className="mt-6 inline-flex rounded-xl bg-blue-600 px-5 py-3 text-base font-bold text-white hover:bg-blue-700"
        >
          口コミ診断へ
        </Link>
      </div>
    );
  }

  return (
    <>
      <p className="mb-3 text-sm text-slate-600">
        このリンクを開いた時点のGoogleマップの情報で計算し直しています
        {state.result.score !== sharedScore ? `（共有されたときは ${sharedScore}点）` : ""}。
      </p>
      {state.notice ? <p className="mb-3 text-sm text-slate-600">{state.notice}</p> : null}
      <ReportView
        result={state.result}
        shareUrl={shareUrl}
        refCode={refCode}
        refLine={refLine}
        shareContext={{ loadedRuleVersion, fetchedAtRecorded: true }}
        cohort={state.cohort}
      />
    </>
  );
}
