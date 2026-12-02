// The offline page makes none of the hosted app's account, device, key, model or
// chat requests. The build keeps the hosted client beside this file only so its
// types can be read (api-online.hosted.ts, imported as types, so never bundled);
// the code that calls it is left over from branches the bundler folds away, and
// what remains here fails if it is ever reached.
import type { onlineApi as hostedApi, postStream as hostedPostStream } from "./api-online.hosted";

export type { Account, Device } from "./api-online.hosted";

function unavailable(): Promise<never> {
  return Promise.reject(new Error("This is not available offline."));
}

export const onlineApi = new Proxy({}, { get: () => unavailable }) as typeof hostedApi;

export const postStream = unavailable as unknown as typeof hostedPostStream;
