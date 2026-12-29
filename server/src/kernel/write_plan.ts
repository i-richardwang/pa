import { createHash } from "node:crypto";
import { canonical } from "@pa/kernel/protocol";
import { z } from "zod";
import type { Principal } from "../platform/principal.ts";
import type { EditableField, ProposalEffect, WriteChange } from "../protocol/agent.ts";
import type { UnitOfWork } from "../storage/unit_of_work.ts";
import type { Audited, AuditedAction, AuditService } from "./audit_service.ts";
import { kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";

type WriteKind = WriteChange["kind"];
type Unsealed<C> = C extends unknown
  ? Omit<C, "kind" | "digest" | "effect" | "title" | "editable">
  : never;
/** What a change of one kind tells besides its wording and its digest. */
type Details<K extends WriteKind> = Unsealed<Extract<WriteChange, { kind: K }>>;

/** What a write calls the thing it creates: the only part whoever approves it may still change. */
export interface Wording {
  readonly title: string;
  readonly description?: string;
}

/**
 * State a write was planned on, and how it reads now. Planning takes time and the state is anyone's
 * to change meanwhile, so a guard cannot be stated without the means to look at it again.
 */
export interface Guard<V = unknown> {
  readonly planned: V;
  /** Read inside the transaction that stores the write; may refuse for a reason of its own. */
  now(): V;
}

/** What a stored write leaves: its audit entry, and its outcome, read once it is committed. */
interface Stored<T> {
  value(): T | Promise<T>;
  readonly audit?: Audited<T>["audit"];
}

/** A write before it is sealed. `B` is what it stores, down to the values. */
interface WriteSpec<T, B, K extends WriteKind = WriteKind> {
  readonly kind: K;
  readonly effect: ProposalEffect;
  /** Everything the write stores besides its wording and the ids it makes up when it runs. */
  readonly base: B;
  /** The state it was planned on. It stores none of this, and is another write on another state. */
  readonly guards: readonly Guard[];
  readonly wording: Wording;
  readonly editable: readonly EditableField[];
  /** `base` with each figure that is measured anew at every plan cut to the digits that repeat. */
  settled?(base: B): B;
  /** Tells the write under `wording` from what was resolved already; reads nothing. */
  describe(wording: Wording): Details<K>;
  /** Runs in one transaction with the second look at `guards`, so it cannot wait for anything. */
  store(base: B, wording: Wording): Stored<T>;
}

/**
 * A write resolved in full before anything changes, under the caller's own permissions and every
 * rule its execution is held to. What is stored is `base` under `wording`, so both digests follow
 * from the values themselves and none of them can be left out of what was approved.
 */
export interface Plan<T, B = unknown> extends WriteSpec<T, B> {
  /** Covers `kind`, `base` and `guards`. Rewording leaves it as it is. */
  readonly baseDigest: string;
  /** Covers `baseDigest` and `wording`, and is the digest `change` carries. */
  readonly planDigest: string;
  readonly change: WriteChange;
}

const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const baseDigestOf = <T, B>(spec: WriteSpec<T, B>) =>
  hash([spec.kind, spec.settled?.(spec.base) ?? spec.base, spec.guards.map((g) => g.planned)]);
/** Whether every guard still reads as it did when `spec` was planned. */
const stands = <T, B>({ guards }: WriteSpec<T, B>) =>
  hash(guards.map((g) => g.now())) === hash(guards.map((g) => g.planned));
const planDigestOf = (baseDigest: string, wording: Wording) => hash([baseDigest, wording]);

function sealed<T, B>(
  spec: WriteSpec<T, B>,
  baseDigest: string,
  { title, description }: Wording,
): Plan<T, B> {
  const wording = { title, ...(description?.trim() && { description: description.trim() }) };
  const planDigest = planDigestOf(baseDigest, wording);
  const { kind, effect, editable } = spec;
  const change = { kind, digest: planDigest, effect, title, editable, ...spec.describe(wording) };
  return { ...spec, wording, baseDigest, planDigest, change: change as unknown as WriteChange };
}

export function planWrite<T, B, K extends WriteKind>(spec: WriteSpec<T, B, K>): Plan<T, B> {
  // From here on `kind` and `describe` travel together, so the pairing `K` checked still holds.
  const write = spec as unknown as WriteSpec<T, B>;
  return sealed(write, baseDigestOf(write), write.wording);
}

const WORDING = {
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000),
} satisfies Record<EditableField, z.ZodType>;

