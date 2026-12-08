import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, type ConnectRouter } from "@connectrpc/connect";
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuditService } from "@/gen/forge/v1/audit_pb";
import { AuthService } from "@/gen/forge/v1/auth_pb";
import { Lifecycle, ServiceCatalogService } from "@/gen/forge/v1/catalog_pb";
import { ClusterService } from "@/gen/forge/v1/cluster_pb";
import { Deployment_Health, Deployment_SyncStatus, DeployService } from "@/gen/forge/v1/deploy_pb";
import { Environment_State, EnvironmentService } from "@/gen/forge/v1/environment_pb";
import { OperationService } from "@/gen/forge/v1/operation_pb";
import { Resource_State, ResourceService } from "@/gen/forge/v1/resource_pb";
import { DocsService } from "@/gen/forge/v1/docs_pb";
import { TeamService } from "@/gen/forge/v1/team_pb";
import { TemplateParameter_Type, TemplateService } from "@/gen/forge/v1/template_pb";
import { ADMIN, asPage, authAs, idToken, READER, renderWithApi, signIn } from "@/test/helpers";
import { AuditView } from "@/components/views/audit";
import { ClustersView } from "@/components/views/clusters";
import { saveForgeSession } from "@/lib/auth/session";
import { AppShell } from "@/components/app-shell";
import Activity from "./(app)/activity/page";
import ClusterPage from "./(app)/clusters/[name]/page";
import Platform from "./(app)/platform/page";
import Catalog from "./(app)/services/page";
import ServicePage from "./(app)/services/[name]/page";
import TemplatePage from "./(app)/templates/[name]/page";

// Each page is rendered against an in-memory Forge API: the same clients and
// the same messages as in the browser, without a network.

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  // One router object for the whole run, as Next gives a component.
  return { params: {} as Record<string, string>, replace, router: { replace, push: vi.fn() }, pathname: "/", search: new URLSearchParams() };
});
vi.mock("next/navigation", () => ({
  useParams: () => nav.params,
  useRouter: () => nav.router,
  usePathname: () => nav.pathname,
  useSearchParams: () => nav.search,
}));

const ago = (minutes: number) => timestampFromDate(new Date(Date.now() - minutes * 60_000));

const payments = {
  name: "services/payments",
  displayName: "Payments",
  ownerTeam: "platform-engineering",
  owners: ["ana@example.com"],
  lifecycle: Lifecycle.PRODUCTION,
  repoUrl: "https://github.com/showmino/payments",
  updateTime: ago(12),
  createTime: ago(60 * 24 * 3),
};
const ledger = { name: "services/ledger", ownerTeam: "finance", lifecycle: Lifecycle.EXPERIMENTAL, updateTime: ago(120), dependencies: ["services/payments"] };

