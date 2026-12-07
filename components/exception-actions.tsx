"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { useApi } from "@/components/providers";
import { Addr, Button, ExternalButton } from "@/components/ui/button";
import { Dialog, DialogActions } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { ErrorNote, Facts, Panel, Section } from "@/components/ui/layout";
import { useToast } from "@/components/ui/toast";
import type { Service } from "@/gen/forge/v1/catalog_pb";

// An exception is for a team of one. GitHub never lets the author of a pull
// request approve it, and Forge's rules on a service's main ask for an
// approving review by someone of the team: the exception waives that review.
// For an infrastructure repo with production it also lets the team approve
// its own production runs. Asking for one, or for its end, opens a pull
// request in the deploy repo; the platform team merges it. The API decides
// who may ask (the service's team or an admin) and for which services.

export const EXCEPTION_ACTION = "approval.exception";

// useCanAskException says whether the caller may ask for or revoke the
// exception of a service ("services/{id}"). TestPermissions does not report
// this action unless asked for it by name.
export function useCanAskException(service: string): boolean {
  const api = useApi();
  const q = useQuery({
    queryKey: ["can", service, EXCEPTION_ACTION],
    queryFn: () => api.auth.testPermissions({ service, actions: [EXCEPTION_ACTION] }),
    staleTime: 5 * 60_000,
  });
  return q.data?.allowed.includes(EXCEPTION_ACTION) ?? false;
}

// runsNeedApproval says whether the service's production runs wait for an
// approval in Forge (an infrastructure repo with production), which its
// exception then lets its team give itself.
export function runsNeedApproval(s: Pick<Service, "infrastructure">): boolean {
  return !!s.infrastructure?.environments.includes("production");
}

