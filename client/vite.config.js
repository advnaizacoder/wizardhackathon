import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Proxy /api to the Express server in dev so the frontend can use relative URLs.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true, // expose on 0.0.0.0 for Replit
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
});