/**
 * `plan` under other words. Nothing is read or resolved again: `base` is the same value and
 * `baseDigest` the same digest, and only fields the plan lists as editable may be given.
 */
export function reword<T, B>(
  plan: Plan<T, B>,
  overrides: Readonly<Record<string, unknown>>,
): Plan<T, B> {
  if (!Object.keys(overrides).every((field) => plan.editable.some((e) => e === field)))
    throw kernelErrors.validation("只能修改提案的标题或说明");
  const words = z.strictObject(WORDING).partial().parse(overrides);
  return sealed(plan, plan.baseDigest, { ...plan.wording, ...words });
}

/**
 * Stores what `plan` holds. One that no longer is what its digests were taken of is refused, and so
 * is one whose guards moved: they are read again under the write lock, so nothing comes between.
 */
export async function store<T>(
  plan: Plan<T>,
  work: UnitOfWork,
  signal?: AbortSignal,
): Promise<Audited<T>> {
  const { base, wording, baseDigest, planDigest } = plan;
  signal?.throwIfAborted();
  if (baseDigestOf(plan) !== baseDigest || planDigestOf(baseDigest, wording) !== planDigest)
    throw planMoved();
  const { value, audit } = work.atomic(() => {
    signal?.throwIfAborted();
    if (!stands(plan)) throw planMoved();
    return plan.store(base, wording);
  });
  return { value: await value(), ...(audit && { audit }) };
}

/** A write its caller asked for: how it is planned, and the audit entry carrying it out leaves. */
export interface WriteRequest<T> {
  readonly entry: AuditedAction;
  plan(envelope: ExecutionEnvelope): Promise<Plan<T>>;
}

/** Plans a write and carries it out under one audit entry, unless it is not the one `expected`. */
export function commitWrite<T>(
  { audit, work }: { readonly audit: AuditService; readonly work: UnitOfWork },
  principal: Principal,
  envelope: ExecutionEnvelope,
  { entry, plan }: WriteRequest<T>,
  expected?: string,
): Promise<T> {
  return audit.audited(principal, envelope, entry, async () => {
    envelope.signal?.throwIfAborted();
    const planned = await plan(envelope);
    envelope.signal?.throwIfAborted();
    requireDigest(planned, expected);
    return store(planned, work, envelope.signal);
  });
}

/** What every tool that writes also takes: a look at the change first, then a hold on it. */
export const WRITE_CONTROLS = {
  dry_run: z.boolean().optional().describe("预演开关：true 时仅返回待写入摘要与 digest，不落库"),
  expect_digest: z
    .string()
    .optional()
    .describe(
      "安全校验：填入预演（dry_run）或确认拦截（CONFIRMATION_REQUIRED）返回的 change.digest，状态变化时拒绝执行",
    ),
};
export type WriteControls = { dry_run?: boolean; expect_digest?: string };

const planMoved = () =>
  kernelErrors.conflict(
    "状态已变化，请确认最新内容后再提交",
    "目标对象或依赖数据已变化：如使用了 expect_digest，请重新传 dry_run: true 获取最新摘要与 digest 后再提交；看板修订请先重读原件。",
  );

/** Refuses a write that is no longer the one its caller reviewed. */
export function requireDigest({ planDigest }: Plan<unknown>, expected?: string): void {
  if (expected !== undefined && expected !== planDigest) throw planMoved();
}
