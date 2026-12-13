import type { Game, GuessResponse, LatLng, RoundResult, TodayResponse } from "@maptap/shared";

export type InProgress = Extract<Game, { status: "in_progress" }>;
export type Finished = Extract<Game, { status: "finished" }>;

/**
 * What the Play screen shows. Each screen carries exactly the data it draws. The server's `today` decides which one
 * opens: `available` (start state), `in_progress` (straight into a city) or `played` (today's result and a countdown).
 * `summary` is the finished game right after its fifth round. It turns into `played` once the player leaves Play.
 */
export type Screen =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "available"; starting: boolean; error: string | null }
  | { kind: "guessing"; game: InProgress; pin: LatLng | null; locking: boolean; error: string | null }
  | { kind: "result"; game: Game; result: RoundResult }
  | { kind: "summary"; game: Finished; nextAt: string | null }
  | { kind: "played"; game: Finished; nextAt: string };

/** `conflict`: the last guess was already answered on another device. It stays through the refetch that follows. */
export interface PlayState {
  screen: Screen;
  conflict: boolean;
}

export type PlayAction =
  | { type: "today"; response: TodayResponse }
  | { type: "today_failed"; message: string }
  | { type: "retry" }
  | { type: "start" }
  | { type: "started"; game: Game }
  | { type: "start_failed"; message: string }
  | { type: "pin"; pin: LatLng }
  | { type: "lock" }
  | { type: "guessed"; response: GuessResponse }
  | { type: "lock_failed"; message: string }
  | { type: "conflict" }
  | { type: "next" }
  /** The summary is done with: the player left Play, or the day rolled over. */
  | { type: "settle" };

export const initialPlayState: PlayState = { screen: { kind: "loading" }, conflict: false };

const guessing = (game: InProgress): Screen => ({ kind: "guessing", game, pin: null, locking: false, error: null });
const BROKEN = "The server sent a game this screen cannot show. Try again.";

/** Maps the server's answer for today onto a screen. A summary on screen stays: it only learns when the next game opens. */
function fromToday(screen: Screen, today: TodayResponse): Screen {
  if (screen.kind === "summary") {
    return today.status === "played" && today.game.id === screen.game.id ? { ...screen, nextAt: today.nextAt } : screen;
  }
  switch (today.status) {
    case "available":
      return { kind: "available", starting: false, error: null };
    case "in_progress": {
      const { game } = today;
      if (game.status !== "in_progress") return { kind: "failed", message: BROKEN };
      // The same round already on screen keeps its pin: a background refresh must not wipe a placed guess.
      const same = screen.kind === "guessing" && screen.game.id === game.id && screen.game.current.index === game.current.index;
      return same ? screen : guessing(game);
    }
    case "played":
      return today.game.status === "finished" ? { kind: "played", game: today.game, nextAt: today.nextAt } : { kind: "failed", message: BROKEN };
  }
}

function screenReducer(screen: Screen, action: PlayAction): Screen {
  switch (action.type) {
    case "today":
      return fromToday(screen, action.response);
    case "today_failed":
      if (screen.kind === "loading") return { kind: "failed", message: action.message };
      if (screen.kind === "guessing") return { ...screen, locking: false, error: action.message };
      if (screen.kind === "available") return { ...screen, starting: false, error: action.message };
      return screen; // a background refresh failed: what is on screen is still true enough
    case "retry":
      return { kind: "loading" };
    case "start":
      return screen.kind === "available" && !screen.starting ? { ...screen, starting: true, error: null } : screen;
    case "started":
      if (screen.kind !== "available") return screen;
      return action.game.status === "in_progress" ? guessing(action.game) : { kind: "loading" };
    case "start_failed":
      return screen.kind === "available" ? { ...screen, starting: false, error: action.message } : screen;
    case "pin":
      return screen.kind === "guessing" && !screen.locking ? { ...screen, pin: action.pin, error: null } : screen;
    case "lock":
      return screen.kind === "guessing" && screen.pin ? { ...screen, locking: true, error: null } : screen;
    case "guessed":
      return screen.kind === "guessing" ? { kind: "result", game: action.response.game, result: action.response.result } : screen;
    case "lock_failed":
      return screen.kind === "guessing" ? { ...screen, locking: false, error: action.message } : screen;
    case "conflict":
      return screen;
    case "next":
      if (screen.kind !== "result") return screen;
      return screen.game.status === "finished" ? { kind: "summary", game: screen.game, nextAt: null } : guessing(screen.game);
    case "settle":
      if (screen.kind !== "summary") return screen;
      return screen.nextAt ? { kind: "played", game: screen.game, nextAt: screen.nextAt } : { kind: "loading" };
  }
}

/** The conflict line shows until the player does something next. */
const CLEARS_CONFLICT = new Set<PlayAction["type"]>(["pin", "start", "next", "retry"]);

export function playReducer(state: PlayState, action: PlayAction): PlayState {
  const screen = screenReducer(state.screen, action);
  const conflict = action.type === "conflict" ? true : CLEARS_CONFLICT.has(action.type) ? false : state.conflict;
  return screen === state.screen && conflict === state.conflict ? state : { screen, conflict };
}
