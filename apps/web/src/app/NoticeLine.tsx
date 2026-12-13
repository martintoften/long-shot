import type { Notice } from "./session.ts";
import { sessionStore } from "./store.ts";

function listOf(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function noticeText(notice: Notice): string {
  switch (notice.kind) {
    case "linked":
      return `This device now plays as you in ${listOf(notice.groups)}.`;
    case "link_failed":
      return "That device link no longer works. Open a fresh link from your other device, or join with the group name and password.";
    case "bad_link":
      return "That link is not a complete device link. Copy it again from the You tab on your other device.";
    case "expired":
      return "This device was signed out. Join your group again to keep playing.";
  }
}

export function NoticeLine({ notice }: { notice: Notice }) {
  return (
    <div className="notice" role="status">
      <p>{noticeText(notice)}</p>
      <button className="notice-close" onClick={() => sessionStore.dispatch({ type: "dismiss_notice" })} aria-label="Dismiss">
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
}
