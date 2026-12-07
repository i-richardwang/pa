import {
  reconcilePresentation,
  type ChannelPool,
  type Presentation,
  type PresentationType,
} from "@pa/semantic";

export function switchPresentationType(
  current: Presentation,
  nextType: PresentationType,
  pool: ChannelPool,
): Presentation {
  return reconcilePresentation(
    current.type === nextType ? current : { type: nextType, preferences: current.preferences },
    pool,
  );
}
