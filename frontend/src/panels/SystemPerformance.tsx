import { useEffect, useState } from "react";
import { api } from "../api";
import type { SystemAssessment } from "../types";
import { errorText, short } from "./catalogUtil";
import { PropulsionCurves } from "./DynamicsResults";

interface Props {
  projectId: string;
  /** the saved system instance shown, null for a new one */
  system: string | null;
  /** the form has edits not saved yet: an assessment would be of the saved system */
  changed: boolean;
  ensureSaved(): Promise<boolean>;
  /** re-assess a system already assessed when this changes (the catalog after a save) */
  refreshKey: unknown;
}

/** Propulsion performance of a configured system instance: each airborne
 *  behavior it performs flown steadily at full takeoff mass through the dynamic
 *  simulation, plotted on its propeller and motor curves. */
export function SystemPerformance({ projectId, system, changed, ensureSaved, refreshKey }: Props) {
  const [byQn, setByQn] = useState<Record<string, { at: string; res?: SystemAssessment; error?: string }>>({});
  const [busy, setBusy] = useState(false);
  const shown = system ? byQn[system] : undefined;

  const assess = async (qn: string) => {
    if (!(await ensureSaved())) return;
    setBusy(true);
    const at = new Date().toLocaleTimeString();
    try {
      const res = await api.assessSystem(projectId, qn);
      setByQn((m) => ({ ...m, [qn]: { at, res } }));
    } catch (e) {
      setByQn((m) => ({ ...m, [qn]: { at, error: errorText(e) } }));
    } finally {
      setBusy(false);
    }
  };

  // the catalog is re-read after every save: refresh the assessment on screen
  useEffect(() => {
    if (system && byQn[system] && !changed) assess(system);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const res = shown?.res;
  const o = res?.outputs;
  const ops = o?.behaviors.filter((b) => b.operatingPoint) || [];
  const steps = new Map((res?.steps || []).map((s) => [s.name, s]));

  return (
    <div className="form-card">
      <div className="row-between">
        <span className="section-title">Propulsion performance</span>
        <span>
          {shown && <span className="muted small">assessed {shown.at} </span>}
          <button
            disabled={!system || changed || busy}
            onClick={() => system && assess(system)}
            title={!system ? "Create the system instance first" : changed ? "Save the system instance first: the assessment is of the saved one" : `Fly each behavior of ${short(system)} steadily through the dynamic simulation and plot its propeller and motor performance`}
          >
            {busy ? "Assessing…" : "▶ Assess propulsion"}
          </button>
        </span>
      </div>
      {!shown && (
        <div className="hint">
          {system
            ? "Flies each airborne behavior the system performs at its own steady speeds and full takeoff mass, through the dynamic simulation, and plots the operating points on the propeller and motor curves."
            : "Create the system instance to assess its propulsion."}
        </div>
      )}
      {shown?.error && <div className="error-box">{shown.error}</div>}
      {res?.error && <div className="error-box">{res.error}</div>}
      {res && res.errors.length > 0 && <div className="error-box">{res.errors.join("\n")}</div>}
      {o && (
        <>
          <div className="table-scroll">
            <table className="table compact">
              <thead>
                <tr>
                  <th>Behavior</th>
                  <th className="num">Speed</th>
                  <th className="num">Rotor</th>
                  <th className="num">Current / motor</th>
                  <th className="num">Throttle</th>
                  <th className="num">Motor η</th>
                  <th className="num">Prop η</th>
                  <th className="num">Battery power</th>
                </tr>
              </thead>
              <tbody>
                {ops.map((b) => {
                  const p = b.operatingPoint!;
                  const st = steps.get(b.behavior);
                  return (
                    <tr key={b.behavior}>
                      <td>
                        <div className="mono strong">{b.behavior}</div>
                        {st && <div className="muted small mono">{st.performedBy}</div>}
                      </td>
                      <td className="mono small num" title="ground speed / vertical speed">
                        {st ? `${st.groundSpeed} / ${st.verticalSpeed} m/s` : "—"}
                      </td>
                      <td className="mono small num">{p.rpm.toFixed(0)} rpm</td>
                      <td className={`mono small num${p.current > o.reference.motorMaxCurrent ? " error-text" : ""}`}>{p.current.toFixed(1)} A</td>
                      <td className={`mono small num${b.maxThrottle > 0.8 ? " error-text" : ""}`} title="highest throttle while flying it; above 80 % leaves too little headroom">{(100 * b.maxThrottle).toFixed(0)} %</td>
                      <td className="mono small num">{(100 * p.motorEfficiency).toFixed(0)} %</td>
                      <td className="mono small num">{(100 * p.propEfficiency).toFixed(0)} %</td>
                      <td className="mono small num">{b.averagePower.toFixed(0)} W</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {o.issues && o.issues.length > 0 && <div className="hint">{o.issues.join(" ")}</div>}
          <PropulsionCurves
            outputs={o}
            pointsNote={`Points are each behavior flown steadily for ${res!.steps[0]?.duration ?? 60} s at full takeoff mass, time-averaged.`}
          />
        </>
      )}
    </div>
  );
}
