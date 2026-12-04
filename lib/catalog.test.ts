import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { describe, expect, it } from "vitest";
import { ServiceSchema } from "@/gen/forge/v1/catalog_pb";
import { Deployment_Health, Deployment_SyncStatus, DeploymentSchema } from "@/gen/forge/v1/deploy_pb";
import { Resource_State, ResourceSchema } from "@/gen/forge/v1/resource_pb";
import { TeamSchema } from "@/gen/forge/v1/team_pb";
import { catalogRows, filterRows, teamsOf, tierStatus, withOwnersAndResources } from "./catalog";

const NOW = new Date(2026, 10, 9, 15, 0, 0);
const ago = (minutes: number) => timestampFromDate(new Date(NOW.getTime() - minutes * 60_000));

const svc = (id: string, team = "billing", displayName = "", tier = 0) => create(ServiceSchema, { name: `services/${id}`, ownerTeam: team, displayName, tier });
const dep = (id: string, env: string, over: object = {}) =>
  create(DeploymentSchema, {
    name: `deployments/${id}/${env}`,
    service: `services/${id}`,
    env,
    commit: "abc1234",
    health: Deployment_Health.HEALTHY,
    sync: Deployment_SyncStatus.SYNCED,
    deployTime: ago(30),
    ...over,
  });

describe("the catalog's rows", () => {
  const services = [svc("ledger", "billing", "", 1), svc("payments", "billing", "", 1), svc("search", "discovery"), svc("idle", "growth"), svc("web", "commerce")];
  const deployments = [
    dep("ledger", "production"),
    dep("ledger", "staging"),
    dep("payments", "production", { health: Deployment_Health.DEGRADED, deployTime: ago(5) }),
    dep("payments", "staging"),
    dep("search", "staging", { sync: Deployment_SyncStatus.OUT_OF_SYNC }),
    dep("web", "production", { commit: "old0000" }),
    dep("web", "staging", { commit: "new1111" }),
  ];
  const rows = catalogRows(services, deployments, NOW);

  it("puts what is broken first and what runs nowhere last", () => {
    expect(rows.map((r) => r.id)).toEqual(["payments", "search", "ledger", "web", "idle"]);
  });

  it("shows the environment where it hurts, else production", () => {
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.payments.env).toBe("production");
    expect(by.payments.status.word).toBe("Degraded");
    expect(by.payments.when).toBe("5 min ago");
    expect(by.search.env).toBe("staging");
    expect(by.search.status.word).toBe("Out of sync");
    expect(by.ledger.env).toBe("production");
    expect(by.idle.env).toBe("");
    expect(by.idle.status.word).toBe("Not deployed");
  });

  it("knows when staging is ready to promote", () => {
    expect(rows.filter((r) => r.ahead).map((r) => r.id)).toEqual(["web"]);
  });

  it("filters by search, owner and status", () => {
    const all = { query: "", team: "all", status: "all" as const };
    expect(filterRows(rows, { ...all, query: "PAY" }).map((r) => r.id)).toEqual(["payments"]);
    expect(filterRows(rows, { ...all, team: "discovery" }).map((r) => r.id)).toEqual(["search"]);
    expect(filterRows(rows, { ...all, status: "attention" }).map((r) => r.id)).toEqual(["payments", "search"]);
    expect(filterRows(rows, { ...all, status: "healthy" }).map((r) => r.id)).toEqual(["ledger", "web"]);
    expect(filterRows(rows, { ...all, status: "ahead" }).map((r) => r.id)).toEqual(["web"]);
  });

  it("filters by tier, and names it", () => {
    const all = { query: "", team: "all", status: "all" as const };
    expect(filterRows(rows, { ...all, tier: "1" }).map((r) => r.id)).toEqual(["payments", "ledger"]);
    expect(filterRows(rows, { ...all, tier: "0" }).map((r) => r.id)).toEqual(["search", "web", "idle"]);
    expect(tierStatus(1)).toEqual({ tone: "danger", word: "Critical" });
    expect(tierStatus(0).word).toBe("Not set");
  });

  it("lists the owning teams once each", () => {
    expect(teamsOf(services)).toEqual(["billing", "commerce", "discovery", "growth"]);
  });
});

describe("who owns each service, and what it runs on", () => {
  const services = [svc("ledger", "billing"), svc("payments", "billing"), svc("orphan", ""), svc("legacy", "old-team")];
  const teams = [create(TeamSchema, { name: "teams/billing" })];
  const res = (service: string, name: string, over: object = {}) =>
    create(ResourceSchema, { name: `resources/${service}/staging/${name}`, service: `services/${service}`, state: Resource_State.READY, health: { phase: "ok", readyInstances: 1, instances: 1 }, ...over });
  const resources = [res("ledger", "db"), res("ledger", "cache"), res("payments", "db", { state: Resource_State.FAILED })];
  const rows = withOwnersAndResources(catalogRows(services, [], NOW), teams, resources);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  const all = { query: "", team: "all", status: "all" as const };

  it("says a service has no owner when it names no team, or one not on GitHub", () => {
    expect(rows.filter((r) => r.noOwner).map((r) => r.id).sort()).toEqual(["legacy", "orphan"]);
    expect(filterRows(rows, { ...all, team: "none" }).map((r) => r.id).sort()).toEqual(["legacy", "orphan"]);
  });

  it("counts only a missing team when the teams cannot be read", () => {
    const blind = withOwnersAndResources(catalogRows(services, [], NOW), null, resources);
    expect(blind.filter((r) => r.noOwner).map((r) => r.id)).toEqual(["orphan"]);
  });

  it("counts each service's resources and names the worst", () => {
    expect(by.ledger.resources).toEqual({ count: 2, status: { tone: "success", word: "Healthy" } });
    expect(by.payments.resources).toEqual({ count: 1, status: { tone: "danger", word: "Failed" } });
    expect(by.orphan.resources).toEqual({ count: 0, status: undefined });
  });

  it("filters by resources: any, or any that needs a look", () => {
    expect(filterRows(rows, { ...all, resources: "with" }).map((r) => r.id).sort()).toEqual(["ledger", "payments"]);
    expect(filterRows(rows, { ...all, resources: "attention" }).map((r) => r.id)).toEqual(["payments"]);
  });

  it("leaves the resources unknown when they could not be read", () => {
    const none = withOwnersAndResources(catalogRows(services, [], NOW), teams, undefined);
    expect(none[0].resources).toBeUndefined();
    expect(filterRows(none, { ...all, resources: "with" })).toEqual([]);
  });
});
