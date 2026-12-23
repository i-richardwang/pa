import type { BriefBlock, VerifiedNumberSpan } from "@pa/server/console-protocol";
import type { ReactElement, ReactNode } from "react";
import {
  Explained,
  TextMarkdown,
  type TextMark,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { EvidenceBadge } from "./EvidenceBadge";
import { describeCell, useEvidenceLink } from "./evidence_link";

const UNVERIFIED = "这个数字没有在引用的卡片里直接找到，请以卡片为准";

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
            className="pa-focus cursor-pointer rounded-sm underline decoration-1 decoration-trans-10 underline-offset-[5px] transition-colors hover:bg-blue-weaker hover:text-blue-strong hover:decoration-transparent"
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
    <Explained
      className="decoration-yellow-base underline-offset-[5px]"
      data-number="unverified"
      reason={UNVERIFIED}
    >
      {children}
    </Explained>
  );
}

/** A paragraph of the brief, each figure and citation in it tied to the card it came from. */
export function ProseBlock({
  block: { markdown, citations, numbers },
}: {
  block: Extract<BriefBlock, { kind: "prose" }>;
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
  return <TextMarkdown byModel className="text-sm leading-6" marks={marks} md={markdown} />;
}
