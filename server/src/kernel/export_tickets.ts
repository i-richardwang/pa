import { createHash, randomBytes } from "node:crypto";
import type { AuditChannel } from "../platform/audit.ts";

export const EXPORT_TICKET_TTL_MS = 10 * 60 * 1000;
/** Tickets held at once; the oldest makes room. */
const TICKET_LIMIT = 10_000;

/** What a ticket stands for: one download of a run as the user who asked for it. */
interface ExportTicket {
  userId: string;
  runId: string;
  /** Where the ticket was asked for, which the download's audit entry names. */
  channel: AuditChannel;
  expiresAt: number;
}

const digest = (ticket: string) => createHash("sha256").update(ticket).digest("hex");

/**
 * Download capabilities held in memory for as long as they are valid, by digest only. A ticket
 * grants nothing by itself: the download authorizes its user again.
 */
export class ExportTicketStore {
  private readonly tickets = new Map<string, ExportTicket>();
  private readonly limit: number;
  constructor(limit = TICKET_LIMIT) {
    this.limit = limit;
  }

  issue(grant: Omit<ExportTicket, "expiresAt">, now = Date.now()) {
    for (const [key, { expiresAt }] of this.tickets) if (expiresAt <= now) this.tickets.delete(key);
    while (this.tickets.size >= this.limit) this.tickets.delete(this.tickets.keys().next().value!);
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = now + EXPORT_TICKET_TTL_MS;
    this.tickets.set(digest(ticket), { ...grant, expiresAt });
    return { ticket, expiresAt };
  }

  /** Takes a ticket out for good and returns what it stood for while it is still valid. */
  consume(ticket: string, now = Date.now()): ExportTicket | undefined {
    const key = digest(ticket);
    const held = this.tickets.get(key);
    this.tickets.delete(key);
    return held && now < held.expiresAt ? held : undefined;
  }

  revokeUser(userId: string): void {
    for (const [key, held] of this.tickets) if (held.userId === userId) this.tickets.delete(key);
  }
}
