import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { ReactNode } from "react";
import type { CardHost } from "../../card_host.ts";

export interface ControlProps {
  payload: CrystalBoxPayload;
  host: CardHost;
  hasTableSort?: boolean;
}

/** The editor of one condition: mounted when its popup opens, and closed with the edit it makes. */
export interface PanelProps extends ControlProps {
  edit: NonNullable<CardHost["edit"]>;
  close: () => void;
  /** Only the first step in a nested editor offers a way back to the query menu. */
  navigation?: ReactNode;
}
