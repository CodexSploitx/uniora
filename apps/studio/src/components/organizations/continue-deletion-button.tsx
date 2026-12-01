"use client";

import { IconPlayerPlay } from "@tabler/icons-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { continueOrganizationDeletion } from "@/actions/organizations";
import { useAction } from "@/components/shared/use-action";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n/client";

/** Finishes a deletion left half way (a crash, a closed tab): safe to press again, it picks up where it stopped. */
export function ContinueDeletionButton({ organizationId }: { organizationId: string }) {
  const { t } = useI18n();
  const { pending, run } = useAction();
  const router = useRouter();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        run(() => continueOrganizationDeletion({ organizationId }), {
          success: t("orgDelete.progressToast"),
          onSuccess: (result) => {
            if (result.data.state === "deleting") toast.info(t("orgDelete.unfinishedTitle"));
            router.refresh();
          },
        })
      }
    >
      <IconPlayerPlay /> {t("orgDelete.continue")}
    </Button>
  );
}
