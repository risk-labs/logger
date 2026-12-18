// The logger has a four different levels based on the severity of the incident:
// -> Debug. It can be considered a console log. Used periodically to inform status updates of repetitive state changes
//    like polling or no events found. Only viewable on GCE logs.
// -> Info. Used to report informative events, like a  liquidation/dispute/dispute settlement. These events are
//    noteworthy but don’t require action or acknowledgment from any
//    team member. Viewable on GCE logs and sends a slack message to appropriate channels.
// -> Warn. Used to report warning events that might require a response but don't necessarily indicate system failure.
//    Require Acknowledgment from the person on duty, or escalation occurs until the warning is acknowledged. For
//    example, warnings would be used to indicate that a bot’s balance has dropped below a given threshold or a
//    collateralization ratio of a given account moves below a threshold. Viewable on GCE logs, send a slack message to
//    the appropriate channel and initiates a PagerDuty incident with urgency set ‘low’.
// -> Error. Used to report system failure or situations that require an immediate response from appropriate team members.
//    For example, an error level message is generated when a liquidation/dispute/dispute settlement transaction from a
//    UMA bot reverts, token price deviates significantly from the target price or a bot crashes. Viewable on GCE logs,
//    send a slack message to the appropriate channel and initiates a PagerDuty incident with urgency setting ‘high’.

// calling debug/info/error logging requires an specificity formatted json object as a param for the logger.
// All objects must have an `at`, `message` as a minimum to describe where the error was logged from
// and what has occurred. Any addition key value pairing can be attached, including json objects which
// will be spread. A transaction should be within an object that contains a `tx` key containing the mined
// transaction hash. See `liquidator.js` for an example. An example object is shown below:

// Logger.error({
//   at: "liquidator",
//   message: "failed to withdraw rewards from liquidation",
//   address: liquidation.sponsor,
//   id: liquidation.id
// });

import winston from "winston";
import { TransportError } from "./TransportError";
import { createConsoleTransport } from "./ConsoleTransport";
import { defaultTransportFactories, TransportFactory } from "./Transports";
import { botIdentifyFormatter, errorStackTracerFormatter, bigNumberFormatter } from "./Formatters";
import { noBotId } from "../constants";
import { delay } from "../helpers/delay";
import { randomUUID } from "crypto";

import type { Logger as _Logger } from "winston";
import type * as Transport from "winston-transport";

// Custom interface for transports that have the isFlushed getter.
interface FlushableTransport extends Transport {
  isFlushed: boolean;
}

// Custom type guard function to check if a transport is of type FlushableTransport
function isFlushableTransport(transport: Transport): transport is FlushableTransport {
  return "isFlushed" in transport && typeof transport.isFlushed === "boolean";
}

// Transports that drain a queue in the background (e.g. from persistent storage) can expose pauseProcessing so that
// waitForLogger can tell them to stop before termination. It should resolve once the element in flight is logged.
interface PausableTransport extends Transport {
  pauseProcessing(): Promise<void>;
}

function isPausableTransport(transport: Transport): transport is PausableTransport {
  return "pauseProcessing" in transport && typeof transport.pauseProcessing === "function";
}

// Function to check that all flushable transports attached to logger are in a flushed state.
function isLoggerFlushed(logger: AugmentedLogger): boolean {
  return logger.transports.filter(isFlushableTransport).every((transport) => transport.isFlushed);
}

// This async function can be called by a bot if the log message is generated right before the process terminates.
// This method will check if all transports attached to AugmentedLogger having isFlushed getter return it as true. If
// not, it will block until such time that all these transports have been flushed. This still can exit before all
// transports are flushed if the logger flush timeout is reached.
export async function waitForLogger(logger: AugmentedLogger): Promise<void> {
  const waitForFlushed = async (): Promise<void> => {
    while (!isLoggerFlushed(logger)) await delay(0.5); // While the logger is not flushed, wait for it to be flushed.
  };
  // Wait for the logger to be flushed or for the logger flush timeout to be reached.
  await Promise.race([waitForFlushed(), delay(logger.flushTimeout)]);

  // Signal background queue processing to pause, waiting for the current element to be logged. Bounded by the flush
  // timeout too, so a transport that never settles cannot hang shutdown. Skipped when no transport is pausable so that
  // no further timer is started.
  const pausable = logger.transports.filter(isPausableTransport);
  if (pausable.length === 0) return;
  const pauses = pausable.map(async (transport) => {
    try {
      await transport.pauseProcessing();
    } catch (error) {
      logger.transportErrorLogger.error({ at: "TransportErrorHandler", message: "Error pausing transport", error });
    }
  });
  await Promise.race([Promise.all(pauses), delay(logger.flushTimeout)]);
}

