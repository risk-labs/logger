const { assert } = require("chai");
const sinon = require("sinon");
const Transport = require("winston-transport");
const { createNewLogger, waitForLogger, SpyTransport, TransportError } = require("../../dist");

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