// ExceptionDialog asks for an exception (revoke false) or for its revocation.
// runs says whether it also covers the service's production runs.
export function ExceptionDialog({
  service,
  team,
  revoke = false,
  runs = true,
  onClose,
}: {
  service: string;
  team: string;
  revoke?: boolean;
  runs?: boolean;
  onClose: () => void;
}) {
  const api = useApi();
  const queries = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [opened, setOpened] = useState("");
  const id = service.replace(/^services\//, "");
  const command = `forge approval exception ${revoke ? "revoke" : "request"} ${id}`;
  const title = revoke ? `Revoke the exception of ${id}` : `Ask for an exception for ${id}`;

  function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const call = revoke
      ? api.approvals.revokeException({ service, reason: reason.trim() })
      : api.approvals.requestException({ service, reason: reason.trim() });
    call.then(
      (r) => {
        void queries.invalidateQueries({ queryKey: ["exceptions"] });
        toast(revoke ? `Pull request opened to revoke the exception of ${id}` : `Pull request opened for an exception for ${id}`, command);
        setOpened(r.pullRequestUrl);
        setBusy(false);
      },
      (err: unknown) => {
        setError(err);
        setBusy(false);
      },
    );
  }

  if (opened) {
    return (
      <Dialog title="Pull request opened" onClose={onClose}>
        <div className="flex flex-col gap-4">
          <p className="text-fg-2">
            {revoke
              ? runs
                ? `Once the platform team merges it, someone else of team ${team} must approve the production runs of ${id} again, and its pull requests need an approving review again.`
                : `Once the platform team merges it, the pull requests of ${id} need an approving review by someone else of team ${team} again.`
              : runs
                ? `The exception holds once someone of the platform team approves and merges it. Until then, someone else of team ${team} approves the production runs of ${id}.`
                : `The exception holds once someone of the platform team approves and merges it. Then team ${team} merges its own pull requests in ${id}; until then they need someone else's approving review.`}
          </p>
          <ExternalButton href={opened}>Open the pull request</ExternalButton>
          <DialogActions>
            <Button kind="primary" onClick={onClose}>
              Done
            </Button>
          </DialogActions>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-fg-2">
          {revoke
            ? runs
              ? `Forge opens a pull request in the deploy repo that removes the exception. Once it is merged, team ${team} may no longer approve its own production runs of ${id}.`
              : `Forge opens a pull request in the deploy repo that removes the exception. Once it is merged, the pull requests of ${id} need an approving review by someone else of team ${team} again.`
            : runs
              ? `Forge refuses an approval from whoever pushed the commit or started the run. For a team of one, Forge opens a pull request in the deploy repo that lets team ${team} approve its own production runs of ${id} and merge its own pull requests there; the platform team decides whether to merge it.`
              : `Pull requests to the main branch of ${id} need an approving review by someone else of team ${team}, and GitHub never lets you approve your own. For a team of one, Forge opens a pull request in the deploy repo that lets team ${team} merge its own pull requests in ${id}, still with their checks; the platform team decides whether to merge it.`}
        </p>
        <Field id="exception-reason" label="Reason" hint={revoke ? "For the platform team and the audit log." : "Why the team needs it, for the platform team. Required."}>
          <input
            id="exception-reason"
            className={inputClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={revoke ? "a second person joined the team" : "I am the only one on the team"}
            required={!revoke}
          />
        </Field>
        {error ? <ErrorNote error={error} /> : null}
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button kind={revoke ? "danger" : "primary"} type="submit" disabled={busy || (!revoke && !reason.trim())}>
            {busy ? "Opening the pull request" : revoke ? "Revoke exception" : "Ask for exception"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// useException reads a service's exception and says where it stands: none, holding, or
// asked for and not in force (with the API's reason).
export function useException(s: Service) {
  const api = useApi();
  const exception = useQuery({
    queryKey: ["exceptions", s.name],
    queryFn: () => api.approvals.listExceptions({ service: s.name }).then((r) => r.exceptions[0] ?? null),
    retry: false,
  });
  const runs = runsNeedApproval(s);
  const text = exception.isPending
    ? "…"
    : exception.error
      ? "–"
      : !exception.data
        ? runs
          ? "None: who starts a production run may not approve it"
          : `None: pull requests need an approving review by someone else of team ${s.ownerTeam}`
        : exception.data.granted
          ? runs
            ? `The team approves its own runs (granted by ${exception.data.grantedBy})`
            : `The team merges its own pull requests (granted by ${exception.data.grantedBy})`
          : `Asked, not in force: ${exception.data.problem}`;
  return { exception, text, runs };
}

// ServiceException is the Exception part of a service's settings: where it
// stands, its pull request, and Ask or Revoke for whoever may. A Forge
// without exceptions answers the list with an error, and then nothing is
// offered; nor for a service without a repository.
export function ServiceException({ service: s }: { service: Service }) {
  const canAsk = useCanAskException(s.name);
  const [asking, setAsking] = useState(false);
  const { exception, text, runs } = useException(s);
  if (!s.repoUrl || exception.error) return null;
  const offer = canAsk && !exception.isPending;
  const pullRequest = exception.data?.pullRequestUrl ?? "";
  return (
    <Section title="Exception">
      <Panel>
        <div className="p-4">
          <p className="mb-3 text-fg-2">
            For a team of one: GitHub never lets you approve your own pull request, so without an exception nobody can merge.
            {runs ? " It also lets the team approve its own production runs." : null}
          </p>
          <Facts
            items={[
              ["Exception", text],
              ...(pullRequest ? ([["Its pull request", <Addr key="p" href={pullRequest} />]] as [string, ReactNode][]) : []),
            ]}
          />
        </div>
        {offer ? (
          <div className="border-t border-line px-4 py-3">
            <Button size="sm" onClick={() => setAsking(true)}>
              {exception.data ? "Revoke exception" : "Ask for an exception"}
            </Button>
          </div>
        ) : null}
      </Panel>
      {asking ? <ExceptionDialog service={s.name} team={s.ownerTeam} revoke={!!exception.data} runs={runs} onClose={() => setAsking(false)} /> : null}
    </Section>
  );
}
