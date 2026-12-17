import type { TransformableInfo } from "logform";
import { isDictionary } from "../helpers/typeGuards";

// If the log entry contains an error then extract the stack trace as the error message.
export function errorStackTracerFormatter(info: TransformableInfo) {
  if (info.error) {
    info.error = handleRecursiveErrorArray(info.error);
  }
  return info;
}

// Iterate over each element in the log and see if it is a big number. if it is, then try casting it to a string to
// make it more readable. If something goes wrong in parsing the object (it's too large or something else) then simply
// return the original log entry without modifying it.
export function bigNumberFormatter(info: TransformableInfo): TransformableInfo {
  try {
    // Replacements is undefined if and only if no BigNumbers were found, in which case the original object is returned.
    const replacements = replaceBigNumbers(info);
    if (!replacements) return info;
    const out: TransformableInfo = { ...info, ...replacements };

    // Because winston depends on some non-enumerable symbol properties, we explicitly copy those over, as they are not
    // handled in replaceBigNumbers. This only needs to happen if logEntry is being replaced.
    for (const symbol of Object.getOwnPropertySymbols(info)) out[symbol] = info[symbol];
    return out;
  } catch (_) {
    return info;
  }
}

// Handle case where `error` is an array of errors and we want to display all of the error stacks recursively.
// i.e. `error` is in the shape: [[Error, Error], [Error], [Error, Error]]
export function handleRecursiveErrorArray(error: unknown): string | unknown[] {
  // If error is not an array, then just return error information for there is no need to recurse further.
  if (!Array.isArray(error)) return describeError(error);
  // Recursively add all errors to an array and flatten the output.
  return error.map(handleRecursiveErrorArray).flat();
}

function describeError(error: unknown): string {
  const stack = isDictionary(error) ? error.stack : undefined;
  const message = isDictionary(error) ? error.message : undefined;
  if (typeof stack === "string" && stack) return stack;
  if (typeof message === "string" && message) return message;
  return String(error) || "could not extract error info";
}

// Adds the bot and run identifiers to every log.
export function botIdentifyFormatter(botIdentifier: string, runIdentifier: string) {
  return function (info: TransformableInfo) {
    info["bot-identifier"] = botIdentifier;
    info["run-identifier"] = runIdentifier;
    return info;
  };
}

// Traverse a potentially nested object and replace any element that is a native bigint, an Ethers BigNumber or a
// bn.js BN with the string version of it for easy logging. Returns the replaced entries, or undefined if nothing changed.
function replaceBigNumbers(obj: object): Record<string, unknown> | undefined {
  // This does a DFS, recursively calling this function to find the desired value for each key.
  // It doesn't modify the original object. Instead, it creates an array of keys and updated values.
  let copyNeeded = false;
  const replacements = Object.entries(obj).map(([key, value]): [string, unknown] => {
    const replaced = replaceBigNumber(value);
    // This will catch any values that were changed by value _or_ by reference.
    if (replaced !== value) copyNeeded = true;
    return [key, replaced];
  });
  // Only copy if something changed.
  return copyNeeded ? Object.fromEntries(replacements) : undefined;
}

function replaceBigNumber(value: unknown): unknown {
  // Native bigints are primitives, so stringifiableBigNumberLike misses them; JSON.stringify throws on them.
  if (typeof value === "bigint" || stringifiableBigNumberLike(value)) return String(value);
  if (typeof value !== "object" || value === null) return value;
  if ("toJSON" in value && typeof value.toJSON === "function") return value.toJSON();
  const replacements = replaceBigNumbers(value);
  if (!replacements) return value;
  // Arrays are copied as arrays.
  return Array.isArray(value) ? Object.assign([], replacements) : replacements;
}

// This function is a best effort dependency-free reimplementation of the following evaluation:
// (BigNumber.isBigNumber(value) || BN.isBN(value))
// `BigNumber` in the line above is from ethers before v6
function stringifiableBigNumberLike(value: unknown): boolean {
  if (!isDictionary(value)) return false;

  // Must be stringifiable first
  if (typeof value.toString !== "function") return false;

  // - Ethers BigNumber v5 instances have `_isBigNumber === true`.
  if (value._isBigNumber === true) return true;

  // - bn.js: mimic BN.isBN without importing BN.
  return isBnJsLike(value);
}

// Mimic the isBN function from bn.js
// https://github.com/indutny/bn.js/blob/6db7c3818569423b94ebcf2bdff90fcfb9c47f6d/lib/bn.js#L61
function isBnJsLike(candidate: Record<string, unknown>): boolean {
  const ctor = candidate.constructor;
  // bn.js sets BN.wordSize = 26
  const BNWordSize = 26;
  return (
    typeof ctor === "function" && "wordSize" in ctor && ctor.wordSize === BNWordSize && Array.isArray(candidate.words)
  );
}

// Some transports do not support markdown formatted links (e.g. <https://google.com|google.com>). This method removes
// the text anchor and leave plain URLs in the message.
export function removeAnchorTextFromLinks(msg: string): string {
  const anchorTextRegex = /<([^|]+)\|[^>]+>/g;
  // $1 is a backreference to the first capture group containing plain URL.
  return msg.replace(anchorTextRegex, "$1");
}
