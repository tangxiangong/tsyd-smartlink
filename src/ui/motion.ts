/** 动效时长与过渡令牌，与 Rust `crates/smartlink-native/src/ui/mod.rs` 及 `DESIGN.md` 保持一致。 */
export const MOTION_FAST_MS = 100;
export const MOTION_BASE_MS = 150;
export const MOTION_SLOW_MS = 200;

export const transitionColorsFast = "transition-colors duration-100 ease-out motion-reduce:transition-none";
export const transitionColorsBase = "transition-colors duration-150 ease-out motion-reduce:transition-none";
export const transitionAllFast = "transition-all duration-100 ease-out motion-reduce:transition-none";
export const transitionTransformBase = "transition-transform duration-150 ease-out motion-reduce:transition-none";
export const transitionOpacityBase = "transition-opacity duration-150 ease-out motion-reduce:transition-none";
