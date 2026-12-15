import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// Fixed port: the Tauri shell points its dev URL here.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  // Relative asset URLs: the built page works from any folder, and inside Tauri.
  base: "./",
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Two pages: the app, and the small dictation indicator window.
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        indicator: path.resolve(__dirname, "indicator.html"),
      },
    },
  },
});
