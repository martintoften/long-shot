import type { Group, MeResponse, Membership } from "@maptap/shared";

export const TOKEN_KEY = "maptap.token";
export const GROUP_KEY = "maptap.group";

/** Shown once on the next screen, then dismissed. */
export type Notice =
  | { kind: "linked"; groups: string[] }
  | { kind: "link_failed" }
  | { kind: "expired" }
  | { kind: "bad_link" };

export type Session =
  | { kind: "signed_out"; notice: Notice | null }
  /** A token is stored and being checked with GET /api/me. `via` says where it came from. */
  | { kind: "checking"; token: string; preferredGroupId: string | null; via: "restore" | "link"; error: string | null }
  | { kind: "signed_in"; token: string; memberships: Membership[]; groupId: string; notice: Notice | null };

export type SessionAction =
  | { type: "link"; token: string }
  | { type: "bad_link" }
  | { type: "me"; token: string; me: MeResponse }
  | { type: "check_failed"; token: string; message: string }
  | { type: "retry" }
  /** Create or join answered. `token` is the new account's token, or the one already in use. */
  | { type: "entered"; token: string; membership: Membership }
  | { type: "select_group"; groupId: string }
  | { type: "group_updated"; group: Group }
  | { type: "unauthorized" }
  | { type: "sign_out" }
  | { type: "dismiss_notice" };

export function initialSession(token: string | null, groupId: string | null): Session {
  return token
    ? { kind: "checking", token, preferredGroupId: groupId, via: "restore", error: null }
    : { kind: "signed_out", notice: null };
}

/** The preferred group when the account is still in it, else the oldest membership. */
function pickGroup(memberships: Membership[], preferred: string | null): string | null {
  return (memberships.find((m) => m.group.id === preferred) ?? memberships[0])?.group.id ?? null;
}

export function sessionReducer(state: Session, action: SessionAction): Session {
  switch (action.type) {
    case "link":
      return {
        kind: "checking",
        token: action.token,
        preferredGroupId: state.kind === "signed_in" ? state.groupId : null,
        via: "link",
        error: null,
      };
    case "bad_link":
      return state.kind === "signed_out" ? { kind: "signed_out", notice: { kind: "bad_link" } } : state;
    case "me": {
      if (state.kind === "signed_out" || state.token !== action.token) return state;
      const preferred = state.kind === "checking" ? state.preferredGroupId : state.groupId;
      const groupId = pickGroup(action.me.memberships, preferred);
      if (!groupId) return { kind: "signed_out", notice: null };
      const notice: Notice | null =
        state.kind === "checking"
          ? state.via === "link"
            ? { kind: "linked", groups: action.me.memberships.map((m) => m.group.name) }
            : null
          : state.notice;
      return { kind: "signed_in", token: action.token, memberships: action.me.memberships, groupId, notice };
    }
    case "check_failed":
      return state.kind === "checking" && state.token === action.token ? { ...state, error: action.message } : state;
    case "retry":
      return state.kind === "checking" ? { ...state, error: null } : state;
    case "entered": {
      const { token, membership } = action;
      const others = state.kind === "signed_in" && state.token === token ? state.memberships.filter((m) => m.id !== membership.id) : [];
      return { kind: "signed_in", token, memberships: [...others, membership], groupId: membership.group.id, notice: null };
    }
    case "select_group":
      return state.kind === "signed_in" && state.memberships.some((m) => m.group.id === action.groupId)
        ? { ...state, groupId: action.groupId }
        : state;
    case "group_updated":
      if (state.kind !== "signed_in") return state;
      return {
        ...state,
        memberships: state.memberships.map((m) => (m.group.id === action.group.id ? { ...m, group: action.group } : m)),
      };
    case "unauthorized":
      if (state.kind === "signed_out") return state;
      return { kind: "signed_out", notice: state.kind === "checking" && state.via === "link" ? { kind: "link_failed" } : { kind: "expired" } };
    case "sign_out":
      return { kind: "signed_out", notice: null };
    case "dismiss_notice":
      return state.kind === "checking" ? state : { ...state, notice: null };
  }
}

export function activeMembership(session: Extract<Session, { kind: "signed_in" }>): Membership {
  return session.memberships.find((m) => m.group.id === session.groupId)!;
}

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The session reducer plus localStorage. Storage always mirrors the state: signed out removes both keys. */
export function createSessionStore(storage: KeyValueStorage) {
  let state = initialSession(storage.getItem(TOKEN_KEY), storage.getItem(GROUP_KEY));
  const listeners = new Set<() => void>();

  const persist = () => {
    if (state.kind === "signed_out") {
      storage.removeItem(TOKEN_KEY);
      storage.removeItem(GROUP_KEY);
      return;
    }
    storage.setItem(TOKEN_KEY, state.token);
    if (state.kind === "signed_in") storage.setItem(GROUP_KEY, state.groupId);
  };

  return {
    getState: () => state,
    /** The token to send right now, including one still being checked. */
    token: () => (state.kind === "signed_out" ? null : state.token),
    dispatch(action: SessionAction) {
      const next = sessionReducer(state, action);
      if (next === state) return;
      state = next;
      persist();
      for (const l of listeners) l();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type SessionStore = ReturnType<typeof createSessionStore>;
