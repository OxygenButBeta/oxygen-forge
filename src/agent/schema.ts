/**
 * A deliberately small JSON Schema subset, enough to validate tool params
 * without pulling in a full validator. Covers: type (object/array/string/number/
 * integer/boolean/null), properties, required, items, enum, and nested objects.
 */
export interface JSONSchema {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";
  properties?: Record<string, JSONSchema>;
  required?: string[];
  items?: JSONSchema;
  enum?: unknown[];
  description?: string;
  /** Allow extra keys not in `properties` (default true, matching JSON Schema). */
  additionalProperties?: boolean;
}

export interface ValidationResult {
  valid: boolean;
  issues: string[];
}

export function validate(value: unknown, schema: JSONSchema, pathPrefix = ""): ValidationResult {
  const issues: string[] = [];
  check(value, schema, pathPrefix || "$", issues);
  return { valid: issues.length === 0, issues };
}

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function check(value: unknown, schema: JSONSchema, path: string, issues: string[]): void {
  if (schema.enum) {
    if (!schema.enum.some((e) => deepEqual(e, value))) {
      issues.push(`${path}: must be one of ${JSON.stringify(schema.enum)}`);
    }
  }

  if (schema.type) {
    const actual = typeOf(value);
    const ok =
      schema.type === "integer"
        ? actual === "number" && Number.isInteger(value)
        : actual === schema.type;
    if (!ok) {
      issues.push(`${path}: expected ${schema.type}, got ${actual}`);
      return; // type mismatch → don't descend
    }
  }

  if (schema.type === "object" || schema.properties || schema.required) {
    if (typeOf(value) !== "object") {
      issues.push(`${path}: expected object`);
      return;
    }
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in obj)) issues.push(`${path}.${key}: required`);
    }
    if (schema.properties) {
      for (const [key, sub] of Object.entries(schema.properties)) {
        if (key in obj) check(obj[key], sub, `${path}.${key}`, issues);
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(obj)) {
          if (!(key in schema.properties)) issues.push(`${path}.${key}: unexpected property`);
        }
      }
    }
  }

  if (schema.type === "array" || schema.items) {
    if (!Array.isArray(value)) {
      issues.push(`${path}: expected array`);
      return;
    }
    if (schema.items) {
      value.forEach((item, i) => check(item, schema.items!, `${path}[${i}]`, issues));
    }
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
