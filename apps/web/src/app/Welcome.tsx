import { useState, type FormEvent } from "react";
import { CreateGroupRequestSchema, JoinGroupRequestSchema } from "@maptap/shared";
import { ApiRequestError } from "../api/client.ts";
import { Field } from "./Field.tsx";
import { capitalize, CITIES_PER_GAME } from "./format.ts";
import { noticeText } from "./NoticeLine.tsx";
import { hrefFor, navigate } from "./router.ts";
import type { Notice } from "./session.ts";
import { api, errorMessage, sessionStore } from "./store.ts";

type Mode = "create" | "join";
type FieldName = "groupName" | "groupPassword" | "displayName" | "creationPassword";
type Errors = { [K in FieldName | "form"]?: string | undefined };

/** What to say when a value breaks the shared schema. Plain words, no rule numbers the player cannot see. */
const FORMAT_HINTS: Record<FieldName, string> = {
  groupName: "Use 2 to 32 characters for the group name.",
  groupPassword: "Use at least 4 characters for the password.",
  displayName: "Use 2 to 24 characters for your name.",
  creationPassword: "That creation password is too long.",
};

/** Server answers that belong under a field, in the words the plan gives them. */
function serverErrors(mode: Mode, e: unknown, askedForCreationPassword: boolean): Errors {
  if (!(e instanceof ApiRequestError)) return { form: errorMessage(e) };
  switch (e.code) {
    case "bad_password":
      if (mode === "join") return { groupPassword: "That password does not match this group." };
      return { creationPassword: askedForCreationPassword ? "That creation password is not right. Ask whoever runs this server." : undefined };
    case "group_name_taken":
      return { groupName: "A group with that name already exists. Pick another name, or join that group instead." };
    case "name_taken":
      return { displayName: "Someone in this group already uses that name." };
    case "already_member":
      return { groupName: "This device is already in that group. Pick it in the You tab." };
    case "unauthorized":
      return { form: "This device was signed out. Send the form again to start fresh." };
    default:
      return { form: errorMessage(e) };
  }
}

export function Welcome({ signedIn, notice }: { signedIn: boolean; notice: Notice | null }) {
  const [mode, setMode] = useState<Mode | null>(null);
  return (
    <section className="welcome" aria-labelledby="welcome-title">
      <div className="sheet welcome-sheet">
        {signedIn && (
          <a className="back" href={hrefFor("you")}>
            Back
          </a>
        )}
        <h1 id="welcome-title" className="welcome-title">
          {signedIn ? "Play in another group" : "Find cities on a globe with no borders."}
        </h1>
        {!signedIn && !mode && (
          <p className="welcome-lede">{capitalize(CITIES_PER_GAME)} cities a game. Hold on the globe where you think each one is, and see how close you got.</p>
        )}
        {notice && <p className="notice-inline">{noticeText(notice)}</p>}
        {mode === null ? (
          <div className="actions stacked">
            <button className="button primary wide" onClick={() => setMode("create")}>
              Create a group
            </button>
            <button className="button secondary wide" onClick={() => setMode("join")}>
              Join a group
            </button>
          </div>
        ) : (
          <EnterForm key={mode} mode={mode} onSwitch={() => setMode(mode === "create" ? "join" : "create")} />
        )}
      </div>
    </section>
  );
}

function EnterForm({ mode, onSwitch }: { mode: Mode; onSwitch: () => void }) {
  const [values, setValues] = useState<Record<FieldName, string>>({ groupName: "", groupPassword: "", displayName: "", creationPassword: "" });
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [askCreationPassword, setAskCreationPassword] = useState(false);

  const set = (name: FieldName) => (value: string) => {
    setValues((v) => ({ ...v, [name]: value }));
    setErrors((e) => ({ ...e, [name]: undefined, form: undefined }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const raw = {
      groupName: values.groupName,
      groupPassword: values.groupPassword,
      displayName: values.displayName,
      ...(mode === "create" && askCreationPassword && { creationPassword: values.creationPassword }),
    };
    const parsed = mode === "create" ? CreateGroupRequestSchema.safeParse(raw) : JoinGroupRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as FieldName;
        next[field] ??= FORMAT_HINTS[field];
      }
      setErrors(next);
      return;
    }
    setBusy(true);
    try {
      const res = mode === "create" ? await api.createGroup(parsed.data) : await api.joinGroup(parsed.data);
      const token = res.token ?? sessionStore.token();
      if (!token) throw new Error("The server did not hand out a key for this device. Try again.");
      sessionStore.dispatch({ type: "entered", token, membership: res.membership });
      navigate("play");
    } catch (err) {
      if (mode === "create" && err instanceof ApiRequestError && err.code === "bad_password" && !askCreationPassword) {
        setAskCreationPassword(true);
      }
      setErrors(serverErrors(mode, err, askCreationPassword));
      setBusy(false);
    }
  }

  const creating = mode === "create";
  return (
    <form className="enter-form" onSubmit={submit} noValidate>
      {/* The switch sits by the title, so the submit button can be the last thing and stay pinned on short screens. */}
      <div className="form-head">
        <h2 className="form-title">{creating ? "Create a group" : "Join a group"}</h2>
        <button className="text-button" type="button" onClick={onSwitch}>
          {creating ? "Join a group instead" : "Create a group instead"}
        </button>
      </div>
      <Field label="Group name" value={values.groupName} onChange={set("groupName")} error={errors.groupName} autoComplete="organization" />
      <Field
        label="Group password"
        type="password"
        value={values.groupPassword}
        onChange={set("groupPassword")}
        error={errors.groupPassword}
        autoComplete={creating ? "new-password" : "current-password"}
        hint={creating ? "Everyone who joins types this. Share it with your friends." : undefined}
      />
      <Field
        label="Your name in this group"
        value={values.displayName}
        onChange={set("displayName")}
        error={errors.displayName}
        autoComplete="nickname"
      />
      {creating && askCreationPassword && (
        <Field
          label="Creation password"
          type="password"
          value={values.creationPassword}
          onChange={set("creationPassword")}
          error={errors.creationPassword}
          hint="This server asks for a creation password."
          autoFocus
        />
      )}
      {errors.form && (
        <p className="field-error" role="alert">
          {errors.form}
        </p>
      )}
      <div className="sheet-actions">
        <button className="button primary wide" type="submit" disabled={busy}>
          {busy ? (creating ? "Creating the group" : "Joining") : creating ? "Create a group" : "Join the group"}
        </button>
      </div>
    </form>
  );
}
