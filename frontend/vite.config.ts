/// <reference types="vitest" />
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4114,
    // start.bat passes --host 0.0.0.0 so other computers on the network can
    // open the app; the backend itself stays on this computer and is reached
    // through this proxy. xfwd tells the backend which browser is asking.
    proxy: {
      "/api": { target: "http://localhost:8009", xfwd: true },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    css: false,
    // the wizard walk-throughs are long; a busy machine needs more than the default 5 s
    testTimeout: 20000,
  },
});
