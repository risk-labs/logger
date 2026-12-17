const { assert } = require("chai");
const sinon = require("sinon");
const Transport = require("winston-transport");
const { createNewLogger, SpyTransport, TransportError } = require("../../dist");

describe("createNewLogger", function () {
  it("builds transports from the injected factories", function () {
    const spy = sinon.spy();
    const factory = sinon.stub().returns([new SpyTransport({}, { spy })]);
    const logger = createNewLogger({ transports: [factory] });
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
    const logger = createNewLogger({ transports: [], extraTransports: [sink, failing] });
    logger.info({ at: "Test", message: "hello" });
    assert.equal(spy.callCount, 1);
    assert.equal(spy.lastCall.lastArg.at, "TransportErrorHandler");
    assert.equal(spy.lastCall.lastArg.message, "Error occurred while logging to Failing transport");
  });
});
