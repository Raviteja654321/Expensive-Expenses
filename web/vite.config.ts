import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  // Relative paths so the same build works at a domain root or a sub-path (e.g. GitHub Pages).
  base: "./",
  // Build stamp shown in Settings → Diagnostics and in shared reports.
  define: { __BUILD__: JSON.stringify(new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC") },
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
});
