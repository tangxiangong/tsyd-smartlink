import type { Plugin } from "vite";
import { posix } from "node:path";

/** Keep workspace pages in their WeChat subpackage instead of Taro's main common chunk. */
export function workspaceChunks(): Plugin {
  return {
    name: "smartlink-workspace-chunks",
    enforce: "post",
    configResolved(config) {
      const output = config.build.rollupOptions.output;
      for (const options of Array.isArray(output) ? output : [output]) {
        if (!options || typeof options.manualChunks !== "function") continue;
        const taroChunks = options.manualChunks;
        options.manualChunks = (id, context) => {
          if (id.endsWith("?page-loader=true")) return;
          const path = id.replace(/\\/g, "/");
          if (path.includes("/node_modules/xlsx/")) return "workspace/xlsx";
          if (path.includes("/miniprogram/workspace/")) {
            return "workspace/shared";
          }
          return taroChunks(id, context);
        };
      }
    },
    renderDynamicImport({ targetModuleId }) {
      // WeChat loads the subpackage before resolving this cross-package module.
      if (targetModuleId?.replace(/\\/g, "/").includes("/node_modules/xlsx/")) {
        return { left: "require.async(", right: ")" };
      }
    },
    generateBundle(_, bundle) {
      const sharedStyle = "workspace/shared.wxss";
      if (!Object.values(bundle).some((asset) => asset.fileName === sharedStyle)) return;
      // Subpackage styles must be imported by its pages, never by app.wxss.
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk" || !chunk.facadeModuleId?.endsWith("?page-loader=true") || !chunk.fileName.startsWith("workspace/")) continue;
        const fileName = chunk.fileName.replace(/\.js$/, ".wxss");
        const prefix = `@import "${posix.relative(posix.dirname(fileName), sharedStyle)}";\n`;
        const existing = Object.values(bundle).find((asset) => asset.fileName === fileName);
        if (existing?.type === "asset") existing.source = prefix + existing.source;
        else this.emitFile({ type: "asset", fileName, source: prefix });
      }
    },
  };
}
