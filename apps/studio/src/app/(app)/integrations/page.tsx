import { CatalogView } from "@/components/integrations/catalog-view";
import { getIntegrationCatalogPage } from "@/lib/queries";

const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

export default async function IntegrationsPage(props: PageProps<"/integrations">) {
  const searchParams = await props.searchParams;
  const scopesCursor = first(searchParams.safter);
  const eventsCursor = first(searchParams.eafter);
  const page = await getIntegrationCatalogPage({ scopesCursor, eventsCursor });
  const href = (params: Record<string, string>) => `/integrations?${new URLSearchParams(params).toString()}`;
  return (
    <CatalogView
      page={page}
      scopesNextHref={page.scopesNextCursor ? href({ ...(eventsCursor ? { eafter: eventsCursor } : {}), safter: page.scopesNextCursor }) : null}
      eventsNextHref={page.eventsNextCursor ? href({ ...(scopesCursor ? { safter: scopesCursor } : {}), eafter: page.eventsNextCursor }) : null}
    />
  );
}
