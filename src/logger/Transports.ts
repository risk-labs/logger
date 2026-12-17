// This module generates transport objects for the winston logger to push messages to. Each factory reads its own
// environment variable and returns the transports it configures, so consumers can compose the set they need and inject
// their own factories alongside the defaults.

// Transport objects
import { createConsoleTransport } from "./ConsoleTransport";
import { createJsonTransport } from "./JsonTransport";
import { createSlackTransport, createConfig as slackCreateConfig } from "./SlackTransport";
import { PagerDutyV2Transport, createConfig as pagerDutyV2CreateConfig } from "./PagerDutyV2Transport";
import { IncidentIOTransport, createConfig as incidentIOCreateConfig } from "./IncidentIOTransport";
import { parseTransportConfig } from "../helpers/config";
import type Transport from "winston-transport";
import dotenv from "dotenv";
import minimist from "minimist";

// quiet suppresses dotenv's startup log line; this config() runs as an import side effect in every consumer.
dotenv.config({ quiet: true });
const argv = minimist(process.argv.slice(), {});

export type TransportFactory = (env: NodeJS.ProcessEnv) => Transport[];

// If there is "test" in the arguments then skip transports that notify external services.
const isTest = (): boolean => argv._.indexOf("test") != -1;

// Loaded lazily so consumers logging only to the console do not pay for the GCP client.
function createGcpTransport(options?: { redirectToStdout: boolean }): Transport {
  const { LoggingWinston } = require("@google-cloud/logging-winston");
  return new LoggingWinston(options);
}

export const platformTransports: TransportFactory = (env) => {
  switch (env.ENVIRONMENT) {
    // In serverless mode add the GCP winston transport and a JSON console transport.
    case "serverless":
      return [createGcpTransport(), createJsonTransport()];
    case "production":
      return [createGcpTransport()];
    // Emit GCP-structured JSON log entries to stdout for ingestion by the Cloud Logging Agent rather than calling the
    // Cloud Logging API directly. This avoids the gax 60s API timeout failure mode while preserving severity mapping and
    // resource detection. Suitable for Cloud Run / Cloud Functions / GKE workloads where the runtime already tails
    // container stdout.
    // https://github.com/googleapis/nodejs-logging-winston#alternative-way-to-ingest-logs-in-google-cloud-managed-environments
    case "serverless-gcp":
      return [createGcpTransport({ redirectToStdout: true })];
    default:
      return [createConsoleTransport()];
  }
};

// The factories below throw on an invalid config, except incident.io's. `null` or `{ "disabled": true }` turns any off.
export const slackTransports: TransportFactory = (env) => {
  if (isTest() || !env.SLACK_CONFIG) return [];
  const config = parseTransportConfig("SLACK_CONFIG", env.SLACK_CONFIG, slackCreateConfig);
  return config ? [createSlackTransport(config)] : [];
};

export const incidentIOTransports: TransportFactory = (env) => {
  if (isTest() || !env.INCIDENT_IO_CONFIG) return [];
  try {
    const config = parseTransportConfig("INCIDENT_IO_CONFIG", env.INCIDENT_IO_CONFIG, incidentIOCreateConfig);
    return config ? [new IncidentIOTransport({ level: "error" }, config)] : [];
  } catch (error) {
    // An invalid incident.io config must not disable PagerDuty. parseTransportConfig's errors omit the token.
    console.error(`${error instanceof Error ? error.message : "Invalid INCIDENT_IO_CONFIG"}; incident.io disabled`);
    return [];
  }
};

export const pagerDutyV2Transports: TransportFactory = (env) => {
  if (isTest() || !env.PAGER_DUTY_V2_CONFIG) return [];
  const config = parseTransportConfig("PAGER_DUTY_V2_CONFIG", env.PAGER_DUTY_V2_CONFIG, pagerDutyV2CreateConfig);
  return config ? [new PagerDutyV2Transport({ level: "error" }, config)] : [];
};

export const defaultTransportFactories: TransportFactory[] = [
  platformTransports,
  slackTransports,
  incidentIOTransports,
  pagerDutyV2Transports,
];
