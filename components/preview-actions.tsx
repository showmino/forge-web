"use client";

import { usePermissions } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import type { Environment } from "@/gen/forge/v1/environment_pb";
import { environmentId, serviceId } from "@/lib/api";

// PreviewActions are the buttons of one preview, as its service allows them:
// extend its time, or destroy it. The page around opens the dialogs.
export function PreviewActions({
  environment,
  onExtend,
  onDestroy,
}: {
  environment: Environment;
  onExtend: (e: Environment) => void;
  onDestroy: (e: Environment) => void;
}) {
  const { can } = usePermissions(serviceId(environment.service));
  const id = environmentId(environment.name);
  return (
    <>
      {can("environment.extend") ? (
        <Button kind="quiet" size="sm" onClick={() => onExtend(environment)} aria-label={`Extend ${id}`}>
          Extend
        </Button>
      ) : null}
      {can("environment.destroy") ? (
        <Button kind="quiet" size="sm" onClick={() => onDestroy(environment)} aria-label={`Destroy ${id}`}>
          Destroy
        </Button>
      ) : null}
    </>
  );
}
