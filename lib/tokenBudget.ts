import { Tiktoken } from "js-tiktoken/lite";
import ranks from "js-tiktoken/ranks/o200k_base";

let encoder: Tiktoken | undefined;
function encode(text: string) {
  encoder ??= new Tiktoken(ranks);
  return encoder.encode(text, [], []);
}

export function tokenCount(text: string) {
  return encode(text).length;
}

export function fitsTokens(text: string, limit: number) {
  return Buffer.byteLength(text) <= limit || tokenCount(text) <= limit;
}

/** Keep recent context at the end, or the start of a ranked source/profile. */
export function fitTokens(text: string, limit: number, keep: "start" | "end" = "start") {
  if (limit <= 0) return "";
  if (Buffer.byteLength(text) <= limit) return text;
  const ids = encode(text);
  if (ids.length <= limit) return text;
  return encoder!.decode(keep === "end" ? ids.slice(-limit) : ids.slice(0, limit)).replace(/^\uFFFD+|\uFFFD+$/g, "");
}
