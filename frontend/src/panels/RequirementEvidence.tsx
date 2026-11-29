import { useEffect, useState } from "react";
import { api } from "../api";
import { errorText, short } from "./catalogUtil";

/** What a requirement says, in the terms its verdict is computed from. */
export interface EvidenceSource {
  /** name of its subject parameter, e.g. "drone" */
  subject: string;
  constraints: { kind: string; text: string }[];
  /** its attributes with the values this requirement gives them */
  parameters: { name: string; value: string | null }[];
}

interface Props {
  modelId: string;
  /** qualified name of the system instance it is checked for */
  system: string;
  source: EvidenceSource;
  verdict?: "holds" | "fails" | "error";
  /** where values it was given come from, e.g. "energyPercent from MissionSimulation" */
  note?: string;
}

interface Term {
  label: string;
  expr: string;
  value?: string;
  error?: string;
}

interface Check {
  kind: string;
  text: string;
  op: string | null;
  left?: Term;
  right?: Term;
  terms: Term[];
}

const OPS = [">=", "<=", "==", "!=", ">", "<"];
const OP_SHOW: Record<string, string> = { ">=": "≥", "<=": "≤", "==": "=", "!=": "≠", ">": ">", "<": "<" };

/** "require constraint { a >= b }" -> "a >= b" */
function body(text: string): string {
  const m = /\{([\s\S]*)\}/.exec(text);
  return (m ? m[1] : text).trim();
}