const deployments = [
  {
    name: "deployments/payments/staging",
    service: "services/payments",
    env: "staging",
    health: Deployment_Health.HEALTHY,
    sync: Deployment_SyncStatus.SYNCED,
    commit: "18b12326d3df2c1a11b9f664f378b579eb472aaf",
    deployedBy: "github:showmino/payments",
    deployTime: ago(12),
    url: "http://payments.staging.example.com",
  },
  {
    name: "deployments/payments/production",
    service: "services/payments",
    env: "production",
    health: Deployment_Health.DEGRADED,
    sync: Deployment_SyncStatus.SYNCED,
    commit: "57e0013aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  },
];

const events = [
  {
    name: "auditEvents/1",
    time: ago(5),
    action: "deploy.promote",
    kind: "outcome",
    operation: "operations/op_aaaaaaaaaaaa",
    actor: { kind: "user", email: "ana@example.com" },
    service: "services/payments",
    target: "deployments/payments/production",
    result: { code: "ok" },
  },
  {
    name: "auditEvents/2",
    time: ago(50),
    action: "deploy.rollback",
    actor: { kind: "workload", repository: "showmino/payments" },
    service: "services/payments",
    target: "deployments/payments/production",
    result: { code: "failed_precondition", message: "nothing to roll back to" },
  },
];

// The sessions a test ended on the API.
let ended: string[] = [];

function forge(router: ConnectRouter) {
  router.service(AuthService, {
    getStatus: () => ({ subject: "ana", permissions: ["services.read"] }),
    deleteSession: (req) => {
      ended.push(req.name);
      return {};
    },
  });
  router.service(ServiceCatalogService, {
    listServices: () => ({ services: [payments, ledger] }),
    getService: (req) => {
      if (req.name !== "services/payments") throw new ConnectError("no such service", Code.NotFound);
      return { service: payments };
    },
  });
  router.service(DeployService, {
    listDeployments: (req) => ({ deployments: deployments.filter((d) => !req.service || d.service === req.service) }),
    listDeployHistory: (req) => {
      if (req.name.endsWith("/production")) throw new ConnectError("no deploy yet", Code.NotFound);
      return {
        records: [
          { deployCommit: "c2", kind: "deploy", version: "v0.2.0-rc.1", commit: deployments[0].commit, actor: "github:showmino/payments", time: ago(12) },
          { deployCommit: "c1", kind: "deploy", commit: "57e0013aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", actor: "ana@example.com", time: ago(600) },
        ],
      };
    },
  });
  router.service(OperationService, {
    listOperations: () => ({
      operations: [
        { name: "operations/op_bbbbbbbbbbbb", kind: "deploy", target: "deployments/ledger/staging", creator: "bo@example.com", createTime: ago(1), events: [{ step: "resolve", message: "main is 5235eea" }] },
      ],
    }),
  });
  router.service(ResourceService, {
    // As the API: a service's own when one is named.
    listResources: (req) => ({
      resources: [{ name: "resources/ledger/staging/db", service: "services/ledger", env: "staging", type: "postgres", state: Resource_State.FAILED }].filter((r) => !req.service || r.service === req.service),
    }),
    listResourcePlans: () => ({ plans: [] }),
  });
  router.service(TeamService, {
    listTeams: () => ({ teams: [{ name: "teams/platform-engineering", displayName: "Platform Engineering" }, { name: "teams/design" }] }),
  });
  router.service(DocsService, {
    getDocSet: (req) => {
      if (req.service !== "services/payments") throw new ConnectError(`${req.service} has no docs`, Code.NotFound);
      return { docSet: { service: req.service, branch: "main", pages: [{ path: "index.md", title: "Payments" }, { path: "runbook.md", title: "Runbook" }] } };
    },
    getDocPage: (req) => ({
      page: { service: req.service, path: req.path, title: req.path === "runbook.md" ? "Runbook" : "Payments", markdown: req.path === "runbook.md" ? "# Runbook\n" : "# Payments\n\nSee the [runbook](runbook.md).\n" },
    }),
    searchDocs: (req) =>
      req.query.toLowerCase().includes("refund")
        ? { results: [{ service: "services/payments", path: "runbook.md", title: "Runbook", lines: [{ number: 5, text: "Restart the refund worker." }] }], totalSize: 1 }
        : { results: [], totalSize: 0 },
  });
  router.service(EnvironmentService, {
    listEnvironments: () => ({
      environments: [
        {
          name: "environments/pr-42",
          service: "services/payments",
          ref: "feature/refunds",
          state: Environment_State.READY,
          url: "http://pr-42.preview.example.com",
          expireTime: timestampFromDate(new Date(Date.now() + 2 * 3_600_000 + 60_000)),
        },
        { name: "environments/other", service: "services/ledger", state: Environment_State.READY },
      ],
    }),
  });
  router.service(TemplateService, {
    listTemplates: () => ({ templates: [template] }),
    getTemplate: (req) => {
      // As the server: the name must be "templates/{template}".
      if (req.name !== "templates/nextjs") throw new ConnectError(`name "${req.name}" must look like templates/{template}`, Code.InvalidArgument);
      return { template };
    },
  });
  router.service(AuditService, {
    listAuditEvents: (req) => {
      if (req.pageToken === "older") return { events: [{ ...events[1], name: "auditEvents/3", action: "service.register" }] };
      const shown = events.filter((e) => (!req.failedOnly || e.result.code !== "ok") && (!req.action || e.action === req.action));
      return { events: shown, nextPageToken: req.failedOnly || req.action ? "" : "older" };
    },
  });
}

const template = {
  name: "templates/nextjs",
  version: "v1.3.0",
  title: "Next.js web app",
  description: "Server-rendered Next.js app with CI, Dockerfile and forge.yaml",
  tags: ["typescript", "web"],
  owner: "platform",
  parameters: [{ name: "port", type: TemplateParameter_Type.INT, defaultValue: "3000", description: "Port the server listens on" }],
};

const row = (text: string) => screen.getByText(text).closest("tr")!;

beforeEach(() => {
  ended = [];
  sessionStorage.clear();
  localStorage.clear();
  nav.params = {};
  nav.pathname = "/";
  nav.replace.mockClear();
  signIn();
});
afterEach(cleanup);

describe("the catalog", () => {
  it("lists every service with the environment where it hurts most", async () => {
    renderWithApi(<Catalog />, forge);
    const name = await screen.findByRole("link", { name: "payments" });
    expect(name.getAttribute("href")).toBe("/services/payments");
    // Production is degraded, so the row shows production, and comes first.
    await waitFor(() => expect(within(row("payments")).getByText("Degraded")).toBeTruthy());
    expect(within(row("payments")).getByText("prod")).toBeTruthy();
    const names = screen.getAllByRole("row").slice(1).map((r) => r.querySelector("a")?.textContent);
    expect(names).toEqual(["payments", "ledger"]);
    // A service that was never deployed says so once.
    expect(within(row("ledger")).getAllByText("Not deployed")).toHaveLength(1);
  });

  it("searches by name or team", async () => {
    renderWithApi(<Catalog />, forge);
    await screen.findByRole("link", { name: "payments" });
    fireEvent.change(screen.getByPlaceholderText("Search services…"), { target: { value: "finance" } });
    expect(screen.queryByRole("link", { name: "payments" })).toBeNull();
    expect(screen.getByRole("link", { name: "ledger" })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Search services…"), { target: { value: "zzz" } });
    expect(screen.getByText(/No services match/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("link", { name: "payments" })).toBeTruthy();
  });

  it("filters by owner and status, and names the command that does the same", async () => {
    renderWithApi(<Catalog />, forge);
    await screen.findByRole("link", { name: "payments" });
    const cli = () => screen.getByTitle("Same action from the terminal").textContent;
    expect(cli()).toContain("forge service list");
    fireEvent.change(screen.getByLabelText("Team"), { target: { value: "finance" } });
    expect(screen.queryByRole("link", { name: "payments" })).toBeNull();
    expect(screen.getByRole("link", { name: "ledger" })).toBeTruthy();
    expect(cli()).toContain("forge service list --team finance");
    expect(screen.getByText(/1 service of 2/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Team"), { target: { value: "all" } });
    await waitFor(() => expect(within(row("payments")).getByText("Degraded")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "attention" } });
    expect(screen.getByRole("link", { name: "payments" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "ledger" })).toBeNull();
  });

  it("is the Services page, with no tabs of its own", async () => {
    renderWithApi(<Catalog />, forge);
    expect(await screen.findByRole("heading", { level: 1, name: "Services" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Catalog" })).toBeNull();
  });

  it("names the services nobody answers for, and keeps only those on request", async () => {
    renderWithApi(<Catalog />, forge);
    await screen.findByRole("link", { name: "payments" });
    // ledger's team, finance, is not a team of the organization on GitHub.
    await waitFor(() => expect(within(row("ledger")).getByText("No owner")).toBeTruthy());
    expect(within(row("payments")).queryByText("No owner")).toBeNull();
    fireEvent.change(screen.getByLabelText("Team"), { target: { value: "none" } });
    expect(screen.queryByRole("link", { name: "payments" })).toBeNull();
    expect(screen.getByRole("link", { name: "ledger" })).toBeTruthy();
  });

  it("shows each service's resources, the worst first, and filters by them", async () => {
    renderWithApi(<Catalog />, forge);
    await screen.findByRole("link", { name: "payments" });
    const cell = await waitFor(() => within(row("ledger")).getByLabelText("1 resource"));
    expect(cell.textContent).toContain("Failed");
    expect(within(row("payments")).queryByLabelText(/resource/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Resources"), { target: { value: "attention" } });
    expect(screen.getByRole("link", { name: "ledger" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "payments" })).toBeNull();
  });

  it("leaves the resources out when the API cannot list them", async () => {
    renderWithApi(<Catalog />, (router) => {
      forge(router);
      router.service(ResourceService, {
        listResources: () => {
          throw new ConnectError("no resources here", Code.Unimplemented);
        },
      });
    });
    await screen.findByRole("link", { name: "payments" });
    expect(screen.queryByRole("columnheader", { name: "Resources" })).toBeNull();
    expect(screen.queryByLabelText("Resources")).toBeNull();
  });

  it("says how to make the first service when there is none", async () => {
    renderWithApi(<Catalog />, (router) => {
      router.service(ServiceCatalogService, { listServices: () => ({}) });
      router.service(DeployService, { listDeployments: () => ({}) });
    });
    expect(await screen.findByText(/No services yet/)).toBeTruthy();
  });

  it("says what to do when the reader has no access", async () => {
    renderWithApi(<Catalog />, (router) => {
      router.service(ServiceCatalogService, {
        listServices: () => {
          throw new ConnectError("nope", Code.PermissionDenied);
        },
      });
      router.service(DeployService, { listDeployments: () => ({}) });
    });
    expect((await screen.findByRole("alert")).textContent).toContain("Ask platform-engineering for access");
  });
});

describe("a service", () => {
  it("shows its owners, both environments, its previews and its history", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, forge);
    // The name is the title, set as it is typed; the team is in the crumbs.
    expect(await screen.findByRole("heading", { name: "payments" })).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("platform-engineering")).toBeTruthy();
    expect(screen.getByTitle("Same action from the terminal").textContent).toContain("forge service get payments");
    expect(screen.getByText("ana@example.com", { selector: "dd" })).toBeTruthy();

    const staging = within(await screen.findByRole("table", { name: "Deployments" }));
    expect(within(staging.getByText("staging").closest("tr")!).getByText("18b1232")).toBeTruthy();
    expect(within(staging.getByText("production").closest("tr")!).getByText("Degraded")).toBeTruthy();

    // Only this service's previews, with the branch and when it expires.
    const previews = within(await screen.findByRole("list", { name: "Previews" }));
    const preview = previews.getByText("pr-42").closest("li")!;
    expect(preview.textContent).toContain("feature/refunds");
    expect(preview.textContent).toContain("expires in 2 h");
    expect(within(preview).getByText("Ready")).toBeTruthy();
    expect(previews.queryByText("other")).toBeNull();

    const history = within(await screen.findByRole("list", { name: "Recent activity" }));
    expect(within(history.getByText("deploy.promote").closest("li")!).getByText("OK")).toBeTruthy();
    // A CI run is named by its repository; a failure shows its reason on hover.
    const failed = history.getByText("deploy.rollback").closest("li")!;
    expect(failed.textContent).toContain("showmino/payments");
    expect(within(failed).getByText("Failed").getAttribute("title")).toBe("nothing to roll back to");
    expect(screen.getByRole("link", { name: "All activity of payments" }).getAttribute("href")).toBe("/activity?view=everything&service=payments");
  });

  it("says so when the service does not exist", async () => {
    nav.params = { name: "nope" };
    renderWithApi(<ServicePage />, forge);
    expect((await screen.findByRole("alert")).textContent).toContain("does not exist");
  });

  it("shows its deploy history in a tab, and what calls it on its overview", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, forge);
    fireEvent.click(await screen.findByRole("tab", { name: "Deploys" }));
    const staging = within(await screen.findByRole("table", { name: "History of staging" }));
    expect(within(staging.getByText("v0.2.0-rc.1").closest("tr")!).getByText("runs now")).toBeTruthy();
    expect(staging.getByText("57e0013")).toBeTruthy();
    // Never deployed to production: no error, just nothing.
    expect(await screen.findByText("Nothing was deployed to production yet.")).toBeTruthy();

    // Four tabs at most; the arrow keys move between them.
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Overview", "Deploys", "Docs"]);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Deploys" }), { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true");
    // What calls the service is on its overview: ledger depends on payments.
    const related = within(await screen.findByRole("list", { name: "Related resources" }));
    expect((await related.findByRole("link", { name: "ledger" })).getAttribute("href")).toBe("/services/ledger");
    expect(related.getByText("Calls this service")).toBeTruthy();
  });

  it("says when nothing is related to it, and only then", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, (router) => {
      forge(router);
      router.service(ServiceCatalogService, {
        listServices: () => ({ services: [payments] }),
        getService: () => ({ service: payments }),
      });
    });
    expect(await screen.findByText("No resources or dependencies.")).toBeTruthy();
  });

  it("does not call a service unrelated while the catalog is loading", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, (router) => {
      forge(router);
      router.service(ServiceCatalogService, {
        listServices: () => new Promise(() => {}),
        getService: () => ({ service: payments }),
      });
    });
    expect(await screen.findByText("Loading related resources")).toBeTruthy();
    expect(screen.queryByText("No resources or dependencies.")).toBeNull();
  });

  it("says what failed when it cannot list what calls the service", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, (router) => {
      forge(router);
      router.service(ServiceCatalogService, {
        listServices: () => {
          throw new ConnectError("no catalog", Code.PermissionDenied);
        },
        getService: () => ({ service: payments }),
      });
    });
    const alert = await screen.findByText(/Could not load the services that call payments/);
    expect(alert.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByText("No resources or dependencies.")).toBeNull();
  });

  it("says what failed when it cannot list the service's resources, and still lists what calls it", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, (router) => {
      forge(router);
      router.service(ResourceService, {
        listResources: () => {
          throw new ConnectError("database down", Code.Internal);
        },
        listResourcePlans: () => ({ plans: [] }),
      });
    });
    expect(await screen.findByText(/Could not load the resources of payments/)).toBeTruthy();
    const related = within(await screen.findByRole("list", { name: "Related resources" }));
    expect(await related.findByRole("link", { name: "ledger" })).toBeTruthy();
    expect(screen.queryByText("No resources or dependencies.")).toBeNull();
  });

  it("reads its docs in a tab, page by page", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, forge);
    fireEvent.click(await screen.findByRole("tab", { name: "Docs" }));
    const start = within(await screen.findByRole("article", { name: "Payments" }));
    fireEvent.click(start.getByRole("link", { name: "runbook" }));
    expect(await screen.findByRole("article", { name: "Runbook" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in Docs" }).getAttribute("href")).toBe("/docs/payments/runbook.md");
  });

  it("has no Docs tab when the service has no docs", async () => {
    nav.params = { name: "payments" };
    renderWithApi(<ServicePage />, (router) => {
      forge(router);
      router.service(DocsService, {
        getDocSet: () => {
          throw new ConnectError("no docs", Code.NotFound);
        },
      });
    });
    await screen.findByRole("tab", { name: "Overview" });
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Docs" })).toBeNull());
  });
});

