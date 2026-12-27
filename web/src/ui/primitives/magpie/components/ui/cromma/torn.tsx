import { Children, Fragment } from 'react'

// Torn paper, what CrommaCode's cards are, drawn by styles/cromma/parts/torn.css: a sheet (`TORN`) torn
// across into pieces (`TORN_PIECE`), a tear between each and the next (`TornPieces`).

/** The sheet, whose children are its pieces, set in it by TornPieces. */
export const TORN = 'cromma-torn'

/** A piece of it, with what it holds. */
export const TORN_PIECE = 'cromma-torn-piece'

/** The pieces, top to bottom, each torn from the one before it; one there is nothing in leaves no tear. */
export function TornPieces({ children }: { children: React.ReactNode }) {
  return Children.toArray(children).map((piece, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a piece is its place on the sheet
    <Fragment key={index}>
      {index > 0 && <span aria-hidden="true" className="cromma-torn-tear" />}
      {piece}
    </Fragment>
  ))
}
