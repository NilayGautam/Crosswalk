"use client";

import { type Link, MATCH_WRITER_VERSION, matcherKey } from "@crosswalk/contract";
import { findModel, writerCost } from "@crosswalk/contract/models";
import { useState } from "react";
import { ApiError } from "@/lib/api";
import { onlineApi } from "@/lib/api-online";
import { costWords, withWritten } from "@/lib/matcher";
import { useModels } from "@/lib/use-models";
import { usePlanChange, useWorkspace } from "@/lib/workspace";
import { SmallButton } from "./plan-ui";

const WRITER_NAME = "Claude Opus 5.5";

/**
 * Beside a name match link's note: a button that has Claude Opus 5.5 turn the
 * note into instructions for the matcher the link's AI step uses, written for
 * that matcher (a System 1 model or a smarter one). The instructions are saved
 * in the plan, shown as the matcher will get them, and a run waits when the
 * note has changed since. Without them, the matcher is sent the note as written.
 */
export function MatchInstructions({
  link,
  matcher,
}: {
  link: Link;
  matcher: { provider: string; model: string } | null;
}) {
  const { sessionId, store } = useWorkspace();
  const change = usePlanChange();
  const registry = useModels(true);
  const [writing, setWriting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const found =
    matcher === null
      ? undefined
      : findModel(matcher.provider, matcher.model, registry ?? undefined);
  if (matcher === null) {
    return null;
  }
  const written =
    link.rule.nameMatch?.depth?.ai?.written?.[matcherKey(matcher.provider, matcher.model)];
  const keyed = registry?.models.some((model) => model.provider === "anthropic") ?? false;
  const writer =
    registry === null ? undefined : findModel("anthropic", "claude-opus-5-5", registry);
  const cost =
    writer === undefined || registry === null ? null : writerCost(writer, registry.matchWriter);
  const reader = found?.tier === "system1" ? "System 1" : (found?.name ?? "the matcher");
  const stale = written !== undefined && written.note !== link.note;
  const outdated = written !== undefined && written.writerVersion !== MATCH_WRITER_VERSION;
  const empty = link.note.trim() === "";

  const write = async () => {
    setProblem(null);
    setWriting(true);
    try {
      // The server writes from the saved plan, so a note still waiting is saved first.
      await store.getState().flush();
      const { revision, dirty } = store.getState();
      if (dirty) {
        setProblem("Your last change is not saved yet. Try again in a moment.");
        return;
      }
      const answer = await onlineApi.matchInstructions(sessionId, {
        linkId: link.id,
        provider: matcher.provider,
        model: matcher.model,
        revision,
      });
      change((current) => withWritten(current, link.id, matcher, answer.written));
    } catch (error) {
      setProblem(
        error instanceof ApiError || error instanceof Error
          ? error.message
          : "The instructions could not be written. Try again.",
      );
    } finally {
      setWriting(false);
    }
  };

  return (
    <div className="mt-3 flex flex-col gap-2" data-match-instructions>
      <div className="flex flex-wrap items-center gap-2">
        <SmallButton
          onClick={write}
          disabled={writing || empty || !keyed}
          aria-describedby={`instructions-help-${link.id}`}
        >
          {writing
            ? "Writing instructions..."
            : written === undefined
              ? "Write instructions from this note"
              : "Write again"}
        </SmallButton>
        <p id={`instructions-help-${link.id}`} className="text-xs text-mute">
          {!keyed
            ? "Add an Anthropic key on the AI keys page to have Claude write them. Until then, the matcher is sent your note as you wrote it."
            : empty
              ? "Write a note first."
              : cost === null
                ? `${WRITER_NAME} writes instructions for ${reader} from your note, on your Anthropic key.`
                : `${WRITER_NAME} writes instructions for ${reader} from your note, ${costWords(cost)} on your Anthropic key.`}
        </p>
      </div>
      {written !== undefined && (
        <div className="flex flex-col gap-1 border border-hair px-3 py-2" aria-live="polite">
          <p className="text-xs font-semibold">Instructions for {reader}</p>
          <p className="text-sm">{written.sameWhen}</p>
          {written.notSame.length > 0 && (
            <p className="text-sm">Not the same: {written.notSame.join("; ")}.</p>
          )}
          {written.identifiers !== "" && <p className="text-sm">{written.identifiers}</p>}
          {written.unsure !== "" && <p className="text-sm">{written.unsure}</p>}
          <p className="text-xs text-mute">Written by {WRITER_NAME} from your note.</p>
          {(stale || outdated) && (
            <p role="alert" className="text-xs font-semibold text-rubric">
              {stale
                ? "These were written from an earlier note. Write them again, or put the note back, before you run."
                : "These were written in a way this version of Crosswalk does not know. Write them again before you run."}
            </p>
          )}
        </div>
      )}
      {problem !== null && (
        <p role="alert" className="text-xs font-semibold text-rubric">
          {problem}
        </p>
      )}
      <p className="text-xs text-mute">
        Writing instructions sends your note, and the names and profiles of the columns being
        matched, to Anthropic through Crosswalk's server. No cell values go, unless you typed them
        into the note. Crosswalk's server keeps none of it.
      </p>
    </div>
  );
}
