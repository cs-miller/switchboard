import { defineConfig } from "vite-plus";

export default defineConfig({
  // The App Directory in the test platform has the URLs of both apps, so their ports are fixed.
  server: { port: 4001, strictPort: true },
});
