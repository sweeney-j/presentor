import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(rootDir, "src/electron/renderer"),
  base: "./",
  build: {
    outDir: path.resolve(rootDir, "dist/renderer"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(rootDir, "src/electron/renderer/index.html"),
        presenter: path.resolve(rootDir, "src/electron/renderer/presenter.html"),
      },
    },
  },
});
