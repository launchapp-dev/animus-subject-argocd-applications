import { definePlugin, PluginKind, type Subject, type SubjectBackend, type SubjectListParams, type SubjectPatch, type SubjectStatus } from "@launchapp-dev/animus-plugin-sdk";

const NAME = "animus-subject-argocd-applications";
const VERSION = "0.1.0";
const SUBJECT_KIND = "argocd.application";

interface Config {
  serverUrl: string;
  webUrl: string;
  token: string;
  project?: string;
  selector?: string;
  appNamespace?: string;
  query?: string;
}

interface ArgoMetadata {
  name?: string;
  namespace?: string;
  uid?: string;
  resourceVersion?: string;
  creationTimestamp?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

interface ArgoApplication {
  metadata?: ArgoMetadata;
  spec?: {
    project?: string;
    source?: unknown;
    sources?: unknown[];
    destination?: { server?: string; namespace?: string; name?: string };
    syncPolicy?: unknown;
    [key: string]: unknown;
  };
  status?: {
    sync?: { status?: string; revision?: string; comparedTo?: unknown };
    health?: { status?: string; message?: string };
    operationState?: { phase?: string; message?: string; startedAt?: string; finishedAt?: string; syncResult?: unknown };
    history?: unknown[];
    summary?: { images?: string[]; externalURLs?: string[] };
    resources?: unknown[];
    reconciledAt?: string;
    conditions?: Array<{ type?: string; message?: string; lastTransitionTime?: string }>;
    [key: string]: unknown;
  };
}

interface ApplicationList {
  items?: ArgoApplication[];
  metadata?: Record<string, unknown>;
}

interface ListResult {
  applications: ArgoApplication[];
  next_cursor: string | null;
}

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === "" ? undefined : raw;
}

function normalizeBaseUrl(raw: string | undefined, fallback?: string): string {
  const value = raw ?? fallback;
  if (!value) throw new Error("ARGOCD_SERVER_URL is required");
  return value.replace(/\/+$/, "");
}

function readConfig(): Config {
  const token = optionalEnv("ARGOCD_TOKEN");
  if (!token) throw new Error("ARGOCD_TOKEN is required");
  const serverUrl = normalizeBaseUrl(optionalEnv("ARGOCD_SERVER_URL"));
  return {
    serverUrl,
    webUrl: normalizeBaseUrl(optionalEnv("ARGOCD_WEB_URL"), serverUrl),
    token,
    project: optionalEnv("ARGOCD_PROJECT"),
    selector: optionalEnv("ARGOCD_SELECTOR"),
    appNamespace: optionalEnv("ARGOCD_APP_NAMESPACE"),
    query: optionalEnv("ARGOCD_QUERY"),
  };
}

function encodeSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

function appName(app: ArgoApplication): string {
  return app.metadata?.name ?? "unknown";
}

function applicationId(name: string): string {
  return `${SUBJECT_KIND}:${name}`;
}

function parseApplicationId(id: string): string {
  const raw = id.startsWith(`${SUBJECT_KIND}:`) ? id.slice(`${SUBJECT_KIND}:`.length) : id;
  if (raw.trim()) return raw.trim();
  throw new Error(`expected id '${SUBJECT_KIND}:<application-name>', got '${id}'`);
}

function toIso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
}

function syncStatus(app: ArgoApplication): string | undefined {
  return app.status?.sync?.status;
}

function healthStatus(app: ArgoApplication): string | undefined {
  return app.status?.health?.status;
}

function nativeStatus(app: ArgoApplication): string | undefined {
  const sync = syncStatus(app);
  const health = healthStatus(app);
  if (sync && health) return `${sync}/${health}`;
  return sync ?? health;
}

function statusFromApplication(app: ArgoApplication): SubjectStatus {
  const sync = (syncStatus(app) ?? "").toLowerCase();
  const health = (healthStatus(app) ?? "").toLowerCase();
  const phase = (app.status?.operationState?.phase ?? "").toLowerCase();
  if (health === "degraded" || health === "missing" || phase === "failed" || phase === "error") return "blocked";
  if (health === "progressing" || phase === "running" || phase === "terminating") return "in-progress";
  if (health === "suspended") return "cancelled";
  if (sync === "synced" && health === "healthy") return "done";
  if (sync === "outofsync" || sync === "unknown" || health === "unknown") return "ready";
  return "ready";
}

