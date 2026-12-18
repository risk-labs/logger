const { assert } = require("chai");
const sinon = require("sinon");
const Transport = require("winston-transport");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  createNewLogger,
  createConsoleTransport,
  delay,
  platformTransports,
  waitForLogger,
  SpyTransport,
  TransportError,
} = require("../../dist");

// Counts timers keeping the process alive. Await something first: mocha starts its test timer once the test returns.
const activeTimers = () => process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;

describe("createNewLogger", function () {
  it("builds transports from the injected factories", function () {
    const spy = sinon.spy();
    const factory = sinon.stub().returns([new SpyTransport({}, { spy })]);
    const logger = createNewLogger({ transportFactories: [factory] });
    assert.isTrue(factory.calledOnceWithExactly(process.env));
    assert.equal(logger.transports.length, 1);
    logger.info({ at: "Test", message: "hello" });
    assert.equal(spy.callCount, 1);
  });

  it("sends transport errors to an injected transport that opts in", function () {
    const spy = sinon.spy();
    const sink = Object.assign(new SpyTransport({ level: "error" }, { spy }), { logTransportErrors: true });
    const failing = new (class extends Transport {
      log(info, callback) {
        callback(new TransportError("Failing", new Error("boom"), info));
      }
    })();
    const logger = createNewLogger({ transportFactories: [], transports: [sink, failing] });
    logger.info({ at: "Test", message: "hello" });
    assert.equal(spy.callCount, 1);
    assert.equal(spy.lastCall.lastArg.at, "TransportErrorHandler");
    assert.equal(spy.lastCall.lastArg.message, "Error occurred while logging to Failing transport");
  });

  it("leaves uncaught exceptions to the process", function () {
    const listeners = process.listenerCount("uncaughtException");
    createNewLogger({ transportFactories: [], transports: [createConsoleTransport()] });
    assert.equal(process.listenerCount("uncaughtException"), listeners);
  });

  it("rejects the pre-3.0.0 positional signature", function () {
    const spy = new SpyTransport({}, { spy: sinon.spy() });
    assert.throws(() => createNewLogger([spy]), /single LoggerOptions object/);
    assert.throws(() => createNewLogger([spy], {}, "bot"), /single LoggerOptions object/);
    assert.throws(() => createNewLogger({ transports: [spy] }, {}), /single LoggerOptions object/);
  });

  it("rejects transport instances and factories passed to the wrong option", function () {
    const spy = new SpyTransport({}, { spy: sinon.spy() });
    assert.throws(() => createNewLogger({ transportFactories: [spy] }), /pass instances via transports/);
    assert.throws(() => createNewLogger({ transports: [() => [spy]] }), /pass factories via transportFactories/);
  });

  it("waitForLogger leaves no timer running once the logger is flushed", async function () {
    const logger = createNewLogger({
      transportFactories: [],
      transports: [new SpyTransport({}, { spy: sinon.spy() })],
    });
    await Promise.resolve();
    const timers = activeTimers();
    await waitForLogger(logger);
    assert.equal(activeTimers(), timers);
  });

  it("waitForLogger stops polling at the flush timeout", async function () {
    const stuck = Object.assign(new SpyTransport({}, { spy: sinon.spy() }), { isFlushed: false });
    const logger = createNewLogger({ transportFactories: [], transports: [stuck] });
    logger.flushTimeout = 0.05;
    await Promise.resolve();
    const timers = activeTimers();
    await waitForLogger(logger);
    assert.equal(activeTimers(), timers);
  });

  it("waitForLogger pauses transports that expose pauseProcessing", async function () {
    const pauseProcessing = sinon.stub().resolves();
    const queued = Object.assign(new SpyTransport({}, { spy: sinon.spy() }), { pauseProcessing });
    const logger = createNewLogger({ transportFactories: [], transports: [queued] });
    logger.flushTimeout = 0;
    await waitForLogger(logger);
    assert.isTrue(pauseProcessing.calledOnce);
  });

  it("waitForLogger stops waiting for pauseProcessing at the flush timeout", async function () {
    const pauseProcessing = sinon.stub().returns(new Promise(() => {}));
    const queued = Object.assign(new SpyTransport({}, { spy: sinon.spy() }), { pauseProcessing });
    const logger = createNewLogger({ transportFactories: [], transports: [queued] });
    logger.flushTimeout = 0.05;
    await waitForLogger(logger);
    assert.isTrue(pauseProcessing.calledOnce);
  });

  it("waitForLogger reports pauseProcessing failures to the transport-error logger", async function () {
    const spy = sinon.spy();
    const sink = Object.assign(new SpyTransport({ level: "error" }, { spy }), { logTransportErrors: true });
    const queued = Object.assign(new SpyTransport({}, { spy: sinon.spy() }), {
      pauseProcessing: sinon.stub().rejects(new Error("boom")),
    });
    const logger = createNewLogger({ transportFactories: [], transports: [sink, queued] });
    logger.flushTimeout = 0;
    await waitForLogger(logger);
    assert.equal(spy.callCount, 1);
    assert.equal(spy.lastCall.lastArg.message, "Error pausing transport");
  });
});

