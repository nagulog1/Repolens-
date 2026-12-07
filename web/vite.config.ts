import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Proxy API + auth to the Node server so cookies are same-origin in dev.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:4000",
      "/auth": "http://localhost:4000",
    },
  },
});
