import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { Service } from "@/gen/forge/v1/catalog_pb";
import type { Deployment } from "@/gen/forge/v1/deploy_pb";
import type { Resource } from "@/gen/forge/v1/resource_pb";
import type { Team } from "@/gen/forge/v1/team_pb";
import { serviceId, teamId } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { severity, type Severity } from "@/lib/overview";
import { resourceStatus } from "@/lib/resources";
import { deploymentStatus, NOT_DEPLOYED, type Status } from "@/lib/status";

// The Catalog's table and the home page's service cards: one row per
// service, showing the environment where it hurts most.

export type CatalogRow = {
  id: string;
  service: Service;
  team: string;
  // The environment the row shows: the one with a problem, else production,
  // else staging; "" when the service runs nowhere.
  env: "production" | "staging" | "";
  status: Status;
  severity: Severity;
  // When the shown environment was last deployed: "31 min ago", or "".
  when: string;
  // Staging runs another commit than production and is healthy: a promote is waiting.
  ahead: boolean;
  // Set by withOwnersAndResources: no team is named, or the one named is not
  // a team of the organization on GitHub, so nobody answers for it.
  noOwner?: boolean;
  // Set by withOwnersAndResources when the resources could be read: how many
  // the service has, and the state of the one in the worst shape.
  resources?: { count: number; status: Status | undefined };
};

function find(deployments: Deployment[], name: string, env: string): Deployment | undefined {
  return deployments.find((d) => d.service === name && d.env === env);
}

const hurts = (s: Severity) => s === "bad" || s === "warn";

// rank orders services the way someone fixing things reads them: production
// broken, staging broken, production out of sync, staging out of sync, then
// the healthy ones, and last what runs nowhere.
function rank(prod: Severity, stg: Severity): number {
  if (prod === "bad") return 0;
  if (stg === "bad") return 1;
  if (prod === "warn") return 2;
  if (stg === "warn") return 3;
  if (prod === "none" && stg === "none") return 5;
  return 4;
}

export function catalogRows(services: Service[], deployments: Deployment[], now = new Date()): CatalogRow[] {
  const rows = services.map((service) => {
    const prod = find(deployments, service.name, "production");
    const stg = find(deployments, service.name, "staging");
    const p = severity(prod);
    const s = severity(stg);
    const env: CatalogRow["env"] = hurts(p) ? "production" : hurts(s) ? "staging" : p !== "none" ? "production" : s !== "none" ? "staging" : "";
    const shown = env === "production" ? prod : env === "staging" ? stg : undefined;
    const at = shown?.deployTime ? timestampDate(shown.deployTime) : undefined;
    return {
      row: {
        id: serviceId(service.name),
        service,
        team: service.ownerTeam,
        env,
        status: shown ? deploymentStatus(shown) : NOT_DEPLOYED,
        severity: env === "production" ? p : env === "staging" ? s : "none",
        when: at ? timeAgo(at, now) : "",
        ahead: !!prod?.commit && !!stg?.commit && prod.commit !== stg.commit && s === "ok",
      } satisfies CatalogRow,
      rank: rank(p, s),
    };
  });
  rows.sort((a, b) => a.rank - b.rank || a.row.id.localeCompare(b.row.id));
  return rows.map((r) => r.row);
}

// The order a resource's state is worse in: failed first, healthy last.
const TONE_RANK: Record<Status["tone"], number> = { danger: 0, warning: 1, progress: 2, neutral: 3, success: 4 };

// withOwnersAndResources adds to each row whether anyone owns the service and
// what its resources are like. teams is null when the API could not read the
// organization's teams: only a service naming no team is then unowned.
// resources is undefined when they could not be read.
export function withOwnersAndResources(rows: CatalogRow[], teams: Team[] | null | undefined, resources: Resource[] | undefined): CatalogRow[] {
  const known = teams ? new Set(teams.map((t) => teamId(t.name))) : null;
  const of = new Map<string, Resource[]>();
  for (const r of resources ?? []) {
    const id = serviceId(r.service);
    of.set(id, [...(of.get(id) ?? []), r]);
  }
  return rows.map((row) => {
    const team = row.team.trim();
    const mine = of.get(row.id) ?? [];
    const worst = mine.map(resourceStatus).sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone])[0];
    return {
      ...row,
      noOwner: !team || (known !== null && !known.has(team)),
      resources: resources ? { count: mine.length, status: worst } : undefined,
    };
  });
}

export type StatusFilter = "all" | "attention" | "healthy" | "ahead";

// team is "all", "none" for the services nobody owns, or a team's name. tier
// is "all", or "1", "2", "3" for one tier, or "0" for none set. resources is
// "all", "with" for the services that have any, or "attention" for those with
// one failed or degraded.
export type CatalogFilter = { query: string; team: string; status: StatusFilter; tier?: string; resources?: "all" | "with" | "attention" };

// tierStatus says how critical a service is: Critical, High or Medium.
export function tierStatus(tier: number): Status {
  switch (tier) {
    case 1:
      return { tone: "danger", word: "Critical" };
    case 2:
      return { tone: "warning", word: "High" };
    case 3:
      return { tone: "neutral", word: "Medium" };
    default:
      return { tone: "neutral", word: "Not set" };
  }
}

// filterRows keeps the rows that match the search (name, display name, team)
// and the owner and status filters.
export function filterRows(rows: CatalogRow[], f: CatalogFilter): CatalogRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !`${r.id} ${r.service.displayName} ${r.team}`.toLowerCase().includes(q)) return false;
    if (f.team === "none" ? !(r.noOwner ?? !r.team) : f.team !== "all" && r.team !== f.team) return false;
    if (f.resources === "with" && !r.resources?.count) return false;
    if (f.resources === "attention" && !(r.resources?.status && TONE_RANK[r.resources.status.tone] <= TONE_RANK.warning)) return false;
    if (f.tier && f.tier !== "all" && String(r.service.tier) !== f.tier) return false;
    switch (f.status) {
      case "attention":
        return hurts(r.severity);
      case "healthy":
        return r.severity === "ok";
      case "ahead":
        return r.ahead;
      default:
        return true;
    }
  });
}

// teamsOf lists the owning teams in the catalog, by name.
export function teamsOf(services: Service[]): string[] {
  return [...new Set(services.map((s) => s.ownerTeam).filter(Boolean))].sort();
}

// newThisWeek counts the services created in the last week.
export function newThisWeek(services: Service[], now = new Date()): number {
  const week = 7 * 24 * 3600_000;
  return services.filter((s) => s.createTime && now.getTime() - timestampDate(s.createTime).getTime() < week).length;
}
