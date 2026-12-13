import { useSyncExternalStore } from "react";
import { TOKEN_PATTERN } from "@maptap/shared";

export type Tab = "play" | "board" | "stats" | "you";

export type Route =
  | { name: Tab }
  | { name: "welcome" }
  | { name: "join"; token: string | null }
  | { name: "sandbox" };

const PATHS: Record<string, Route["name"]> = {
  "": "play",
  leaderboard: "board",
  stats: "stats",
  account: "you",
  welcome: "welcome",
  sandbox: "sandbox",
};

/** `#/leaderboard` → board. Unknown paths fall back to play. A join link carries its token, or null when it is malformed. */
export function parseRoute(hash: string): Route {
  const [head = "", ...rest] = hash.replace(/^#\/?/, "").split("/");
  if (head === "join") {
    let token: string;
    try {
      token = decodeURIComponent(rest.join("/"));
    } catch {
      // Malformed percent-encoding (e.g. `#/join/%`) is a malformed link, not a crash.
      return { name: "join", token: null };
    }
    return { name: "join", token: TOKEN_PATTERN.test(token) ? token : null };
  }
  const name = PATHS[head] ?? "play";
  return name === "join" ? { name: "play" } : ({ name } as Route);
}

export function hrefFor(name: Exclude<Route["name"], "join">): string {
  const path = Object.keys(PATHS).find((k) => PATHS[k] === name) ?? "";
  return `#/${path}`;
}

export function navigate(name: Exclude<Route["name"], "join">, opts: { replace?: boolean } = {}) {
  const href = hrefFor(name);
  if (opts.replace) {
    history.replaceState(null, "", href);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else {
    location.hash = href;
  }
}

const subscribe = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

export function useHash(): string {
  return useSyncExternalStore(subscribe, () => location.hash);
}
