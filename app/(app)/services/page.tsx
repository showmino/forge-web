"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { usePermissions } from "@/components/app-shell";
import { useApi } from "@/components/providers";
import { ButtonLink, Icon } from "@/components/ui/button";
import { Empty, ErrorNote, Loading, PageHeader } from "@/components/ui/layout";
import { btd, bth, Card, Chip, Choose, ct, Find, FilterBar, ServiceName, wide } from "@/components/ui/portal";
import { StatusBadge } from "@/components/ui/status";
import { listAllServices } from "@/lib/api";
import { type CatalogFilter, catalogRows, filterRows, type StatusFilter, teamsOf, tierStatus, withOwnersAndResources } from "@/lib/catalog";

// Services: every service in one table, the environment where each hurts
// most first, who owns it and what resources it has, with search and filters
// in one row. Other pages link here with a filter in the address
// (?status=attention, ?team=none, ?resources=with).
const STATUSES: StatusFilter[] = ["all", "attention", "healthy", "ahead"];
type ResourceFilter = NonNullable<CatalogFilter["resources"]>;
const RESOURCE_FILTERS: ResourceFilter[] = ["all", "with", "attention"];

const asked = (key: string) => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get(key) : null);

export default function Catalog() {
  const api = useApi();
  const services = useQuery({ queryKey: ["services"], queryFn: () => listAllServices(api) });
  const deployments = useQuery({
    queryKey: ["deployments"],
    queryFn: () => api.deploys.listDeployments({}).then((r) => r.deployments),
  });
  // Who owns what: without the teams (the App may not read them), only a
  // service that names no team counts as having no owner.
  const teams = useQuery({ queryKey: ["teams"], queryFn: () => api.teams.listTeams({}).then((r) => r.teams), retry: false });
  // An API without resources leaves the column out.
  const resources = useQuery({ queryKey: ["resources", "all"], queryFn: () => api.resources.listResources({}).then((r) => r.resources), retry: false });
  const canCreate = usePermissions().can("service.create");
  const [query, setQuery] = useState("");
  const [team, setTeam] = useState(() => asked("team") ?? "all");
  const [status, setStatus] = useState<StatusFilter>(() => (STATUSES.includes(asked("status") as StatusFilter) ? (asked("status") as StatusFilter) : "all"));
  const [tier, setTier] = useState("all");
  const [res, setRes] = useState<ResourceFilter>(() => (RESOURCE_FILTERS.includes(asked("resources") as ResourceFilter) ? (asked("resources") as ResourceFilter) : "all"));

  const all = useMemo(() => services.data ?? [], [services.data]);
  const hasResources = !!resources.data;
  const rows = useMemo(
    () => withOwnersAndResources(catalogRows(all, deployments.data ?? []), teams.error ? null : teams.data, resources.data),
    [all, deployments.data, teams.data, teams.error, resources.data],
  );
  const shown = filterRows(rows, { query, team, status, tier, resources: hasResources ? res : "all" });
  const filtered = query !== "" || team !== "all" || status !== "all" || tier !== "all" || (hasResources && res !== "all");
  const clear = () => {
    setQuery("");
    setTeam("all");
    setStatus("all");
    setTier("all");
    setRes("all");
  };

  return (
    <>
      <PageHeader title="Services" lead="Every service, the team that answers for it, where it runs and what it runs on." cli={team !== "all" && team !== "none" ? `forge service list --team ${team}` : "forge service list"}>
        {canCreate ? (
          <ButtonLink kind="primary" href="/create">
            <Icon name="plus" />
            Create service
          </ButtonLink>
        ) : null}
      </PageHeader>

      <div className="flex flex-col gap-4">
        {services.isPending ? (
          <Loading what="services" />
        ) : services.error ? (
          <ErrorNote error={services.error} />
        ) : all.length === 0 ? (
          <Empty>No services yet. {canCreate ? "Create the first one with Create service, above." : "Members of a team create one from a template."}</Empty>
        ) : (
          <>
            <FilterBar label="Filter services">
              <Find label="Search services…" value={query} onChange={setQuery} />
              <Choose label="Team" value={team} onChange={setTeam} options={[["all", "All"], ["none", "No owner"], ...teamsOf(all).map((t): [string, string] => [t, t])]} />
              <Choose
                label="Tier"
                value={tier}
                onChange={setTier}
                options={[
                  ["all", "All"],
                  ["1", "Critical"],
                  ["2", "High"],
                  ["3", "Medium"],
                  ["0", "Not set"],
                ]}
              />
              <Choose
                label="Status"
                value={status}
                onChange={(v) => setStatus(v as StatusFilter)}
                options={[
                  ["all", "All"],
                  ["attention", "Needs attention"],
                  ["healthy", "Healthy"],
                  ["ahead", "Ready to promote"],
                ]}
              />
              {hasResources ? (
                <Choose
                  label="Resources"
                  value={res}
                  onChange={(v) => setRes(v as ResourceFilter)}
                  options={[
                    ["all", "All"],
                    ["with", "Has resources"],
                    ["attention", "Needs a look"],
                  ]}
                />
              ) : null}
            </FilterBar>

            {deployments.error ? <ErrorNote error={deployments.error} /> : null}

            <Card flush>
              {shown.length === 0 ? (
                <p className="m-0 px-5 py-6 text-[13.5px] text-fg-2">
                  No services match these filters.{" "}
                  <button type="button" className="cursor-pointer text-ember-ink underline" onClick={clear}>
                    Clear filters
                  </button>
                </p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table aria-label="Services" className={ct}>
                      <thead>
                        <tr>
                          <th className={bth}>Service</th>
                          <th className={`${bth} ${wide}`}>Team</th>
                          <th className={bth}>Tier</th>
                          <th className={`${bth} ${wide}`}>Environment</th>
                          <th className={bth}>Status</th>
                          {hasResources ? <th className={`${bth} ${wide}`}>Resources</th> : null}
                          <th className={`${bth} ${wide}`}>Last deploy</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shown.map((r) => (
                          <tr key={r.id} className="hover:[&>td]:bg-surface-2">
                            <td className={btd}>
                              <ServiceName id={r.id} sub={r.service.displayName && r.service.displayName !== r.id ? r.service.displayName : undefined} />
                            </td>
                            <td className={`${btd} ${wide}`}>
                              {r.noOwner ? (
                                <span className="inline-flex items-center gap-2" title={r.team ? `${r.team} is not a team of the organization on GitHub` : "No team is named"}>
                                  <StatusBadge status={{ tone: "warning", word: "No owner" }} />
                                  {r.team ? <span className="font-mono text-[12.5px] text-fg-3">{r.team}</span> : null}
                                </span>
                              ) : (
                                <Chip>{r.team}</Chip>
                              )}
                            </td>
                            <td className={btd}>
                              <StatusBadge status={tierStatus(r.service.tier)} />
                            </td>
                            <td className={`${btd} ${wide}`}>{r.env ? <Chip mono>{r.env === "production" ? "prod" : r.env}</Chip> : <span className="text-fg-3">–</span>}</td>
                            <td className={btd}>{deployments.isPending ? <span className="text-fg-3">…</span> : <StatusBadge status={r.status} />}</td>
                            {hasResources ? (
                              <td className={`${btd} ${wide}`}>
                                {r.resources?.count ? (
                                  <span className="inline-flex items-center gap-2" aria-label={`${r.resources.count} ${r.resources.count === 1 ? "resource" : "resources"}`}>
                                    <span className="font-mono tabular-nums">{r.resources.count}</span>
                                    {r.resources.status ? <StatusBadge status={r.resources.status} /> : null}
                                  </span>
                                ) : (
                                  <span className="text-fg-3">–</span>
                                )}
                              </td>
                            ) : null}
                            <td className={`${btd} ${wide} text-fg-3`}>{r.when || "–"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="border-t border-line px-4 py-2.5 text-[12.5px] text-fg-3">
                    {shown.length} {shown.length === 1 ? "service" : "services"}
                    {filtered ? (
                      <>
                        {" "}
                        of {all.length} ·{" "}
                        <button type="button" className="cursor-pointer text-ember-ink underline" onClick={clear}>
                          Clear filters
                        </button>
                      </>
                    ) : null}
                  </div>
                </>
              )}
            </Card>
          </>
        )}
      </div>
    </>
  );
}
