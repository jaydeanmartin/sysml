import { Fragment, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { CatalogChange, Component, EvidenceRecord, FlownMission, Located, Mission, MissionEvaluation, MissionRequirement, MissionType, SimulationRun, StepRequest, Verification } from "../types";
import { NAME_RE, errorText, placeholder, short, type CatalogPanelProps } from "./catalogUtil";
import { MissionSimulation } from "./MissionSimulation";
import { RequirementEvidence } from "./RequirementEvidence";
import { StoredResults } from "./StoredResults";

interface Draft {
  name: string;
  doc: string;
  package: string;
  /** in order: a behavior (abstract #Behavior action def) and its quantities */
  steps: StepRequest[];
  /** qualified name of the mission being edited; null for a new one */
  replace: string | null;
}

interface Evaluation extends MissionEvaluation {
  at: string;
  /** stepsKey of the draft sent along (null: none was) */
  draftKey: string | null;
}

const DRAFT = "draft";
const lowerFirst = (s: string) => s[0].toLowerCase() + s.slice(1);

/** Steps compared by behavior and set quantities only. */
const stepsKey = (steps: StepRequest[]) =>
  steps
    .map((s) => `${s.behavior}{${Object.keys(s.values).filter((k) => s.values[k]?.trim()).sort().map((k) => `${k}=${s.values[k].trim()}`).join(",")}}`)
    .join("|");

/** Mission planner. A mission is an ordered list of abstract behaviors, each
 *  with its quantities (distance, altitude...) set. A system instance flies each
 *  step with the behavior instance it performs for that behavior (its speed,
 *  climb rate, power factor...), so a mission's totals, and whether its mission
 *  requirements hold, depend on the system instance. */
export function MissionsPanel({ projectId, catalog, loading, error, dirty, ensureSaved, onChange, onOpen }: CatalogPanelProps) {
  const [typeQn, setTypeQn] = useState<string | null>(null);
  const [selQn, setSelQn] = useState<string | null>(null); // mission shown in the form
  const [draft, setDraft] = useState<Draft | null>(null);
  const [flyer, setFlyer] = useState<string | null>(null); // system instance the mission is tested with
  const [openReq, setOpenReq] = useState<string | null>(null); // requirement whose evidence is shown
  const [busy, setBusy] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [evals, setEvals] = useState<Record<string, Evaluation>>({});
  // simulation evidence recorded in the model, with whether each is still current
  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);
  const [tagOnRecord, setTagOnRecord] = useState(false);
  const [recordNote, setRecordNote] = useState<string | null>(null);

  const types = catalog?.missionTypes || [];
  const mtype = types.find((t) => t.qualifiedName === typeQn) || types[0];
  const missions = useMemo(() => (catalog?.missions || []).filter((m) => mtype && m.missionTypeId === mtype.id), [catalog, mtype]);
  const comps = useMemo(() => new Map((catalog?.components || []).map((c) => [c.qualifiedName, c])), [catalog]);
  const archById = useMemo(() => new Map((catalog?.architectures || []).map((a) => [a.id, a])), [catalog]);
  // system instances that can fly missions: their architecture performs behaviors
  const fliers = useMemo(() => (catalog?.configurations || []).filter((c) => (archById.get(c.architectureId)?.behaviors.length || 0) > 0), [catalog, archById]);

  /** the behavior and every behavior it specializes */
  const lineage = (qn: string): Set<string> => {
    const out = new Set<string>();
    const walk = (q: string) => {
      if (out.has(q) || !comps.has(q)) return;
      out.add(q);
      comps.get(q)!.specializes.forEach(walk);
    };
    walk(qn);
    return out;
  };
  // behaviors a step can use: those some architecture performs (by type or a specialization of it)
  const stepTypes = useMemo(() => {
    const behaviors = (catalog?.components || []).filter((c) => c.kind === "action");
    const performedBy = (c: Component) => (catalog?.architectures || []).filter((a) => a.behaviors.some((b) => lineage(c.qualifiedName).has(b.type))).map((a) => a.name);
    const out = behaviors.map((c) => ({ c, by: performedBy(c) })).filter((x) => x.by.length);
    return out.length ? out : behaviors.map((c) => ({ c, by: [] as string[] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, comps]);
  const color = (qn: string) => Math.max(0, stepTypes.findIndex((t) => t.c.qualifiedName === qn)) % 6;
  const quantities = (qn: string) => (comps.get(qn)?.attributes || []).filter((a) => !a.value);
  const evaluation = mtype ? evals[mtype.qualifiedName] : undefined;
  const totals = evaluation?.totals || mtype?.totals.map((t) => t.name) || [];

  const blank = (t: MissionType): Draft => {
    const base = lowerFirst(t.name);
    let n = 1;
    while (catalog?.missions.some((m) => m.name === `${base}${n}`)) n++;
    return { name: `${base}${n}`, doc: "", package: "", steps: [], replace: null };
  };
  const fromMission = (m: Mission): Draft => ({
    name: m.name,
    doc: m.doc || "",
    package: m.package || "",
    steps: m.steps.filter((s) => s.behavior).map((s) => ({ behavior: s.behavior!, values: { ...s.values } })),
    replace: m.qualifiedName,
  });

  // keep the form in step with the catalog (it is re-read after every save)
  useEffect(() => {
    if (!mtype) return setDraft(null);
    const m = selQn ? missions.find((x) => x.qualifiedName === selQn) : undefined;
    if (m) setDraft(fromMission(m));
    // a just-saved mission shows up once the catalog has been re-read: keep the draft until then
    else setDraft((d) => (d && (selQn || !d.replace) ? d : blank(mtype)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mtype, missions, selQn]);

  const pickType = (qn: string, mission: string | null = null) => {
    setTypeQn(qn);
    setSelQn(mission);
    const t = types.find((x) => x.qualifiedName === qn);
    if (!mission && t) setDraft(blank(t));
  };

  const defaultPackage = (t: MissionType) => {
    const root = t.qualifiedName.split("::")[0];
    const cands = (catalog?.packages || []).filter((p) => p.modelId === t.modelId && short(p.qualifiedName) === "Missions").map((p) => p.qualifiedName);
    cands.sort((x, y) => Number(!x.startsWith(root + "::")) - Number(!y.startsWith(root + "::")) || x.split("::").length - y.split("::").length);
    return cands[0] || t.package || "";
  };

  const run = async (fn: () => Promise<CatalogChange>) => {
    setBusy(true);
    try {
      return await onChange(fn);
    } finally {
      setBusy(false);
    }
  };

  const clean = (steps: StepRequest[]) => steps.map((s) => ({ behavior: s.behavior, values: Object.fromEntries(Object.entries(s.values).filter(([, v]) => v.trim())) }));

  const save = async () => {
    if (!mtype || !draft) return;
    const r = await run(() =>
      api.saveMission(projectId, {
        missionType: mtype.qualifiedName,
        name: draft.name,
        doc: draft.doc,
        package: draft.replace ? null : draft.package || null,
        steps: clean(draft.steps),
        replace: draft.replace,
      })
    );
    if (r) setSelQn(r.qualifiedName);
  };

  const remove = async (m: Mission) => {
    if (!confirm(`Remove mission ${m.name} from ${m.modelName}?`)) return;
    const r = await run(() => api.deleteCatalogElement(projectId, m.qualifiedName));
    if (r) setSelQn(null);
  };

  const setSteps = (steps: StepRequest[]) => draft && setDraft({ ...draft, steps });
  const setStep = (i: number, s: StepRequest) => draft && setSteps(draft.steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: number) => {
    if (!draft) return;
    const s = [...draft.steps];
    [s[i], s[i + d]] = [s[i + d], s[i]];
    setSteps(s);
  };

  const current = draft?.replace ? missions.find((m) => m.qualifiedName === draft.replace) : undefined;
  const draftKey = draft ? stepsKey(draft.steps) : "";
  const stepsChanged = !current || draftKey !== stepsKey(fromMission(current).steps);
  const incomplete = draft ? draft.steps.some((s) => quantities(s.behavior).some((q) => !s.values[q.name]?.trim())) : false;

  // the system the mission is tested with: the one picked, else the first it is assigned to, else the first that can fly
  const testQn =
    (flyer && fliers.some((c) => c.qualifiedName === flyer) ? flyer : null) ||
    (current && !stepsChanged ? fliers.find((c) => current.assignedTo.includes(c.qualifiedName))?.qualifiedName : undefined) ||
    fliers[0]?.qualifiedName ||
    null;
  const sendDraft = !!draft && stepsChanged && draft.steps.length > 0 && !incomplete;
  const canEvaluate = !!testQn && (sendDraft || (!!current && !stepsChanged));

  /** One evaluation: the mission (or the draft, if it is not a saved mission as
   *  is) flown by the system it is tested with; merged into earlier results. */
  const evaluate = async () => {
    if (!mtype || !draft || !testQn || !canEvaluate) return;
    if (!(await ensureSaved())) return;
    setEvaluating(true);
    const key = mtype.qualifiedName;
    const at = new Date().toLocaleTimeString();
    const sentKey = sendDraft ? draftKey : null;
    try {
      const res = await api.evaluateMissions(projectId, key, sendDraft ? clean(draft.steps) : null, {
        mission: sendDraft ? "" : current!.qualifiedName,
        systems: [testQn],
      });
      setEvals((m) => {
        const old = m[key];
        const missions: MissionEvaluation["missions"] = { ...(old?.missions || {}) };
        // results for another draft no longer apply
        if (sentKey && old?.draftKey !== sentKey) delete missions[DRAFT];
        for (const [k, per] of Object.entries(res.missions)) missions[k] = { ...(missions[k] || {}), ...per };
        return { ...m, [key]: { ...res, missions, at, draftKey: sentKey ?? old?.draftKey ?? null } };
      });
    } catch (e) {
      setEvals((m) => ({ ...m, [key]: { missionType: key, totals, missions: m[key]?.missions || {}, errors: [errorText(e)], at, draftKey: m[key]?.draftKey ?? null } }));
    } finally {
      setEvaluating(false);
    }
  };

  // evidence status depends on the model (catalog) and on the newest stored results (evaluations)
  useEffect(() => {
    let stale = false;
    api.evidence(projectId).then((e) => !stale && setEvidence(e)).catch(() => !stale && setEvidence([]));
    return () => {
      stale = true;
    };
  }, [projectId, catalog, evals]);

  // the catalog is re-read after every save: refresh an evaluation already on screen
  useEffect(() => {
    if (mtype && evals[mtype.qualifiedName] && canEvaluate) evaluate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog]);

  if (!catalog) return <div className="panel">{error ? <div className="error-box">{error}</div> : <div className="muted">{loading ? "Reading the project's models…" : ""}</div>}</div>;

  if (!types.length)
    return (
      <div className="panel">
        {error && <div className="error-box">{error}</div>}
        <div className="empty-card">
          <div className="strong">No mission types in this project yet</div>
          <p>
            A behavior is an abstract <code>action def</code> tagged <code>#Behavior</code>. Its <code>in</code> parameters are set by the system that performs it, its attributes without a value by each mission step. An architecture performs behaviors; each system instance chooses a behavior instance with every parameter set. A mission type is an <code>action def</code> tagged <code>#Mission</code>, whose attributes are totals over the steps.
          </p>
          <code className="block">{`abstract #Behavior action def Cruise {\n    in speed : Real;\n    attribute distance : Real;\n    attribute duration : Real = distance / speed;\n}\n#SystemArchitecture part def Drone { perform action cruise : Cruise; }\npart d1 : Drone { perform action :>> cruise :> Behaviors::cruise12; }\n\n#Mission action def Delivery { attribute duration : Real; }\naction shortHop : Delivery {\n    first start;\n    then action cruise : Cruise { attribute :>> distance = 2000; }\n    then done;\n}`}</code>
          <p className="muted small">Open the “Delivery Drones” demo project for behaviors, missions and a mission energy requirement.</p>
        </div>
      </div>
    );

  const changed = !current || !draft || draft.name !== current.name || draft.doc !== (current.doc || "") || stepsChanged;
  // the draft's flights: the saved mission's while unchanged, else the draft sent along
  const draftResults: Record<string, FlownMission> | undefined = evaluation
    ? !stepsChanged && current
      ? evaluation.missions[current.qualifiedName]
      : evaluation.draftKey === draftKey
        ? evaluation.missions[DRAFT]
        : undefined
    : undefined;
  const flight = testQn ? draftResults?.[testQn] : undefined;
  const testModel = testQn ? catalog.configurations.find((c) => c.qualifiedName === testQn)?.modelId || null : null;
  const defDoc = (q: string | null) => (q && catalog.requirements.find((x) => x.qualifiedName === q)?.doc) || "";
  const timeTotal = totals[0];
  const assign = async (system: string) => {
    if (!current) return;
    const next = current.assignedTo.includes(system) ? current.assignedTo.filter((q) => q !== system) : [...current.assignedTo, system];
    await run(() => api.assignMission(projectId, current.qualifiedName, next));
  };
  // mission simulations that verify requirements; one that verifies none (a quick estimate) stays in the model only
  const missionSims = catalog.simulations.filter((s) => s.scope !== "system" && s.verifies.length > 0);
  // what the mission requires of the drones flying it: its type's objective, then its own
  const missionReqs = catalog.missionRequirements.filter((r) => mtype.requirements.includes(r.qualifiedName) || (current && current.requirements.includes(r.qualifiedName)));
  const savedMission = current && !stepsChanged ? current.qualifiedName : null;
  const record = async (resultId: string) => {
    setRecordNote(null);
    const r = await run(() => api.recordEvidence(resultId, tagOnRecord));
    if (r) setRecordNote(`Recorded ${short(r.qualifiedName)} in ${r.modelName} (version ${r.version})${(r as { tag?: string | null }).tag ? `; tagged ${(r as { tag?: string }).tag}` : ""}.`);
  };

  return (
    <div className="panel lib">
      <div className="panel-bar">
        <button className="primary" disabled={!mtype || busy} onClick={() => { setSelQn(null); setDraft(mtype ? blank(mtype) : null); }}>
          + New mission
        </button>
        {loading && <span className="hint">Refreshing…</span>}
        {dirty && <span className="hint">Unsaved edits are saved before a change.</span>}
      </div>
      {error && <div className="error-box">{error}</div>}
      <div className="lib-split">
        <div className="lib-list">
          {types.map((t) => (
            <div key={t.id}>
              <div className={`lib-item${mtype?.id === t.id && !selQn ? " on" : ""}`} onClick={() => pickType(t.qualifiedName)}>
                <span className="strong">{t.name}</span>
                <span className="count">{catalog.missions.filter((m) => m.missionTypeId === t.id).length || ""}</span>
              </div>
              {catalog.missions
                .filter((m) => m.missionTypeId === t.id)
                .map((m) => (
                  <div key={m.id} className={`lib-item sub${selQn === m.qualifiedName ? " on" : ""}`} onClick={() => pickType(t.qualifiedName, m.qualifiedName)}>
                    <span className="mono">{m.name}</span>
                    <FleetCount results={evals[t.qualifiedName]?.missions[m.qualifiedName]} />
                  </div>
                ))}
            </div>
          ))}
        </div>

        {mtype && (
          <div className="lib-detail">
            <div className="detail-head">
              <div>
                <div className="muted small">
                  mission type · {mtype.modelName} · totals {mtype.totals.map((t) => t.name).join(", ") || "none"}
                </div>
                <div className="title">{mtype.name}</div>
                {mtype.doc && <div className="small">{mtype.doc}</div>}
              </div>
              <button className="link" onClick={() => onOpen(mtype)}>
                Show in editor
              </button>
            </div>

            {draft && (
              <div className="form-card">
                <div className="row-between">
                  <span className="strong">{draft.replace ? `Mission ${short(draft.replace)}` : "New mission"}</span>
                  {current && (
                    <span>
                      <button className="link" onClick={() => onOpen(current)}>
                        Source
                      </button>
                      <button className="link" onClick={() => {
                          setSelQn(null);
                          setDraft({ ...draft, name: `${draft.name}Copy`, replace: null, package: "" });
                        }}>
                        Duplicate
                      </button>
                      <button className="link danger" disabled={busy} onClick={() => remove(current)}>
                        Delete
                      </button>
                    </span>
                  )}
                </div>
                <div className="grid3">
                  <label>
                    Name
                    <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={draft.name && !NAME_RE.test(draft.name) ? "invalid" : ""} />
                  </label>
                  <label>
                    Description
                    <input value={draft.doc} placeholder="3 km each way, winch drop" onChange={(e) => setDraft({ ...draft, doc: e.target.value })} />
                  </label>
                  <label>
                    Package
                    <select value={draft.replace ? draft.package : draft.package || defaultPackage(mtype)} disabled={!!draft.replace} onChange={(e) => setDraft({ ...draft, package: e.target.value })}>
                      {catalog.packages.map((p) => (
                        <option key={p.qualifiedName} value={p.qualifiedName}>
                          {p.qualifiedName} ({p.modelName})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {fliers.length > 0 && (
                  <div className="row-between">
                    <label className="inline small" title="The system instance the mission is flown and its requirements checked with">
                      Test with
                      <select value={testQn || ""} onChange={(e) => { setFlyer(e.target.value); setOpenReq(null); }}>
                        {fliers.map((c) => {
                          const res = draftResults?.[c.qualifiedName];
                          return (
                            <option key={c.id} value={c.qualifiedName}>
                              {c.name}
                              {current && !stepsChanged && current.assignedTo.includes(c.qualifiedName) ? " ★ assigned" : ""}
                              {res?.problems.length ? ` — cannot fly: ${res.problems.join("; ")}` : ""}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    {flight && timeTotal && !flight.problems.length && <span className="muted small">{timeTotal} {fmt(flight.totals[timeTotal])}</span>}
                  </div>
                )}
                {flight && flight.problems.length > 0 && <div className="hint">⊘ {short(testQn)} cannot fly this mission: {flight.problems.join("; ")}</div>}
                {flight && timeTotal && (flight.totals[timeTotal] || 0) > 0 && (
                  <div className="mission-strip" title={`${timeTotal} per step, flown by ${short(testQn)}`}>
                    {flight.steps.map((s, i) => (
                      <div key={i} className={`seg c${color(draft.steps[i]?.behavior)}`} style={{ flexGrow: Math.max(s.values[timeTotal] || 0, 0) }} title={`${i + 1}. ${s.name} (${short(s.performedBy)}): ${timeTotal} ${fmt(s.values[timeTotal])}`}>
                        {s.name}
                      </div>
                    ))}
                  </div>
                )}

                <table className="table compact slots">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Behavior</th>
                      <th>Quantities</th>
                      {flight && totals.map((t) => <th key={t} className="mono num">{t}</th>)}
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {draft.steps.map((s, i) => (
                      <tr key={i}>
                        <td className="muted">{i + 1}</td>
                        <td>
                          <select value={s.behavior} onChange={(e) => {
                              const keep = new Set(quantities(e.target.value).map((q) => q.name));
                              setStep(i, { behavior: e.target.value, values: Object.fromEntries(Object.entries(s.values).filter(([k]) => keep.has(k))) });
                            }}>
                            {!stepTypes.some((t) => t.c.qualifiedName === s.behavior) && <option value={s.behavior}>{short(s.behavior)}</option>}
                            {stepTypes.map(({ c }) => (
                              <option key={c.id} value={c.qualifiedName}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                          {flight?.steps[i] && <div className="muted small mono">by {short(flight.steps[i].performedBy)}</div>}
                        </td>
                        <td>
                          <div className="step-values">
                            {quantities(s.behavior).map((q) => (
                              <label key={q.name} className="inline small">
                                <span className="mono">{q.name}</span>
                                <input className={`mono${s.values[q.name]?.trim() ? "" : " invalid"}`} value={s.values[q.name] || ""} placeholder={placeholder(q.type)} onChange={(e) => setStep(i, { ...s, values: { ...s.values, [q.name]: e.target.value } })} />
                              </label>
                            ))}
                            {!quantities(s.behavior).length && <span className="muted small">none</span>}
                          </div>
                        </td>
                        {flight && totals.map((t) => <td key={t} className="mono small num">{fmt(flight.steps[i]?.values[t])}</td>)}
                        <td className="actions">
                          <button className="icon" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                          <button className="icon" title="Move down" disabled={i === draft.steps.length - 1} onClick={() => move(i, 1)}>↓</button>
                          <button className="icon" title="Remove step" onClick={() => setSteps(draft.steps.filter((_, j) => j !== i))}>×</button>
                        </td>
                      </tr>
                    ))}
                    {!draft.steps.length && (
                      <tr>
                        <td colSpan={4} className="muted small">No steps yet: add behaviors below, in the order they are performed.</td>
                      </tr>
                    )}
                    {flight && draft.steps.length > 0 && (
                      <tr className="total-row">
                        <td />
                        <td className="strong">Total</td>
                        <td className="muted small">flown by {short(testQn)}</td>
                        {totals.map((t) => <td key={t} className="mono small num strong">{fmt(flight.totals[t])}</td>)}
                        <td />
                      </tr>
                    )}
                  </tbody>
                </table>

                <div className="section-title">Add a step</div>
                <div className="palette-group">
                  {stepTypes.map(({ c, by }) => (
                    <button
                      key={c.id}
                      className={`step-chip c${color(c.qualifiedName)}`}
                      title={[c.doc, quantities(c.qualifiedName).length ? `sets ${quantities(c.qualifiedName).map((q) => q.name).join(", ")}` : "", by.length ? `performed by ${by.join(", ")}` : ""].filter(Boolean).join("\n")}
                      onClick={() => setSteps([...draft.steps, { behavior: c.qualifiedName, values: {} }])}
                    >
                      + {c.name}
                    </button>
                  ))}
                  {!stepTypes.length && <span className="muted small">No behaviors yet: declare #Behavior action defs in the Library tab.</span>}
                </div>

                {current && !stepsChanged && (
                  <div className="assign-row">
                    <span className="small muted" title="Allocations of the mission to system instances: the mission's requirements apply to these drones">
                      Assigned to
                    </span>
                    {catalog.configurations.map((c) => (
                      <button key={c.id} className={`chip-toggle${current.assignedTo.includes(c.qualifiedName) ? " on" : ""}`} disabled={busy} aria-pressed={current.assignedTo.includes(c.qualifiedName)} onClick={() => assign(c.qualifiedName)}>
                        {c.name}
                      </button>
                    ))}
                  </div>
                )}
                <div className="row-between">
                  <span className="section-title">Mission requirements</span>
                  <span>
                    {evaluation && <span className="muted small">evaluated {evaluation.at} </span>}
                    <button
                      disabled={!canEvaluate || evaluating}
                      onClick={evaluate}
                      title={!testQn ? "No system instance can fly missions" : canEvaluate ? `Fly the ${current && !stepsChanged ? "mission" : "draft"} with ${short(testQn)} and check its requirements` : "Give every step its quantities first"}
                    >
                      {evaluating ? "Evaluating…" : "▶ Evaluate & check all requirements"}
                    </button>
                  </span>
                </div>
                {missionReqs.length > 0 ? (
                  <table className="table compact slots">
                    <thead>
                      <tr>
                        <th>Requirement</th>
                        <th>From</th>
                        <th>Verified by</th>
                        <th>Verdict{testQn ? ` · ${short(testQn)}` : ""}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {missionReqs.map((rq) => {
                        const v = flight && !flight.problems.length ? flight.verdicts[rq.qualifiedName] : undefined;
                        const ver = flight?.verification?.[rq.qualifiedName];
                        // evidence needs every measured value (a simulated flight that did not complete gives none)
                        const canOpen = !!v && !!testModel && !!testQn && rq.measured.every((m) => typeof ver?.values?.[m] === "number");
                        const isOpen = canOpen && openReq === rq.qualifiedName;
                        const text = rq.doc || defDoc(rq.type) || rq.constraints.map((c) => c.text).join("; ");
                        return (
                          <Fragment key={rq.qualifiedName}>
                            <tr
                              className={canOpen ? `clickable${isOpen ? " row-on" : ""}` : ""}
                              title={canOpen ? `Click to see why it ${v === "holds" ? "holds" : v === "fails" ? "fails" : "holds or fails"}.` : undefined}
                              aria-expanded={canOpen ? isOpen : undefined}
                              onClick={() => canOpen && setOpenReq(isOpen ? null : rq.qualifiedName)}
                            >
                              <td>
                                <div className="strong">
                                  {canOpen && <span className="muted">{isOpen ? "▾ " : "▸ "}</span>}
                                  {rq.shortName || rq.name}
                                </div>
                                {rq.shortName && <div className="muted small">{rq.name}</div>}
                                {text && <div className="small req-text">{text}</div>}
                              </td>
                              <td className="small muted">{rq.owner === mtype.qualifiedName ? `${mtype.name} objective` : "this mission"}</td>
                              <td className="small muted">{ver ? (ver.method === "simulation" ? `◆ ${short(ver.by)}` : "○ mission totals") : "—"}</td>
                              <td>
                                {v ? (
                                  <span className={`pill ${v === "holds" ? "ok" : "bad"}`}>{v === "holds" ? "✓ holds" : v === "fails" ? "✗ fails" : "? error"}</span>
                                ) : (
                                  <span className="muted small">{flight?.problems.length ? "cannot fly" : "not evaluated"}</span>
                                )}
                                {ver?.note && <div className="small muted">{ver.note}</div>}
                              </td>
                            </tr>
                            {isOpen && (
                              <tr className="evidence-row">
                                <td colSpan={4}>
                                  <RequirementEvidence
                                    key={evaluation?.at}
                                    modelId={testModel!}
                                    system={testQn!}
                                    source={missionEvidence(rq, ver)}
                                    verdict={v}
                                    note={measuredNote(ver)}
                                  />
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <div className="muted small">No mission requirements: add requirement instances to the objective of {mtype.name} or of this mission.</div>
                )}
                {flight && !flight.problems.length && Object.keys(flight.simulations || {}).length > 0 && (
                  <div className="sim-evidence">
                    <span className="small muted" title="Simulation results recorded as verification evidence in the model (VerificationEvidence)">
                      Simulation evidence
                    </span>
                    {Object.entries(flight.simulations || {}).map(([sim, runRes]) => (
                      <EvidenceCell
                        key={sim}
                        sim={sim}
                        run={runRes}
                        ev={savedMission ? evidence.find((e) => e.values.mission === savedMission && e.system === testQn && e.simulation === sim) : undefined}
                        mission={savedMission}
                        busy={busy}
                        onRecord={record}
                        onOpen={onOpen}
                      />
                    ))}
                    <label className="inline small" title="Also tag the project commit that was simulated, so the verified version can be found later">
                      <input type="checkbox" checked={tagOnRecord} onChange={(e) => setTagOnRecord(e.target.checked)} /> tag the simulated version when recording
                    </label>
                    {recordNote && <span className="hint">{recordNote}</span>}
                  </div>
                )}
                {evaluation && evaluation.errors.length > 0 && <div className="error-box">{evaluation.errors.join("\n")}</div>}
                <div className="row-end">
                  {incomplete && <span className="hint">Every step needs all its quantities.</span>}
                  {draft.replace && changed && <button onClick={() => current && setDraft(fromMission(current))}>Revert</button>}
                  <button className="primary" disabled={busy || !NAME_RE.test(draft.name) || !changed || incomplete} onClick={save}>
                    {busy ? "Saving…" : draft.replace ? "Save mission" : "Create mission"}
                  </button>
                </div>
              </div>
            )}

            {draft && missionSims.length > 0 && (
              <MissionSimulation
                projectId={projectId}
                missionType={mtype.qualifiedName}
                mission={current && !stepsChanged ? current.qualifiedName : null}
                draft={current && !stepsChanged ? null : clean(draft.steps)}
                label={current && !stepsChanged ? current.name : "draft"}
                systems={catalog.configurations}
                fly={testQn ? [testQn] : []}
                simulations={missionSims}
                ensureSaved={ensureSaved}
                refreshKey={catalog}
                disabled={!draft.steps.length || incomplete}
              />
            )}
            {savedMission && <StoredResults projectId={projectId} mission={savedMission} evidence={evidence} refreshKey={`${evaluation?.at}|${catalog.missions.length}|${evidence.length}`} />}

          </div>
        )}
      </div>
    </div>
  );
}

/** what a mission requirement's verdict was computed from: its limits and the measured values it was given */
function missionEvidence(r: MissionRequirement, ver?: Verification) {
  return {
    subject: r.subject || "",
    constraints: r.constraints,
    parameters: [
      ...r.parameters.map((p) => ({ name: p.name, value: p.value ?? null })),
      ...Object.entries(ver?.values || {}).map(([name, v]) => ({ name, value: v === null || v === undefined ? null : String(v) })),
    ],
  };
}

function measuredNote(ver?: Verification): string | undefined {
  const names = Object.keys(ver?.values || {});
  if (!ver || !names.length) return ver?.note;
  return `${names.join(", ")} ${ver.method === "simulation" ? `from ${short(ver.by)}` : "summed over the flown steps"}${ver.note ? ` · ${ver.note}` : ""}`;
}

/** one simulation's result for the tested system: recorded as evidence in the model or not */
function EvidenceCell({
  sim,
  run,
  ev,
  mission,
  busy,
  onRecord,
  onOpen,
}: {
  sim: string;
  run: SimulationRun;
  ev?: EvidenceRecord;
  /** the saved mission shown, null for a draft (which cannot be recorded) */
  mission: string | null;
  busy: boolean;
  onRecord(resultId: string): void;
  onOpen(el: Located): void;
}) {
  const recordable = !!mission && !!run.resultId && !!run.outputs;
  // this very result is the recorded one
  const same = ev && ev.values.resultId === run.resultId;
  return (
    <span className="evidence-cell">
      <span className="mono small">{short(sim)}</span>
      {ev && (
        <span
          className={`pill ${ev.status === "current" ? "ok" : "warn"}`}
          title={`${ev.qualifiedName}\nresult ${ev.values.resultId} at commit ${ev.values.commitId?.slice(0, 8)}, recorded ${ev.values.recordedAt}\n${
            ev.status === "current" ? "Still current: the newest result has the same inputs, simulator version and verdicts." : "Outdated: the model changed what this simulation computes or concludes since it was recorded."
          }`}
        >
          ◆ {ev.status === "current" ? "recorded" : ev.status === "outdated" ? "outdated" : "result missing"}
        </span>
      )}
      {ev && (
        <button className="link" onClick={() => onOpen(ev)}>
          Show
        </button>
      )}
      {(!ev || !same) && (
        <button
          className="link"
          disabled={busy || !recordable}
          title={!mission ? "Save the mission first: a draft is not in the model" : !run.outputs ? run.error || "The simulation failed" : ev ? "Replace the recorded evidence with this result" : "Record this result as verification evidence in the model"}
          onClick={() => run.resultId && onRecord(run.resultId)}
        >
          {ev ? "Re-record" : "Record"}
        </button>
      )}
      {run.resultId && (
        <a className="small" href={api.resultUrl(run.resultId)} target="_blank" rel="noreferrer" title={`Stored result ${run.resultId}${run.reused ? " (outputs reused: same inputs as an earlier result)" : ""}`}>
          data ↗
        </a>
      )}
    </span>
  );
}

/** how many of the system instances can fly the mission */
function FleetCount({ results }: { results?: Record<string, FlownMission> }) {
  if (!results) return null;
  const rs = Object.values(results);
  const ok = rs.filter((r) => !r.problems.length && Object.values(r.verdicts).every((v) => v === "holds")).length;
  return (
    <span className="count" title={`${ok} of ${rs.length} system instances can fly it`}>
      <span className={`dot ${ok ? "ok" : "bad"}`} />
      {ok}/{rs.length}
    </span>
  );
}

function fmt(n?: number | null): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return "—";
  return Math.abs(n) >= 100 ? String(Math.round(n)) : String(Number(n.toPrecision(3)));
}
