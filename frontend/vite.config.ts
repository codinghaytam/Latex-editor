import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    include: ["nspell"],
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    commonjsOptions: {
      include: [/nspell/, /node_modules/],
    },
    rollupOptions: {
      output: {
        manualChunks: {
          monaco: ["monaco-editor"],
          pdfjs: ["pdfjs-dist"],
        },
      },
    },
  },
});
