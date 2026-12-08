import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [tailwindcss()],
  publicDir: false,
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:3000"
    }
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: "src/main.ts",
      output: {
        format: "es",
        entryFileNames: "client.js",
        // One stylesheet, served next to client.js and linked by the server
        // rendered document.
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith(".css")) ? "client.css" : "assets/[name][extname]"
      }
    }
  }
})
