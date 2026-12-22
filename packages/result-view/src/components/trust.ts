import { TRUST_BADGE_LABEL, type TrustBadge } from "@pa/kernel/protocol";
export const TRUST: Record<TrustBadge, { label: string; dot: string; tone: string }> = {
  certified: { label: TRUST_BADGE_LABEL.certified, dot: "bg-positive", tone: "text-primary" },
  derived: { label: TRUST_BADGE_LABEL.derived, dot: "bg-blue-base", tone: "text-blue-strong" },
  draft: { label: TRUST_BADGE_LABEL.draft, dot: "bg-yellow-base", tone: "text-yellow-strong" },
};
