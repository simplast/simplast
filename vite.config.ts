import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** After production build, copy 3D Tiles folder so `/outputs/clean_td/...` works on static hosts. */
function copyCleanTdToDist(): import("vite").Plugin {
  return {
    name: "copy-clean-td-to-dist",
    apply: "build",
    closeBundle() {
      const src = process.env.CLEAN_TD_SOURCE
        ? path.resolve(process.env.CLEAN_TD_SOURCE)
        : path.resolve(__dirname, "../ifc-tiler/outputs/clean_td");
      const dest = path.resolve(__dirname, "dist/outputs/clean_td");
      if (!fs.existsSync(src)) {
        console.warn(
          `[copy-clean-td] Skipped: folder not found:\n  ${src}\n` +
            `Generate tiles there, or set CLEAN_TD_SOURCE to an absolute path before pnpm build.`,
        );
        return;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(src, dest, { recursive: true });
      console.log(`[copy-clean-td] Copied tileset → ${dest}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), copyCleanTdToDist()],
});
