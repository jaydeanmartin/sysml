import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { Architecture, Catalog, CatalogChange, ControlOutputs, ControlScenario, EvidenceRecord, Located, SystemRun, SystemSimulationResult, TuneResult } from "../types";
import { errorText, short } from "./catalogUtil";
import { MiniChart } from "./DynamicsResults";

/** units of the FlightController gains, for the tuning table */
const GAIN_UNITS: Record<string, string> = {
  rpmKp: "V·s/rad", rpmKi: "V/rad", rateKp: "N·m·s/rad", rateKi: "N·m/rad", rateKd: "N·m·s²/rad", yawRateKp: "N·m·s/rad", yawRateKi: "N·m/rad",
  attitudeKp: "1/s", headingKp: "1/s", velocityKp: "1/s", velocityKi: "1/s²", verticalKp: "1/s", verticalKi: "1/s²", positionKp: "1/s",
};
const LOOPS: [string, string][] = [
  ["rpm", "ESC speed"], ["roll", "roll rate"], ["pitch", "pitch rate"], ["yaw", "yaw rate"],
  ["attitude", "attitude"], ["heading", "heading"], ["velocity", "velocity"], ["vertical", "vertical speed"],
];

interface Props {
  projectId: string;
  catalog: Catalog;
  arch: Architecture;
  /** the system instance selected in the Systems tab */
  selected: string | null;
  onSelect(qn: string): void;
  ensureSaved(): Promise<boolean>;
  onChange(fn: () => Promise<CatalogChange>): Promise<CatalogChange | null>;
  onOpen(el: Located): void;
}

const fmt = (v: unknown, digits = 2) => (typeof v === "number" && Number.isFinite(v) ? (Math.abs(v) >= 100 ? v.toFixed(0) : Number(v.toPrecision(3)).toString()) : "—");
/** a gain as an instance value: four significant digits, never in exponent form */
const gainText = (v: number) => {
  const s = Number(v.toPrecision(4)).toString();
  return s.includes("e") ? v.toFixed(8).replace(/0+$/, "") : s;
};

/** Controllability of the selected system instance, in one action: the tuning
 *  analysis identifies its dynamics from open-loop tests and proposes the flight
 *  controller's gains, which are saved to its controller; the control simulation
 *  (a mixer and cascaded PID loops down to each ESC, flown in a 6-DOF model)
 *  then flies the closed-loop manoeuvres with them and verifies the control
 *  requirements. */
