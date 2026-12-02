import { type AiStepColumns, aiStepsOf, type Plan, type PlanDataset } from "@crosswalk/contract";
import { OFFLINE } from "./mode";
import { usePlan, useWorkspace } from "./workspace";

export interface OnlineOnly {
  steps: AiStepColumns[];
  /** Ids of the steps, and of the cards a Bring over made, that run only online. */
  ids: ReadonlySet<string>;
}

const NONE: OnlineOnly = { steps: [], ids: new Set() };

let last: { plan: Plan; datasets: readonly PlanDataset[]; found: OnlineOnly } | null = null;

/**
 * The steps of the plan that run only online, which the offline page opens and
 * marks but cannot run. Read once per plan, whoever asks: every card, the
 * output pane and the run's checks share the one answer. Always empty online.
 */
export function useOnlineOnly(): OnlineOnly {
  const plan = usePlan((state) => state.plan);
  const { planDatasets } = useWorkspace();
  if (!OFFLINE) {
    return NONE;
  }
  if (last === null || last.plan !== plan || last.datasets !== planDatasets) {
    const steps = aiStepsOf(plan, planDatasets);
    last = {
      plan,
      datasets: planDatasets,
      found: { steps, ids: new Set(steps.map((step) => step.stepId)) },
    };
  }
  return last.found;
}
