const { assert } = require("chai");
const sinon = require("sinon");
const pagerDutyEvents = require("@pagerduty/pdjs/build/src/events");
const { PagerDutyV2Transport, createConfig } = require("../../dist/logger/PagerDutyV2Transport");
const { IncidentIOTransport } = require("../../dist/logger/IncidentIOTransport");
const info = { level: "error", at: "Bot", message: "failed", "bot-identifier": "prod-relayer" };

describe("PagerDutyV2Transport", function () {
  afterEach(() => sinon.restore());
  it("sends a producer's key as incident.io's, and none without one", async function () {
    const event = sinon.stub(pagerDutyEvents, "event").resolves();
    const post = sinon
      .stub(globalThis, "fetch")
      .callsFake(async (_url, init) => new Response(init.body.replace('"firing"', '"accepted"'), { status: 202 }));
    const pagerDuty = new PagerDutyV2Transport({}, createConfig({ integrationKey: "fixture" }));
    const url = "https://api.incident.io/v2/alert_events/http/fixture";
    const incidentIO = new IncidentIOTransport({}, { destination: { url, token: "fixture" } });
    const keyed = { ...info, incidentDeduplicationKey: "same" };

    for (const entry of [info, keyed, keyed, { ...keyed, "bot-identifier": "another" }]) {
      await pagerDuty.log({ ...entry }, () => {});
    }
    await incidentIO.log(keyed, () => {});

    const [none, first, repeat, otherBot] = event.getCalls().map((call) => call.args[0].data);
    assert.notProperty(none, "dedup_key");
    assert.equal(first.dedup_key, repeat.dedup_key);
    assert.notEqual(first.dedup_key, otherBot.dedup_key);
    assert.equal(first.dedup_key, JSON.parse(post.firstCall.args[1].body).deduplication_key);
  });
});
