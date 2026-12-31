import { render as mount } from "@testing-library/react";
import type { ReactElement } from "react";
import { ResultSurface } from "../src/ui/results";

export { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react";

/** Use both production roots' search, progress and accessible names in card tests. */
export const render = (element: ReactElement) => mount(element, { wrapper: ResultSurface });
