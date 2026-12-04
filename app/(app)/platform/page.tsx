"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useApi } from "@/components/providers";
import { Empty, Loading, PageHeader, type ViewHeader } from "@/components/ui/layout";
import { PageTabs } from "@/components/ui/portal";
import { AdoptionView } from "@/components/views/adoption";
import { ApprovalsView } from "@/components/views/approvals";
import { ClustersView } from "@/components/views/clusters";
import { OwnershipView } from "@/components/views/ownership";
import { RulesView } from "@/components/views/rules";

// Platform: what the people who run Forge work with, and nobody else needs in
// their menu. Clusters and how full they are, the rules every action is
// checked against, the organization's teams and what they own, whether teams
// use Forge, and every production run that waits for an approval (a team
// decides its own from Home). ?tab= picks one.
// The API refuses what is not an admin's anyway; the page says so first.
type PlatformTab = "clusters" | "rules" | "teams" | "adoption" | "approvals";
const TABS: [PlatformTab, string][] = [
  ["clusters", "Clusters"],
  ["rules", "Rules"],
  ["teams", "Teams"],
  ["adoption", "Adoption"],
  ["approvals", "Approvals"],
];

export default function Platform() {
  const api = useApi();
  const asked = useSearchParams().get("tab");
  const tab = TABS.find(([t]) => t === asked)?.[0] ?? "clusters";
  const status = useQuery({ queryKey: ["status"], queryFn: () => api.auth.getStatus({}), staleTime: 5 * 60_000 });

  const header: ViewHeader = (cli, actions) => (
    <div className="flex flex-col gap-6">
      <PageHeader title="Platform" lead="The clusters, the rules, the teams and what they own, how Forge is used, and every production run that waits for an approval." cli={cli}>
        {actions}
      </PageHeader>
      <PageTabs label="Platform" tabs={TABS.map(([t, label]) => ({ label, href: `/platform?tab=${t}`, current: t === tab }))} />
    </div>
  );

  if (status.isPending) return <Loading what="your role" />;
  if (!status.data?.admin) {
    return (
      <>
        <PageHeader title="Platform" lead="The clusters, the rules and how Forge is used." />
        <Empty>Only Forge&apos;s admins work here. Your team&apos;s services and what needs you are on Home.</Empty>
      </>
    );
  }
  if (tab === "rules") return <RulesView key="rules" header={header} />;
  if (tab === "teams") return <OwnershipView key="teams" header={header} />;
  if (tab === "adoption") return <AdoptionView key="adoption" header={header} />;
  if (tab === "approvals") return <ApprovalsView key="approvals" header={header} />;
  return <ClustersView key="clusters" header={header} />;
}
