/**
 * Checking an OpenRouter key when it is saved. Name matching uses it through
 * Perplexity's Decider; the runtime calls OpenRouter with it, never the server.
 */

/** OpenRouter's address for the key's own details. Reading it spends no credits. */
export const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";

export type OpenRouterFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Whether OpenRouter accepts the key. Answers null when it does, or the
 * status and sentence to refuse it with. The sentences never hold the key
 * or OpenRouter's own words.
 */
export async function checkOpenRouterKey(
  apiKey: string,
  fetcher: OpenRouterFetch,
  url: string = OPENROUTER_KEY_URL,
): Promise<{ status: 400 | 502; error: string } | null> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}` },
      // A redirect would carry the key elsewhere, and its answer is not OpenRouter's.
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return unreachable;
  }
  // Only the status is needed; the body names the key's label and limits. A body that
  // fails while it is dropped changes nothing about the status already read.
  await response.body?.cancel().catch(() => undefined);
  if (response.ok) {
    return null;
  }
  if (response.status === 401 || response.status === 403) {
    return {
      status: 400,
      error:
        "OpenRouter did not accept this key. Check that you copied all of it and that it has not been turned off.",
    };
  }
  return unreachable;
}

const unreachable = {
  status: 502 as const,
  error: "OpenRouter could not check the key just now. Try again in a moment.",
};
