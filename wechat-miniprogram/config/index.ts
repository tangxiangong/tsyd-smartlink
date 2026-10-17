import { defineConfig, type UserConfigExport } from "@tarojs/cli";
import { workspaceChunks } from "./workspace-chunks";
import { skylineStyles } from "./skyline-styles";

export default defineConfig<"vite">({
  projectName: "tsyd-smartlink-miniprogram",
  date: "2026-07-28",
  designWidth: 750,
  sourceRoot: "miniprogram",
  outputRoot: "dist",
  framework: "react",
  compiler: { type: "vite", vitePlugins: [workspaceChunks(), skylineStyles()] },
  defineConstants: {
    __APP_VERSION__: JSON.stringify("0.6.0"),
  },
  cache: {
    enable: true,
  },
  copy: {
    patterns: [
      { from: "../shared/assets", to: "dist/assets" },
      { from: "miniprogram/sitemap.json", to: "dist/sitemap.json" },
    ],
    options: {},
  },
  mini: {
    postcss: {
      pxtransform: {
        enable: true,
        config: {},
      },
      cssModules: {
        enable: false,
        config: {
          namingPattern: "module",
          generateScopedName: "[name]__[local]___[hash:base64:5]",
        },
      },
    },
  },
} satisfies UserConfigExport<"vite">);
