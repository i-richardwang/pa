// One frame round what is held, in every style (docs/contract.md, Frames): the surface that holds
// content draws its edge, and nothing in it draws another. A framed surface (a Section's card, a
// Card, a Table's rows) marks the element what it holds stands in, and a component that would draw
// a frame of its own (an Alert's edge, a Section's tray and card) draws its frameless form wherever
// it stands inside one, as each style draws it. What stands directly in a frame of rows is a row of
// it, whatever it is, and the style rules each from the one before it, so none draws a rule of its
// own there; a table's rows are the table's to rule. The mark is in the page itself, read by the
// style's sheets from what encloses a component, so the app passes nothing; and a popup, portalled
// to the end of the document, stands outside every frame, on ground of its own, whatever opened it.
//
// Each style's sheets set two variables from the mark, which an app's own box reads as theirs do:
// `--box-radius`, the radius a box that stays a box takes where it stands (an image, a chart's
// area, a block of code), the style's own on open ground and, inside a frame, concentric with its
// corner, `max(4px, the corner less how far in the box stands)`; and `--frame-inset`, how far in
// from the frame's edges what it holds stands, which a frameless form directly in the frame
// reaches back through to run out to them. What runs to a frame's corners takes the frame's own
// radius there (`border-radius: inherit`).

/** How what a framed surface holds stands in it: to its edges, as rows do (`rows`), or inside its padding (`inset`). */
export type FrameContent = 'rows' | 'inset'

/**
 * The mark a framed surface puts on the element what it holds stands in, which an app's own
 * surface puts on its own the same way, `<div {...frame('inset')}>`, setting `--frame-inset` to
 * its padding where it pads what it holds.
 */
export const frame = (content: FrameContent) => ({ 'data-frame': content }) as const
