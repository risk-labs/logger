// This module generates transport objects for the winston logger to push messages to. Each factory reads its own
// environment variable and returns the transports it configures, so consumers can compose the set they need and inject
// their own factories alongside the defaults.

// Transport objects
import { createConsoleTransport } from "./ConsoleTransport";
import { createJsonTransport } from "./JsonTransport";
import { createSlackTransport } from "./SlackTransport";
import { PagerDutyV2Transport, createConfig as pagerDutyV2CreateConfig } from "./PagerDutyV2Transport";
import { IncidentIOTransport, createConfig as incidentIOCreateConfig } from "./IncidentIOTransport";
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
// Without defaultCallback, a failed write of the one-off instrumentation entry rejects unhandled and kills the process.
// Failures of the log entries themselves still reach the transport's log() callback.
function createGcpTransport(options?: { redirectToStdout: boolean }): Transport {
  const { LoggingWinston } = require("@google-cloud/logging-winston");
  return new LoggingWinston({ ...options, defaultCallback: () => {} });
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

export const slackTransports: TransportFactory = (env) => {
  if (isTest()) return [];
  const config = JSON.parse(env.SLACK_CONFIG || "null");
  return config ? [createSlackTransport(config)] : [];
};

export const incidentIOTransports: TransportFactory = (env) => {
  if (isTest() || !env.INCIDENT_IO_CONFIG) return [];
  try {
    const { disabled = false, ...config } = JSON.parse(env.INCIDENT_IO_CONFIG);
    return disabled ? [] : [new IncidentIOTransport({ level: "error" }, incidentIOCreateConfig(config))];
  } catch {
    // A malformed/unsupported suppression config must not disable PagerDuty
    // or print the incident.io token through a schema validation error.
    console.error("Invalid INCIDENT_IO_CONFIG; incident.io transport disabled");
    return [];
  }
};

export const pagerDutyV2Transports: TransportFactory = (env) => {
  if (isTest() || !env.PAGER_DUTY_V2_CONFIG) return [];
  // to disable pdv2, pass in a "disabled=true" in configs or env.
  const { disabled = false, ...config } = JSON.parse(env.PAGER_DUTY_V2_CONFIG);
  // this will throw an error if an invalid configuration is present
  return disabled ? [] : [new PagerDutyV2Transport({ level: "error" }, pagerDutyV2CreateConfig(config))];
};

export const defaultTransportFactories: TransportFactory[] = [
  platformTransports,
  slackTransports,
  incidentIOTransports,
  pagerDutyV2Transports,
];
