import { GameSchema, GuessResponseSchema, PeerScoresResponseSchema, type Game } from "@maptap/shared";
import { describe, expect, it } from "vitest";
import { cityByPrompt } from "./testing/fixtures.ts";
import { DAY_MS, harness, near, perfect, water } from "./testing/harness.ts";

/** Ada, Bea and Cy in one group. */
async function trio() {
  const h = harness();
  const ada = await h.createGroup("Fjell", "Ada");
  const g = ada.membership.group.id;
  const bea = await h.joinGroup("Fjell", "Bea");
  const cy = await h.joinGroup("Fjell", "Cy");
  const peers = (token: string, gameId: string) =>
    h.expectOk(PeerScoresResponseSchema, 200, "GET", `/api/groups/${g}/games/${gameId}/peers`, { token });
  return { h, g, ada: ada.token!, bea: bea.token!, cy: cy.token!, peers };
}

describe("the group's scores per city", () => {
  it("shows others' scores on a city only once the caller has guessed it, best first", async () => {
    const { h, g, ada, bea, cy, peers } = await trio();

    // Ada starts and guesses only the first city.
    let game: Game = await h.expectOk(GameSchema, 201, "POST", `/api/groups/${g}/games`, { token: ada });
    expect(game.status).toBe("in_progress");
    if (game.status !== "in_progress") return;
    expect((await peers(ada, game.id)).rounds).toEqual([]);
    const first = game.current;
    game = (
      await h.expectOk(GuessResponseSchema, 200, "POST", `/api/groups/${g}/games/${game.id}/guesses`, {
        token: ada,
        body: { roundIndex: 0, guess: perfect(cityByPrompt(first)) },
      })
    ).game;

    // Nobody else has played yet: the guessed city is there, with nobody on it.
    expect(await peers(ada, game.id)).toEqual({ gameId: game.id, rounds: [{ index: 0, city: first.city, scores: [] }] });

    const beaGame = await h.playGame(bea, g, near);
    const cyGame = await h.playGame(cy, g, water);
    // Same five cities for the whole group on a game day.
    expect(beaGame.targets.map((c) => c.id)).toEqual(cyGame.targets.map((c) => c.id));

    // Ada still sees only the city she guessed, though Bea and Cy have played all five.
    const partial = await peers(ada, game.id);
    expect(partial.rounds.map((r) => r.index)).toEqual([0]);
    const beaFirst = beaGame.game.completed[0]!;
    const cyFirst = cyGame.game.completed[0]!;
    expect(partial.rounds[0]!.scores).toEqual([
      {
        memberId: expect.any(String),
        displayName: "Bea",
        distanceKm: beaFirst.distanceKm,
        distanceScore: beaFirst.distanceScore,
        countryBonus: beaFirst.countryBonus,
        stateBonus: beaFirst.stateBonus,
        countyBonus: beaFirst.countyBonus,
        score: beaFirst.score,
      },
      expect.objectContaining({ displayName: "Cy", score: cyFirst.score }),
    ]);
    expect(beaFirst.score).toBeGreaterThan(cyFirst.score);
    // No pin coordinates of others.
    expect(JSON.stringify(partial)).not.toContain('"guess"');

    // Ada finishes: every city now lists Bea then Cy, never Ada herself.
    const adaGame = await h.playGame(ada, g, perfect);
    const full = await peers(ada, adaGame.game.id);
    expect(full.rounds.map((r) => r.index)).toEqual([0, 1, 2, 3, 4]);
    expect(full.rounds.map((r) => r.city)).toEqual(adaGame.game.completed.map((r) => r.city));
    for (const round of full.rounds) expect(round.scores.map((s) => s.displayName)).toEqual(["Bea", "Cy"]);

    // Bea sees Ada (perfect) above Cy.
    const fromBea = await peers(bea, beaGame.game.id);
    for (const round of fromBea.rounds) {
      expect(round.scores.map((s) => s.displayName)).toEqual(["Ada", "Cy"]);
      expect(round.scores[0]!.score).toBe(200);
    }
  });

  it("is for members only, and only for the caller's own game", async () => {
    const { h, g, ada, bea } = await trio();
    const outsider = await h.createGroup("Elsewhere", "Eve");
    const { game } = await h.playGame(ada, g, perfect);
    const path = `/api/groups/${g}/games/${game.id}/peers`;

    await h.expectError("unauthorized", 401, "GET", path);
    await h.expectError("forbidden", 403, "GET", path, { token: outsider.token! });
    // Bea is a member, but reading through Ada's game would skip her own guess.
    await h.expectError("not_found", 404, "GET", path, { token: bea });
    await h.expectError("not_found", 404, "GET", `/api/groups/${g}/games/no-such-game/peers`, { token: ada });
    // The outsider's own group id does not open Ada's game either.
    await h.expectError("not_found", 404, "GET", `/api/groups/${outsider.membership.group.id}/games/${game.id}/peers`, {
      token: outsider.token!,
    });
  });

  it("leaves out games of another day", async () => {
    const { h, g, ada, bea, peers } = await trio();
    const { game } = await h.playGame(ada, g, perfect);
    h.advance(DAY_MS);
    await h.playGame(bea, g, near);
    const res = await peers(ada, game.id);
    expect(res.rounds).toHaveLength(5);
    for (const round of res.rounds) expect(round.scores).toEqual([]);
  });
});
