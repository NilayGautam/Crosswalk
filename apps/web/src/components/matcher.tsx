"use client";

import type { MatchShape, RunModel } from "@crosswalk/contract/models";
import Link from "next/link";
import { useId } from "react";
import { matcherGroups } from "@/lib/matcher";
import { useModels } from "@/lib/use-models";
import { Choice } from "./panel";

/**
 * "Which matcher?": the AI step's three kinds of matcher, System 1 matches
 * and cheaper and more expensive models that explain each decision, each
 * model with its provider, the requests this match usually takes, and its
 * estimated cost. Nothing is sent until the estimate screen, which lists the
 * columns the matcher would send and asks for each.
 *
 * `names` is how many distinct names the rules leave without a partner, from
 * the measured counts, or null before they come. `chosen` is the matcher
 * chosen, and `onChoose` is left out where nothing can be chosen yet.
 */
export function MatcherChoice({
  names,
  shape,
  chosen,
  onChoose,
  unavailable,
}: {
  names: number | null;
  shape: MatchShape;
  chosen: { provider: string; model: string } | null;
  onChoose?: (model: RunModel) => void;
  /** Why no matcher can be chosen here, shown in place of choosing, or undefined when one can. */
  unavailable?: string;
}) {
  const keyed = useModels(true);
  const groups = matcherGroups(keyed, names, shape);
  const heading = useId();
  const noKey = keyed !== null && keyed.models.length === 0;
  return (
    <section aria-labelledby={heading} className="mt-3 border-t border-hair pt-3">
      <h5 id={heading} className="text-sm font-bold">
        Which matcher?
      </h5>
      <p className="mt-0.5 text-xs text-mute">
        It chooses among the close names for each name the rules left without a partner, or decides
        none is the same. Estimates count one request for each distinct name.
      </p>
      {noKey && (
        <p className="mt-2 text-sm">
          Choosing a matcher needs an AI key.{" "}
          <Link href="/account/" className="link font-medium">
            Add one on the AI keys page
          </Link>
          .
        </p>
      )}
      {unavailable !== undefined && <p className="mt-2 text-sm">{unavailable}</p>}
      {groups.map((group) => (
        <fieldset key={group.tier} className="mt-3">
          <legend className="text-sm font-semibold">{group.title}</legend>
          <p className="mt-0.5 text-xs text-mute">{group.hint}</p>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {group.options.map((option) => (
              <Choice
                key={option.key}
                name={`matcher-${heading}`}
                label={option.label}
                hint={
                  <>
                    <span className="block">{option.line}</span>
                    {option.needsKey !== null && <span className="block">{option.needsKey}</span>}
                  </>
                }
                disabled={onChoose === undefined || keyed === null || option.needsKey !== null}
                checked={
                  chosen?.provider === option.model.provider && chosen.model === option.model.id
                }
                onChange={() => onChoose?.(option.model)}
              />
            ))}
          </div>
        </fieldset>
      ))}
      {keyed === null && <p className="mt-2 text-xs text-mute">Reading the keys you have.</p>}
    </section>
  );
}
