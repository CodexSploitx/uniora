import { IconArrowRight, IconPuzzle } from "@tabler/icons-react";
import Link from "next/link";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getT } from "@/i18n/server";
import type { IntegrationCatalogPage } from "@/lib/types";

/** The catalog the application declared, read only. */
export async function CatalogView({ page, scopesNextHref, eventsNextHref }: { page: IntegrationCatalogPage; scopesNextHref: string | null; eventsNextHref: string | null }) {
  const { t } = await getT();
  return (
    <>
      <PageHeader title={t("integrations.title")} description={t("integrations.description")} />
      {!page.available ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconPuzzle />
            </EmptyMedia>
            <EmptyTitle>{t("integrations.unavailableTitle")}</EmptyTitle>
            <EmptyDescription>{t("integrations.unavailableDescription")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid min-w-0 gap-6">
          <section className="grid min-w-0 gap-2">
            <h2 className="text-sm font-medium">{t("integrations.scopes")}</h2>
            {page.scopes.length === 0 ? (
              <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{t("integrations.scopesEmpty")}</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("integrations.colScope")}</TableHead>
                      <TableHead>{t("integrations.colDescription")}</TableHead>
                      <TableHead>{t("integrations.colImplies")}</TableHead>
                      <TableHead>{t("integrations.colCeiling")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {page.scopes.map((scope) => (
                      <TableRow key={scope.key} className={scope.retired ? "opacity-60" : undefined}>
                        <TableCell>
                          <div className="font-mono text-sm">{scope.key}</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {scope.group && <Badge variant="outline">{scope.group}</Badge>}
                            {scope.sensitive && <Badge variant="warning-light">{t("integrations.sensitive")}</Badge>}
                            {scope.retired && <Badge variant="secondary">{t("integrations.retired")}</Badge>}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-80 text-sm text-muted-foreground">{scope.description}</TableCell>
                        <TableCell className="max-w-56">
                          <div className="flex flex-wrap gap-1">
                            {scope.implies.map((implied) => (
                              <Badge key={implied} variant="outline" className="font-mono">
                                {implied}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">{scope.requiresPermission ?? ""}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {scopesNextHref && (
              <div className="flex justify-center">
                <Button variant="outline" render={<Link href={scopesNextHref} />}>
                  {t("integrations.loadMore")} <IconArrowRight />
                </Button>
              </div>
            )}
          </section>

          <section className="grid min-w-0 gap-2">
            <h2 className="text-sm font-medium">{t("integrations.events")}</h2>
            {page.events.length === 0 ? (
              <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{t("integrations.eventsEmpty")}</p>
            ) : (
              <div className="overflow-x-auto rounded-xl border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("integrations.colEvent")}</TableHead>
                      <TableHead>{t("integrations.colDescription")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {page.events.map((event) => (
                      <TableRow key={event.type} className={event.retired ? "opacity-60" : undefined}>
                        <TableCell>
                          <div className="font-mono text-sm">{event.type}</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {event.group && <Badge variant="outline">{event.group}</Badge>}
                            {event.retired && <Badge variant="secondary">{t("integrations.retired")}</Badge>}
                          </div>
                        </TableCell>
                        <TableCell className="max-w-96 text-sm text-muted-foreground">{event.description}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {eventsNextHref && (
              <div className="flex justify-center">
                <Button variant="outline" render={<Link href={eventsNextHref} />}>
                  {t("integrations.loadMore")} <IconArrowRight />
                </Button>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
