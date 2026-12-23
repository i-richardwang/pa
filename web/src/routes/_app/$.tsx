import { createFileRoute, notFound } from "@tanstack/react-router";
import { PageNotFound } from "#/ui/index";

/** An address that names no page keeps the shell, so that the reader can go on from here. */
export const Route = createFileRoute("/_app/$")({
  loader: () => {
    throw notFound();
  },
  notFoundComponent: PageNotFound,
});
