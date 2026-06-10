/**
 * oxygen-forge — low-level, framework-agnostic tools for AI-powered desktop apps.
 *
 * Prefer subpath imports for tree-shaking (`oxygen-forge/nim`, `oxygen-forge/fs`, ...).
 * This barrel re-exports everything for convenience.
 */
export * as proc from "./proc/index.js";
export * as fs from "./fs/index.js";
export * as git from "./git/index.js";
export * as nim from "./nim/index.js";
export * as events from "./events/index.js";
export * as agent from "./agent/index.js";
export * as history from "./history/index.js";