describe("deployments", () => {
  it("lists the running ones and the ones that ended, and filters them", async () => {
    nav.search = new URLSearchParams("view=deploys");
    renderWithApi(<Activity />, forge);
    const table = within(await screen.findByRole("table", { name: "Deployments" }));
    const running = (await table.findByRole("link", { name: "ledger" })).closest("tr")!;
    expect(within(running).getByText("5235eea")).toBeTruthy();
    expect(within(running).getByRole("link", { name: "Watch op_bbbbbbbbbbbb" }).getAttribute("href")).toBe("/operations/op_bbbbbbbbbbbb");
    const promoted = table.getByRole("link", { name: "payments" }).closest("tr")!;
    expect(within(promoted).getByText("Succeeded")).toBeTruthy();
    expect(within(promoted).getByText("ana@example.com")).toBeTruthy();
    // A refused rollback started nothing: it is in the audit log, not here.
    expect(table.getAllByRole("row")).toHaveLength(3);

    // The first one is picked: its details are beside the table.
    const details = within(screen.getByRole("region", { name: "Deployment details" }));
    expect(details.getByRole("link", { name: "ledger" })).toBeTruthy();
    expect(details.getByText(/step \d of 5/)).toBeTruthy();
    fireEvent.click(promoted);
    expect(details.getByRole("link", { name: "payments" })).toBeTruthy();
    expect(details.getByText("All 5 stages passed")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "failed" } });
    expect(screen.getByText("No deployments match this filter.")).toBeTruthy();
    expect(screen.getByTitle("Same action from the terminal").textContent).toContain("forge audit list --since 7d --failed");
  });
});

