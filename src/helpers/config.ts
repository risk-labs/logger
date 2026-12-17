import * as ss from "superstruct";
import { isDictionary } from "./typeGuards";

// Parses a transport's JSON env config, returning undefined for `{ "disabled": true }` without validating the rest.
// Errors name the variable and the failing path but never echo values: these configs hold webhook URLs and tokens.
export function parseTransportConfig<T>(name: string, raw: string, create: (config: unknown) => T): T | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  if (!isDictionary(value)) throw new Error(`${name} must be a JSON object`);

  const { disabled = false, ...config } = value;
  if (typeof disabled !== "boolean") throw new Error(`Invalid ${name} at disabled: expected boolean`);
  if (disabled) return undefined;

  try {
    return create(config);
  } catch (error) {
    if (!(error instanceof ss.StructError)) throw error;
    const reason =
      error.type === "never"
        ? "unexpected key"
        : `expected ${error.type}${error.refinement ? ` (${error.refinement})` : ""}`;
    throw new Error(`Invalid ${name} at ${error.path.join(".") || "root"}: ${reason}`);
  }
}
