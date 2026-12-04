import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, type ConnectRouter } from "@connectrpc/connect";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuditService } from "@/gen/forge/v1/audit_pb";
import { AuthService } from "@/gen/forge/v1/auth_pb";
import { ServiceCatalogService } from "@/gen/forge/v1/catalog_pb";
import { ClusterService } from "@/gen/forge/v1/cluster_pb";
import { Deployment_Health, Deployment_SyncStatus, DeployService } from "@/gen/forge/v1/deploy_pb";
import { Environment_State, EnvironmentService } from "@/gen/forge/v1/environment_pb";
import { OperationService } from "@/gen/forge/v1/operation_pb";
import { ADMIN, authAs, type Caller, READER, renderWithApi, signIn } from "@/test/helpers";
import Home from "./(app)/page";

// The home page is rendered against an in-memory Forge API with a day of
// history: one deploy in flight, one failed promotion, a preview about to end,
// and one of two clusters short of memory.

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));

const ago = (minutes: number) => timestampFromDate(new Date(Date.now() - minutes * 60_000));

type World = {
  writer: boolean;
  // Who calls, when not an admin (writer) or a reader.
  caller?: Caller;
  quiet: boolean; // nothing running, nothing broken, nothing deployed
  auditDown: boolean;
  clustersDown: boolean;
  extended: string[];
  // More healthy services in staging, for a board with many.
  many?: number;
  // Resolved by a test to let the deploy in flight end.
  land: () => void;
};
const world = (over: Partial<World> = {}): World => ({ writer: true, quiet: false, auditDown: false, clustersDown: false, extended: [], land: () => {}, ...over });

const outcome = (id: number, minutes: number, action: string, service: string, env: string, code: string, message = "") => ({
  name: `auditEvents/${id}`,
  time: ago(minutes),
  kind: "outcome",
  action,
  service: `services/${service}`,
  target: `deployments/${service}/${env}`,
  result: { code, message },
});
const request = (id: number, minutes: number, action: string, service: string, env: string) => ({ ...outcome(id, minutes, action, service, env, "ok"), kind: "request" });

