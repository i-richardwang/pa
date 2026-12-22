import type { BriefBlock, VerifiedNumberSpan } from "@pa/server/console-protocol";
import type { ReactElement, ReactNode } from "react";
import { cn } from "#/lib/cn";
import { TextMarkdown, type TextMark, Tooltip, TooltipPopup, TooltipTrigger } from "#/ui/index";
import { EvidenceBadge } from "./EvidenceBadge";
import { describeCell, useEvidenceLink } from "./evidence_link";

const UNVERIFIED = "该数值未在当前证据表投影中直接命中，请以卡片为准";

function VerifiedNumber({
  number: { evidence_id, cell },
  children,
}: {
  number: Extract<VerifiedNumberSpan, { status: "verified" }>;
  children: ReactNode;
}): ReactElement {
  const { hover, reveal, cardOf } = useEvidenceLink();
  const ref = { evidence_id, ...(cell && { cell }) };
  const card = cardOf(evidence_id);
  const place = cell && card && describeCell(card, cell);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-description={`已与证据 ${evidence_id} 核对`}
            className="pa-focus cursor-pointer rounded-sm underline decoration-positive/40 decoration-1 underline-offset-4 hover:bg-positive/8 hover:decoration-positive"
            data-number="verified"
            onBlur={() => hover(undefined)}
            onClick={(event) => reveal(ref, event.currentTarget)}
            onFocus={() => hover(ref)}
            onMouseEnter={() => hover(ref)}
            onMouseLeave={() => hover(undefined)}
            type="button"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{`${evidence_id}${place ? ` · ${place}` : " · 与卡片数值一致"}`}</TooltipPopup>
    </Tooltip>
  );
}

function UnverifiedNumber({ children }: { children: ReactNode }): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-description={UNVERIFIED}
            className="pa-focus cursor-help rounded-sm underline decoration-dotted decoration-trans-25 underline-offset-4"
            data-number="unverified"
            type="button"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{UNVERIFIED}</TooltipPopup>
    </Tooltip>
  );
}

/** A paragraph of the brief, each figure and citation in it tied to the card it came from. */
export function ProseBlock({
  block: { markdown, citations, numbers },
  className,
}: {
  block: Extract<BriefBlock, { kind: "prose" }>;
  className?: string;
}): ReactElement {
  const marks: TextMark[] = [
    ...numbers.map((number) => ({
      start: number.start,
      end: number.end,
      render: (text: ReactNode) =>
        number.status === "verified" ? (
          <VerifiedNumber number={number}>{text}</VerifiedNumber>
        ) : (
          <UnverifiedNumber>{text}</UnverifiedNumber>
        ),
    })),
    ...citations.map(({ evidence_id, offset }) => ({
      start: offset,
      end: offset,
      render: () => <EvidenceBadge evidenceId={evidence_id} />,
    })),
  ];
  return (
    <TextMarkdown
      allowExternalLinks={false}
      className={cn("text-xs leading-6", className)}
      marks={marks}
      md={markdown}
    />
  );
}
