import type { DiagnosisResult } from "@reviewcheck/core";
import { FINDING_CARD_TEXTS, MEO_TEXTS, selectMeoFindings } from "@reviewcheck/core";

/**
 * Googleマップでの見つかりやすさ（MEO の所見 M系）。
 * 表示文字列はすべて core の meo 辞書由来（ここに文字列リテラルを足さない）。
 * あてはまる所見が無ければ何も描かない。
 */
export function MeoFindingsCard({ result }: { result: DiagnosisResult }) {
  const findings = selectMeoFindings(result);
  if (findings.length === 0) return null;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <h2 className="text-xl font-bold text-slate-900">{MEO_TEXTS.heading}</h2>
      <p className="mt-2 text-base leading-relaxed text-slate-800">{MEO_TEXTS.lead}</p>

      <ul className="mt-4 space-y-4">
        {findings.map((f) => (
          <li key={f.key} className="rounded-xl bg-slate-50 p-4">
            <h3 className="text-lg font-bold text-slate-900">{f.name}</h3>
            <p className="mt-1 text-base leading-relaxed text-slate-800">
              {f.finding} {f.structure}
            </p>
            <p className="mt-2 text-base leading-relaxed text-slate-800">
              <strong className="text-slate-900">{FINDING_CARD_TEXTS.step1Label}:</strong>{" "}
              {f.selfCare}
            </p>
            <p className="mt-2 text-sm text-slate-700">
              {MEO_TEXTS.sourcesLabel}:{" "}
              {f.sources.map((s, i) => (
                <span key={s.url}>
                  {i > 0 ? "、" : null}
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-2"
                  >
                    {s.label}
                  </a>
                  （{MEO_TEXTS.checkedAtLabel} {s.checkedAt}）
                </span>
              ))}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
