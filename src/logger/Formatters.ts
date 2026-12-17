import type { TransformableInfo } from "logform";
import { isDictionary } from "../helpers/typeGuards";

// If the log entry contains an error then extract the stack trace as the error message.
export function errorStackTracerFormatter(info: TransformableInfo) {
  if (info.error) {
    info.error = handleRecursiveErrorArray(info.error);
  }
  return info;
}

// Replace each native bigint, Ethers BigNumber and bn.js BN with its decimal string via a JSON round trip, leaving
// plain JSON data. If the entry can't be serialized (e.g. it is circular) then return it unmodified.
export function bigNumberFormatter(info: TransformableInfo): TransformableInfo {
  try {
    const replaced: object = JSON.parse(JSON.stringify(info, bigNumberReplacer));
    // Spreading info first keeps winston's symbol properties, which JSON drops, without mutating the caller's object.
    return { ...info, ...replaced };
  } catch (_) {
    return info;
  }
}

// Handle case where `error` is an array of errors and we want to display all of the error stacks recursively.
// i.e. `error` is in the shape: [[Error, Error], [Error], [Error, Error]]
export function handleRecursiveErrorArray(error: unknown): unknown {
  // If error is not an array, then just return error information for there is no need to recurse further.
  if (!Array.isArray(error)) return describeError(error);
  // Recursively add all errors to an array and flatten the output.
  return error.map(handleRecursiveErrorArray).flat();
}

// Any truthy stack or message is returned as-is, so a non-string message (e.g. an RPC error object) keeps its detail.
function describeError(error: unknown): unknown {
  if (isDictionary(error) && error.stack) return error.stack;
  if (isDictionary(error) && error.message) return error.message;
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

// this[key] is the raw value, before toJSON turns a BigNumber into {type, hex} and a BN into hex. JSON.stringify throws
// on a native bigint, and stringifiableBigNumberLike misses it as a primitive.
function bigNumberReplacer(this: object, key: string, value: unknown): unknown {
  const raw: unknown = Reflect.get(this, key);
  return typeof raw === "bigint" || stringifiableBigNumberLike(raw) ? String(raw) : value;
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
