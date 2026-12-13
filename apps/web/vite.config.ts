import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// MAPTAP_WEB_PORT and MAPTAP_API_PORT let a second dev stack (the app e2e) run beside the default one.
const webPort = Number(process.env.MAPTAP_WEB_PORT ?? 5173);
const apiPort = Number(process.env.MAPTAP_API_PORT ?? 8787);

export default defineConfig({
  plugins: [react()],
  server: {
    port: webPort,
    strictPort: true,
    proxy: { "/api": `http://localhost:${apiPort}` },
    // The workspace root is servable through /@fs. The city answers must never be: they are the game's secret.
    // Setting deny replaces Vite's defaults, so they are repeated here.
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/apps/api/data/**"] },
  },
});
