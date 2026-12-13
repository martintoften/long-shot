import { lazy, Suspense } from "react";
import { AppShell } from "./app/AppShell.tsx";
import { parseRoute, useHash } from "./app/router.ts";

// The globe sandbox is dev only: behind import.meta.env.DEV, so production builds drop it and its chunk entirely.
const Sandbox = import.meta.env.DEV ? lazy(() => import("./sandbox/Sandbox.tsx")) : null;

export function App() {
  const route = parseRoute(useHash());
  if (Sandbox && route.name === "sandbox") {
    return (
      <Suspense fallback={null}>
        <Sandbox />
      </Suspense>
    );
  }
  return <AppShell />;
}
