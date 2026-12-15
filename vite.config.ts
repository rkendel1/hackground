import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // The public demo runs the dev server behind Fly's hostname (hackground.fly.dev), which Vite blocks by default.
  server: { allowedHosts: true },
});
