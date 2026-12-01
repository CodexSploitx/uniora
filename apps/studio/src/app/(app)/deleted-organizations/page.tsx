import { IconArrowRight, IconTrash } from "@tabler/icons-react";
import Link from "next/link";
import { ContinueDeletionButton } from "@/components/organizations/continue-deletion-button";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getT } from "@/i18n/server";
import { formatDate } from "@/lib/format";
import { getDeletedOrganizationsPage } from "@/lib/queries";
import { isReadOnly } from "@/lib/session";

export default async function DeletedOrganizationsPage(props: PageProps<"/deleted-organizations">) {
  const searchParams = await props.searchParams;
  const after = Array.isArray(searchParams.after) ? searchParams.after[0] : searchParams.after;
  const page = await getDeletedOrganizationsPage({ cursor: after });
  const { t, locale } = await getT();
  const readOnly = isReadOnly();
  const empty = page.deleted.length === 0 && page.inProgress.length === 0;

  return (
    <>
      <PageHeader
        title={t("orgDelete.pageTitle")}
        description={t("orgDelete.pageDescription")}
        crumbs={[{ label: t("nav.organizations"), href: "/organizations" }, { label: t("orgDelete.pageTitle") }]}
      />

      {empty ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconTrash />
            </EmptyMedia>
            <EmptyTitle>{t("orgDelete.emptyTitle")}</EmptyTitle>
            <EmptyDescription>{t("orgDelete.emptyDescription")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          {page.inProgress.length > 0 && (
            <section className="grid gap-2">
              <h2 className="font-heading text-sm font-semibold">{t("orgDelete.inProgress")}</h2>
              <div className="rounded-xl border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("orgDelete.col.organization")}</TableHead>
                      <TableHead>{t("orgDelete.col.requestedBy")}</TableHead>
                      <TableHead>{t("orgDelete.col.reason")}</TableHead>
                      <TableHead>{t("orgDelete.col.audit")}</TableHead>
                      <TableHead className="text-right">{t("orgDelete.col.removed")}</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {page.inProgress.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="font-mono text-xs">{row.id}</TableCell>
                        <TableCell className="text-xs">
                          {row.requestedBy}
                          <div className="text-muted-foreground">{formatDate(row.requestedAt, locale)}</div>
                        </TableCell>
                        <TableCell className="max-w-64 truncate" title={row.reason}>
                          {row.reason}
                        </TableCell>
                        <TableCell>
                          <Badge variant="warning-light">{t(`orgDelete.audit.${row.audit}`)}</Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{row.removed}</TableCell>
                        <TableCell className="text-right">{!readOnly && <ContinueDeletionButton organizationId={row.id} />}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>
          )}

          {page.deleted.length > 0 && (
            <section className="grid gap-2">
              <h2 className="font-heading text-sm font-semibold">{t("orgDelete.deleted")}</h2>
              <div className="rounded-xl border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("orgDelete.col.organization")}</TableHead>
                      <TableHead>{t("orgDelete.col.deletedAt")}</TableHead>
                      <TableHead>{t("orgDelete.col.deletedBy")}</TableHead>
                      <TableHead>{t("orgDelete.col.reason")}</TableHead>
                      <TableHead>{t("orgDelete.col.audit")}</TableHead>
                      <TableHead className="text-right">{t("orgDelete.col.removed")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {page.deleted.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="font-mono text-xs">{row.id}</TableCell>
                        <TableCell className="text-xs">{formatDate(row.deletedAt, locale)}</TableCell>
                        <TableCell className="text-xs">{row.deletedBy}</TableCell>
                        <TableCell className="max-w-64 truncate" title={row.reason}>
                          {row.reason}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{t(`orgDelete.audit.${row.audit}`)}</Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{row.removed}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <p className="text-xs text-muted-foreground">{t("orgDelete.tombstoneNote")}</p>
            </section>
          )}

          {page.nextCursor && (
            <div className="flex justify-center">
              <Button variant="outline" render={<Link href={`/deleted-organizations?after=${encodeURIComponent(page.nextCursor)}`} />}>
                {t("orgs.loadMore")} <IconArrowRight />
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
