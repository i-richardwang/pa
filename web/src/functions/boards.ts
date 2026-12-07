import { createServerFn } from "@tanstack/react-start";
import {
  name,
  queryOverrides,
  boardCreate,
  boardPatchInputDto,
  reportPublicationConsent,
} from "@pa/semantic";
import { access } from "./access";
import { byId, byRevision, listAssets, validate } from "./inputs";

export const listBoardsFn = createServerFn({ method: "GET" })
  .validator(validate(listAssets))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.boards.list(principal, data);
  });

export const getBoardFn = createServerFn({ method: "GET" })
  .validator(validate(byId))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.boards.get(principal, data.id);
  });

export const createBoardFn = createServerFn({ method: "POST" })
  .validator(validate(boardCreate))
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.boards.create(principal, data);
  });

export const updateBoardFn = createServerFn({ method: "POST" })
  .validator(validate(boardPatchInputDto.extend({ id: name })))
  .handler(async ({ data: { id, if_revision, ...patch } }) => {
    const { services, principal } = await access("analyst");
    return services.boards.update(principal, id, patch, if_revision);
  });

export const archiveBoardFn = createServerFn({ method: "POST" })
  .validator(validate(byRevision))
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.boards.archive(principal, data.id, data.if_revision);
  });

export const restoreBoardFn = createServerFn({ method: "POST" })
  .validator(
    validate(
      byRevision.extend({
        publish_private_reports: reportPublicationConsent.array().max(200).optional(),
      }),
    ),
  )
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.boards.restore(principal, data.id, data.if_revision, {
      publish_private_reports: data.publish_private_reports,
    });
  });

export const addReportToBoardFn = createServerFn({ method: "POST" })
  .validator(
    validate(
      byRevision.extend({
        report_id: name,
        publish_private_reports: reportPublicationConsent.array().max(200).optional(),
      }),
    ),
  )
  .handler(async ({ data }) => {
    const { services, principal } = await access("analyst");
    return services.boards.addReport(principal, data.id, data.report_id, data.if_revision, {
      publish_private_reports: data.publish_private_reports,
    });
  });

export const runBoardTileFn = createServerFn({ method: "POST" })
  .validator(validate(queryOverrides.extend({ board_id: name, report_id: name })))
  .handler(async ({ data: { board_id, report_id, ...filters } }) => {
    const { services, principal, signal } = await access();
    return services.boards.runTile(principal, board_id, report_id, filters, signal);
  });