/** The comparison at the top level of an expression (outside parentheses), if any. */
function splitComparison(e: string): [string, string, string] | null {
  let depth = 0;
  for (let i = 0; i < e.length; i++) {
    const ch = e[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0) {
      const op = OPS.find((o) => e.startsWith(o, i));
      if (op) return [e.slice(0, i).trim(), op, e.slice(i + op.length).trim()];
    }
  }
  return null;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Evaluate the requirement's constraints piece by piece for one system instance. */
export function RequirementEvidence({ modelId, system, source, verdict, note }: Props) {
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setChecks(null);
    setError(null);
    const subjRe = new RegExp(`(?<![\\w.:])${esc(source.subject)}(?![\\w:])`, "g");
    const termRe = new RegExp(`(?<![\\w.:])${esc(source.subject)}((?:\\.\\w+(?:#\\(\\d+\\))?)+)`, "g");
    /** the expression with its subject and parameters replaced by the system and the values */
    const bind = (e: string) => {
      let out = e.replace(subjRe, system);
      for (const p of source.parameters) if (p.value != null) out = out.replace(new RegExp(`(?<![\\w.:])${esc(p.name)}(?!\\w)`, "g"), `(${p.value})`);
      return out;
    };
    const plan: Check[] = source.constraints.map((c) => {
      const text = body(c.text);
      const cmp = splitComparison(text);
      const terms = [...new Set([...text.matchAll(termRe)].map((m) => m[0]))].map((t) => ({ label: t, expr: bind(t) }));
      return {
        kind: c.kind,
        text,
        op: cmp?.[1] || null,
        left: cmp ? { label: cmp[0], expr: bind(cmp[0]) } : undefined,
        right: cmp ? { label: cmp[2], expr: bind(cmp[2]) } : undefined,
        terms,
      };
    });
    // one run for all of them; a run fails as a whole when any expression does, so then one run each
    const all = plan.flatMap((c) => [c.left, c.right, ...c.terms].filter((t): t is Term => !!t));
    const exprs = [...new Set(all.map((t) => t.expr))];
    const one = (expression: string): Promise<{ value?: string; error?: string }> =>
      api.run(modelId, { kind: "evaluate", expression, trace: false }).then(
        (r) => {
          const v = r.result?.checks?.[0]?.values?.[0]?.value;
          return v !== undefined ? { value: v } : { error: r.result?.errors?.join("; ") || "no value" };
        },
        (e) => ({ error: errorText(e) })
      );
    (exprs.length ? api.run(modelId, { kind: "evaluate", expression: exprs.join("\n"), trace: false }) : Promise.resolve(null))
      .then((r) => {
        if (!r) return [];
        const got = new Map((r.result?.checks || []).map((ch) => [ch.subject, ch.values[0]?.value]));
        if (exprs.every((e) => got.get(e) !== undefined)) return exprs.map((e) => ({ value: got.get(e)! }));
        return Promise.all(exprs.map(one));
      })
      .then(
      (res) => {
        if (!live) return;
        const got = new Map(exprs.map((e, i) => [e, res[i]]));
        for (const t of all) Object.assign(t, got.get(t.expr));
        setChecks(plan);
      },
      (e) => live && setError(errorText(e))
    );
    return () => {
      live = false;
    };
    // keyed by content: callers may build the source anew on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelId, system, JSON.stringify(source)]);

  if (!source.constraints.length) return <div className="evidence muted small">This requirement has no constraint to evaluate; only its verdict is known.</div>;

  return (
    <div className="evidence">
      <div className="small">
        Evidence for <span className="mono strong">{short(system)}</span>
        {verdict && <span className={`pill ${verdict === "holds" ? "ok" : "bad"}`}>{verdict === "holds" ? "✓ holds" : verdict === "fails" ? "✗ fails" : "? error"}</span>}
      </div>
      {note && <div className="small muted">{note}</div>}
      {source.parameters.length > 0 && (
        <div className="small">
          <span className="muted">Given </span>
          {source.parameters.map((p, i) => (
            <span key={p.name} className="mono">
              {i > 0 && ", "}
              {p.name} = {p.value ?? "unset"}
            </span>
          ))}
        </div>
      )}
      {error && <div className="error-box">{error}</div>}
      {!checks && !error && <div className="muted small">Evaluating…</div>}
      {checks?.map((c, i) => (
        <div key={i} className="evidence-check">
          <div className="small">
            <span className="muted">{c.kind === "assume" ? "assumes" : "requires"} </span>
            <code>{c.text}</code>
          </div>
          {c.left && c.right && c.op && <Comparison left={c.left} op={c.op} right={c.right} />}
          {c.terms.length > 0 && (
            <table className="table compact evidence-terms">
              <tbody>
                {c.terms.map((t) => (
                  <tr key={t.label}>
                    <td className="mono small">{t.label}</td>
                    <td className="mono small num">{t.error ? <span className="error-text" title={t.error}>error</span> : formatValue(t.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}

function Comparison({ left, op, right }: { left: Term; op: string; right: Term }) {
  const l = parseQuantity(left.value);
  const r = parseQuantity(right.value);
  // how far the left side is inside (+) or outside (−) the bound the right side sets
  let margin: string | null = null;
  if (l && r && l.unit === r.unit && (op === ">=" || op === ">" || op === "<=" || op === "<")) {
    const d = op.startsWith(">") ? l.n - r.n : r.n - l.n;
    const pct = r.n !== 0 ? ` (${Math.abs((d / r.n) * 100).toPrecision(2)} %)` : "";
    margin = `${d >= 0 ? "margin" : "short by"} ${fmtNum(Math.abs(d))}${l.unit ? ` ${l.unit}` : ""}${pct}`;
  }
  const side = (t: Term) => (t.error ? <span className="error-text" title={t.error}>error</span> : <span className="strong">{formatValue(t.value)}</span>);
  return (
    <div className="evidence-cmp mono small">
      <span title={left.label}>{side(left)}</span>
      <span className="muted"> {OP_SHOW[op]} </span>
      <span title={right.label}>{side(right)}</span>
      {margin && <span className={`pill ${margin.startsWith("margin") ? "ok" : "bad"}`}>{margin}</span>}
    </div>
  );
}

function parseQuantity(v?: string): { n: number; unit: string } | null {
  if (v === undefined) return null;
  const m = /^(-?[\d.eE+-]+)\s*(?:\[(?:SI::)?'?([^'\]]+)'?\])?$/.exec(v.trim());
  if (!m || !Number.isFinite(Number(m[1]))) return null;
  return { n: Number(m[1]), unit: m[2] || "" };
}

const fmtNum = (n: number) => (Math.abs(n) >= 100 ? String(Math.round(n)) : String(Number(n.toPrecision(3))));

/** "1388.0000001 [SI::kg]" -> "1388 kg" */
function formatValue(v?: string): string {
  if (v === undefined) return "—";
  const q = parseQuantity(v);
  if (!q) return v;
  return q.unit ? `${fmtNum(q.n)} ${q.unit}` : fmtNum(q.n);
}
