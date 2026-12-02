"use client";

import { IconTrash } from "@tabler/icons-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteOrganization, type DeletionOutcome } from "@/actions/organizations";
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n/client";

type AuditChoice = "retain" | "erase";

/**
 * Deletes an organization for good. Three deliberate hurdles: the audit trail choice has NO default, the reason is required (it is kept
 * in the tombstone) and the slug has to be typed back. A big organization answers `deleting` after a while; the same button continues it.
 */
export function DeleteOrganizationDialog({ organizationId, slug }: { organizationId: string; slug: string }) {
  const { t } = useI18n();
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [audit, setAudit] = useState<AuditChoice | null>(null);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [unfinished, setUnfinished] = useState<DeletionOutcome | null>(null);

  const ready = audit !== null && reason.trim().length > 0 && confirm === slug && !pending;

  function submit() {
    if (!audit) return;
    startTransition(async () => {
      try {
        const result = await deleteOrganization({ organizationId, confirmSlug: confirm, reason: reason.trim(), audit });
        if (!result.ok) {
          toast.error(result.error);
        } else if (result.data.state === "deleted") {
          toast.success(t("orgDelete.deletedToast"));
          setOpen(false);
          router.push("/organizations");
        } else {
          // Out of time for this click: the work done so far is kept, pressing the button again continues.
          setUnfinished(result.data);
          toast.info(t("orgDelete.unfinishedTitle"));
        }
      } catch {
        toast.error(t("errors.requestFailed"));
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="destructive" size="sm" />}>
        <IconTrash /> {t("orgDelete.open")}
      </DialogTrigger>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("orgDelete.title")}</DialogTitle>
            <DialogDescription>{t("orgDelete.description")}</DialogDescription>
          </DialogHeader>

          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t("orgDelete.auditLabel")}</legend>
            <div role="radiogroup" aria-label={t("orgDelete.auditLabel")} className="grid gap-2 sm:grid-cols-2">
              {(["retain", "erase"] as const).map((value) => (
                <Button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={audit === value}
                  variant={audit === value ? "default" : "outline"}
                  className="h-auto flex-col items-start gap-1 whitespace-normal py-2 text-left"
                  onClick={() => setAudit(value)}
                >
                  <span>{t(`orgDelete.audit.${value}`)}</span>
                  <span className="text-xs font-normal opacity-80">{t(`orgDelete.audit.${value}Hint`)}</span>
                </Button>
              ))}
            </div>
            <FieldDescription>{t("orgDelete.auditHint")}</FieldDescription>
          </fieldset>

          <Field>
            <FieldLabel htmlFor="org-delete-reason">{t("orgDelete.reasonLabel")}</FieldLabel>
            <Input id="org-delete-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} required />
            <FieldDescription>{t("orgDelete.reasonHint")}</FieldDescription>
          </Field>

          <Field>
            <FieldLabel htmlFor="org-delete-confirm">{t("orgDelete.confirmLabel", { slug })}</FieldLabel>
            <Input id="org-delete-confirm" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="off" spellCheck={false} />
          </Field>

          {unfinished && (
            <Alert>
              <AlertTitle>{t("orgDelete.unfinishedTitle")}</AlertTitle>
              <AlertDescription>{t("orgDelete.unfinishedDescription", { count: unfinished.removed })}</AlertDescription>
            </Alert>
          )}

          <DialogFooter>
            <Button type="submit" variant="destructive" disabled={!ready}>
              {pending ? t("orgDelete.deleting") : unfinished ? t("orgDelete.continue") : t("orgDelete.confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
