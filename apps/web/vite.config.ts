import { defineConfig } from "vite"

export default defineConfig({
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
        assetFileNames: "assets/[name][extname]"
      }
    }
  }
})
