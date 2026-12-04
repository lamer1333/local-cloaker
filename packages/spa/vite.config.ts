import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // SPA routing — /_view must work on hard refresh
    historyApiFallback: true,
  },
});