describe("teams", () => {
  afterEach(() => {
    nav.search = new URLSearchParams();
  });

  it("joins the services with the organization's teams and names what has no owner", async () => {
    nav.search = new URLSearchParams("tab=teams");
    renderWithApi(<Platform />, (router) => {
      forge(router);
      router.service(AuthService, authAs(ADMIN));
    });
    expect(await screen.findByTitle("Same action from the terminal")).toBeTruthy();
    expect(screen.getByTitle("Same action from the terminal").textContent).toContain("forge team list");
    const needs = within(await screen.findByRole("list", { name: "Needs an owner" }));
    expect(needs.getByRole("link", { name: "ledger" })).toBeTruthy();
    expect(needs.getByText(/is not a team of the organization/).textContent).toContain("finance");
    const teams = within(screen.getByRole("table", { name: "Teams" }));
    expect(within(teams.getByText("platform-engineering").closest("tr")!).getByRole("link", { name: "payments" })).toBeTruthy();
    expect(within(teams.getByText("finance").closest("tr")!).getByText("Not on GitHub")).toBeTruthy();
    expect(within(teams.getByText("design").closest("tr")!).getByText("No services yet")).toBeTruthy();
  });
});

describe("clusters", () => {
  const GiB = BigInt(1) << BigInt(30);
  const capacity = (cpu: number, cpuUsed: number, mem: number, memUsed: number, pods: number, disk = 0, diskUsed = 0) => ({
    cpuMillis: BigInt(cpu),
    cpuUsedMillis: BigInt(cpuUsed),
    memoryBytes: BigInt(mem) * GiB,
    memoryUsedBytes: BigInt(memUsed) * GiB,
    pods,
    podsMax: 110,
    diskBytes: BigInt(disk) * GiB,
    diskUsedBytes: BigInt(diskUsed) * GiB,
  });
  // The shapes the live API sends (forge-api v0.25.0).
  const cluster = (metricsAvailable = true) => ({
    name: "clusters/default",
    kubernetesVersion: "v1.37.0+k3s1",
    createTime: ago(60 * 24 * 184),
    grafanaUrl: "https://grafana.example.com",
    metricsAvailable,
    storageAvailable: metricsAvailable,
    totals: { ...capacity(12000, metricsAvailable ? 3500 : 0, 24, metricsAvailable ? 10 : 0, 3, 300, 95), podsMax: 220 },
    nodes: [
      { name: "srv-cron", roles: ["worker"], condition: "Ready", schedulable: true, kubeletVersion: "v1.37.0+k3s1", capacity: capacity(8000, 2500, 16, 4, 2, 200, 20) },
      { name: "srv-kube", roles: ["control-plane", "etcd"], condition: "Ready", schedulable: true, kubeletVersion: "v1.37.0+k3s1", capacity: capacity(4000, 1000, 8, 6, 1, 100, 75) },
      { name: "srv-lab", roles: ["worker"], condition: "MemoryPressure", schedulable: false, kubeletVersion: "v1.37.0+k3s1", capacity: capacity(4000, 500, 8, 7, 1, 50, 45) },
    ],
    volumes: metricsAvailable
      ? [
          { namespace: "payments-production", claim: "data", capacityBytes: BigInt(10) * GiB, usedBytes: BigInt(9) * GiB, service: "services/payments", environment: "production" },
          { namespace: "monitoring", claim: "prometheus-db", capacityBytes: BigInt(50) * GiB, usedBytes: BigInt(20) * GiB },
        ]
      : [],
  });
  const clusters = (metrics = true) => (router: ConnectRouter) => {
    forge(router);
    router.service(ClusterService, {
      listClusters: () => ({ clusters: [cluster(metrics)] }),
      getCluster: (req) => {
        if (req.name !== "clusters/default") throw new ConnectError("there is no cluster", Code.NotFound);
        return { cluster: cluster(metrics) };
      },
    });
  };

  it("lists the cluster with its worst problem and how full it is", async () => {
    renderWithApi(asPage(ClustersView, "Platform"), clusters());
    const c = within((await screen.findByRole("link", { name: "default" })).closest("tr")!);
    expect(screen.getByRole("link", { name: "default" }).getAttribute("href")).toBe("/clusters/default");
    expect(c.getByText("Memory pressure on 1 node")).toBeTruthy();
    expect(c.getByRole("img", { name: "CPU 29% used" })).toBeTruthy();
    expect(c.getByRole("img", { name: "Memory 42% used" })).toBeTruthy();
    expect(c.getByRole("img", { name: "Storage 32% used" })).toBeTruthy();
    expect(c.getByText("v1.37.0+k3s1")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open Grafana/ }).getAttribute("href")).toBe("https://grafana.example.com");
    expect(screen.getByTitle("Same action from the terminal").textContent).toContain("forge cluster list");
  });

  it("shows every node of one cluster", async () => {
    nav.params = { name: "default" };
    renderWithApi(<ClusterPage />, clusters());
    expect(await screen.findByRole("heading", { name: "default" })).toBeTruthy();
    const lab = within(row("srv-lab"));
    expect(lab.getByText("Memory Pressure")).toBeTruthy();
    expect(lab.getByText("cordoned")).toBeTruthy();
    expect(lab.getByRole("img", { name: "srv-lab memory 88% used" })).toBeTruthy();
    expect(within(row("srv-kube")).getByText(/control-plane, etcd · 4 cores · 8.0 GiB/)).toBeTruthy();
    expect(within(row("srv-cron")).getByText("2/110")).toBeTruthy();
    expect(screen.getByText("of 220 that fit")).toBeTruthy();
    expect(screen.getByTitle("Same action from the terminal").textContent).toContain("forge cluster get default");
    expect(lab.getByRole("img", { name: "srv-lab disk 90% used" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Disk 32% used" })).toBeTruthy();
    // Volumes, fullest first, tied to their service and environment.
    const vols = within(screen.getByRole("table", { name: "Volumes" }));
    const data = within(vols.getByText("data").closest("tr")!);
    expect(data.getByRole("link", { name: "payments" }).getAttribute("href")).toBe("/services/payments");
    expect(data.getByText("production")).toBeTruthy();
    expect(data.getByRole("img", { name: "payments-production/data 90% used" })).toBeTruthy();
    expect(within(vols.getByText("prometheus-db").closest("tr")!).getByText("–")).toBeTruthy();
  });

  it("shows the nodes without usage figures when metrics-server does not answer", async () => {
    nav.params = { name: "default" };
    renderWithApi(<ClusterPage />, clusters(false));
    expect(await screen.findByText(/metrics-server did not answer/)).toBeTruthy();
    expect(screen.queryAllByRole("img", { name: /% used/ })).toEqual([]);
    expect(within(row("srv-cron")).getByText("8 cores")).toBeTruthy();
  });

  it("says what is wrong for someone who is not an admin", async () => {
    renderWithApi(asPage(ClustersView, "Platform"), (router) => {
      forge(router);
      router.service(ClusterService, {
        listClusters: () => {
          throw new ConnectError("bo may not cluster.read: only an admin may", Code.PermissionDenied);
        },
      });
    });
    expect((await screen.findByRole("alert")).textContent).toContain("You do not have access to this");
  });
});

describe("templates", () => {
  it("shows what one template asks for", async () => {
    nav.params = { name: "nextjs" };
    renderWithApi(<TemplatePage />, forge);
    expect(await screen.findByRole("heading", { name: "nextjs" })).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("Next.js web app")).toBeTruthy();
    const port = within(row("port"));
    expect(port.getByText("Number")).toBeTruthy();
    expect(port.getByText("3000")).toBeTruthy();
    expect(port.getByText("Port the server listens on")).toBeTruthy();
  });
});

