import type { Plugin } from "vite";

export function normalizeSkylineStyles(css: string): string {
  // Taro skips PX during pxtransform; Skyline requires the resulting unit in lowercase.
  // Preserve URLs, identifiers, quoted content and comments; only dimensions change case.
  return css.replace(
    /(url\((?:\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)"'\\])*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/)|(?<![\w.#-])(-?(?:\d*\.)?\d+)(?:PX|Px)\b|(?<!:):(before|after)\b/g,
    (match, literal: string | undefined, dimension: string | undefined, pseudo: string | undefined) =>
      literal ?? (dimension !== undefined ? `${dimension}px` : pseudo ? `::${pseudo}` : match),
  );
}

export function skylineStyles(): Plugin {
  return {
    name: "smartlink-skyline-styles",
    enforce: "post",
    generateBundle(_, bundle) {
      for (const asset of Object.values(bundle)) {
        if (asset.type === "asset" && asset.fileName.endsWith(".wxss")) {
          asset.source = normalizeSkylineStyles(String(asset.source));
        }
      }
    },
  };
}
