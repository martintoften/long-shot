declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type AccountId = Brand<string, "AccountId">;
export type GroupId = Brand<string, "GroupId">;
export type MembershipId = Brand<string, "MembershipId">;
export type GameId = Brand<string, "GameId">;
export type BonusRoundId = Brand<string, "BonusRoundId">;
/** Hex SHA-256 of a raw token. The raw token itself never gets a type that a store accepts. */
export type TokenHash = Brand<string, "TokenHash">;

export const newId = <T extends AccountId | GroupId | MembershipId | GameId | BonusRoundId>(): T => crypto.randomUUID() as T;
