export { Workspace, type FileStat, type EditOptions } from "./workspace.js";
export { buildTree, type TreeOptions, type TreeNode } from "./tree.js";
export {
  readTextSafeFromBuffer,
  detectBinary,
  type ReadSafeOptions,
  type ReadSafeResult,
} from "./read-safe.js";
export { watchDir, type WatchOptions, type FsWatcher, type FsChangeEvent } from "./watch.js";
export {
  buildIgnoreMatcher,
  DEFAULT_IGNORES,
  type IgnoreMatcher,
} from "./ignore.js";
export { PathEscapeError, EditNotFoundError, EditAmbiguousError } from "./errors.js";
