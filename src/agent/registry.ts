import type { ToolDefinition } from "./types.js";

/** A collection of tools the agent can call, keyed by name. */
export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  register<P, R>(tool: ToolDefinition<P, R>): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered`);
    }
    this.tools.set(tool.name, tool as ToolDefinition);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  /** Render the tool list as text for a text-protocol system prompt. */
  describeForPrompt(): string {
    return this.list()
      .map((t) => {
        const schema = JSON.stringify(t.parameters);
        return `- ${t.name}: ${t.description}\n  params schema: ${schema}`;
      })
      .join("\n");
  }

  /** Render tools in OpenAI native-tools format. */
  toNativeTools(): Array<{
    type: "function";
    function: { name: string; description: string; parameters: unknown };
  }> {
    return this.list().map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
}
