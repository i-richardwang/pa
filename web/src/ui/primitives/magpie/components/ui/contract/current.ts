// How a link in every style says it leads to the page in view (a NavLink, a PageLink, a PaneLink,
// a step of PaginationLinks): `aria-current="page"`, which a router's link sets itself and a
// plain `<a>` is told through `current`.

/** What a plain `<a>` takes to say it is the page in view: `aria-current="page"` while `current`, nothing else. */
export const currentPageProps = (current: boolean | undefined) => (current ? { 'aria-current': 'page' as const } : {})