function priorityFromApplication(app: ArgoApplication): number | undefined {
  const sync = (syncStatus(app) ?? "").toLowerCase();
  const health = (healthStatus(app) ?? "").toLowerCase();
  if (health === "degraded" || health === "missing") return 1;
  if (health === "progressing" || sync === "outofsync") return 2;
  if (sync === "unknown" || health === "unknown") return 3;
  if (sync === "synced" && health === "healthy") return 5;
  return undefined;
}

function labelsFromApplication(config: Config, app: ArgoApplication): string[] {
  const labels = new Set<string>();
  for (const value of [
    app.metadata?.namespace,
    app.spec?.project,
    syncStatus(app),
    healthStatus(app),
    app.status?.operationState?.phase,
    app.status?.sync?.revision,
    app.spec?.destination?.namespace,
    app.spec?.destination?.name,
    app.spec?.destination?.server,
  ]) {
    if (value) labels.add(String(value));
  }
  for (const [key, value] of Object.entries(app.metadata?.labels ?? {})) labels.add(`${key}=${value}`);
  if (config.project) labels.add(config.project);
  return [...labels];
}

function subjectUrl(config: Config, name: string): string {
  return `${config.webUrl}/applications/${encodeURIComponent(name)}`;
}

function subjectFromApplication(config: Config, app: ArgoApplication): Subject {
  const name = appName(app);
  const created = toIso(app.metadata?.creationTimestamp) ?? new Date().toISOString();
  const updated = toIso(app.status?.operationState?.finishedAt) ?? toIso(app.status?.operationState?.startedAt) ?? toIso(app.status?.reconciledAt) ?? created;
  return {
    id: applicationId(name),
    kind: SUBJECT_KIND,
    title: `Argo CD application ${name}`,
    description: app.status?.health?.message ?? app.status?.operationState?.message,
    status: statusFromApplication(app),
    created_at: created,
    updated_at: updated,
    labels: labelsFromApplication(config, app),
    url: subjectUrl(config, name),
    native_status: nativeStatus(app),
    priority: priorityFromApplication(app),
    custom: {
      name,
      namespace: app.metadata?.namespace,
      uid: app.metadata?.uid,
      project: app.spec?.project,
      sync_status: syncStatus(app),
      health_status: healthStatus(app),
      operation_state: app.status?.operationState,
      destination: app.spec?.destination,
      source: app.spec?.source,
      sources: app.spec?.sources,
      sync_policy: app.spec?.syncPolicy,
      summary: app.status?.summary,
      conditions: app.status?.conditions,
      resources: app.status?.resources,
      history: app.status?.history,
      metadata_labels: app.metadata?.labels,
      metadata_annotations: app.metadata?.annotations,
    },
  };
}

function matchesFilters(config: Config, app: ArgoApplication, params: SubjectListParams): boolean {
  const subject = subjectFromApplication(config, app);
  if (config.query) {
    const needle = config.query.toLowerCase();
    const haystack = `${subject.title} ${subject.description ?? ""} ${(subject.labels ?? []).join(" ")}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  if (params.status && params.status.length > 0 && !params.status.includes(subject.status)) return false;
  const labels = new Set(subject.labels ?? []);
  if (params.labels_all && !params.labels_all.every((label) => labels.has(label))) return false;
  if (params.labels_any && params.labels_any.length > 0 && !params.labels_any.some((label) => labels.has(label))) return false;
  if (params.updated_since && new Date(subject.updated_at) < new Date(params.updated_since)) return false;
  return true;
}

function updateAction(patch: SubjectPatch): "sync" | undefined {
  return patch.custom?.action === "sync" ? "sync" : undefined;
}

class ArgoCdApplicationsClient {
  constructor(private readonly config: Config) {}

  async request<T>(path: string, init: RequestInit = {}, params: Record<string, string | undefined> = {}): Promise<T> {
    const url = new URL(`${this.config.serverUrl}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${this.config.token}`);
    headers.set("Accept", "application/json");
    if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(url, { ...init, headers });
    const text = await response.text();
    if (!response.ok) throw new Error(`Argo CD API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) as T : undefined as T;
  }

  async list(_params: SubjectListParams): Promise<ListResult> {
    const body = await this.request<ApplicationList>("/api/v1/applications", {}, {
      project: this.config.project,
      selector: this.config.selector,
      appNamespace: this.config.appNamespace,
    });
    return { applications: body.items ?? [], next_cursor: null };
  }

  async get(name: string): Promise<ArgoApplication> {
    return this.request<ArgoApplication>(`/api/v1/applications/${encodeSegment(name)}`, {}, {
      project: this.config.project,
      appNamespace: this.config.appNamespace,
    });
  }

  async update(name: string, patch: SubjectPatch): Promise<ArgoApplication> {
    if (updateAction(patch) === "sync") {
      await this.request<unknown>(`/api/v1/applications/${encodeSegment(name)}/sync`, {
        method: "POST",
        body: JSON.stringify(patch.custom?.sync ?? {}),
      });
    }
    return this.get(name);
  }
}