export function ControlPanel({ projectId, catalog, arch, selected, onSelect, ensureSaved, onChange, onOpen }: Props) {
  const sims = useMemo(() => new Map(catalog.simulations.map((s) => [s.qualifiedName, s])), [catalog]);
  const verifyDefs = arch.systemSimulations.filter((q) => sims.get(q)?.kind === "verification def");
  const tuneDefs = arch.systemSimulations.filter((q) => sims.get(q)?.kind === "analysis def");
  const configs = catalog.configurations.filter((c) => c.architectureId === arch.id);
  const [res, setRes] = useState<SystemSimulationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tune, setTune] = useState<TuneResult | null>(null);
  // the step running: open-loop tuning, saving the gains, closed-loop simulation
  const [step, setStep] = useState<"tuning" | "saving" | "simulating" | null>(null);
  const pipeline = useRef(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);

  const sel = configs.find((c) => c.qualifiedName === selected) || null;
  // the specification's instances of the types the control simulation verifies that
  // apply to one of these systems (an instance a system satisfies replaces the general one)
  const verified = new Set(verifyDefs.flatMap((q) => sims.get(q)?.verifies || []));
  const instances = catalog.specification.filter(
    (r) => r.type && verified.has(r.type) && r.measured.length && configs.some((c) => r.appliesTo.includes(c.qualifiedName))
  );
  const reqs = instances.map((r) => r.qualifiedName);
  const byQn = new Map(instances.map((r) => [r.qualifiedName, r]));
  const docs = Object.fromEntries(instances.map((r) => [r.qualifiedName, `${r.shortName ? `${r.shortName} ` : ""}${r.doc || ""}`]));
  const isTest = (q: string) => !!byQn.get(q)?.isTest;

  /** Closed loop: fly the control tests with the system's controller and check the control requirements. */
  const simulate = async (qn: string) => {
    setStep("simulating");
    try {
      setRes(await api.simulateSystems(projectId, { systems: [qn] }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setStep(null);
    }
  };
  // results follow the model: re-run after every save while some are on screen
  useEffect(() => {
    const shown = res ? Object.keys(res.systems)[0] : null;
    if (shown && !pipeline.current && configs.some((c) => c.qualifiedName === shown)) simulate(shown);
    api.evidence(projectId).then(setEvidence).catch(() => setEvidence([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog]);
  useEffect(() => {
    setRes(null);
    setTune(null);
  }, [arch.id]);

  /** Tune, save the gains to the system's controller, then simulate the closed loop with them. */
  const tuneAndSimulate = async () => {
    if (!sel || !(await ensureSaved())) return;
    pipeline.current = true;
    setError(null);
    setNote(null);
    setRes(null);
    try {
      setStep("tuning");
      const t = await api.tuneSystem(projectId, sel.qualifiedName);
      setTune(t);
      if (!t.result.outputs) return setError(`Tuning failed: ${t.result.error || "no result"}`);
      if (!t.slot || !t.component) return setError(`No slot of ${sel.name} takes the gains: add a part typed by a component with these attributes (e.g. FlightController).`);
      setStep("saving");
      const saved = await saveGains(t);
      if (saved === null) return; // the save was refused; onChange reported why
      await simulate(sel.qualifiedName);
    } catch (e) {
      setError(errorText(e));
    } finally {
      pipeline.current = false;
      setStep(null);
    }
  };

  /** The tuned gains as the system's FlightController instance: its current one when no
   *  other system uses it, else a new one named after the system. Nothing is written when
   *  the gains are those it already has. Returns the instance, or null if a save failed. */
  const saveGains = async (t: TuneResult): Promise<string | null> => {
    if (!sel || !t.slot || !t.component) return null;
    const values = Object.fromEntries(Object.entries(t.proposals).map(([k, v]) => [k, gainText(v)]));
    const cur = t.current?.qualifiedName || null;
    const shared = !!cur && catalog.configurations.some((c) => c.qualifiedName !== sel.qualifiedName && c.assignments[t.slot!] === cur);
    if (cur && !shared && Object.entries(values).every(([k, v]) => t.current?.values[k] === v)) {
      setNote(`${short(cur)} already has the tuned gains.`);
      return cur;
    }
    const name = cur && !shared ? short(cur) : `fc${sel.name[0].toUpperCase()}${sel.name.slice(1)}`;
    const existing = catalog.instances.find((i) => i.component === t.component && i.name === name);
    const inst = await onChange(() =>
      api.saveInstance(projectId, {
        component: t.component!,
        name,
        doc: `Tuned for ${sel.name} (result ${t.result.resultId?.slice(0, 8)})`,
        values,
        replace: existing?.qualifiedName ?? null,
      })
    );
    if (!inst) return null;
    if (sel.assignments[t.slot] !== inst.qualifiedName) {
      const cfg = await onChange(() =>
        api.saveConfiguration(projectId, {
          architecture: arch.qualifiedName,
          name: sel.name,
          doc: sel.doc || "",
          assignments: { ...sel.assignments, [t.slot!]: inst.qualifiedName },
          behaviors: sel.behaviors,
          replace: sel.qualifiedName,
        })
      );
      if (!cfg) return null;
    }
    setNote(`${existing ? "Updated" : "Created"} ${short(inst.qualifiedName)} with the tuned gains${sel.assignments[t.slot] !== inst.qualifiedName ? ` and assigned it to ${sel.name}.${t.slot}` : ""}.`);
    return inst.qualifiedName;
  };

  const record = async (resultId: string) => {
    setBusy(true);
    try {
      const r = await onChange(() => api.recordEvidence(resultId, false));
      if (r) setNote(`Recorded ${short(r.qualifiedName)} in ${r.modelName}.`);
    } finally {
      setBusy(false);
    }
  };

  if (!verifyDefs.length && !tuneDefs.length) return null;
  const runOf = (qn: string): SystemRun | undefined => (res?.systems[qn] ? res.systems[qn][verifyDefs[0]] : undefined);
  const selRun = sel ? runOf(sel.qualifiedName) : undefined;
  const controllerSlot = tune?.slot || arch.slots.find((s) => catalog.components.find((c) => c.qualifiedName === s.type)?.attributes.some((a) => a.name === "rateKp"))?.name;

  return (
    <div className="control">
      <div className="section-title row-between">
        <span>
          Controllability <span className="muted small">· mixer, cascaded PID loops to each ESC, 6-DOF with rotor dynamics</span>
        </span>
        <span className="row-end">
          {(verifyDefs.length > 0 || tuneDefs.length > 0) && (
            <button
              disabled={!!step || !sel}
              onClick={tuneAndSimulate}
              title={
                sel
                  ? `For ${sel.name}: identify its dynamics from open-loop tests and tune the flight controller, save the gains to its ${controllerSlot || "controller"}, then fly the control tests closed-loop and check the control requirements`
                  : "Select a system instance first"
              }
            >
              {step === "tuning" ? "Tuning (open loop)…" : step === "saving" ? "Saving the gains…" : step === "simulating" ? "Simulating (closed loop)…" : `▶ Tune & simulate controllability${sel ? ` for ${sel.name}` : ""}`}
            </button>
          )}
        </span>
      </div>
      {error && <div className="error-box">{error}</div>}
      {note && <div className="hint">{note}</div>}
      {!res && !tune && (
        <div className="hint">
          In order: open-loop tests identify the system&apos;s rotor and body dynamics and tune its flight controller; the gains are saved to its {controllerSlot ? <code>{controllerSlot}</code> : "controller"} (its own instance, so other systems keep theirs); then the control tests are flown closed-loop with them and {reqs.map(short).join(", ") || "the control requirements"} are checked. The tests are instances, in the specification, of requirement types tagged #ControlTest that ControlSimulation verifies, each setting its limits: add or change instances to fly other manoeuvres, or give one system its own with a satisfy relation.
        </div>
      )}

      {tune && sel && tune.system === sel.qualifiedName && (
        <Tuning tune={tune} />
      )}
      {res && <div className="section-title">2 · Closed loop: control requirements</div>}
      {res && (
        <div className="table-scroll">
          <table className="table compact">
            <thead>
              <tr>
                <th>System</th>
                <th>Controller</th>
                {reqs.map((q) => (
                  <th key={q} title={docs[q]}>
                    {short(q)}
                    <div className="muted small">
                      {byQn.get(q)?.shortName} {isTest(q) ? "◆ test" : "◆ simulated"}
                    </div>
                  </th>
                ))}
                <th className="num" title="Smallest phase margin over the loops">Phase margin</th>
                <th className="num" title="Maximum thrust over hover thrust">Thrust margin</th>
                <th>Evidence</th>
              </tr>
            </thead>
            <tbody>
              {configs.filter((c) => res.systems[c.qualifiedName]).map((c) => {
                const r = runOf(c.qualifiedName);
                const o = r?.outputs;
                const ev = evidence.find((e) => e.values.mission === "system" && e.system === c.qualifiedName && e.simulation === verifyDefs[0]);
                return (
                  <tr key={c.id} className={`clickable${selected === c.qualifiedName ? " row-on" : ""}`} onClick={() => onSelect(c.qualifiedName)}>
                    <td className="mono strong">{c.name}</td>
                    <td className="mono small">{controllerSlot && c.assignments[controllerSlot] ? short(c.assignments[controllerSlot]) : <span className="muted">— none —</span>}</td>
                    {r?.error ? (
                      <td colSpan={reqs.length + 2} className="muted small">
                        ⊘ {r.error}
                      </td>
                    ) : (
                      <>
                        {reqs.map((q) => {
                          if (!byQn.get(q)?.appliesTo.includes(c.qualifiedName)) {
                            const by = byQn.get(q)?.replacedFor?.[c.qualifiedName];
                            return (
                              <td key={q} className="muted small" title={by ? `${c.name} satisfies ${short(by)} instead` : "does not apply"}>
                                {by ? "↷" : "n/a"}
                              </td>
                            );
                          }
                          const v = r?.verdicts[q];
                          const ver = r?.verification[q];
                          return (
                            <td key={q} title={ver?.note || Object.entries(ver?.values || {}).map(([k, x]) => `${k} ${fmt(x)}`).join("\n")}>
                              {v ? <span className={`pill ${v === "holds" ? "ok" : "bad"}`}>{v === "holds" ? "✓ holds" : v === "fails" ? "✗ fails" : "? error"}</span> : <span className="muted">—</span>}
                            </td>
                          );
                        })}
                        <td className="mono num">{o ? `${fmt(o.phaseMargin)}°` : "—"}</td>
                        <td className="mono num">{o ? fmt(o.thrustMargin) : "—"}</td>
                      </>
                    )}
                    <td className="nowrap small" onClick={(e) => e.stopPropagation()}>
                      {ev && (
                        <button className="link" onClick={() => onOpen(ev)} title={`${ev.qualifiedName}: ${ev.status}`}>
                          <span className={`pill ${ev.status === "current" ? "ok" : "warn"}`}>◆ {ev.status === "current" ? "recorded" : "outdated"}</span>
                        </button>
                      )}
                      {r?.resultId && r.outputs && (!ev || ev.values.resultId !== r.resultId) && (
                        <button className="link" disabled={busy} onClick={() => record(r.resultId!)}>
                          {ev ? "Re-record" : "Record"}
                        </button>
                      )}
                      {r?.resultId && (
                        <a href={api.resultUrl(r.resultId)} target="_blank" rel="noreferrer">
                          data ↗
                        </a>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {res && res.errors.length > 0 && <div className="error-box">{res.errors.join("\n")}</div>}

      {sel && selRun?.outputs && (
        <>
          <div className="section-title">
            {sel.name}: manoeuvres with {controllerSlot && sel.assignments[controllerSlot] ? short(sel.assignments[controllerSlot]) : "its controller"}
          </div>
          <Scenarios o={selRun.outputs} run={selRun} docs={docs} />
          <LoopDetails o={selRun.outputs} />
        </>
      )}

    </div>
  );
}

/** Each control test: the response against the command, its results and, when
 *  verified, its requirement's verdict. */
function Scenarios({ o, run, docs = {} }: { o: ControlOutputs; run?: SystemRun; docs?: Record<string, string> }) {
  const line = (s: ControlScenario, k: string) => s.series.map((p) => ({ x: p.t, y: p[k] }));
  const metric = (s: ControlScenario) =>
    s.command === "gust"
      ? `largest error ${fmt(s.maxDeviation)} m · back to ${fmt(s.finalError)} m`
      : [
          s.riseTime != null ? `rise ${fmt(s.riseTime)} s` : null,
          s.settlingTime != null ? `settles ${fmt(s.settlingTime)} s` : "does not settle",
          s.overshoot != null ? `overshoot ${fmt(s.overshoot)} %` : null,
          s.maxTrackingError != null ? `lags ${fmt(s.maxTrackingError)}° at most` : null,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <>
      <div className="multiples">
        {o.scenarios.map((s) => {
          const v = s.requirement ? run?.verdicts[s.requirement] : undefined;
          const head = (
            <div className="row-between small">
              <span className="strong" title={s.requirement ? docs[s.requirement] : undefined}>
                {s.requirement ? short(s.requirement) : s.name}
              </span>
              {v && <span className={`pill ${v === "holds" ? "ok" : "bad"}`}>{v === "holds" ? "✓ holds" : v === "fails" ? "✗ fails" : "? error"}</span>}
            </div>
          );
          if (s.error)
            return (
              <div key={s.requirement || s.name}>
                {head}
                <div className="error-box">{s.error}</div>
              </div>
            );
          return (
          <div key={s.requirement || s.name}>
            {head}
            <MiniChart
              title={s.name}
              unit={s.unit}
              xLabel="time (s)"
              curve={line(s, "actual")}
              reference={line(s, "reference")}
              names={["actual", "command"]}
              points={[]}
              fmtX={(v) => v.toFixed(0)}
              fmtY={(v) => fmt(v)}
            />
            <div className="small muted">
              {metric(s)} · tilt {fmt(s.maxTilt)}° · throttle {fmt(100 * s.maxThrottle)} %{s.saturation > 0 ? ` · at a limit ${fmt(s.saturation)} %` : ""}
            </div>
          </div>
          );
        })}
      </div>
      {o.issues.length > 0 && <div className="error-box">{o.issues.join("\n")}</div>}
    </>
  );
}

/** Loop margins, hover trim and the mixer. */
function LoopDetails({ o }: { o: ControlOutputs }) {
  return (
    <div className="lib-cols">
      <div>
        <div className="section-title">Loop margins</div>
        <table className="table compact">
          <thead>
            <tr>
              <th>Loop</th>
              <th className="num">Phase</th>
              <th className="num">Gain</th>
              <th className="num" title="Gain crossover frequency">Crossover</th>
            </tr>
          </thead>
          <tbody>
            {LOOPS.filter(([k]) => o.margins[k]).map(([k, label]) => {
              const m = o.margins[k];
              return (
                <tr key={k}>
                  <td>{label}</td>
                  <td className={`mono num${m.phaseMargin != null && m.phaseMargin < 45 ? " error-text" : ""}`}>{m.phaseMargin != null ? `${fmt(m.phaseMargin)}°` : "—"}</td>
                  <td className="mono num">{m.gainMargin != null ? `${fmt(m.gainMargin)} dB` : "∞"}</td>
                  <td className="mono num">{m.crossover != null ? `${fmt(m.crossover)} rad/s` : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="small muted">
          Hover: {fmt(o.hover.rpm)} of {fmt(o.hover.maxRpm)} rpm, throttle {fmt(100 * o.hover.throttle)} %, thrust margin {fmt(o.thrustMargin)}, yaw authority {fmt(o.yawAuthority)}.
        </div>
      </div>
      <div>
        <div className="section-title">Mixer</div>
        <table className="table compact">
          <thead>
            <tr>
              <th>Rotor</th>
              <th className="num">Angle</th>
              <th>Spin</th>
              <th className="num" title="Thrust per unit of collective thrust, roll, pitch and yaw torque">Collective · roll · pitch · yaw</th>
            </tr>
          </thead>
          <tbody>
            {o.mixer.rotors.map((r, i) => (
              <tr key={r.index}>
                <td className="mono">{r.index}</td>
                <td className="mono num">{fmt(r.angle)}°</td>
                <td>{r.spin === "ccw" ? "↺ ccw" : "↻ cw"}</td>
                <td className="mono num small">{o.mixer.mixer[i].map((v) => fmt(v)).join(" · ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Open-loop tests with the fitted models and the tuned gains (saved to the controller before the closed-loop check). */
function Tuning({ tune }: { tune: TuneResult }) {
  const r = tune.result;
  const o = r.outputs;
  if (!o) return <div className="error-box">Tuning failed: {r.error}</div>;
  const id = o.identification;
  const test = (t: { t: number; measured: number; model: number }[], k: "measured" | "model") => t.map((p) => ({ x: p.t, y: p[k] }));
  const current = tune.current?.values || {};
  return (
    <div className="form-card">
      <div className="row-between">
        <span className="section-title">1 · Open loop: controller tuning for {short(tune.system)}</span>
        {r.resultId && (
          <a className="small" href={api.resultUrl(r.resultId)} target="_blank" rel="noreferrer">
            data ↗
          </a>
        )}
      </div>
      <div className="hint small">
        Open-loop tests, inside out: a {fmt(id.rotor.step)} V step on one motor with the body held (time constant {fmt(1000 * id.rotor.timeConstant)} ms), then torque steps on a gimbal with the speed loops closed. The fitted
        integrator-with-lag models give 1/inertia {fmt(id.roll.b)} roll (lag {fmt(1000 * id.roll.lag)} ms) and {fmt(id.yaw.b)} yaw (lag {fmt(1000 * id.yaw.lag)} ms). Each loop is tuned for at least 45° of phase margin, a quarter of
        the bandwidth of the loop inside it.
      </div>
      <div className="multiples">
        <MiniChart title="Rotor speed step" unit="rpm" xLabel="time (s)" curve={test(id.rotor.test, "measured")} reference={test(id.rotor.test, "model")} names={["measured", "model"]} points={[]} fmtX={(v) => v.toFixed(1)} fmtY={(v) => v.toFixed(0)} />
        <MiniChart title="Roll torque step" unit="rad/s" xLabel="time (s)" curve={test(id.roll.test, "measured")} reference={test(id.roll.test, "model")} names={["measured", "model"]} points={[]} fmtX={(v) => v.toFixed(2)} fmtY={(v) => fmt(v)} />
        <MiniChart title="Yaw torque step" unit="rad/s" xLabel="time (s)" curve={test(id.yaw.test, "measured")} reference={test(id.yaw.test, "model")} names={["measured", "model"]} points={[]} fmtX={(v) => v.toFixed(2)} fmtY={(v) => fmt(v)} />
      </div>
      <div>
        <div>
          <div className="section-title">Tuned gains</div>
          <table className="table compact">
            <thead>
              <tr>
                <th>Gain</th>
                <th className="num">Tuned</th>
                <th className="num">Before</th>
                <th>Unit</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(tune.proposals).map(([k, v]) => (
                <tr key={k}>
                  <td className="mono">{k}</td>
                  <td className="mono num strong">{gainText(v)}</td>
                  <td className="mono num muted">{current[k] ?? "—"}</td>
                  <td className="small muted">{GAIN_UNITS[k] || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