function forge(w: World) {
  const running = { name: "operations/op_9f2c4a1b0c3d", kind: "deploy", target: "deployments/payments/staging", creator: "github:showmino/payments", createTime: ago(4) };
  return (router: ConnectRouter) => {
    router.service(AuthService, authAs(w.caller ?? (w.writer ? ADMIN : READER)));
    router.service(ServiceCatalogService, {
      listServices: () => ({
        services: w.quiet
          ? []
          : [
              { name: "services/payments", ownerTeam: "payments" },
              { name: "services/ledger", ownerTeam: "finance" },
              { name: "services/checkout-api", ownerTeam: "commerce" },
            ],
      }),
    });
    router.service(DeployService, {
      listDeployments: () => ({
        deployments: w.quiet
          ? []
          : [
              { name: "deployments/payments/staging", service: "services/payments", env: "staging", commit: "abc1234", health: Deployment_Health.HEALTHY, sync: Deployment_SyncStatus.SYNCED, deployTime: ago(60) },
              { name: "deployments/checkout-api/production", service: "services/checkout-api", env: "production", commit: "5d20c9e", health: Deployment_Health.DEGRADED, sync: Deployment_SyncStatus.SYNCED, message: "1 of 3 pods is crash-looping", deployTime: ago(31) },
              { name: "deployments/ledger/production", service: "services/ledger", env: "production", commit: "0f6a2d4", version: "v1.2.0", health: Deployment_Health.HEALTHY, sync: Deployment_SyncStatus.SYNCED, deployTime: ago(180) },
              ...Array.from({ length: w.many ?? 0 }, (_, i) => ({
                name: `deployments/svc-${i}/staging`,
                service: `services/svc-${i}`,
                env: "staging",
                commit: "1a2b3c4",
                health: Deployment_Health.HEALTHY,
                sync: Deployment_SyncStatus.SYNCED,
                deployTime: ago(600 + i),
              })),
            ],
      }),
    });
    router.service(EnvironmentService, {
      listEnvironments: () => ({
        environments: w.quiet
          ? []
          : [
              { name: "environments/pr-388", service: "services/checkout-api", creator: "jonas.weber@example.com", state: Environment_State.READY, expireTime: timestampFromDate(new Date(Date.now() + 2 * 3_600_000 + 60_000)) },
              { name: "environments/pr-142", service: "services/payments", creator: "ana@example.com", state: Environment_State.READY, expireTime: timestampFromDate(new Date(Date.now() + 30 * 3_600_000)) },
            ],
      }),
      extendEnvironment: (req) => {
        w.extended.push(req.name);
        return {};
      },
    });
    router.service(OperationService, {
      listOperations: (req) => ({ operations: w.quiet || !req.running ? [] : [running] }),
      async *watchOperation() {
        yield { kind: { case: "event" as const, value: { time: ago(3), step: "resolve", message: "main is 9c1e2fa" } } };
        yield { kind: { case: "event" as const, value: { time: ago(3), step: "image", message: "found ghcr.io/showmino/payments:9c1e2fa" } } };
        yield { kind: { case: "event" as const, value: { time: ago(2), step: "release", message: "release candidate v0.4.1-rc.2 for 9c1e2fa" } } };
        yield { kind: { case: "event" as const, value: { time: ago(2), step: "commit", message: "forge-deploys 21c0971: ghcr.io/showmino/payments:9c1e2fa" } } };
        yield { kind: { case: "event" as const, value: { time: ago(1), step: "namespace", message: "payments-staging" } } };
        yield { kind: { case: "event" as const, value: { time: ago(0), step: "sync", message: "Synced, Progressing; 2 of 3 pods ready" } } };
        await new Promise<void>((resolve) => (w.land = resolve));
        w.quiet = true; // nothing is running any more
        yield { kind: { case: "operation" as const, value: { ...running, done: true, endTime: ago(0) } } };
      },
    });
    router.service(ClusterService, {
      listClusters: () => {
        if (w.clustersDown) throw new ConnectError("Kubernetes is away", Code.Unavailable);
        return {
          clusters: [
            { name: "clusters/prod-eu-1", nodes: [{ name: "w-1", condition: "Ready" }] },
            { name: "clusters/prod-us-1", nodes: [{ name: "w-1", condition: "MemoryPressure" }, { name: "w-2", condition: "Ready" }] },
          ],
        };
      },
    });
    router.service(AuditService, {
      listAuditEvents: (req) => {
        if (w.auditDown) throw new ConnectError("the database is away", Code.Unavailable);
        // As the API: the caller asks for the last 24 hours.
        if (!req.since) throw new ConnectError("the overview must ask for a window", Code.InvalidArgument);
        return {
          events: w.quiet
            ? []
            : [
                request(9, 4, "deploy.start", "payments", "staging"),
                outcome(8, 31, "deploy.rollback", "checkout-api", "production", "ok"),
                request(7, 32, "deploy.rollback", "checkout-api", "production"),
                outcome(6, 38, "deploy.promote", "checkout-api", "production", "failed", "sync_timeout: Argo CD did not report the application healthy in 10m0s"),
                request(5, 45, "deploy.promote", "checkout-api", "production"),
                outcome(4, 50, "deploy.start", "ledger", "staging", "failed", "ci_failed: CI test finished with failure"),
                request(3, 52, "deploy.start", "ledger", "staging"),
                outcome(2, 60, "deploy.start", "payments", "staging", "ok"),
                request(1, 62, "deploy.start", "payments", "staging"),
              ],
        };
      },
    });
  };
}

