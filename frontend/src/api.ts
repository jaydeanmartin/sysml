import type {
  Analysis,
  Catalog,
  CatalogChange,
  ComponentAnalysisResult,
  ComponentRequest,
  ConfigurationRequest,
  InstanceRequest,
  EvidenceRecord,
  MissionEvaluation,
  RequirementCheck,
  SystemSimulationResult,
  TuneResult,
  StoredResult,
  MissionRequest,
  SimulationRequest,
  SystemAssessment,
  SimulationResult,
  StepRequest,
  ModelTemplate,
  Invocation,
  Model,
  ModelSummary,
  Preview,
  Project,
  Requirement,
  Run,
  RunRequest,
  Version,
} from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const opts: RequestInit = { ...init };
  if (init?.json !== undefined) {
    opts.body = JSON.stringify(init.json);
    opts.headers = { "Content-Type": "application/json", ...(init.headers || {}) };
  }
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      const d = body.detail;
      msg = typeof d === "string" ? d : Array.isArray(d) ? d.map((x: { msg: string }) => x.msg).join("; ") : msg;
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

const M = "/api/models";
const A = "/api/analysis";
const I = "/api/interpreter";
const G = "/api/geometry";

export const api = {
  projects: () => call<Project[]>(`${M}/projects`),
  createProject: (name: string, description = "") =>
    call<Project>(`${M}/projects`, { method: "POST", json: { name, description } }),
  models: (projectId: string) => call<ModelSummary[]>(`${M}/projects/${projectId}/models`),
  createModel: (projectId: string, name: string, template: ModelTemplate) =>
    call<Model>(`${M}/projects/${projectId}/models`, { method: "POST", json: { name, template } }),
  deleteModel: (id: string) => call<void>(`${M}/models/${id}`, { method: "DELETE" }),
  model: (id: string, version?: number) =>
    call<Model>(`${M}/models/${id}${version ? `?version=${version}` : ""}`),
  preview: (id: string, source: string, signal?: AbortSignal) =>
    call<Preview>(`${M}/models/${id}/preview`, { method: "POST", json: { source }, signal }),
  save: (id: string, source: string, message: string) =>
    call<Model>(`${M}/models/${id}/source`, { method: "PUT", json: { source, message } }),
  versions: (id: string) => call<Version[]>(`${M}/models/${id}/versions`),
  requirements: (id: string) => call<Requirement[]>(`${M}/models/${id}/requirements`),
  run: (id: string, req: RunRequest) => call<Run>(`${M}/models/${id}/runs`, { method: "POST", json: req }),
  runs: (id: string) => call<Run[]>(`${M}/models/${id}/runs`),
  getRun: (runId: string) => call<Run>(`${M}/runs/${runId}`),

  catalog: (projectId: string) => call<Catalog>(`${M}/projects/${projectId}/catalog`),
  createComponent: (projectId: string, req: ComponentRequest) =>
    call<CatalogChange>(`${M}/projects/${projectId}/catalog/components`, { method: "POST", json: req }),
  saveInstance: (projectId: string, req: InstanceRequest) =>
    call<CatalogChange>(`${M}/projects/${projectId}/catalog/instances`, { method: "POST", json: req }),
  saveConfiguration: (projectId: string, req: ConfigurationRequest) =>
    call<CatalogChange>(`${M}/projects/${projectId}/catalog/configurations`, { method: "POST", json: req }),
  saveMission: (projectId: string, req: MissionRequest) =>
    call<CatalogChange>(`${M}/projects/${projectId}/catalog/missions`, { method: "POST", json: req }),
  results: (projectId: string, mission?: string, system?: string, limit = 50) =>
    call<StoredResult[]>(
      `${M}/projects/${projectId}/results?limit=${limit}${mission ? `&mission=${encodeURIComponent(mission)}` : ""}${system ? `&system=${encodeURIComponent(system)}` : ""}`
    ),
  resultUrl: (resultId: string) => `${M}/results/${resultId}`,
  evidence: (projectId: string) => call<EvidenceRecord[]>(`${M}/projects/${projectId}/evidence`),
  recordEvidence: (resultId: string, tag: boolean) =>
    call<CatalogChange & { tag: string | null }>(`${M}/results/${resultId}/evidence`, { method: "POST", json: { tag } }),
  checkRequirements: (projectId: string, scope: "all" | "static" = "all") =>
    call<RequirementCheck>(`${M}/projects/${projectId}/requirements/check?scope=${scope}`, { method: "POST" }),
  simulateSystems: (projectId: string, req: { architecture?: string; systems?: string[]; simulation?: string }) =>
    call<SystemSimulationResult>(`${M}/projects/${projectId}/catalog/configurations/simulate`, { method: "POST", json: req }),
  tuneSystem: (projectId: string, system: string, simulation?: string) =>
    call<TuneResult>(`${M}/projects/${projectId}/catalog/configurations/tune`, { method: "POST", json: { system, simulation } }),
  simulateMission: (projectId: string, req: SimulationRequest) =>
    call<SimulationResult>(`${M}/projects/${projectId}/catalog/missions/simulate`, { method: "POST", json: req }),
  /** the propulsion of a system instance on its own: curves and each behavior's operating point */
  assessSystem: (projectId: string, system: string) =>
    call<SystemAssessment>(`${M}/projects/${projectId}/catalog/systems/assess`, { method: "POST", json: { system } }),
  assignMission: (projectId: string, mission: string, systems: string[]) =>
    call<CatalogChange>(`${M}/projects/${projectId}/catalog/missions/assignments`, { method: "POST", json: { mission, systems } }),
  /** fly the missions of a type (or just ``mission``; "" for only the draft) with every system instance (or just ``systems``) */
  evaluateMissions: (projectId: string, missionType: string, draft: StepRequest[] | null, only: { mission?: string; systems?: string[] } = {}) =>
    call<MissionEvaluation>(`${M}/projects/${projectId}/catalog/missions/evaluate`, { method: "POST", json: { missionType, draft, ...only } }),
  analyzeComponent: (projectId: string, instance: string, analysis?: string | null) =>
    call<ComponentAnalysisResult>(`${M}/projects/${projectId}/catalog/components/analyze`, { method: "POST", json: { instance, analysis } }),
  deleteCatalogElement: (projectId: string, qualifiedName: string) =>
    call<CatalogChange>(`${M}/projects/${projectId}/catalog/elements?qualifiedName=${encodeURIComponent(qualifiedName)}`, {
      method: "DELETE",
    }),

  analyses: () => call<Analysis[]>(`${A}/analyses`),
  createAnalysis: (a: Partial<Analysis>) => call<Analysis>(`${A}/analyses`, { method: "POST", json: a }),
  updateAnalysis: (a: Partial<Analysis>) =>
    call<Analysis>(`${A}/analyses/${a.name}`, { method: "PUT", json: a }),
  toggleAnalysis: (name: string, enabled: boolean) =>
    call<Analysis>(`${A}/analyses/${name}?enabled=${enabled}`, { method: "PATCH" }),
  deleteAnalysis: (name: string) => call<void>(`${A}/analyses/${name}`, { method: "DELETE" }),
  invoke: (name: string, inputs: Record<string, unknown>) =>
    call<{ outputs: Record<string, { value: unknown; unit?: string }> }>(`${A}/analyses/${name}/invoke`, {
      method: "POST",
      json: { inputs },
    }),
  invocations: (limit = 50) => call<Invocation[]>(`${A}/invocations?limit=${limit}`),

  /** binary glTF of a system instance, from the geometry service */
  geometry: async (projectId: string, system: string): Promise<ArrayBuffer> => {
    const res = await fetch(`${G}/projects/${projectId}/geometry.glb?system=${encodeURIComponent(system)}`);
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        msg = (await res.json()).detail || msg;
      } catch {
        /* not json */
      }
      throw new ApiError(res.status, msg);
    }
    return res.arrayBuffer();
  },

  interpreterHealth: () => call<{ status: string; opensysml: string | null }>(`${I}/health`),
};
