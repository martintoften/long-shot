import { useState, type FormEvent } from "react";
import { UpdateGroupRequestSchema, type Membership, type UpdateGroupRequest } from "@maptap/shared";
import { ApiRequestError } from "../api/client.ts";
import { Field } from "./Field.tsx";
import { hrefFor, navigate } from "./router.ts";
import { activeMembership, type Session } from "./session.ts";
import { api, errorMessage, sessionStore } from "./store.ts";

type SignedIn = Extract<Session, { kind: "signed_in" }>;

export function You({ session }: { session: SignedIn }) {
  const active = activeMembership(session);
  return (
    <section className="sheet tab-sheet you-sheet" aria-labelledby="you-title">
      <header className="sheet-head">
        <h2 id="you-title" className="sheet-title">
          {active.group.name}
        </h2>
        <p className="sheet-sub">
          You play as {active.displayName}
          {active.role === "admin" ? ", and you run this group" : ""}
        </p>
      </header>

      <h3 className="section-title">Your groups</h3>
      <ul className="rows group-rows">
        {session.memberships.map((m) => (
          <li key={m.id}>
            <button
              className="row row-button"
              aria-pressed={m.group.id === session.groupId}
              onClick={() => sessionStore.dispatch({ type: "select_group", groupId: m.group.id })}
            >
              <span className="row-main">
                <span className="row-name">{m.group.name}</span>
                <span className="row-sub">As {m.displayName}</span>
              </span>
              {m.group.id === session.groupId && (
                <svg className="check" viewBox="0 0 24 24" width="22" height="22" aria-hidden>
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
              )}
            </button>
          </li>
        ))}
      </ul>
      <a className="text-button" href={hrefFor("welcome")}>
        Create or join another group
      </a>

      <DeviceLink token={session.token} />
      {active.role === "admin" && <AdminBlock key={active.group.id} membership={active} />}
      <SignOut />

      <footer className="credits">
        <p>City and place data, including the bonus round's places in Norway, © GeoNames (geonames.org), CC BY 4.0, modified. Country and state borders from Natural Earth (public domain).</p>
        <p>
          Globe imagery: Blue Marble Next Generation imagery by Reto Stöckli, NASA Earth Observatory. We acknowledge the use of imagery provided by
          services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).
        </p>
        <p>
          States, provinces, counties and municipalities © OpenStreetMap contributors and Overture Maps Foundation, ODbL 1.0, with data from
          geoBoundaries, Esri Community Maps contributors and LINZ (CC BY 4.0).
        </p>
        <p>Brazil's municipalities from geoBoundaries (CC BY 3.0 IGO), source IBGE.</p>
      </footer>
    </section>
  );
}

function DeviceLink({ token }: { token: string }) {
  const link = `${location.origin}${location.pathname}#/join/${token}`;
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setState("copied");
    } catch {
      setState("manual");
    }
  }
  return (
    <div className="block">
      <h3 className="section-title">Play on your other devices</h3>
      <p>Open this link on your other devices to play as the same person, in every group above.</p>
      <button className="button secondary" onClick={copy}>
        {state === "copied" ? "Copied" : "Copy link"}
      </button>
      {state === "manual" && (
        <input className="link-input" readOnly value={link} aria-label="Device link" onFocus={(e) => e.currentTarget.select()} autoFocus />
      )}
      <p className="field-hint">The link is a key to your account. Do not share it with anyone, not even your group.</p>
    </div>
  );
}

function AdminBlock({ membership }: { membership: Membership }) {
  return (
    <div className="block">
      <h3 className="section-title">Group settings</h3>
      <p className="field-hint">Only you can change these, because you created {membership.group.name}.</p>
      <UpdateForm membership={membership} field="name" />
      <UpdateForm membership={membership} field="password" />
    </div>
  );
}

const UPDATE_COPY = {
  name: { label: "Group name", action: "Rename group", done: "Renamed", hint: "Use 2 to 32 characters for the group name." },
  password: {
    label: "New group password",
    action: "Change password",
    done: "Password changed. Tell your group the new one.",
    hint: "Use at least 4 characters for the password.",
  },
} as const;

function UpdateForm({ membership, field }: { membership: Membership; field: "name" | "password" }) {
  const copy = UPDATE_COPY[field];
  const [value, setValue] = useState(field === "name" ? membership.group.name : "");
  const [error, setError] = useState<string | undefined>();
  const [status, setStatus] = useState<"idle" | "busy" | "done">("idle");

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = UpdateGroupRequestSchema.safeParse({ [field]: value } satisfies UpdateGroupRequest);
    if (!parsed.success) return setError(copy.hint);
    setStatus("busy");
    try {
      const group = await api.updateGroup(membership.group.id, parsed.data);
      sessionStore.dispatch({ type: "group_updated", group });
      if (field === "password") setValue("");
      setStatus("done");
    } catch (err) {
      setStatus("idle");
      setError(
        err instanceof ApiRequestError && err.code === "group_name_taken"
          ? "A group with that name already exists. Pick another name."
          : errorMessage(err),
      );
    }
  }

  return (
    <form className="inline-form" onSubmit={submit} noValidate>
      <Field
        label={copy.label}
        type={field === "password" ? "password" : "text"}
        autoComplete={field === "password" ? "new-password" : "off"}
        value={value}
        onChange={(v) => {
          setValue(v);
          setError(undefined);
          setStatus("idle");
        }}
        error={error}
      />
      <div className="inline-actions">
        <button className="button secondary" type="submit" disabled={status === "busy"}>
          {copy.action}
        </button>
        {status === "done" && (
          <p className="done" role="status">
            {copy.done}
          </p>
        )}
      </div>
    </form>
  );
}

function SignOut() {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="block">
      {confirming ? (
        <>
          <p>Copy your device link first. Without it you can only join again under a new name, and your scores stay with the old one.</p>
          <div className="actions">
            <button
              className="button danger"
              onClick={() => {
                sessionStore.dispatch({ type: "sign_out" });
                navigate("play", { replace: true });
              }}
            >
              Sign out
            </button>
            <button className="button secondary" onClick={() => setConfirming(false)}>
              Stay signed in
            </button>
          </div>
        </>
      ) : (
        <button className="text-button" onClick={() => setConfirming(true)}>
          Sign out on this device
        </button>
      )}
    </div>
  );
}
