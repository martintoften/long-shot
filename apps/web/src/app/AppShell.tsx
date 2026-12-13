import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useState } from "react";
import type { LatLng } from "@maptap/shared";
import type { GlobeHandle } from "../globe/GlobeView.tsx";
import { navigate, parseRoute, useHash, type Tab } from "./router.ts";
import { activeMembership } from "./session.ts";
import { api, errorMessage, sessionStore, useSession } from "./store.ts";
import { TabBar } from "./TabBar.tsx";
import { Play } from "./Play.tsx";
import { Board } from "./Board.tsx";
import { Stats } from "./Stats.tsx";
import { You } from "./You.tsx";
import { Welcome } from "./Welcome.tsx";
import { NoticeLine } from "./NoticeLine.tsx";
import "../theme/tokens.css";
import "./app.css";

type SelectHandler = (p: LatLng) => void;

// three.js and globe.gl are most of the bundle. Loading them after the first paint lets the Welcome text and forms show
// at once, over a placeholder in the globe's own deep water.
const GlobeView = lazy(() => import("../globe/GlobeView.tsx").then((m) => ({ default: m.GlobeView })));

interface GlobeCtx {
  /** Null until the globe's code has loaded and it has mounted. */
  globe: GlobeHandle | null;
  /** Turns hold-to-select on with this handler, or off with null. Only Play asks for it. */
  setSelect: (handler: SelectHandler | null) => void;
}

const GlobeContext = createContext<GlobeCtx | null>(null);
export const useGlobe = () => useContext(GlobeContext)!;

export function AppShell() {
  const session = useSession();
  const route = parseRoute(useHash());
  const [globe, setGlobe] = useState<GlobeHandle | null>(null);
  const [select, setSelectState] = useState<{ handler: SelectHandler } | null>(null);
  const setSelect = useCallback((handler: SelectHandler | null) => setSelectState(handler ? { handler } : null), []);
  const onSelect = useCallback((p: LatLng) => select?.handler(p), [select]);

  // A device link: store the token, check it, and take the token out of the address bar and history.
  const joinToken = route.name === "join" ? route.token : undefined;
  useEffect(() => {
    if (joinToken === undefined) return;
    sessionStore.dispatch(joinToken ? { type: "link", token: joinToken } : { type: "bad_link" });
    navigate("play", { replace: true });
  }, [joinToken]);

  const checkingToken = session.kind === "checking" && !session.error ? session.token : null;
  useEffect(() => {
    if (!checkingToken) return;
    api.me().then(
      (me) => sessionStore.dispatch({ type: "me", token: checkingToken, me }),
      (e: unknown) => sessionStore.dispatch({ type: "check_failed", token: checkingToken, message: errorMessage(e) }),
    );
  }, [checkingToken]);

  // The on-screen keyboard shrinks the viewport under the focused field. Bring the field back into view in its sheet.
  useEffect(() => {
    const keepFieldInView = () => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement) el.scrollIntoView({ block: "nearest" });
    };
    addEventListener("resize", keepFieldInView);
    return () => removeEventListener("resize", keepFieldInView);
  }, []);

  const welcome = session.kind === "signed_out" || (route.name === "welcome" && session.kind === "signed_in");
  const tab: Tab = route.name === "board" || route.name === "stats" || route.name === "you" ? route.name : "play";

  return (
    <GlobeContext.Provider value={{ globe, setSelect }}>
      <div className="shell" data-screen={welcome ? "welcome" : session.kind === "signed_in" ? tab : "checking"}>
        {/* First in the DOM so keyboard focus meets the tabs before the screen. CSS keeps it painted above. */}
        {session.kind === "signed_in" && !welcome && <TabBar active={tab} />}
        <main className="stage">
          <Suspense fallback={<div className="globe-placeholder" />}>
            <GlobeView ref={setGlobe} selectionEnabled={select !== null && !welcome} onSelect={onSelect} spin={welcome} sharp={!welcome} />
          </Suspense>
          {session.kind === "signed_in" && !welcome && (
            <Play
              key={session.groupId}
              membership={activeMembership(session)}
              active={tab === "play"}
              notice={session.notice && <NoticeLine notice={session.notice} />}
            />
          )}
          {session.kind === "checking" && (
            <div className="checking" role="status">
              {session.error ? (
                <>
                  <p>{session.error}</p>
                  <button className="button secondary" onClick={() => sessionStore.dispatch({ type: "retry" })}>
                    Try again
                  </button>
                </>
              ) : (
                <p>Opening your groups</p>
              )}
            </div>
          )}
        </main>

        {welcome && <Welcome signedIn={session.kind === "signed_in"} notice={session.kind === "signed_out" ? session.notice : null} />}

        {session.kind === "signed_in" && !welcome && (
          <>
            {tab === "board" && <Board membership={activeMembership(session)} />}
            {tab === "stats" && <Stats membership={activeMembership(session)} />}
            {tab === "you" && <You session={session} />}
          </>
        )}
      </div>
    </GlobeContext.Provider>
  );
}
