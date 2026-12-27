// Block margins never collapse in an editor grid. Use only leading space in both renderers.
export const proseType = [
  "break-words text-primary text-body leading-[1.7]",
  "[&>*]:mb-0 [&>:first-child]:mt-0 [&>*+*]:mt-2 [&>*+:is(h3,h4,h5,h6)]:mt-5",
  "[&>:is(h3,h4,h5,h6)]:scroll-mt-6 [&>:is(h3,h4,h5,h6)]:text-balance",
  "[&>h3]:font-medium [&>h3]:text-2xl [&>h3]:leading-snug",
  "[&>h4]:font-semibold [&>h4]:text-xl [&>h4]:leading-snug",
  "[&>h5]:font-medium [&>h5]:text-base",
  "[&>h6]:font-medium [&>h6]:text-sm",
  "[&>p]:text-[15px] [&>p]:leading-7 [&>p]:text-pretty",
  "[&>ul]:text-sm [&>ul]:leading-6 [&>ol]:text-sm [&>ol]:leading-6",
  "[&>:is(ul,ol)_li]:my-0.5 [&>:is(ul,ol)_li]:pl-0.5 [&>:is(ul,ol)_li]:marker:text-tertiary [&>:is(ul,ol)_li_:is(ul,ol)]:my-0",
  "[&>blockquote:empty]:min-h-7",
].join(" ");
