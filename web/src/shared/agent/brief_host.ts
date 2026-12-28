/** What the surface around a conversation does with the things its briefs lead to. */
export interface BriefHost {
  /** Opens a card where its controls can be used. Edits there make new runs; the brief keeps its own. */
  inspect: (runId: string) => void;
  /** Goes to a page of the console. */
  navigate: (href: string) => void;
}