describe("exitOnUncaughtException", function () {
  const root = path.join(__dirname, "../..");
  // Each logger's transport delivers its log after the given delay, so "delivered <ms>" appears only if that logger is
  // drained before exit.
  const script = (fault, delays = [200]) => `
    const Transport = require("winston-transport");
    const { createNewLogger, exitOnUncaughtException } = require("./dist");
    class Slow extends Transport {
      pending = 0;
      get isFlushed() { return this.pending === 0; }
      log(info, callback) {
        this.pending++;
        setTimeout(() => { console.log("delivered " + info.ms); this.pending--; }, info.ms);
        callback();
      }
    }
    for (const ms of ${JSON.stringify(delays)}) {
      const logger = createNewLogger({ transportFactories: [], transports: [new Slow()] });
      exitOnUncaughtException(logger);
      logger.error({ at: "Test", message: "queued", ms });
    }
    setTimeout(() => { ${fault} });`;

  for (const [name, fault, delays] of [
    ["an uncaught exception", 'throw new Error("boom")'],
    ["an unhandled rejection", 'Promise.reject(new Error("boom"))'],
    [
      "a second rejection during the drain",
      'Promise.reject(new Error("boom")); setTimeout(() => Promise.reject(new Error("again")), 50)',
    ],
    ["a thrown value that cannot be inspected", 'throw { [Symbol.for("nodejs.util.inspect.custom")]() { throw 1; } }'],
    ["an uncaught exception with several loggers", 'throw new Error("boom")', [200, 1200]],
  ]) {
    it(`flushes the logger and exits 1 on ${name}`, function () {
      const { status, stdout } = spawnSync(process.execPath, ["-e", script(fault, delays)], {
        cwd: root,
        encoding: "utf8",
      });
      assert.equal(status, 1);
      for (const ms of delays ?? [200]) assert.include(stdout, `delivered ${ms}`);
    });
  }
});

describe("GCP transport", function () {
  it("reports a failed write of the first log without an unhandled rejection", async function () {
    const [gcp] = platformTransports({ ENVIRONMENT: "production" });
    // The first non-info log also sends a separate instrumentation entry; fail both writes.
    const write = sinon.stub(gcp.common.cloudLog, "write").rejects(new Error("unreachable"));
    const spy = sinon.spy();
    const sink = Object.assign(new SpyTransport({ level: "error" }, { spy }), { logTransportErrors: true });
    const unhandled = sinon.spy();
    process.on("unhandledRejection", unhandled);
    try {
      createNewLogger({ transportFactories: [], transports: [gcp, sink] }).error({ at: "Test", message: "first" });
      await delay(0.05);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    assert.equal(write.callCount, 2);
    assert.isTrue(unhandled.notCalled);
    assert.equal(spy.lastCall.lastArg.at, "TransportErrorHandler");
  });
});