describe("the audit log", () => {
  it("lists events, loads older ones and filters", async () => {
    renderWithApi(asPage(AuditView, "Activity"), forge);
    expect(await screen.findByText("deploy.promote")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "payments" })[0].getAttribute("href")).toBe("/services/payments");

    fireEvent.click(screen.getByRole("button", { name: "Show older events" }));
    expect(await screen.findByText("service.register")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show older events" })).toBeNull());

    fireEvent.click(screen.getByLabelText("Failed only"));
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(await screen.findByText("deploy.rollback")).toBeTruthy();
    expect(screen.queryByText("deploy.promote")).toBeNull();

    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "no.such" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(await screen.findByText("No event matches these filters.")).toBeTruthy();
  });
});

describe("activity", () => {
  afterEach(() => {
    nav.search = new URLSearchParams();
  });

  it("opens the view the address names, with the command that shows the same", async () => {
    nav.search = new URLSearchParams("view=everything");
    renderWithApi(<Activity />, forge);
    expect(await screen.findByRole("heading", { level: 1, name: "Activity" })).toBeTruthy();
    const views = within(screen.getByRole("navigation", { name: "Activity" }));
    expect(views.getByRole("link", { name: "Everything" }).getAttribute("aria-current")).toBe("page");
    expect(views.getByRole("link", { name: /Running/ }).getAttribute("href")).toBe("/activity?view=running");
    expect(views.getByRole("link", { name: "Deploys" }).getAttribute("href")).toBe("/activity?view=deploys");
    expect(screen.getByTitle("Same action from the terminal").textContent).toContain("forge audit list");
  });

  it("opens Deploys when the address names no view, or one it does not know", async () => {
    nav.search = new URLSearchParams("view=nonsense");
    renderWithApi(<Activity />, forge);
    expect(await screen.findByRole("table", { name: "Deployments" })).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "Activity" })).getByRole("link", { name: "Deploys" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("platform", () => {
  afterEach(() => {
    nav.search = new URLSearchParams();
  });

  it("shows an admin the clusters first, and the rest as tabs", async () => {
    renderWithApi(<Platform />, (router) => {
      router.service(AuthService, authAs(ADMIN));
      router.service(ClusterService, { listClusters: () => ({ clusters: [{ name: "clusters/default", nodes: [{ name: "w-1", condition: "Ready" }] }] }) });
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Platform" })).toBeTruthy();
    expect(await screen.findByRole("link", { name: "default" })).toBeTruthy();
    const tabs = within(screen.getByRole("navigation", { name: "Platform" }));
    expect(tabs.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Clusters", "/platform?tab=clusters"],
      ["Rules", "/platform?tab=rules"],
      ["Teams", "/platform?tab=teams"],
      ["Adoption", "/platform?tab=adoption"],
      ["Approvals", "/platform?tab=approvals"],
    ]);
    expect(screen.getByTitle("Same action from the terminal").textContent).toContain("forge cluster list");
  });

  it("tells someone who is not an admin it is not theirs, and asks the API nothing more", async () => {
    let asked = false;
    renderWithApi(<Platform />, (router) => {
      router.service(AuthService, authAs({ teams: ["payments"] }));
      router.service(ClusterService, {
        listClusters: () => {
          asked = true;
          return { clusters: [] };
        },
      });
    });
    expect(await screen.findByText(/Only Forge's admins work here/)).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Platform" })).toBeNull();
    expect(asked).toBe(false);
  });
});

describe("the frame around every page", () => {
  it("sends a reader without a login to the login page, and back afterwards", async () => {
    sessionStorage.clear();
    localStorage.clear();
    window.history.replaceState(null, "", "/services/payments");
    renderWithApi(<AppShell>secret</AppShell>, forge);
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/login?return=%2Fservices%2Fpayments"));
    expect(screen.queryByText("secret")).toBeNull();
    window.history.replaceState(null, "", "/");
  });

  it("shows who is logged in, and their role, and signs out", async () => {
    renderWithApi(<AppShell>content</AppShell>, forge);
    expect(await screen.findByText("content")).toBeTruthy();
    expect(screen.getByText("ana@example.com")).toBeTruthy();
    expect(screen.getByText("Reader")).toBeTruthy();
    // The rail counts the services beside the link, and marks where the reader is.
    expect((await screen.findByRole("link", { name: "Services 2" })).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(sessionStorage.getItem("forge.session")).toBeNull();
    expect(nav.replace).toHaveBeenCalledWith("/login");
  });

  it("ends a Forge session on the API when signing out, and follows a sign-out in another tab", async () => {
    saveForgeSession("fgs_abc", Date.now() + 7 * 24 * 3_600_000, idToken({ sub: "ana", email: "ana@example.com", exp: Date.now() / 1000 + 3600 }));
    renderWithApi(<AppShell>content</AppShell>, forge);
    expect(await screen.findByText("content")).toBeTruthy();
    // Another tab signs out: this one stops showing the page.
    localStorage.removeItem("forge.session");
    sessionStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: "forge.session" }));
    await waitFor(() => expect(screen.queryByText("content")).toBeNull());
    expect(ended).toEqual([]);

    cleanup();
    saveForgeSession("fgs_abc", Date.now() + 7 * 24 * 3_600_000, idToken({ sub: "ana", email: "ana@example.com", exp: Date.now() / 1000 + 3600 }));
    renderWithApi(<AppShell>content</AppShell>, forge);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(ended).toEqual(["sessions/current"]));
    expect(localStorage.getItem("forge.session")).toBeNull();
  });

  it("starts with the rail as icons, and remembers when it is opened", async () => {
    renderWithApi(<AppShell>content</AppShell>, forge);
    const toggle = await screen.findByRole("button", { name: "Expand sidebar" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const main = screen.getByRole("main");
    expect(main.classList.contains("w-full")).toBe(true);
    expect(main.className).not.toMatch(/max-w-/);
    // Collapsed, a link keeps its name for screen readers and shows it on hover.
    const overview = screen.getByRole("link", { name: "Home" });
    expect(overview.getAttribute("title")).toBe("Home");
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Collapse sidebar" }).getAttribute("aria-expanded")).toBe("true");
    expect(main.className).not.toMatch(/max-w-/);
    expect(screen.getByRole("link", { name: "Home" }).getAttribute("title")).toBeNull();
    expect(localStorage.getItem("forge.rail")).toBe("full");

    cleanup();
    renderWithApi(<AppShell>content</AppShell>, forge);
    expect(await screen.findByRole("button", { name: "Collapse sidebar" })).toBeTruthy();
    localStorage.removeItem("forge.rail");
  });

  it.each([
    ["an admin", ADMIN, "Admin"],
    ["a member of a team", { teams: ["payments"] }, "Team"],
    ["anyone else", READER, "Reader"],
  ] as const)("names %s in the rail", async (_, caller, word) => {
    renderWithApi(<AppShell>content</AppShell>, (router) => {
      router.service(AuthService, authAs(caller));
    });
    expect(await screen.findByText(word)).toBeTruthy();
    // The rail starts as icons: the avatar says it on hover.
    expect(screen.getByTitle(`ana@example.com · ${word}`)).toBeTruthy();
    // Four places for everyone; only an admin sees Platform.
    const menu = within(screen.getByRole("navigation", { name: "Main" }));
    await waitFor(() => expect(menu.queryByRole("link", { name: "Platform" }) !== null).toBe(word === "Admin"));
    expect(menu.getAllByRole("link").map((a) => a.textContent?.replace(/\d+$/, "").trim())).toEqual(["Home", "Services", "Activity", "Docs", ...(word === "Admin" ? ["Platform"] : [])]);
    // Whoever may create a service has the way to it on every page, beside the theme switch.
    if (word === "Reader") {
      await act(() => new Promise((r) => setTimeout(r, 0)));
      expect(screen.queryByRole("link", { name: "Create service" })).toBeNull();
    } else {
      expect((await screen.findByRole("link", { name: "Create service" })).getAttribute("href")).toBe("/create");
    }
  });

  it("offers no Create button on the Create page itself", async () => {
    nav.pathname = "/create";
    renderWithApi(<AppShell>content</AppShell>, (router) => {
      router.service(AuthService, authAs(ADMIN));
    });
    expect(await screen.findByText("Admin")).toBeTruthy();
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(screen.queryByRole("link", { name: "Create service" })).toBeNull();
    nav.pathname = "/";
  });

  it("finds pages of the docs from the palette by what they say", async () => {
    renderWithApi(<AppShell>content</AppShell>, forge);
    await screen.findByText("content");
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox", { name: "Jump to" });
    fireEvent.change(input, { target: { value: "refund worker" } });
    const page = await screen.findByRole("option", { name: /Runbook/ });
    expect(page.textContent).toContain("Docs · payments");
    expect([...page.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["refund", "worker"]);
    // No place is named so: the docs come first, then the way to every result.
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining("Runbook"), expect.stringContaining("Search all docs for “refund worker”")]);
    expect(page.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nav.router.push).toHaveBeenCalledWith("/docs?q=refund%20worker");

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "refund" } });
    fireEvent.click(await screen.findByRole("option", { name: /Runbook/ }));
    expect(nav.router.push).toHaveBeenCalledWith("/docs/payments/runbook.md");

    // Words no page holds: it says so, and the places still show.
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "payments" } });
    expect(await screen.findByText(/no page holds all of the words/)).toBeTruthy();
    expect(screen.getByRole("option", { name: /^payments/ })).toBeTruthy();
  });

  it("jumps to a service from the palette", async () => {
    renderWithApi(<AppShell>content</AppShell>, forge);
    await screen.findByText("content");
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox", { name: "Jump to" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "led" } });
    const option = await screen.findByRole("option", { name: /^ledger/ });
    expect(option.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(nav.router.push).toHaveBeenCalledWith("/services/ledger");
    expect(screen.queryByRole("combobox")).toBeNull();

    // Templates are places too.
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    fireEvent.change(await screen.findByRole("combobox", { name: "Jump to" }), { target: { value: "next" } });
    expect((await screen.findByRole("option", { name: /^nextjs/ })).textContent).toContain("Template · Next.js web app");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });

    // The button in the top bar opens it too, and Escape closes it.
    fireEvent.click(screen.getByRole("button", { name: /Search or jump to/ }));
    fireEvent.keyDown(await screen.findByRole("combobox"), { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

// The app is scaled with CSS zoom, which also scales viewport units: a 100vh
// box paints taller than the screen, so the rail could not stick and every
// page had a scrollbar it did not need. Heights that mean "one screen" go
// through --vh, which divides the zoom out again.
describe("the zoomed viewport", () => {
  it("defines the zoom and a screen height that allows for it", () => {
    const css = readFileSync("app/globals.css", "utf8");
    expect(css).toMatch(/--zoom:\s*[\d.]+/);
    expect(css).toMatch(/--vh:\s*calc\(100vh\s*\/\s*var\(--zoom\)\)/);
    // The zoom is set from the variable, so there is one place to change it.
    expect(readFileSync("app/layout.tsx", "utf8")).toContain("[zoom:var(--zoom)]");
  });

  it("asks for a screen through --vh, never a raw viewport unit", () => {
    for (const file of ["app/layout.tsx", "components/app-shell.tsx", "components/command-palette.tsx", "app/login/page.tsx", "app/auth/callback/page.tsx"]) {
      const src = readFileSync(file, "utf8");
      expect(`${file}: ${src.match(/\b(min-)?h-screen\b|\b\d+vh\b/) ?? "none"}`).toBe(`${file}: none`);
    }
  });
});
