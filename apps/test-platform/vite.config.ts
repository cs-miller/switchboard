import { defineConfig } from "vite-plus";

export default defineConfig({
  // The App Directory in the test platform has the URLs of both apps, so their ports are fixed.
  build: {
    rolldownOptions: {
      input: ["index.html", "channel-selector.html", "intent-resolver.html"],
    },
  },
  server: { port: 4000, strictPort: true },
});
