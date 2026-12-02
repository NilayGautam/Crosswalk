"use client";

import {
  MATCH_PROMPT,
  MODEL_REGISTRY,
  type ModelRegistry,
  ROW_PROMPT,
} from "@crosswalk/contract/models";
import { useEffect, useState } from "react";
import { onlineApi } from "./api-online";

/**
 * The models the person may choose for an AI step, read once `wanted`:
 * only those of providers they have a key for. Null while it is read, and
 * an empty registry when it cannot be.
 */
export function useModels(wanted: boolean): ModelRegistry | null {
  const [registry, setRegistry] = useState<ModelRegistry | null>(null);
  useEffect(() => {
    if (!wanted) {
      return;
    }
    let current = true;
    onlineApi
      .aiModels()
      .then((found) => {
        if (current) {
          setRegistry(found);
        }
      })
      .catch(() => {
        if (current) {
          setRegistry({
            version: 0,
            models: [],
            matchPrompt: MATCH_PROMPT,
            matchWriter: MODEL_REGISTRY.matchWriter,
            rowPrompt: ROW_PROMPT,
          });
        }
      });
    return () => {
      current = false;
    };
  }, [wanted]);
  return registry;
}
