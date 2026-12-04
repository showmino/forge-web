"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { usePermissions, useRole, useWaitingApprovals } from "@/components/app-shell";
import { PreviewActions } from "@/components/preview-actions";
import { useApi } from "@/components/providers";
import { DestroyDialog, ExtendDialog } from "@/components/service-actions";
import { Button, ButtonLink, NameLink } from "@/components/ui/button";
import { ErrorNote, Loading } from "@/components/ui/layout";
import { Card, CardNote, Chip, ct, ctd, cth, Mark, type Need, Needs, ServiceName, wide } from "@/components/ui/portal";
import { StatusBadge } from "@/components/ui/status";
import { Decide } from "@/components/views/approvals";
import type { Approval } from "@/gen/forge/v1/approval_pb";
import type { Environment } from "@/gen/forge/v1/environment_pb";
import { environmentId, lastDay, listAllServices, operationId, serviceId } from "@/lib/api";
import { approvalAttention } from "@/lib/approvals";
import { type CatalogRow, catalogRows } from "@/lib/catalog";
import { previewLife } from "@/lib/environments";
import { attention, type Attention, recentDeploys } from "@/lib/overview";
import { operationStatus, operationTitle } from "@/lib/status";

const mono = "font-mono text-[0.92em] font-medium";

type Open = { kind: "extend" | "destroy"; environment: Environment } | { kind: "decide"; approval: Approval; approve: boolean };

