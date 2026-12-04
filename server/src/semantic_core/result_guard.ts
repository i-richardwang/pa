export type MinimumSupportResultGuard = {
  kind: "minimum_support";
  support_measure: string;
  threshold: number;
};

export type ResultGuard = MinimumSupportResultGuard;
