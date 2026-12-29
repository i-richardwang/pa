import { afterAll, beforeAll } from "bun:test";
import { defaultScheduler, notifyManager } from "@tanstack/react-query";

export { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";

// act 会排空微任务，默认定时器会把查询通知延后到断言之后。
beforeAll(() => notifyManager.setScheduler(queueMicrotask));
afterAll(() => notifyManager.setScheduler(defaultScheduler));
