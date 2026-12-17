// This transport enables winston logging to send messages to the PagerDuty Events API v2.
import Transport from "winston-transport";
import { randomUUID } from "crypto";
import * as ss from "superstruct";

import { delay } from "../helpers/delay";
import { HttpError, postJson } from "../helpers/postJson";
import { removeAnchorTextFromLinks } from "./Formatters";
import { TransportError } from "./TransportError";

const EVENTS_URL = "https://events.pagerduty.com/v2/enqueue";
const POST_TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 3;

type TransportOptions = ConstructorParameters<typeof Transport>[0];
export type Severity = "critical" | "error" | "warning" | "info";
export type Action = "trigger" | "acknowledge" | "resolve";

const Config = ss.object({
  integrationKey: ss.string(),
  customServices: ss.optional(ss.record(ss.string(), ss.string())),
  logTransportErrors: ss.optional(ss.boolean()),
});
// Config object becomes a type
// {
//   integrationKey: string;
//   customServices?: Record<string,string>;
//   logTransportErrors?: boolean;
// }
export type Config = ss.Infer<typeof Config>;

// this turns an unknown ( like json parsed data) into a config, or throws an error
export function createConfig(config: unknown): Config {
  return ss.create(config, Config);
}

export class PagerDutyV2Transport extends Transport {
  private readonly integrationKey: string;
  private readonly customServices: { [key: string]: string };
  public readonly logTransportErrors: boolean;
  private pending = 0;
  constructor(
    winstonOpts: TransportOptions,
    { integrationKey, customServices = {}, logTransportErrors = false }: Config,
  ) {
    super(winstonOpts);
    this.integrationKey = integrationKey;
    this.customServices = customServices;
    this.logTransportErrors = logTransportErrors;
  }
  // pd v2 severity only supports critical, error, warning or info.
  public static convertLevelToSeverity(level?: string): Severity {
    if (!level) return "error";
    if (level === "warn") return "warning";
    if (level === "info" || level === "critical") return level;
    return "error";
  }

  // Getter for checking if the transport is flushed.
  get isFlushed(): boolean {
    return this.pending === 0;
  }

  // Note: info must be any because that's what the base class uses.
  async log(info: any, callback: (error?: unknown) => void): Promise<void> {
    this.pending++;
    // Deliver in the background so that a slow or retried post does not hold up the logger's other transports.
    callback();
    try {
      // we route to different pd services using the integration key (routing_key), or multiple services with the custom services object
      const routing_key = this.customServices[info.notificationPath] ?? this.integrationKey;
      // PagerDuty does not support anchor text in links, so remove it from markdown. Copy: other transports share info.
      const custom_details =
        typeof info.mrkdwn === "string" ? { ...info, mrkdwn: removeAnchorTextFromLinks(info.mrkdwn) } : info;
      const action: Action = "trigger";
      await this.deliver({
        routing_key,
        event_action: action,
        // Retries reuse the key, so PagerDuty dedupes a resend of an event it already accepted.
        dedup_key: randomUUID(),
        payload: {
          summary: `${info.level}: ${info.at} ⭢ ${info.message}`.slice(0, 1024),
          severity: PagerDutyV2Transport.convertLevelToSeverity(info.level),
          source: info["bot-identifier"] ? info["bot-identifier"] : undefined,
          // we can put any structured data in here as long as it is can be repped as json
          custom_details,
        },
      });
    } catch (error) {
      // We don't want to emit error if this same transport is used to log transport errors to avoid recursion.
      if (this.logTransportErrors) console.error("PagerDuty v2 error", error);
      else this.emit("error", new TransportError("PagerDuty V2", error, info));
    } finally {
      this.pending--;
    }
  }

  // Retries timeouts, network errors, 429 and 5xx. Any other status means PagerDuty rejected the event.
  private async deliver(body: unknown): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await postJson(EVENTS_URL, body, POST_TIMEOUT_MS);
      } catch (error) {
        const retryable = !(error instanceof HttpError) || error.status === 429 || error.status >= 500;
        if (!retryable || attempt === MAX_ATTEMPTS) {
          // PagerDuty's error body says which field it rejected.
          throw error instanceof HttpError ? new Error(`${error.message}: ${JSON.stringify(error.data)}`) : error;
        }
        await delay(2 ** (attempt - 1)); // 1s, then 2s
      }
    }
  }
}
