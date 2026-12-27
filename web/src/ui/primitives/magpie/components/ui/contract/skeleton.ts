/**
 * Where content will be once it has loaded, held in the place and at the size it will take, so
 * nothing moves when it arrives. A placeholder has no size of its own: it is as large as what
 * it stands for, so `className` sizes it as well as placing it (a width, a height, a margin),
 * and how it is drawn (its ground, its corners, its motion, still for a reader who prefers less
 * motion) is the style's.
 *
 * It is hidden from assistive technology, which would find nothing in it to read. That content
 * is on its way is the caller's to say, once for the whole region rather than once for each
 * placeholder: `aria-busy` on the region it fills, and where the wait is long enough to be
 * noticed, a status that says so.
 */
export interface SkeletonProps {
  /** Its size and its place: the size of what it stands for. */
  className: string
}

declare module './components' {
  interface Contract {
    Skeleton: SkeletonProps
  }
}