// Opt-in, for a process entrypoint. Without it, Node exits immediately on an uncaught exception (including an unhandled
// rejection) and queued logs are lost. This prints the error, waits for the logger as waitForLogger does, then exits 1.
// Errors raised during that wait are printed only, so they cannot cut it short.
export function exitOnUncaughtException(logger: AugmentedLogger): void {
  let draining = false;
  process.on("uncaughtException", (error) => {
    console.error(error);
    if (draining) return;
    draining = true;
    waitForLogger(logger).finally(() => process.exit(1));
  });
}

export interface AugmentedLogger extends _Logger {
  flushTimeout: number; // Timeout in seconds to wait for logger to flush before closing.
  transportErrorLogger: _Logger; // Dedicated logger for logging transport execution errors.
}

function createBaseLogger(
  level: string,
  transports: Transport[],
  botIdentifier: string,
  runIdentifier: string,
): _Logger {
  return winston.createLogger({
    level,
    format: winston.format.combine(
      winston.format(botIdentifyFormatter(botIdentifier, runIdentifier))(),
      winston.format((logEntry) => logEntry)(),
      winston.format(errorStackTracerFormatter)(),
      winston.format(bigNumberFormatter)(),
      winston.format.json(),
    ),
    transports,
  });
}

// Transports opt in to logging transport execution errors from other transports by setting `logTransportErrors: true`
// (e.g. a configured PagerDutyV2Transport). When none do, fall back to a console transport: without it the
// transport-error logger has no transports at all and failures of the primary transports are silently dropped.
function filterLogErrorTransports(transports: Transport[]): Transport[] {
  const errorTransports = transports.filter(
    (transport) => "logTransportErrors" in transport && transport.logTransportErrors === true,
  );
  return errorTransports.length > 0 ? errorTransports : [createConsoleTransport()];
}

export function generateRandomRunId() {
  return randomUUID();
}

export interface LoggerOptions {
  transportFactories?: TransportFactory[]; // Defaults to defaultTransportFactories. Consumers append their own.
  transports?: Transport[]; // Pre-built transports, e.g. a SpyTransport in tests.
  botIdentifier?: string;
  runIdentifier?: string;
}

export function createNewLogger(options: LoggerOptions = {}): AugmentedLogger {
  // Without this, JS callers of the pre-3.0.0 positional signature get a console-only logger with every option at its
  // default and no error.
  if (arguments.length > 1 || Array.isArray(options))
    throw new Error("createNewLogger takes a single LoggerOptions object since 3.0.0");
  const {
    transportFactories = defaultTransportFactories,
    transports: injectedTransports = [],
    botIdentifier = process.env.BOT_IDENTIFIER || noBotId,
    runIdentifier = process.env.RUN_IDENTIFIER || generateRandomRunId(),
  } = options;
  if (transportFactories.some((factory) => typeof factory !== "function"))
    throw new Error("transportFactories takes (env) => Transport[] functions; pass instances via transports");
  if (injectedTransports.some((transport) => typeof transport === "function"))
    throw new Error("transports takes Transport instances; pass factories via transportFactories");

  const transports = [...transportFactories.flatMap((create) => create(process.env)), ...injectedTransports];
  const baseLogger = createBaseLogger("debug", transports, botIdentifier, runIdentifier);

  const logger: AugmentedLogger = Object.assign(baseLogger, {
    flushTimeout: process.env.LOGGER_FLUSH_TIMEOUT ? parseInt(process.env.LOGGER_FLUSH_TIMEOUT) : 30,
    // Attach dedicated logger for handling and logging transport execution errors.
    transportErrorLogger: createBaseLogger(
      "error",
      filterLogErrorTransports(baseLogger.transports),
      botIdentifier,
      runIdentifier,
    ),
  });
  logger.on("error", (error) => {
    if (error instanceof TransportError) {
      // We can detect transport source and failed log info from the error object if it is a TransportError.
      logger.transportErrorLogger.error({
        at: "TransportErrorHandler",
        message: error.message,
        originalError: error.originalError,
        originalInfo: error.originalInfo,
      });
    } else {
      // If the error is not a TransportError, we can only log the error itself.
      logger.transportErrorLogger.error({
        at: "TransportErrorHandler",
        message: "Error occurred during log execution",
        error,
      });
    }
  });

  return logger;
}

export const Logger: AugmentedLogger = createNewLogger();
