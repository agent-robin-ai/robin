import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import agents from "agents/vite";

// agents() transforms the @callable() decorators; Vite's Oxc does not support TC39 decorators yet.
export default defineConfig({
  plugins: [agents(), react(), tailwindcss(), cloudflare()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "console") } },
  // Lets Slack and Linear reach `npm run dev` through a Cloudflare quick tunnel.
  server: { allowedHosts: [".trycloudflare.com"] },
});
