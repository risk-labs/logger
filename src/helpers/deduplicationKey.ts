import { createHash } from "crypto";

// Scoped by bot and notification path, and hashed to fit PagerDuty's 255 character limit.
export function deduplicationKey(info: Record<string, unknown>, rawKey: string): string {
  return createHash("sha256")
    .update(JSON.stringify([info["bot-identifier"] ?? "", info.notificationPath ?? "", rawKey]))
    .digest("hex");
}
