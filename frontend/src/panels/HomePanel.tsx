import type { Catalog, ModelSummary, Project } from "../types";

export interface HomeLink<T extends string> {
  tab: T;
  label: string;
  icon: string;
  tip: string;
}

interface Props<T extends string> {
  project: Project | null;
  models: ModelSummary[];
  modelId: string | null;
  catalog: Catalog | null;
  loading: boolean;
  errorCount: number;
  dirty: boolean;
  panels: HomeLink<T>[];
  onOpen(tab: T): void;
  onOpenModel(id: string): void;
  onNewModel(): void;
}

/** Landing page: the current project at a glance, with a way into every panel. */
export function HomePanel<T extends string>({ project, models, modelId, catalog, loading, errorCount, dirty, panels, onOpen, onOpenModel, onNewModel }: Props<T>) {
  const stats: [string, number | undefined, T | null][] = [
    ["System instances", catalog?.configurations.length, "systems" as T],
    ["Missions", catalog?.missions.length, "missions" as T],
    ["Component types", catalog?.components.length, "library" as T],
    ["Catalog instances", catalog?.instances.length, "library" as T],
    ["Requirements", catalog?.specification.length, "specification" as T],
    ["Models", models.length, null],
  ];
  const model = models.find((m) => m.id === modelId);

  return (
    <div className="panel home">
      <div className="home-hero">
        <div className="home-title">
          <span className="logo">◧</span> {project?.name || "SysML v2 Studio"}
        </div>
        <div className="muted">{project?.description || "Model systems in SysML v2, configure them from a component library, plan missions and check them against requirements."}</div>
        {model && (
          <div className="small">
            Current model <span className="strong">{model.name}</span> · v{model.headVersion}{" "}
            {errorCount > 0 ? <span className="pill bad">{errorCount} error{errorCount > 1 ? "s" : ""}</span> : <span className="pill ok">valid</span>}
            {dirty && <span className="pill warn">unsaved</span>}
          </div>
        )}
      </div>

      <div className="strong section">Project at a glance</div>
      <div className="home-stats">
        {stats.map(([label, n, tab]) => (
          <button key={label} className="home-stat" disabled={!tab} onClick={() => tab && onOpen(tab)}>
            <span className="home-stat-n">{n ?? (loading ? "…" : "–")}</span>
            <span className="muted small">{label}</span>
          </button>
        ))}
      </div>

      <div className="strong section">Go to</div>
      <div className="home-links">
        {panels.map((p) => (
          <button key={p.tab} className="home-link" onClick={() => onOpen(p.tab)}>
            <span className="home-link-icon">{p.icon}</span>
            <span>
              <span className="strong">{p.label}</span>
              <span className="muted small home-link-tip">{p.tip}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="panel-bar section">
        <span className="strong">Models</span>
        <button className="link" onClick={onNewModel} disabled={!project}>
          + New model
        </button>
      </div>
      <table className="table compact">
        <tbody>
          {models.map((m) => (
            <tr key={m.id} className={m.id === modelId ? "sel" : ""}>
              <td>
                <button className="link" onClick={() => onOpenModel(m.id)}>
                  {m.name}
                </button>
              </td>
              <td className="small muted">{m.description}</td>
              <td className="mono small">v{m.headVersion}</td>
            </tr>
          ))}
          {models.length === 0 && (
            <tr>
              <td className="muted small">No models in this project yet.</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
