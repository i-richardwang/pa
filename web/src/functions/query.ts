import { name, queryInput } from "@pa/semantic";
import { inspectInput, queryHistoryFilter } from "@pa/server/services";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { access } from "./access";
import { validate } from "./inputs";

const byRun = z.strictObject({ runId: name });
export const runQueryFn = createServerFn({ method: "POST" })
  .validator(validate(queryInput))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.query.runQuery(principal, data.query, data.presentation, data.org_filter);
  });

export const listQueryRunsFn = createServerFn({ method: "GET" })
  .validator(validate(queryHistoryFilter.optional()))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.query.listQueryRuns(principal, data);
  });

export const getQueryRunFn = createServerFn({ method: "GET" })
  .validator(validate(byRun))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.query.getRunForDisplay(principal, data.runId);
  });

export const inspectRecordsFn = createServerFn({ method: "POST" })
  .validator(validate(inspectInput))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.query.inspectRecords(principal, data);
  });

export const createExportTicketFn = createServerFn({ method: "POST" })
  .validator(validate(byRun))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    const created = services.query.createExportTicket(principal, { run_id: data.runId });
    const url = new URL(created.download_url).pathname;
    return { ticket: url.slice("/export/".length), url };
  });