function buildBackend(): SubjectBackend {
  let cached: { config: Config; client: ArgoCdApplicationsClient } | null = null;
  const runtime = (): { config: Config; client: ArgoCdApplicationsClient } => {
    cached ??= (() => {
      const config = readConfig();
      return { config, client: new ArgoCdApplicationsClient(config) };
    })();
    return cached;
  };
  return {
    async list(params) {
      const { config, client } = runtime();
      const result = await client.list(params);
      return {
        subjects: result.applications.filter((app) => matchesFilters(config, app, params)).map((app) => subjectFromApplication(config, app)),
        next_cursor: result.next_cursor,
        fetched_at: new Date().toISOString(),
      };
    },
    async get(params) {
      const { config, client } = runtime();
      return subjectFromApplication(config, await client.get(parseApplicationId(params.id)));
    },
    async update(params) {
      const { config, client } = runtime();
      return subjectFromApplication(config, await client.update(parseApplicationId(params.id), params.patch));
    },
    schema() {
      return {
        kinds: [SUBJECT_KIND],
        status_values: ["ready", "in-progress", "blocked", "done", "cancelled"],
        supports_watch: false,
        supports_create: false,
        supports_pagination: false,
        native_status_values: ["Synced/Healthy", "OutOfSync/Healthy", "OutOfSync/Degraded", "Synced/Progressing", "Unknown/Unknown", "Suspended"],
        status_dispatch_hints: [
          { native_status: "OutOfSync/Healthy", status: "ready" },
          { native_status: "Synced/Progressing", status: "in-progress" },
          { native_status: "OutOfSync/Degraded", status: "blocked" },
          { native_status: "Synced/Healthy", status: "done" },
          { native_status: "Suspended", status: "cancelled" },
        ],
        custom_fields: ["name", "namespace", "uid", "project", "sync_status", "health_status", "operation_state", "destination", "source", "sources", "sync_policy", "summary", "conditions", "resources", "history", "metadata_labels", "metadata_annotations"],
      };
    },
    async health() {
      try {
        const { client } = runtime();
        await client.list({ limit: 1 });
        return { status: "healthy", uptime_ms: null, memory_usage_bytes: null, last_error: null };
      } catch (err) {
        return { status: "unhealthy", uptime_ms: null, memory_usage_bytes: null, last_error: String(err) };
      }
    },
  };
}

export { ArgoCdApplicationsClient, applicationId, healthStatus, labelsFromApplication, matchesFilters, nativeStatus, normalizeBaseUrl, parseApplicationId, priorityFromApplication, statusFromApplication, subjectFromApplication, syncStatus, toIso, updateAction };

const plugin = definePlugin({
  kind: PluginKind.SubjectBackend,
  name: NAME,
  version: VERSION,
  description: "Argo CD applications subject backend plugin for Animus",
  subject_kinds: [SUBJECT_KIND],
  env_required: [
    { name: "ARGOCD_SERVER_URL", description: "Argo CD server URL, for example https://argocd.example.com.", required: true },
    { name: "ARGOCD_TOKEN", description: "Argo CD bearer token.", required: true, sensitive: true },
    { name: "ARGOCD_WEB_URL", description: "Optional Argo CD web URL. Defaults to ARGOCD_SERVER_URL.", required: false },
    { name: "ARGOCD_PROJECT", description: "Optional Argo CD project filter.", required: false },
    { name: "ARGOCD_SELECTOR", description: "Optional Kubernetes label selector for application list calls.", required: false },
    { name: "ARGOCD_APP_NAMESPACE", description: "Optional application namespace for any-namespace Argo CD installations.", required: false },
    { name: "ARGOCD_QUERY", description: "Optional local text query applied to list calls.", required: false },
  ],
  impl: buildBackend(),
});

function isDirectRun(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("index.cjs") || entry.endsWith("index.js") || entry.endsWith(NAME);
}

if (isDirectRun()) {
  plugin.run().catch((err) => {
    process.stderr.write(`[${NAME}] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