// Only Date is frozen (not timers): the fixtures below go back up to 62
// minutes in ago(), which crosses midnight -- and so fails near it -- if
// Date.now() is real. A fixed afternoon keeps every fixture on the same day.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 11, 15, 0, 0));
  sessionStorage.clear();
  localStorage.clear();
  signIn();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("the home page", () => {
  it("is titled after the GitHub organization the Forge serves", async () => {
    renderWithApi(<Home />, forge(world({ caller: { ...ADMIN, org: "My Org" } })));
    expect(await screen.findByRole("heading", { level: 1, name: "My Org Developer Platform" })).toBeTruthy();
  });

  it("says what the person's role lets them do, and leaves Create to the top bar", async () => {
    renderWithApi(<Home />, forge(world()));
    expect(screen.getByRole("heading", { level: 1, name: "Internal Developer Platform" })).toBeTruthy();
    expect((await screen.findByText(/As an/)).textContent).toContain("admin");
    expect(screen.queryByRole("link", { name: "Create a service" })).toBeNull();

    cleanup();
    renderWithApi(<Home />, forge(world({ writer: false })));
    await waitFor(() => expect(screen.getByText(/As a /).textContent).toContain("reader"));
  });

  it("lists the services that need a look first, and what needs the caller", async () => {
    renderWithApi(<Home />, forge(world()));
    const table = within(await screen.findByRole("table", { name: "Services" }));
    await waitFor(() => expect(table.getAllByRole("link").map((a) => a.textContent)).toEqual(["checkout-api", "ledger", "payments"]));
    expect(within(table.getByText("checkout-api").closest("tr")!).getByText("Degraded")).toBeTruthy();

    expect(await screen.findByText(/Here is what needs you first/)).toBeTruthy();
    const needs = within(await screen.findByRole("list", { name: "Needs attention" }));
    const lines = needs.getAllByRole("listitem").map((li) => li.textContent);
    expect(lines[0]).toContain("checkout-api is degraded in production");
    expect(lines.some((l) => l?.includes("The last ledger deploy to staging failed"))).toBe(true);
    expect(lines.some((l) => l?.includes("Preview pr-388 expires"))).toBe(true);
  });

  it("shows a team member their team's services and what is wrong with them", async () => {
    renderWithApi(<Home />, forge(world({ caller: { teams: ["commerce"] } })));
    expect(await screen.findByRole("heading", { name: "Your team's services" })).toBeTruthy();
    const table = within(await screen.findByRole("table", { name: "Services" }));
    await waitFor(() => expect(table.getAllByRole("link").map((a) => a.textContent)).toEqual(["checkout-api"]));
    const lines = within(await screen.findByRole("list", { name: "Needs attention" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    // ledger is another team's; the preview is of checkout-api, theirs.
    expect(lines.some((l) => l?.includes("ledger"))).toBe(false);
    expect(lines.some((l) => l?.includes("pr-388"))).toBe(true);
  });

  it("lets a writer extend a preview from the list, and a reader open it", async () => {
    const w = world();
    renderWithApi(<Home />, forge(w));
    const needs = within(await screen.findByRole("list", { name: "Needs attention" }));
    fireEvent.click(await needs.findByRole("button", { name: "Extend pr-388" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("heading", { name: "Extend pr-388?" })).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: /Extend/ }));
    await waitFor(() => expect(w.extended).toEqual(["environments/pr-388"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    cleanup();
    renderWithApi(<Home />, forge(world({ writer: false })));
    expect((await screen.findByRole("link", { name: "Open pr-388" })).getAttribute("href")).toBe("/services/checkout-api");
    expect(screen.queryByRole("button", { name: "Extend pr-388" })).toBeNull();
    expect(screen.getByText(/Their owners are on it/)).toBeTruthy();
  });

  it("shows what is running now, with the way to the rest of Activity", async () => {
    renderWithApi(<Home />, forge(world()));
    const list = within(await screen.findByRole("list", { name: "Running now" }));
    const row = list.getByRole("listitem");
    expect(within(row).getByRole("link").getAttribute("href")).toBe("/operations/op_9f2c4a1b0c3d");
    expect(row.textContent).toContain("payments");
    expect(screen.getByRole("link", { name: "Activity" }).getAttribute("href")).toBe("/activity?view=running");
  });

  it("lists the open previews with the time each has left", async () => {
    renderWithApi(<Home />, forge(world()));
    const list = within(await screen.findByRole("list", { name: "Previews" }));
    const rows = list.getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toContain("checkout-api");
    expect(rows[0]).toContain("pr-388");
    expect(rows[0]).toContain("ends in 2 h");
  });

  it("offers a preview's Extend and Destroy to who may change it, and nothing to a reader", async () => {
    renderWithApi(<Home />, forge(world()));
    const list = within(await screen.findByRole("list", { name: "Previews" }));
    expect(await list.findByRole("button", { name: "Extend pr-388" })).toBeTruthy();
    expect(list.getByRole("button", { name: "Destroy pr-388" })).toBeTruthy();

    cleanup();
    renderWithApi(<Home />, forge(world({ writer: false })));
    const theirs = within(await screen.findByRole("list", { name: "Previews" }));
    expect(await screen.findByText(/Their owners are on it/)).toBeTruthy();
    expect(theirs.queryByRole("button", { name: "Extend pr-388" })).toBeNull();
    expect(theirs.queryByRole("button", { name: "Destroy pr-388" })).toBeNull();
  });

  it("says nothing needs the caller when nothing does", async () => {
    renderWithApi(<Home />, forge(world({ quiet: true })));
    expect(await screen.findByText(/Nothing needs you right now/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Needs attention" })).toBeNull();
    expect(await screen.findByText("Nothing is running.")).toBeTruthy();
    expect(await screen.findByText(/No preview is open/)).toBeTruthy();
  });

  it("says what could not be read, and still shows the rest", async () => {
    renderWithApi(<Home />, forge(world({ auditDown: true, clustersDown: true })));
    expect((await screen.findByRole("alert")).textContent).toContain("The Forge API cannot be reached");
    expect(await screen.findByRole("table", { name: "Services" })).toBeTruthy();
  });
});
