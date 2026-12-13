import { describe, expect, it } from "vitest";
import type { MeResponse, Membership } from "@maptap/shared";
import { GROUP_KEY, TOKEN_KEY, createSessionStore, type Session } from "./session.ts";

const T1 = `mt_${"1".repeat(43)}`;
const T2 = `mt_${"2".repeat(43)}`;

function membership(groupId: string, name = `Group ${groupId}`): Membership {
  return { id: `m-${groupId}`, group: { id: groupId, name }, displayName: "Ada", role: "member", createdAt: "2026-12-12T10:00:00.000Z" };
}
const me = (...groups: string[]): MeResponse => ({ accountId: "acc", memberships: groups.map((g) => membership(g)) });

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const signedIn = (s: Session) => {
  if (s.kind !== "signed_in") throw new Error(`expected signed_in, got ${s.kind}`);
  return s;
};

describe("session store", () => {
  it("starts signed out with nothing stored", () => {
    expect(createSessionStore(memoryStorage()).getState()).toEqual({ kind: "signed_out", notice: null });
  });

  it("restores a stored token and keeps the stored group when the account is still in it", () => {
    const store = createSessionStore(memoryStorage({ [TOKEN_KEY]: T1, [GROUP_KEY]: "g2" }));
    expect(store.getState()).toMatchObject({ kind: "checking", token: T1 });
    expect(store.token()).toBe(T1);
    store.dispatch({ type: "me", token: T1, me: me("g1", "g2") });
    expect(signedIn(store.getState()).groupId).toBe("g2");
  });

  it("falls back to the first group when the stored one is gone", () => {
    const store = createSessionStore(memoryStorage({ [TOKEN_KEY]: T1, [GROUP_KEY]: "gone" }));
    store.dispatch({ type: "me", token: T1, me: me("g1", "g2") });
    expect(signedIn(store.getState()).groupId).toBe("g1");
  });

  it("stores the link token at once and names the groups it found once checked", () => {
    const storage = memoryStorage();
    const store = createSessionStore(storage);
    store.dispatch({ type: "link", token: T1 });
    expect(storage.data.get(TOKEN_KEY)).toBe(T1);
    store.dispatch({ type: "me", token: T1, me: me("g1", "g2") });
    expect(signedIn(store.getState()).notice).toEqual({ kind: "linked", groups: ["Group g1", "Group g2"] });
    expect(storage.data.get(GROUP_KEY)).toBe("g1");
  });

  it("a link replaces the token already on the device", () => {
    const store = createSessionStore(memoryStorage({ [TOKEN_KEY]: T1 }));
    store.dispatch({ type: "me", token: T1, me: me("g1") });
    store.dispatch({ type: "link", token: T2 });
    // A late answer for the old token must not sign the device back in as the old account.
    store.dispatch({ type: "me", token: T1, me: me("g1") });
    expect(store.getState()).toMatchObject({ kind: "checking", token: T2 });
    store.dispatch({ type: "me", token: T2, me: me("g9") });
    expect(signedIn(store.getState())).toMatchObject({ token: T2, groupId: "g9" });
  });

  it("a rejected link signs out with words for a dead link, a rejected stored token with words for sign out", () => {
    const linked = createSessionStore(memoryStorage());
    linked.dispatch({ type: "link", token: T1 });
    linked.dispatch({ type: "unauthorized" });
    expect(linked.getState()).toEqual({ kind: "signed_out", notice: { kind: "link_failed" } });

    const storage = memoryStorage({ [TOKEN_KEY]: T1, [GROUP_KEY]: "g1" });
    const restored = createSessionStore(storage);
    restored.dispatch({ type: "unauthorized" });
    expect(restored.getState()).toEqual({ kind: "signed_out", notice: { kind: "expired" } });
    expect(storage.data.size).toBe(0);
  });

  it("joining another group adds it and makes it active, keeping the other groups", () => {
    const store = createSessionStore(memoryStorage({ [TOKEN_KEY]: T1 }));
    store.dispatch({ type: "me", token: T1, me: me("g1") });
    store.dispatch({ type: "entered", token: T1, membership: membership("g2") });
    const s = signedIn(store.getState());
    expect(s.memberships.map((m) => m.group.id)).toEqual(["g1", "g2"]);
    expect(s.groupId).toBe("g2");
  });

  it("entering with a new account's token drops the old account's groups", () => {
    const store = createSessionStore(memoryStorage({ [TOKEN_KEY]: T1 }));
    store.dispatch({ type: "me", token: T1, me: me("g1") });
    store.dispatch({ type: "entered", token: T2, membership: membership("g2") });
    expect(signedIn(store.getState()).memberships.map((m) => m.group.id)).toEqual(["g2"]);
  });

  it("only switches to groups the account is in", () => {
    const storage = memoryStorage({ [TOKEN_KEY]: T1 });
    const store = createSessionStore(storage);
    store.dispatch({ type: "me", token: T1, me: me("g1", "g2") });
    store.dispatch({ type: "select_group", groupId: "g2" });
    store.dispatch({ type: "select_group", groupId: "stranger" });
    expect(signedIn(store.getState()).groupId).toBe("g2");
    expect(storage.data.get(GROUP_KEY)).toBe("g2");
  });

  it("a rename shows up under the group's new name", () => {
    const store = createSessionStore(memoryStorage({ [TOKEN_KEY]: T1 }));
    store.dispatch({ type: "me", token: T1, me: me("g1") });
    store.dispatch({ type: "group_updated", group: { id: "g1", name: "Renamed" } });
    expect(signedIn(store.getState()).memberships[0]!.group.name).toBe("Renamed");
  });

  it("sign out removes both keys and tells subscribers", () => {
    const storage = memoryStorage({ [TOKEN_KEY]: T1 });
    const store = createSessionStore(storage);
    store.dispatch({ type: "me", token: T1, me: me("g1") });
    let calls = 0;
    store.subscribe(() => calls++);
    store.dispatch({ type: "sign_out" });
    expect(store.getState().kind).toBe("signed_out");
    expect(storage.data.size).toBe(0);
    expect(calls).toBe(1);
  });
});
