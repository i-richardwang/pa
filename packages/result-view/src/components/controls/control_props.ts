import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { CardHost } from "../../card_host.ts";

export interface ControlProps {
  payload: CrystalBoxPayload;
  host: CardHost;
}

/** A control that is only shown where the host takes edits. */
export interface EditControlProps extends ControlProps {
  edit: NonNullable<CardHost["edit"]>;
}
