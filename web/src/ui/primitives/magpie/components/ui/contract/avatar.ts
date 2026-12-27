// Someone, drawn small beside their name, in every style, on Base UI's Avatar. What is drawn
// is the style's, seeded by the name so that the same name always looks the same: one style
// writes letters of it, another draws a pattern from it; what the caller gives as `children`
// is drawn in its place. It stands beside the name, which is written out where it is shown, so
// it is hidden from assistive technology: read out, it would say the name twice, or say letters.

export interface AvatarProps {
  /**
   * Whom it stands for, as their name is written: what the style draws is seeded by it, the
   * same for the same name. It is not read out, the name being written beside it.
   */
  name: string
  /** Drawn in place of what the style draws from the name: their picture, the mark of their workspace. */
  children?: React.ReactNode | undefined
  /** Where it sits in a layout (a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Avatar: AvatarProps
  }
}
