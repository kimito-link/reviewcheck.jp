"use client";

import { useEffect, useState } from "react";
import type { DiagnosisResult } from "@reviewcheck/core";
import { buildLineSummary } from "@/lib/share/copy";
import {
  SHARER_LINE_STORAGE_KEY,
  sanitizeRefLine,
  withRefLine,
} from "@/lib/refLine";
import { useEmbedHidden } from "../diagnosis/useEmbedHidden";

/**
 * LINEのトークに貼る3行の要約。末尾は共有ボタンと同じ短いURL。
 */
export function LineShareCopy({
  result,
  url,
  refLine,
}: {
  result: DiagnosisResult;
  url: string;
  refLine?: string;
}) {
  const embedHidden = useEmbedHidden();
  const [savedLine, setSavedLine] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "ng" | null>(null);

  useEffect(() => {
    setSavedLine(sanitizeRefLine(window.localStorage.getItem(SHARER_LINE_STORAGE_KEY)));
  }, []);

  const pageLine = sanitizeRefLine(refLine);
  const attached = embedHidden ? null : savedLine || pageLine;
  const text = buildLineSummary(result, withRefLine(url, attached));

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("ok");
    } catch {
      setCopied("ng");
    }
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="text-xl font-extrabold text-slate-900">LINEで送る要約</h2>
      <p className="mt-1 text-base leading-relaxed text-slate-800">
        店の星・口コミ数、競合との差、次にやることを3行にまとめています。
      </p>
      <textarea
        readOnly
        rows={6}
        value={text}
        aria-label="LINEで送る用の要約"
        className="mt-3 w-full resize-y rounded-lg border border-slate-500 bg-slate-50 px-3 py-2 text-base leading-relaxed text-slate-900"
        onFocus={(event) => event.currentTarget.select()}
      />
      <button
        type="button"
        onClick={() => {
          void copy();
        }}
        className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-slate-700 bg-white px-4 py-3 text-base font-bold text-slate-900 hover:bg-slate-50 sm:w-auto"
      >
        {copied === "ok" ? "コピーしました" : "LINEで送る用の要約をコピー"}
      </button>
      {copied === "ok" ? (
        <p className="mt-2 text-base font-medium text-slate-800" role="status">
          コピーしました。LINEの入力欄に貼り付けて送れます。
        </p>
      ) : null}
      {copied === "ng" ? (
        <p className="mt-2 text-base font-medium text-red-900" role="alert">
          コピーできませんでした。上の文章を選択してコピーしてください。
        </p>
      ) : null}
    </div>
  );
}
