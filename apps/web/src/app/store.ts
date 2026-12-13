import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ApiRequestError, createApiClient } from "../api/client.ts";
import { createSessionStore } from "./session.ts";

/** One session per tab. Module scope is the store; React reads it through useSyncExternalStore. */
export const sessionStore = createSessionStore(localStorage);

export const api = createApiClient({
  getToken: sessionStore.token,
  onUnauthorized: () => sessionStore.dispatch({ type: "unauthorized" }),
});

export function useSession() {
  return useSyncExternalStore(sessionStore.subscribe, sessionStore.getState);
}

/** For failures a screen has no specific words for. Screens map the codes they expect themselves. */
export const errorMessage = (e: unknown) =>
  e instanceof ApiRequestError && e.code === "network" ? e.message : "The server could not do that. Try again in a moment.";

export type Async<T> =
  | { status: "loading"; data: T | null }
  | { status: "ready"; data: T }
  | { status: "error"; data: T | null; message: string };

/** Runs `load` whenever `deps` change. Keeps the last data while reloading, so lists do not blink. Ignores late answers. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]): Async<T> & { reload: () => void } {
  const [state, setState] = useState<Async<T>>({ status: "loading", data: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ status: "loading", data: s.data }));
    load().then(
      (data) => live && setState({ status: "ready", data }),
      (e: unknown) => live && setState((s) => ({ status: "error", data: s.data, message: errorMessage(e) })),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}
