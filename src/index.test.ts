import { describe, expect, it } from "vitest";
import { applicationId, healthStatus, labelsFromApplication, matchesFilters, nativeStatus, normalizeBaseUrl, parseApplicationId, priorityFromApplication, statusFromApplication, subjectFromApplication, syncStatus, toIso, updateAction } from "./index.js";

const config = {
  serverUrl: "https://argocd.example.com",
  webUrl: "https://argocd.example.com",
  token: "token",
  project: "payments",
  selector: "team=platform",
  appNamespace: "argocd",
  query: "checkout",
};

const application = {
  metadata: {
    name: "checkout-api",
    namespace: "argocd",
    uid: "uid-123",
    creationTimestamp: "2026-01-01T00:00:00Z",
    labels: { team: "platform" },
    annotations: { owner: "payments" },
  },
  spec: {
    project: "payments",
    destination: { name: "prod", namespace: "checkout" },
    source: { repoURL: "https://github.com/acme/checkout", path: "deploy" },
    syncPolicy: { automated: {} },
  },
  status: {
    sync: { status: "OutOfSync", revision: "abcdef1234567890" },
    health: { status: "Degraded", message: "deployment rollout failed" },
    operationState: { phase: "Failed", message: "sync failed", startedAt: "2026-01-01T00:01:00Z", finishedAt: "2026-01-01T00:02:00Z" },
    summary: { images: ["ghcr.io/acme/checkout:main"], externalURLs: ["https://checkout.example.com"] },
    conditions: [{ type: "ComparisonError", message: "diff failed" }],
    reconciledAt: "2026-01-01T00:03:00Z",
  },
};

describe("Argo CD application subject mapping", () => {
  it("normalizes URLs and parses ids", () => {
    expect(normalizeBaseUrl("https://argocd.example.com/", "x")).toBe("https://argocd.example.com");
    expect(applicationId("checkout-api")).toBe("argocd.application:checkout-api");
    expect(parseApplicationId("argocd.application:checkout-api")).toBe("checkout-api");
    expect(parseApplicationId("checkout-api")).toBe("checkout-api");
    expect(() => parseApplicationId("")).toThrow(/expected id/);
  });

  it("maps statuses, labels, and priority", () => {
    expect(syncStatus(application)).toBe("OutOfSync");
    expect(healthStatus(application)).toBe("Degraded");
    expect(nativeStatus(application)).toBe("OutOfSync/Degraded");
    expect(statusFromApplication(application)).toBe("blocked");
    expect(statusFromApplication({ ...application, status: { sync: { status: "Synced" }, health: { status: "Healthy" } } })).toBe("done");
    expect(statusFromApplication({ ...application, status: { sync: { status: "Synced" }, health: { status: "Progressing" } } })).toBe("in-progress");
    expect(statusFromApplication({ ...application, status: { sync: { status: "OutOfSync" }, health: { status: "Healthy" } } })).toBe("ready");
    expect(priorityFromApplication(application)).toBe(1);
    expect(labelsFromApplication(config, application)).toEqual(["argocd", "payments", "OutOfSync", "Degraded", "Failed", "abcdef1234567890", "checkout", "prod", "team=platform"]);
  });

  it("applies filters and dates", () => {
    expect(toIso("2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00.000Z");
    expect(matchesFilters(config, application, { labels_all: ["payments"], status: ["blocked"] })).toBe(true);
    expect(matchesFilters(config, application, { labels_all: ["unknown"] })).toBe(false);
    expect(matchesFilters(config, application, { status: ["done"] })).toBe(false);
    expect(matchesFilters(config, application, { updated_since: "2026-02-01T00:00:00.000Z" })).toBe(false);
  });

  it("maps update actions", () => {
    expect(updateAction({ custom: { action: "sync" } })).toBe("sync");
    expect(updateAction({ custom: { action: "refresh" } })).toBeUndefined();
  });

  it("emits required Animus subject fields", () => {
    expect(subjectFromApplication(config, application)).toMatchObject({
      id: "argocd.application:checkout-api",
      kind: "argocd.application",
      title: "Argo CD application checkout-api",
      description: "deployment rollout failed",
      native_status: "OutOfSync/Degraded",
      status: "blocked",
      priority: 1,
      labels: ["argocd", "payments", "OutOfSync", "Degraded", "Failed", "abcdef1234567890", "checkout", "prod", "team=platform"],
      url: "https://argocd.example.com/applications/checkout-api",
    });
  });
});
