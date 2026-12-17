const { assert } = require("chai");
const sinon = require("sinon");
const { PagerDutyV2Transport } = require("../../dist/logger/PagerDutyV2Transport");
const { TransportError } = require("../../dist/logger/TransportError");

const event = () => ({
  level: "error",
  at: "Bot",
  message: "failed",
  "bot-identifier": "bot",
  mrkdwn: "<https://x.io|tx>",
});
const accepted = () => new Response(JSON.stringify({ status: "success" }), { status: 202 });
const rejected = () => new Response(JSON.stringify({ status: "invalid event", errors: ["bad key"] }), { status: 400 });
const sent = (call) => JSON.parse(call.args[1].body);

// Logs one event and returns the error the transport emitted, if any, once delivery has finished.
const send = async (transport, info, wait = (delivery) => delivery) => {
  let error;
  transport.on("error", (e) => (error = e));
  await wait(transport.log(info, () => {}));
  return error;
};

describe("PagerDutyV2Transport", function () {
  afterEach(() => sinon.restore());

  it("reports an event that PagerDuty rejects", async function () {
    const post = sinon.stub(globalThis, "fetch").callsFake(async () => rejected());
    const error = await send(new PagerDutyV2Transport({}, { integrationKey: "key" }), event());
    assert.equal(post.callCount, 1);
    assert.instanceOf(error, TransportError);
    assert.include(error.originalError.message, "400");
    assert.include(error.originalError.message, "bad key");
  });

  it("retries a 5xx with the same dedup key", async function () {
    const clock = sinon.useFakeTimers();
    const post = sinon.stub(globalThis, "fetch");
    post.onFirstCall().resolves(new Response(null, { status: 503 }));
    post.onSecondCall().resolves(accepted());
    const transport = new PagerDutyV2Transport({}, { integrationKey: "key" });
    const error = await send(transport, event(), async (delivery) => {
      await clock.tickAsync(1000);
      await delivery;
    });
    assert.isUndefined(error);
    assert.equal(post.callCount, 2);
    assert.equal(sent(post.firstCall).dedup_key, sent(post.secondCall).dedup_key);
    assert.equal(post.firstCall.args[0], "https://events.pagerduty.com/v2/enqueue");
  });

  it("does not hold the callback or modify the log", async function () {
    let respond;
    const post = sinon.stub(globalThis, "fetch").returns(new Promise((resolve) => (respond = resolve)));
    const transport = new PagerDutyV2Transport({}, { integrationKey: "key" });
    const info = event();
    const callback = sinon.spy();
    const delivery = transport.log(info, callback);
    assert.isTrue(callback.calledOnce);
    assert.isFalse(transport.isFlushed);
    respond(accepted());
    await delivery;
    assert.isTrue(transport.isFlushed);
    assert.equal(info.mrkdwn, "<https://x.io|tx>");
    assert.equal(sent(post.firstCall).payload.custom_details.mrkdwn, "https://x.io");
    assert.equal(sent(post.firstCall).routing_key, "key");
  });

  it("does not emit its own failures when it logs transport errors", async function () {
    sinon.stub(globalThis, "fetch").callsFake(async () => rejected());
    const log = sinon.stub(console, "error");
    const error = await send(
      new PagerDutyV2Transport({}, { integrationKey: "key", logTransportErrors: true }),
      event(),
    );
    assert.isUndefined(error);
    assert.isTrue(log.calledOnce);
  });
});
