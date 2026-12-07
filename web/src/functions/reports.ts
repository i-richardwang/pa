import { createServerFn } from "@tanstack/react-start";
import { name, revision, queryOverrides, reportCreate, reportPatchInputDto } from "@pa/semantic";
import { access } from "./access";
import { byId, byRevision, listAssets, validate } from "./inputs";

export const listReportsFn = createServerFn({ method: "GET" })
  .validator(validate(listAssets))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.reports.list(principal, data);
  });

export const getReportFn = createServerFn({ method: "GET" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.reports.get(principal, data.id);
  });

export const createReportFn = createServerFn({ method: "POST" })
  .validator(validate(reportCreate))
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.reports.create(principal, data);
  });

export const updateReportFn = createServerFn({ method: "POST" })
  .validator(validate(reportPatchInputDto.extend({ id: name })))
  .handler(async ({ data: { id, if_revision, ...patch } }) => {
    const { services, principal } = await access("analyst");
    return services.reports.update(principal, id, patch, if_revision);
  });

export const archiveReportFn = createServerFn({ method: "POST" })
  .validator(validate(byRevision))
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.reports.archive(principal, data.id, data.if_revision);
  });

export const restoreReportFn = createServerFn({ method: "POST" })
  .validator(validate(byRevision))
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.reports.restore(principal, data.id, data.if_revision);
  });

export const listReportVersionsFn = createServerFn({ method: "GET" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.reports.listRevisions(principal, data.id);
  });

export const restoreReportVersionFn = createServerFn({ method: "POST" })
  .validator(validate(byRevision.extend({ revision })))
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.reports.restoreRevision(principal, data.id, data.revision, data.if_revision);
  });

export const runReportFn = createServerFn({ method: "POST" })
  .validator(validate(queryOverrides.extend({ id: name })))
  .handler(async ({ data: { id, ...filters } }) => {
    const { services, principal, signal } = await access();
    return services.reports.run(principal, id, filters, signal);
  });
