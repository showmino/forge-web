"use client";

import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useApi } from "@/components/providers";
import { PageHeader, type ViewHeader } from "@/components/ui/layout";
import { PageTabs } from "@/components/ui/portal";
import { AuditView } from "@/components/views/audit";
import { DeploymentsView } from "@/components/views/deployments";
import { OperationsView } from "@/components/views/operations";

// Activity: everything that ran or changed in Forge, in one place. Running is
// the work in progress (operations), Deploys every deploy, promotion and
// rollback of the last 7 days, Everything the audit log. ?view= picks one, so
// a link can open the view it means; ?service= filters Everything.
type ActivityView = "running" | "deploys" | "everything";
const VIEWS: [ActivityView, string][] = [
  ["running", "Running"],
  ["deploys", "Deploys"],
  ["everything", "Everything"],
];

export default function Activity() {
  const api = useApi();
  const asked = useSearchParams().get("view");
  const view = VIEWS.find(([v]) => v === asked)?.[0] ?? "deploys";
  // The same query the Running view and Home use, so the count costs nothing more.
  const running = useQuery({
    queryKey: ["operations", "running"],
    queryFn: () => api.operations.listOperations({ running: true }).then((r) => r.operations),
    refetchInterval: 5_000,
  });

  const header: ViewHeader = (cli, actions) => (
    <div className="flex flex-col gap-6">
      <PageHeader title="Activity" lead="What is running, every deploy, and everything anyone changed in Forge, newest first." cli={cli}>
        {actions}
      </PageHeader>
      <PageTabs
        label="Activity"
        tabs={VIEWS.map(([v, label]) => ({
          label,
          href: `/activity?view=${v}`,
          current: v === view,
          count: v === "running" && running.data?.length ? running.data.length : undefined,
        }))}
      />
    </div>
  );

  // A view keeps its filters while it is open and starts afresh when picked again.
  if (view === "running") return <OperationsView key="running" header={header} />;
  if (view === "everything") return <AuditView key="everything" header={header} />;
  return <DeploymentsView key="deploys" header={header} />;
}
