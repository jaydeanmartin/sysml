import { Fragment, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { Architecture, CatalogChange, ComponentInstance, SpecRequirement, SystemConfiguration } from "../types";
import { ControlPanel } from "./ControlPanel";
import { RequirementEvidence, type EvidenceSource } from "./RequirementEvidence";
import { NAME_RE, errorText, short, type CatalogPanelProps } from "./catalogUtil";
import { reqLabel, useComponentChecks } from "./componentChecks";

interface Draft {
  name: string;
  doc: string;
  package: string;
  assignments: Record<string, string | null>;
  /** behavior slot -> behavior instance performed */
  behaviors: Record<string, string | null>;
  /** qualified name of the system instance being edited; null for a new one */
  replace: string | null;
}

/** One system instance evaluated: its derived attributes and its requirement verdicts. */
interface Evaluation {
  at: string;
  /** attribute -> value */
  values: Record<string, string>;
  /** requirement qualified name -> verdict */
  verdicts: Record<string, "holds" | "fails" | "error">;
  errors: string[];
}

const lowerFirst = (s: string) => s[0].toLowerCase() + s.slice(1);

/** Systems: pick a #SystemArchitecture, fill its slots with catalog
 *  instances, and save the result as a system instance (a part usage). */
export function SystemsPanel({ projectId, catalog, loading, error, dirty, ensureSaved, onChange, onOpen }: CatalogPanelProps) {
  const [archQn, setArchQn] = useState<string | null>(null);
  const [selQn, setSelQn] = useState<string | null>(null); // system instance shown in the form
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [evals, setEvals] = useState<Record<string, Evaluation>>({}); // system instance -> its last evaluation
  const [openReq, setOpenReq] = useState<string | null>(null); // requirement whose evidence is shown
  useEffect(() => setOpenReq(null), [selQn]);
  const compChecks = useComponentChecks(projectId, catalog);

  const archs = catalog?.architectures || [];
  const arch = archs.find((a) => a.qualifiedName === archQn) || archs[0];
  const configs = useMemo(() => (catalog?.configurations || []).filter((c) => arch && c.architectureId === arch.id), [catalog, arch]);
  const instById = useMemo(() => new Map((catalog?.instances || []).map((i) => [i.id, i])), [catalog]);
  const instByQn = useMemo(() => new Map((catalog?.instances || []).map((i) => [i.qualifiedName, i])), [catalog]);
  const evaluation = selQn ? evals[selQn] : undefined;
  // what Evaluate checks: requirement defs that apply to every system of the
  // architecture, and the specification's system-level instances that apply to some
  const checks = useMemo(() => {
    if (!arch || !catalog) return [];
    const mine = new Set(configs.map((c) => c.qualifiedName));
    const defDoc = (q: string | null) => (q && catalog.requirements.find((x) => x.qualifiedName === q)?.doc) || "";
    return [
      ...arch.requirements.map((q) => {
        const d = catalog.requirements.find((x) => x.qualifiedName === q);
        const evidence: EvidenceSource = {
          subject: d?.subject || "",
          constraints: d?.constraints || [],
          parameters: Object.entries(d?.attributes || {}).map(([name, value]) => ({ name, value })),
        };
        return {
        key: q, label: short(q), sub: "", source: "architecture", text: defDoc(q), evidence, doc: catalog.requirements.find((x) => x.qualifiedName === q)?.doc || q, applies: (_: string) => true,
        };
      }),
      ...catalog.specification
        .filter((r) => r.level === "system" && r.type && !r.measured.length && r.appliesTo.some((q) => mine.has(q)))
        .map((r) => ({
          key: r.qualifiedName,
          label: r.shortName || r.name,
          sub: r.name,
          source: r.explicit ? "satisfy" : "specification",
          text: reqText(r, defDoc(r.type)),
          evidence: {
            subject: r.subject || "",
            constraints: r.constraints,
            parameters: r.parameters.map((p) => ({ name: p.name, value: p.value ?? null })),
          } as EvidenceSource,
          doc: [
            r.doc,
            r.explicit ? `Applies to ${r.appliesTo.map(short).join(", ")} (satisfy).` : "",
            ...Object.entries(r.replacedFor || {}).map(([subj, by]) => `Not for ${short(subj)}: it satisfies ${short(by)} instead.`),
          ].filter(Boolean).join("\n"),
          applies: (q: string) => r.appliesTo.includes(q),
        })),
    ];
  }, [arch, catalog, configs]);

  const blank = (a: Architecture): Draft => {
    const base = lowerFirst(a.name);
    let n = 1;
    while (catalog?.configurations.some((c) => c.name === `${base}${n}`)) n++;
    return {
      name: `${base}${n}`,
      doc: "",
      package: "",
      assignments: Object.fromEntries(a.slots.map((s) => [s.name, null])),
      behaviors: Object.fromEntries(a.behaviors.map((b) => [b.name, null])),
      replace: null,
    };
  };
  const fromConfig = (c: SystemConfiguration): Draft => ({
    name: c.name,
    doc: c.doc || "",
    package: c.package || "",
    assignments: { ...c.assignments },
    behaviors: { ...c.behaviors },
    replace: c.qualifiedName,
  });

  // keep the form in step with the catalog (it is re-read after every save)
  useEffect(() => {
    if (!arch) return setDraft(null);
    const cfg = selQn ? configs.find((c) => c.qualifiedName === selQn) : undefined;
    const fits = (d: Draft) => Object.keys(d.assignments).every((s) => arch.slots.some((x) => x.name === s));
    if (cfg) setDraft(fromConfig(cfg));
    // a just-saved system instance shows up once the catalog has been re-read: keep the draft until then
    else setDraft((d) => (d && (selQn || !d.replace) && fits(d) ? d : blank(arch)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arch, configs, selQn]);

  const pickArch = (qn: string, cfg: string | null = null) => {
    setArchQn(qn);
    setSelQn(cfg);
    const a = archs.find((x) => x.qualifiedName === qn);
    if (!cfg && a) setDraft(blank(a));
  };

  const defaultPackage = (a: Architecture) => {
    const root = a.qualifiedName.split("::")[0];
    const cands = (catalog?.packages || []).filter((p) => p.modelId === a.modelId && short(p.qualifiedName) === "Configurations").map((p) => p.qualifiedName);
    cands.sort((x, y) => Number(!x.startsWith(root + "::")) - Number(!y.startsWith(root + "::")) || x.split("::").length - y.split("::").length);
    return cands[0] || a.package || "";
  };

  const run = async (fn: () => Promise<CatalogChange>) => {
    setBusy(true);
    try {
      return await onChange(fn);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!arch || !draft) return;
    const r = await run(() =>
      api.saveConfiguration(projectId, {
        architecture: arch.qualifiedName,
        name: draft.name,
        doc: draft.doc,
        package: draft.replace ? null : draft.package || null,
        assignments: draft.assignments,
        behaviors: draft.behaviors,
        replace: draft.replace,
      })
    );
    if (r) setSelQn(r.qualifiedName);
  };

  const remove = async (c: SystemConfiguration) => {
    if (!confirm(`Remove system instance ${c.name} from ${c.modelName}?\nThis is refused while something else (a satisfy relation, a requirement subject…) still refers to it.`)) return;
    const r = await run(() => api.deleteCatalogElement(projectId, c.qualifiedName));
    if (r) setSelQn(null);
  };

  /** One evaluate run for the system instance being viewed: its derived
   *  attributes, and Req(system) for each requirement that applies to it. */
  const evaluate = async (qn: string) => {
    const cfg = configs.find((c) => c.qualifiedName === qn);
    if (!arch || !cfg?.modelId) return;
    if (!(await ensureSaved())) return;
    setEvaluating(true);
    const out: Evaluation = { at: new Date().toLocaleTimeString(), values: {}, verdicts: {}, errors: [] };
    try {
      const exprs: { key: string; req?: boolean; text: string }[] = [
        ...arch.attributes.map((a) => ({ key: a.name, text: `${qn}.${a.name}` })),
        ...checks.filter((r) => r.applies(qn)).map((r) => ({ key: r.key, req: true, text: `${r.key}(${qn})` })),
      ];
      const runRes = await api.run(cfg.modelId, { kind: "evaluate", expression: exprs.map((e) => e.text).join("\n"), trace: false });
      const got = new Map((runRes.result?.checks || []).map((ch) => [ch.subject, ch.values[0]?.value]));
      for (const e of exprs) {
        const v = got.get(e.text);
        if (e.req) out.verdicts[e.key] = v === "true" ? "holds" : v === "false" ? "fails" : "error";
        else if (v !== undefined) out.values[e.key] = v;
      }
      out.errors.push(...(runRes.result?.errors || []));
    } catch (e) {
      out.errors.push(errorText(e));
    } finally {
      setEvaluating(false);
      setEvals((m) => ({ ...m, [qn]: out }));
    }
  };

  // the catalog is re-read after every save: refresh the evaluation on screen
  useEffect(() => {
    if (selQn && evals[selQn]) evaluate(selQn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog]);

  if (!catalog) return <div className="panel">{error ? <div className="error-box">{error}</div> : <div className="muted">{loading ? "Reading the project's models…" : ""}</div>}</div>;

  if (!archs.length)
    return (
      <div className="panel">
        {error && <div className="error-box">{error}</div>}
        <div className="empty-card">
          <div className="strong">No system architectures in this project yet</div>
          <p>
            A system architecture is a <code>part def</code> tagged <code>#SystemArchitecture</code>. Each of its part usages typed by a component is a <em>slot</em>; a system instance fills every slot with an instance from the component library.
          </p>
          <code className="block">{`#SystemArchitecture part def Car {\n    part engine : Engine;\n    part tank : FuelTank;\n    connect tank.fuelOut to engine.fuelIn;\n    attribute mass : MassValue = engine.mass + tank.mass;\n}\n\npart economy : Car {\n    part :>> engine :> Catalog::i4Engine;\n    part :>> tank :> Catalog::tank45;\n}`}</code>
          <p className="muted small">Create a model from the “System architecture” template (Model ▸ +), or open the “Delivery Drones” demo project.</p>
        </div>
      </div>
    );

  const open = arch && draft ? arch.slots.filter((s) => !draft.assignments[s.name]).length : 0;
  const current = draft?.replace ? configs.find((c) => c.qualifiedName === draft.replace) : undefined;
  const changed =
    !current ||
    !draft ||
    draft.name !== current.name ||
    draft.doc !== (current.doc || "") ||
    arch!.slots.some((s) => (draft.assignments[s.name] || null) !== (current.assignments[s.name] || null)) ||
    arch!.behaviors.some((b) => (draft.behaviors[b.name] || null) !== (current.behaviors[b.name] || null));
  // requirements of the system in the form: those Evaluate checks, then those of the missions assigned to it
  const sysQn = draft?.replace || null;
  const sysModel = sysQn ? configs.find((c) => c.qualifiedName === sysQn)?.modelId || null : null;
  const sysChecks = checks.filter((c) => (sysQn ? c.applies(sysQn) : c.source === "architecture"));
  const missionReqs = sysQn && catalog
    ? catalog.missions
        .filter((m) => m.assignedTo.includes(sysQn))
        .flatMap((m) => {
          const own = [...(catalog.missionTypes.find((t) => t.id === m.missionTypeId)?.requirements || []), ...m.requirements];
          return own.map((q) => ({ mission: m.name, req: catalog.missionRequirements.find((x) => x.qualifiedName === q) })).filter((x) => x.req);
        })
    : [];
  const defDoc = (q: string | null) => (q && catalog?.requirements.find((x) => x.qualifiedName === q)?.doc) || "";
  // every behavior the architecture performs needs a complete behavior instance
  const unperformed = arch && draft ? arch.behaviors.filter((b) => !draft.behaviors[b.name]).map((b) => b.name) : [];

  return (
    <div className="panel lib">
      <div className="panel-bar">
        <button className="primary" disabled={!arch || busy} onClick={() => { setSelQn(null); setDraft(arch ? blank(arch) : null); }}>
          + New system instance
        </button>
        {loading && <span className="hint">Refreshing…</span>}
        {dirty && <span className="hint">Unsaved edits are saved before a change.</span>}
      </div>
      {error && <div className="error-box">{error}</div>}
      <div className="lib-split">
        <div className="lib-list">
          {archs.map((a) => (
            <div key={a.id}>
              <div className={`lib-item${arch?.id === a.id && !selQn ? " on" : ""}`} onClick={() => pickArch(a.qualifiedName)}>
                <span className="strong">{a.name}</span>
                <span className="count">{catalog.configurations.filter((c) => c.architectureId === a.id).length || ""}</span>
              </div>
              {catalog.configurations
                .filter((c) => c.architectureId === a.id)
                .map((c) => (
                  <div key={c.id} className={`lib-item sub${selQn === c.qualifiedName ? " on" : ""}`} onClick={() => pickArch(a.qualifiedName, c.qualifiedName)}>
                    <span className="mono">{c.name}</span>
                    <VerdictDots verdicts={evals[c.qualifiedName]?.verdicts} />
                  </div>
                ))}
            </div>
          ))}
        </div>

        {arch && (
          <div className="lib-detail">
            <div className="detail-head">
              <div>
                <div className="muted small">
                  system architecture · {arch.modelName} · {arch.slots.length} slots · {arch.connections} connections
                </div>
                <div className="title">
                  {arch.name}
                  {arch.specializes.length > 0 && <span className="muted"> :&gt; {arch.specializes.map(short).join(", ")}</span>}
                </div>
                {arch.doc && <div className="small">{arch.doc}</div>}
              </div>
              <button className="link" onClick={() => onOpen(arch)}>
                Show in editor
              </button>
            </div>

            {draft && (
              <div className="form-card">
                <div className="row-between">
                  <span className="strong">{draft.replace ? `System instance ${short(draft.replace)}` : "New system instance"}</span>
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
                    <input value={draft.doc} placeholder="Long-distance trim" onChange={(e) => setDraft({ ...draft, doc: e.target.value })} />
                  </label>
                  <label>
                    Package
                    <select value={draft.replace ? draft.package : draft.package || defaultPackage(arch)} disabled={!!draft.replace} onChange={(e) => setDraft({ ...draft, package: e.target.value })}>
                      {catalog.packages.map((p) => (
                        <option key={p.qualifiedName} value={p.qualifiedName}>
                          {p.qualifiedName} ({p.modelName})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <table className="table compact slots">
                  <thead>
                    <tr>
                      <th>Slot</th>
                      <th>Component instance</th>
                      <th>Values</th>
                    </tr>
                  </thead>
                  <tbody>
                    {arch.slots.map((s) => {
                      // instances that fail a component requirement are greyed and listed last (still selectable)
                      const cands = s.candidates
                        .map((id) => instById.get(id))
                        .filter((i): i is ComponentInstance => !!i)
                        .sort((a, b) => Number(compChecks.failing(a.qualifiedName).length > 0) - Number(compChecks.failing(b.qualifiedName).length > 0));
                      const chosen = draft.assignments[s.name] ? instByQn.get(draft.assignments[s.name]!) : undefined;
                      const chosenFails = compChecks.failing(chosen?.qualifiedName);
                      return (
                        <tr key={s.name}>
                          <td>
                            <div className="mono strong">{s.name}</div>
                            <div className="mono muted small">
                              : {short(s.type)}
                              {s.multiplicity || ""}
                            </div>
                          </td>
                          <td>
                            <select value={draft.assignments[s.name] || ""} onChange={(e) => setDraft({ ...draft, assignments: { ...draft.assignments, [s.name]: e.target.value || null } })}>
                              <option value="">{cands.length ? "— choose —" : "— no instance fits —"}</option>
                              {cands.map((i) => {
                                const bad = compChecks.failing(i.qualifiedName);
                                return (
                                  <option
                                    key={i.id}
                                    value={i.qualifiedName}
                                    className={bad.length ? "noncompliant" : ""}
                                    title={bad.length ? `Fails ${bad.map((c) => reqLabel(c.requirement)).join(", ")}` : undefined}
                                  >
                                    {bad.length ? "✗ " : ""}
                                    {i.name}
                                    {i.component !== s.type ? ` (${short(i.component)})` : ""}
                                    {bad.length ? ` — fails ${bad.map((c) => c.requirement.shortName || c.requirement.name).join(", ")}` : i.doc ? ` — ${i.doc}` : ""}
                                  </option>
                                );
                              })}
                            </select>
                            {chosenFails.length > 0 && (
                              <div className="small">
                                {chosenFails.map((c) => (
                                  <span key={c.requirement.qualifiedName} className="pill bad" title={c.requirement.doc || undefined}>
                                    ✗ {reqLabel(c.requirement)}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="mono small muted">
                            {chosen
                              ? Object.entries(chosen.values)
                                  .map(([k, v]) => `${k} ${v}`)
                                  .join(" · ")
                              : ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {arch.behaviors.length > 0 && (
                  <table className="table compact slots">
                    <thead>
                      <tr>
                        <th>Performs</th>
                        <th>Behavior instance</th>
                        <th>Parameters</th>
                      </tr>
                    </thead>
                    <tbody>
                      {arch.behaviors.map((b) => {
                        const cands = b.candidates.map((id) => instById.get(id)).filter((i): i is ComponentInstance => !!i);
                        // incomplete instances of the type are listed, disabled, so it is clear why they cannot be chosen
                        const incomplete = (catalog.instances || []).filter((i) => i.kind === "action" && i.missing.length && !b.candidates.includes(i.id) && i.component === b.type);
                        const chosen = draft.behaviors[b.name] ? instByQn.get(draft.behaviors[b.name]!) : undefined;
                        return (
                          <tr key={b.name}>
                            <td>
                              <div className="mono strong">{b.name}</div>
                              <div className="mono muted small">: {short(b.type)}</div>
                            </td>
                            <td>
                              <select className={draft.behaviors[b.name] ? "" : "invalid"} value={draft.behaviors[b.name] || ""} onChange={(e) => setDraft({ ...draft, behaviors: { ...draft.behaviors, [b.name]: e.target.value || null } })}>
                                <option value="">{cands.length ? "— choose (required) —" : "— no complete instance fits —"}</option>
                                {cands.map((i) => (
                                  <option key={i.id} value={i.qualifiedName}>
                                    {i.name}
                                    {i.component !== b.type ? ` (${short(i.component)})` : ""}
                                    {i.doc ? ` — ${i.doc}` : ""}
                                  </option>
                                ))}
                                {incomplete.map((i) => (
                                  <option key={i.id} value={i.qualifiedName} disabled>
                                    {i.name} — incomplete: no {i.missing.join(", ")}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="mono small muted">
                              {chosen
                                ? Object.entries(chosen.values)
                                    .filter(([k]) => chosen.ownValues[k] !== undefined)
                                    .map(([k, v]) => `${k} ${v}`)
                                    .join(" · ")
                                : ""}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
                <div className="row-between">
                  <span className="section-title">Requirements</span>
                  <span>
                    {evaluation && <span className="muted small">evaluated {evaluation.at} </span>}
                    <button
                      disabled={!sysQn || evaluating}
                      onClick={() => sysQn && evaluate(sysQn)}
                      title={sysQn ? `Evaluate the derived attributes of ${short(sysQn)} and check its requirements` : "Create the system instance first"}
                    >
                      {evaluating ? "Evaluating…" : "▶ Evaluate & check all requirements"}
                    </button>
                  </span>
                </div>
                {sysChecks.length + missionReqs.length > 0 ? (
                  <table className="table compact slots">
                    <thead>
                      <tr>
                        <th>Requirement</th>
                        <th>From</th>
                        <th>Verdict</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sysChecks.map((r) => {
                        const v = evaluation?.verdicts[r.key];
                        const canOpen = !!sysQn && !!sysModel;
                        const isOpen = canOpen && openReq === r.key;
                        return (
                          <Fragment key={r.key}>
                          <tr
                            title={canOpen ? `${r.doc}\n\nClick to see why it ${v === "fails" ? "fails" : v === "holds" ? "holds" : "holds or fails"}.` : r.doc}
                            className={canOpen ? `clickable${isOpen ? " row-on" : ""}` : ""}
                            aria-expanded={canOpen ? isOpen : undefined}
                            onClick={() => canOpen && setOpenReq(isOpen ? null : r.key)}
                          >
                            <td>
                              <div className="strong">
                                {canOpen && <span className="muted">{isOpen ? "▾ " : "▸ "}</span>}
                                {r.label}
                              </div>
                              {r.sub && <div className="muted small">{r.sub}</div>}
                              {r.text && <div className="small req-text">{r.text}</div>}
                            </td>
                            <td className="small muted">{r.source}</td>
                            <td>
                              {v ? (
                                <span className={`pill ${v === "holds" ? "ok" : "bad"}`}>{v === "holds" ? "✓ holds" : v === "fails" ? "✗ fails" : "? error"}</span>
                              ) : (
                                <span className="muted small">{sysQn ? "not evaluated" : "create the system to check"}</span>
                              )}
                            </td>
                          </tr>
                          {isOpen && (
                            <tr className="evidence-row">
                              <td colSpan={3}>
                                <RequirementEvidence key={evaluation?.at} modelId={sysModel!} system={sysQn!} source={r.evidence} verdict={v} />
                              </td>
                            </tr>
                          )}
                          </Fragment>
                        );
                      })}
                      {missionReqs.map(({ mission, req }) => (
                        <tr key={`${mission}:${req!.qualifiedName}`} title={req!.doc || undefined}>
                          <td>
                            <div className="strong">{req!.shortName || req!.name}</div>
                            {req!.shortName && <div className="muted small">{req!.name}</div>}
                            {reqText(req!, defDoc(req!.type)) && <div className="small req-text">{reqText(req!, defDoc(req!.type))}</div>}
                          </td>
                          <td className="small muted">mission {mission}</td>
                          <td className="muted small">checked in Missions</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="muted small">No requirements apply to {sysQn ? short(sysQn) : `a new ${arch.name}`}.</div>
                )}
                {evaluation && evaluation.errors.length > 0 && <div className="error-box">{evaluation.errors.join("\n")}</div>}
                <div className="row-end">
                  {unperformed.length > 0 && <span className="hint">Choose a behavior for {unperformed.join(", ")}: a {arch.name} must perform every behavior.</span>}
                  {open > 0 && <span className="hint">{open} slot{open > 1 ? "s" : ""} left open (kept as the architecture declares {open > 1 ? "them" : "it"}).</span>}
                  {draft.replace && changed && <button onClick={() => current && setDraft(fromConfig(current))}>Revert</button>}
                  <button className="primary" disabled={busy || !NAME_RE.test(draft.name) || !changed || unperformed.length > 0} onClick={save}>
                    {busy ? "Saving…" : draft.replace ? "Save system instance" : "Create system instance"}
                  </button>
                </div>
              </div>
            )}

            <ControlPanel
              projectId={projectId}
              catalog={catalog}
              arch={arch}
              selected={selQn}
              onSelect={setSelQn}
              ensureSaved={ensureSaved}
              onChange={onChange}
              onOpen={onOpen}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** A requirement's statement: its own doc, else its def's, else its constraints. */
function reqText(r: SpecRequirement, typeDoc: string): string {
  return r.doc || typeDoc || r.constraints.map((c) => c.text).join("; ");
}

function VerdictDots({ verdicts }: { verdicts?: Record<string, string> }) {
  if (!verdicts) return null;
  const vs = Object.values(verdicts);
  const bad = vs.filter((v) => v !== "holds").length;
  return <span className={`dot ${bad ? "bad" : "ok"}`} title={bad ? `${bad} of ${vs.length} requirements fail` : "all requirements hold"} />;
}

