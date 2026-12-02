import { IconArrowRight, IconPuzzle } from "@tabler/icons-react";
import Link from "next/link";
import { Badge } from "@/components/reui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getT } from "@/i18n/server";
import { formatDate } from "@/lib/format";
import type { OrgIntegrationsPage } from "@/lib/types";

const KEY_VARIANT = { active: "success-light", expired: "warning-light", revoked: "destructive-light" } as const;

/**
 * The API keys and the webhook endpoints of one organization, for the operator: read only. A key shows its hint (never the secret) and an
 * endpoint only its host, because the URL can carry a secret in its path.
 */
export async function OrgIntegrationsTab({ page, keysNextHref, endpointsNextHref }: { page: OrgIntegrationsPage; keysNextHref: string | null; endpointsNextHref: string | null }) {
  const { t, locale } = await getT();
  if (!page.available) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <IconPuzzle />
          </EmptyMedia>
          <EmptyTitle>{t("integrations.unavailableTitle")}</EmptyTitle>
          <EmptyDescription>{t("integrations.unavailableDescription")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const keyState = { active: t("integrations.keyActive"), expired: t("integrations.keyExpired"), revoked: t("integrations.keyRevoked") };
  return (
    <div className="grid min-w-0 gap-6">
      <p className="text-xs text-muted-foreground">{t("integrations.readOnlyNote")}</p>

      <section className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-medium">{t("integrations.keysTitle")}</h2>
          <span className="text-xs text-muted-foreground">{t("integrations.keysSummary", { active: page.activeKeys })}</span>
        </div>
        {page.keys.length === 0 ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{t("integrations.keysEmpty")}</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("integrations.colKey")}</TableHead>
                  <TableHead>{t("integrations.colScopes")}</TableHead>
                  <TableHead>{t("integrations.colState")}</TableHead>
                  <TableHead>{t("integrations.colLastUsed")}</TableHead>
                  <TableHead>{t("integrations.colCreated")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.keys.map((key) => (
                  <TableRow key={key.id}>
                    <TableCell className="max-w-56">
                      <div className="truncate font-medium">{key.name}</div>
                      <div className="font-mono text-xs text-muted-foreground">…{key.hint}</div>
                    </TableCell>
                    <TableCell className="max-w-72">
                      <div className="flex flex-wrap gap-1">
                        {key.scopes.map((scope) => (
                          <Badge key={scope} variant="outline" className="font-mono">
                            {scope}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={KEY_VARIANT[key.state]}>{keyState[key.state]}</Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{key.lastUsedAt ? formatDate(key.lastUsedAt, locale) : t("integrations.neverUsed")}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {formatDate(key.createdAt, locale)}
                      <div className="truncate text-xs">{key.createdBy.subject}</div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {keysNextHref && (
          <div className="flex justify-center">
            <Button variant="outline" render={<Link href={keysNextHref} />}>
              {t("integrations.loadMore")} <IconArrowRight />
            </Button>
          </div>
        )}
      </section>

      <section className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-medium">{t("integrations.endpointsTitle")}</h2>
          <span className="text-xs text-muted-foreground">{t("integrations.endpointsSummary", { count: page.endpointsTotal })}</span>
        </div>
        {page.endpoints.length === 0 ? (
          <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">{t("integrations.endpointsEmpty")}</p>
        ) : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("integrations.colEndpoint")}</TableHead>
                  <TableHead>{t("integrations.colListensTo")}</TableHead>
                  <TableHead>{t("integrations.colState")}</TableHead>
                  <TableHead>{t("integrations.colDeliveries")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.endpoints.map((endpoint) => (
                  <TableRow key={endpoint.id}>
                    <TableCell className="max-w-56">
                      <div className="truncate font-medium">{endpoint.host}</div>
                      {endpoint.description && <div className="truncate text-xs text-muted-foreground">{endpoint.description}</div>}
                    </TableCell>
                    <TableCell className="max-w-72">
                      <div className="flex flex-wrap gap-1">
                        {endpoint.events.map((event) => (
                          <Badge key={event} variant="outline" className="font-mono">
                            {event}
                          </Badge>
                        ))}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={endpoint.status === "enabled" ? "success-light" : "warning-light"}>{endpoint.status === "enabled" ? t("integrations.endpointEnabled") : t("integrations.endpointDisabled")}</Badge>
                      {endpoint.disabledReason && <div className="mt-1 text-xs text-muted-foreground">{endpoint.disabledReason}</div>}
                      {endpoint.consecutiveFailures > 0 && <div className="mt-1 text-xs text-muted-foreground">{t("integrations.failuresInARow", { count: endpoint.consecutiveFailures })}</div>}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{t("integrations.deliveriesSummary", { pending: endpoint.pending, dead: endpoint.dead })}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {endpointsNextHref && (
          <div className="flex justify-center">
            <Button variant="outline" render={<Link href={endpointsNextHref} />}>
              {t("integrations.loadMore")} <IconArrowRight />
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
