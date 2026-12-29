import { ClientOnly, createFileRoute, notFound } from "@tanstack/react-router";
import { lazy } from "react";
import { PageNotFound } from "#/ui/index";

const Gallery = import.meta.env.DEV ? lazy(() => import("#/shared/UiGallery")) : null;

/** An address that names no page keeps the shell, so that the reader can go on from here. */
export const Route = createFileRoute("/_app/$")({
  component: () =>
    Gallery ? (
      <ClientOnly>
        <Gallery />
      </ClientOnly>
    ) : (
      <PageNotFound />
    ),
  loader: ({ params }) => {
    if (import.meta.env.DEV && params._splat === "ui-gallery") return null;
    throw notFound();
  },
  notFoundComponent: PageNotFound,
});
