/** A relative path resolved to a location outside the workspace root. */
export class PathEscapeError extends Error {
  readonly attempted: string;
  readonly root: string;
  constructor(attempted: string, root: string) {
    super(`Path "${attempted}" escapes the workspace root "${root}"`);
    this.name = "PathEscapeError";
    this.attempted = attempted;
    this.root = root;
  }
}

/** edit() could not find the old string at all. */
export class EditNotFoundError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`edit: old string not found in "${path}"`);
    this.name = "EditNotFoundError";
    this.path = path;
  }
}

/** edit() found the old string more than once and replaceAll was not set. */
export class EditAmbiguousError extends Error {
  readonly path: string;
  readonly matches: number;
  constructor(path: string, matches: number) {
    super(
      `edit: old string appears ${matches} times in "${path}". Pass a longer, unique string or { replaceAll: true }.`,
    );
    this.name = "EditAmbiguousError";
    this.path = path;
    this.matches = matches;
  }
}
