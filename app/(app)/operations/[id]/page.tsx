"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { OperationLog } from "@/components/operation-log";
import { TextLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/layout";

// One operation, live until it ends.
export default function OperationPage() {
  const { id } = useParams<{ id: string }>();
  const queries = useQueryClient();
  return (
    <>
      <PageHeader title={id} mono lead="One long-running operation, live until it ends." cli={`forge op watch ${id}`} />
      <OperationLog
        key={id}
        name={`operations/${id}`}
        link={false}
        onDone={() => void queries.invalidateQueries({ queryKey: ["operations"] })}
      />
      <p>
        <TextLink href="/activity?view=running">Everything running now</TextLink>
      </p>
    </>
  );
}
