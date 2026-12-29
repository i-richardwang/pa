import { DuckDBInstance } from "@duckdb/node-api";
import { MAX_RESULT_ROWS } from "@pa/kernel/protocol";
import { RuntimeLifecycle } from "../platform/lifecycle.ts";
import { UnitOfWork } from "../storage/unit_of_work.ts";
import { AttributionService } from "./attribution_service.ts";
import { AuditService } from "./audit_service.ts";
import { CardAccess } from "./card_access.ts";
import { CatalogService } from "./catalog_service.ts";
import { DrilldownService } from "./drilldown.ts";
import { ExecutionGate } from "./execution.ts";
import { DEFAULT_RUN_TTL_MS, type KernelServiceOptions } from "./inputs.ts";
import { MetricService } from "./metric_service.ts";
import { PublicationManager } from "./publication_manager.ts";
import { QueryExecutionService } from "./query_service.ts";
import { RequestContexts } from "./request_context.ts";
import { KernelStore } from "./store.ts";
import { UnitRepository } from "./unit_repository.ts";
import { ViewService } from "./view_service.ts";

/** One semantic package served from one DuckDB instance: builds the services and wires them. */
export class KernelService {
  readonly lifecycle = new RuntimeLifecycle();
  private closing?: Promise<void>;
  readonly publications: PublicationManager;
  readonly audit: AuditService;
  readonly cards: CardAccess;
  readonly catalog: CatalogService;
  readonly metrics: MetricService;
  readonly queries: QueryExecutionService;
  readonly attributions: AttributionService;
  readonly views: ViewService;
  readonly drilldown: DrilldownService;
  /** Admission and time budgets of DuckDB work. */
  readonly gate: ExecutionGate;
  /** The transaction boundary of everything kernel services cache. */
  readonly work: UnitOfWork;
  /** How long a run stays readable after it was last served. */
  readonly runTtlMs: number;
  private readonly instance: DuckDBInstance;
  private constructor(options: KernelServiceOptions, instance: DuckDBInstance) {
    const now = options.now ?? (() => new Date());
    this.instance = instance;
    this.runTtlMs = options.runTtlMs ?? DEFAULT_RUN_TTL_MS;
    this.gate = new ExecutionGate(this.lifecycle, options);
    this.work = new UnitOfWork(options.db);
    this.publications = new PublicationManager(options, instance, this.lifecycle);
    const store = new KernelStore(options.db, now);
    const units = new UnitRepository(options.db, now, this.work);
    const contexts = new RequestContexts(this.publications, units);
    this.audit = new AuditService(store, now, this.lifecycle, options.authDb, {
      db: options.db,
      publications: this.publications,
    });
    this.cards = new CardAccess(store, this.publications, contexts, this.audit);
    const maxResultRows = options.maxResultRows ?? MAX_RESULT_ROWS;
    this.views = new ViewService(
      store,
      units,
      contexts,
      this.cards,
      this.publications,
      this.audit,
      this.work,
      instance,
      this.gate,
      maxResultRows,
    );
    this.metrics = new MetricService(
      store,
      units,
      contexts,
      this.cards,
      this.views,
      this.audit,
      instance,
      this.gate,
      this.work,
    );
    this.queries = new QueryExecutionService(
      store,
      contexts,
      this.cards,
      this.publications,
      this.audit,
      this.views,
      instance,
      this.gate,
      now,
      {
        runTtlMs: this.runTtlMs,
        maxResultRows,
      },
    );
    this.attributions = new AttributionService(
      store,
      this.cards,
      this.queries,
      this.audit,
      this.gate,
    );
    this.drilldown = new DrilldownService(this.cards, this.audit, instance, this.gate);
    this.catalog = new CatalogService(
      contexts,
      this.publications,
      units,
      this.cards,
      this.views,
      this.queries,
      this.gate,
    );
  }

  static async open(options: KernelServiceOptions): Promise<KernelService> {
    const instance = await DuckDBInstance.create(":memory:", {
      threads: String(options.threads ?? 2),
      ...(options.memoryLimit && { memory_limit: options.memoryLimit }),
    });
    const service = new KernelService(options, instance);
    try {
      await service.publications.ready();
      return service;
    } catch (error) {
      await service.close();
      throw error;
    }
  }

  close(): Promise<void> {
    const drained = this.lifecycle.drain();
    this.closing ??= drained.then(() => this.instance.closeSync());
    return this.closing;
  }
}
