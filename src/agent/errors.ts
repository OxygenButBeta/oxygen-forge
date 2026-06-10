export class AgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentError";
  }
}

/** A proposed tool call failed schema validation. */
export class ToolValidationError extends AgentError {
  readonly toolName: string;
  readonly issues: string[];
  constructor(toolName: string, issues: string[]) {
    super(`Tool "${toolName}" params invalid: ${issues.join("; ")}`);
    this.name = "ToolValidationError";
    this.toolName = toolName;
    this.issues = issues;
  }
}

/** The loop hit its max-consecutive-failures guard. */
export class MaxFailuresError extends AgentError {
  readonly failures: number;
  constructor(failures: number) {
    super(`Agent stopped after ${failures} consecutive failures`);
    this.name = "MaxFailuresError";
    this.failures = failures;
  }
}