// Home answers one question: what needs me? First what needs the person (an
// approval their team decides, a deploy that failed, a preview about to end),
// then the services they care about, what is running now and the previews.
// What each part holds depends on the person's role: a team member sees their
// team's, an admin and a reader all of Forge, a reader without the actions.
// Everything else has its own place: Services, Activity, Docs, Platform.
export default function Home() {
  const api = useApi();
  const queries = useQueryClient();
  const role = useRole();
  const [open, setOpen] = useState<Open | null>(null);

  const status = useQuery({ queryKey: ["status"], queryFn: () => api.auth.getStatus({}), staleTime: 5 * 60_000 });
  const services = useQuery({ queryKey: ["services"], queryFn: () => listAllServices(api) });
  const deployments = useQuery({
    queryKey: ["deployments"],
    queryFn: () => api.deploys.listDeployments({}).then((r) => r.deployments),
    refetchInterval: 30_000,
  });
  const environments = useQuery({
    queryKey: ["environments"],
    queryFn: () => api.environments.listEnvironments({}).then((r) => r.environments),
    refetchInterval: 30_000,
  });
  const running = useQuery({
    queryKey: ["operations", "running"],
    queryFn: () => api.operations.listOperations({ running: true }).then((r) => r.operations),
    refetchInterval: 5_000,
  });
  // The last day of the audit log says which deploys failed and were not fixed since.
  const audit = useQuery({ queryKey: ["audit", "last-day"], queryFn: () => lastDay(api), refetchInterval: 30_000 });
  const waiting = useWaitingApprovals();

  const teams = useMemo(() => status.data?.teams ?? [], [status.data]);
  const rows = useMemo(() => catalogRows(services.data ?? [], deployments.data ?? []), [services.data, deployments.data]);
  const mine = useMemo(() => rows.filter((r) => teams.includes(r.team)), [rows, teams]);
  const own = useMemo(() => new Set(mine.map((r) => r.id)), [mine]);
  const recent = useMemo(() => recentDeploys(audit.data ?? []), [audit.data]);
  const needs = useMemo(() => {
    const all = [...approvalAttention(waiting), ...attention(deployments.data ?? [], environments.data ?? [], recent)];
    // A team member sees what is wrong with their team's services; an admin and a reader all of it.
    if (role !== "Team") return all;
    return all.filter((a) => a.approval || own.has(a.subject) || (a.extend && own.has(serviceId(a.extend.service))));
  }, [waiting, deployments.data, environments.data, recent, role, own]);
  const previews = useMemo(
    () => (environments.data ?? []).filter((e) => role !== "Team" || own.has(serviceId(e.service))),
    [environments.data, role, own],
  );

  // What could not be read; the rest still shows. Without the audit log, Home cannot tell which deploys failed.
  const broken = services.error ?? deployments.error ?? audit.error;
  const loading = services.isPending || deployments.isPending;
  const shown = role === "Team" ? mine : rows.slice(0, 8);
  const close = () => setOpen(null);
  const onPreview = () => {
    close();
    void queries.invalidateQueries({ queryKey: ["environments"] });
  };

  return (
    <div className="flex flex-col gap-6">
      <Hero role={role} team={teams[0]} org={status.data?.organizationDisplayName} calm={!loading && needs.length === 0} />

      {broken ? <ErrorNote error={broken} /> : null}

      {needs.length > 0 ? (
        <Card icon="bell" title={role === "Reader" ? "Problems right now" : "Needs you"}>
          {role === "Reader" ? <CardNote top>Their owners are on it. You can follow along, but not change anything.</CardNote> : null}
          <Needs label="Needs attention" max={6} items={needs.map((a) => needOf(a, setOpen))} />
        </Card>
      ) : null}

      <div className="grid grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] items-start gap-4 max-[1100px]:grid-cols-1">
        <Card icon="box" title={role === "Team" ? "Your team's services" : "Services that need a look first"} more={{ href: "/services", label: "All services" }}>
          {loading ? (
            <Loading what="services" />
          ) : shown.length === 0 ? (
            <CardNote>{role === "Team" ? "Your team has no services yet." : "No services yet."}</CardNote>
          ) : (
            <ServiceTable rows={shown} />
          )}
        </Card>

        <div className="flex min-w-0 flex-col gap-4">
          <Card icon="pulse" title="Running now" more={{ href: "/activity?view=running", label: "Activity" }}>
            {running.error ? (
              <ErrorNote error={running.error} />
            ) : running.isPending ? (
              <Loading what="running work" />
            ) : running.data.length === 0 ? (
              <CardNote>Nothing is running.</CardNote>
            ) : (
              <ul aria-label="Running now" className="m-0 list-none p-0">
                {running.data.slice(0, 5).map((op) => (
                  <li key={op.name} className="flex items-center justify-between gap-3 border-b border-line py-2.5 text-[13.5px] last:border-b-0">
                    <NameLink href={`/operations/${operationId(op.name)}`}>{operationTitle(op)}</NameLink>
                    <StatusBadge status={operationStatus(op)} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card icon="layers" title={role === "Team" ? "Your team's previews" : "Previews"}>
            {environments.error ? (
              <ErrorNote error={environments.error} />
            ) : environments.isPending ? (
              <Loading what="previews" />
            ) : previews.length === 0 ? (
              <CardNote>No preview is open. Start one from a service&apos;s page.</CardNote>
            ) : (
              <ul aria-label="Previews" className="m-0 list-none p-0">
                {previews.map((e) => {
                  const svc = serviceId(e.service);
                  const life = previewLife(e);
                  return (
                    <li key={e.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2.5 text-[13.5px] last:border-b-0">
                      <div className="min-w-0 flex-1">
                        <NameLink href={`/services/${encodeURIComponent(svc)}`}>{svc}</NameLink>{" "}
                        <span className="font-mono text-[12.5px] text-fg-2">{environmentId(e.name)}</span>
                        <div className={`text-[12.5px] ${life?.soon ? "text-warn-fg" : "text-fg-3"}`}>{life ? life.words : e.creator ? `by ${e.creator}` : ""}</div>
                      </div>
                      <span className="inline-flex gap-1">
                        <PreviewActions
                          environment={e}
                          onExtend={(environment) => setOpen({ kind: "extend", environment })}
                          onDestroy={(environment) => setOpen({ kind: "destroy", environment })}
                        />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {open?.kind === "extend" ? <ExtendDialog environment={open.environment} onClose={close} onStarted={onPreview} /> : null}
      {open?.kind === "destroy" ? <DestroyDialog environment={open.environment} onClose={close} onStarted={onPreview} /> : null}
      {open?.kind === "decide" ? <Decide approval={open.approval} approve={open.approve} onClose={close} /> : null}
    </div>
  );
}

type Role = ReturnType<typeof useRole>;

// Hero is the title, titled after the GitHub organization the Forge serves
// when the API names one, and what the person's role lets them do. calm says
// nothing needs them, so the page can say so instead of showing an empty list.
function Hero({ role, team, org, calm }: { role: Role; team: string | undefined; org: string | undefined; calm: boolean }) {
  return (
    <section aria-labelledby="home-title" className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-6 pt-1 max-[980px]:grid-cols-1">
      <div>
        <div className="mb-2.5 flex items-center gap-1.5 text-[13px] text-fg-2">
          <span className="text-ember">
            <Mark name="rocket" size={13} />
          </span>
          Home
        </div>
        <h1 id="home-title" className="m-0 font-display text-[44px] leading-[1.05] font-[800] tracking-[-0.01em] [font-stretch:112%] max-[700px]:text-[32px]">
          {org ? `${org} Developer Platform` : "Internal Developer Platform"}
        </h1>
        <p className="mt-3 mb-0 max-w-[62ch] text-[16px] text-fg-2 max-[700px]:text-[15px]">
          {calm ? "Nothing needs you right now." : "Here is what needs you first."}{" "}
          {role === "Admin" ? (
            <>
              As an <b>admin</b>, you can approve any run and change Forge&apos;s rules under Platform.
            </>
          ) : role === "Team" ? (
            <>
              As a member of <span className="font-mono">{team}</span>, you can deploy and change your team&apos;s services.
            </>
          ) : (
            <>
              As a <b>reader</b>, you can look at everything. Ask an admin to add you to a team to ship your own.
            </>
          )}
        </p>
      </div>
      <HeroArt />
    </section>
  );
}

// HeroArt is the stacked blocks of Forge's mark on a dotted ground. Decorative only.
function HeroArt() {
  return (
    <svg viewBox="0 0 260 130" aria-hidden="true" className="h-[130px] w-[260px] text-fg-3 max-[980px]:hidden">
      <defs>
        <pattern id="home-dots" width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1.2" fill="currentColor" opacity=".18" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="260" height="130" fill="url(#home-dots)" />
      <rect x="70" y="20" width="130" height="26" rx="5" fill="var(--line-strong)" />
      <rect x="70" y="53" width="86" height="26" rx="5" fill="var(--line-strong)" opacity=".8" />
      <rect x="70" y="86" width="46" height="26" rx="5" fill="var(--ember)" />
    </svg>
  );
}

// ServiceTable is the home page's short list of services: where each hurts most.
function ServiceTable({ rows }: { rows: CatalogRow[] }) {
  return (
    <div className="-mx-1 overflow-x-auto">
      <table aria-label="Services" className={ct}>
        <thead>
          <tr>
            <th className={cth}>Service</th>
            <th className={`${cth} ${wide}`}>Team</th>
            <th className={`${cth} ${wide}`}>Environment</th>
            <th className={cth}>Status</th>
            <th className={`${cth} ${wide}`}>Last deploy</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className={ctd}>
                <ServiceName id={r.id} />
              </td>
              <td className={`${ctd} ${wide}`}>{r.team ? <Chip>{r.team}</Chip> : <span className="text-fg-3">–</span>}</td>
              <td className={`${ctd} ${wide}`}>{r.env ? <Chip mono>{r.env === "production" ? "prod" : r.env}</Chip> : <span className="text-fg-3">–</span>}</td>
              <td className={ctd}>
                <StatusBadge status={r.status} />
              </td>
              <td className={`${ctd} ${wide} text-fg-3`}>{r.when || "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// needOf turns an attention item into a line of the "Needs you" card.
function needOf(a: Attention, open: (o: Open) => void): Need {
  return {
    key: a.key,
    tone: a.tone === "danger" ? "bad" : "warn",
    text: (
      <>
        <span className="what font-medium">{a.before}</span>
        <span className={mono}>{a.subject}</span>
        <span className="what font-medium">{a.after}</span>
      </>
    ),
    why: a.detail,
    action: <NeedAction item={a} open={open} />,
  };
}

// NeedAction is what to do about one line: decide an approval, extend a
// preview, or open what failed. An approval is listed only to the team that
// decides it (useWaitingApprovals), so it always offers both; whether this
// person may (not the one who started the run) is the API's to say. A preview
// is extended only by who its service allows.
function NeedAction({ item, open }: { item: Attention; open: (o: Open) => void }) {
  const { can } = usePermissions(item.extend ? serviceId(item.extend.service) : undefined);
  if (item.approval) {
    const approval = item.approval;
    return (
      <>
        <Button size="sm" onClick={() => open({ kind: "decide", approval, approve: false })} aria-label={`Reject production of ${item.subject}`}>
          Reject
        </Button>
        <Button size="sm" kind="primary" onClick={() => open({ kind: "decide", approval, approve: true })} aria-label={`Approve production of ${item.subject}`}>
          Approve
        </Button>
      </>
    );
  }
  if (item.extend && can("environment.extend")) {
    const environment = item.extend;
    return (
      <Button size="sm" onClick={() => open({ kind: "extend", environment })} aria-label={`Extend ${item.subject}`}>
        Extend
      </Button>
    );
  }
  return (
    <ButtonLink size="sm" href={item.href} aria-label={`Open ${item.subject}`}>
      Open
    </ButtonLink>
  );
}
