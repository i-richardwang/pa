import type { ReactElement } from "react";
import { cleanup, render } from "../../../web/tests/result_dom.ts";

export { act, cleanup, fireEvent, render } from "../../../web/tests/result_dom.ts";

// happy-dom 不计算布局，给图表挂载容器提供可测量的视口。
Object.defineProperties(HTMLDivElement.prototype, {
  clientWidth: { configurable: true, get: () => 640 },
  clientHeight: { configurable: true, get: () => 320 },
});

export function renderHtml(element: ReactElement): string {
  const { container } = render(element);
  const html = container.innerHTML;
  cleanup();
  return html;
}
