import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";
import { defineConfig } from "vite";
let buildSha = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.CF_PAGES_COMMIT_SHA ?? process.env.GITHUB_SHA ?? process.env.VITE_APP_VERSION ?? "local";
if (buildSha === "local") { try { buildSha = execSync("git rev-parse --short HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* New standalone app before repository initialization. */ } }
export default defineConfig({ plugins: [react()], build: { outDir: "dist/client", emptyOutDir: true }, define: { __APP_BUILD_SHA__: JSON.stringify(buildSha) }, server: { proxy: { "/api": "http://127.0.0.1:8796" } } });
