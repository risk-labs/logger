const { assert } = require("chai");
const sinon = require("sinon");
const {
  createNewLogger,
  slackTransports,
  pagerDutyV2Transports,
  incidentIOTransports,
  defaultTransportFactories,
} = require("../../dist");

const secret = "https://hooks.slack.com/services/secret-marker";
const slack = (config) => slackTransports({ SLACK_CONFIG: JSON.stringify(config) });
const pagerDuty = (config) => pagerDutyV2Transports({ PAGER_DUTY_V2_CONFIG: JSON.stringify(config) });

// Asserts fn throws `expected` and that the message does not leak the secret.
function assertThrowsClean(fn, expected) {
  assert.throws(fn, expected);
  try {
    fn();
  } catch (error) {
    assert.notInclude(error.message, "secret-marker");
  }
}

describe("Transport config validation", function () {
  afterEach(() => sinon.restore());

  it("builds the Slack transport from a valid config", function () {
    assert.lengthOf(slack({ defaultWebHookUrl: secret }), 1);
    assert.lengthOf(slack({ defaultWebHookUrl: secret, escalationPathWebhookUrls: { a: secret }, timeoutMs: 5 }), 1);
  });

  it("rejects an invalid Slack config without echoing its values", function () {
    assertThrowsClean(() => slack({}), "Invalid SLACK_CONFIG at defaultWebHookUrl: expected string");
    assertThrowsClean(
      () => slack({ defaultWebHookUrl: secret, webhook: secret }),
      "Invalid SLACK_CONFIG at webhook: unexpected key",
    );
    assertThrowsClean(
      () => slack({ defaultWebHookUrl: secret, escalationPathWebhookUrls: { a: 1 } }),
      "Invalid SLACK_CONFIG at escalationPathWebhookUrls.a: expected string",
    );
    assertThrowsClean(() => slackTransports({ SLACK_CONFIG: `{"defaultWebHookUrl":"${secret}"` }), "not valid JSON");
    assertThrowsClean(() => slackTransports({ SLACK_CONFIG: JSON.stringify([secret]) }), "must be a JSON object");
  });

  it("rejects an invalid PagerDuty config without echoing its values", function () {
    assert.lengthOf(pagerDuty({ integrationKey: "key" }), 1);
    assertThrowsClean(() => pagerDuty({ integrationKey: 1 }), "Invalid PAGER_DUTY_V2_CONFIG at integrationKey");
    assertThrowsClean(
      () => pagerDuty({ integrationKey: "key", customServices: { a: { key: secret } } }),
      "Invalid PAGER_DUTY_V2_CONFIG at customServices.a: expected string",
    );
  });

  it("turns a transport off with disabled: true without validating the rest", function () {
    assert.deepEqual(slack({ disabled: true }), []);
    assert.deepEqual(pagerDuty({ disabled: true }), []);
    assert.deepEqual(incidentIOTransports({ INCIDENT_IO_CONFIG: JSON.stringify({ disabled: true }) }), []);
    assert.lengthOf(pagerDuty({ disabled: false, integrationKey: "key" }), 1);
    assertThrowsClean(() => slack({ disabled: "true", defaultWebHookUrl: secret }), "at disabled: expected boolean");
  });

  it("disables incident.io on an invalid config and logs why without the token", function () {
    const log = sinon.stub(console, "error");
    const transports = defaultTransportFactories.flatMap((create) =>
      create({
        PAGER_DUTY_V2_CONFIG: JSON.stringify({ integrationKey: "key" }),
        INCIDENT_IO_CONFIG: JSON.stringify({ destination: { url: secret, token: "secret-marker" } }),
      }),
    );
    assert.lengthOf(transports, 2); // console and PagerDuty
    assert.include(log.firstCall.args[0], "Invalid INCIDENT_IO_CONFIG at destination.url: expected string (pattern)");
    assert.notInclude(JSON.stringify(log.args), "secret-marker");
  });

  it("validates LOGGER_FLUSH_TIMEOUT", function () {
    const withTimeout = (value) => {
      process.env.LOGGER_FLUSH_TIMEOUT = value;
      try {
        return createNewLogger({ transportFactories: [] }).flushTimeout;
      } finally {
        delete process.env.LOGGER_FLUSH_TIMEOUT;
      }
    };
    assert.equal(withTimeout(""), 30);
    assert.equal(withTimeout("1.5"), 1.5);
    for (const value of ["30s", "-1", "abc"]) assert.throws(() => withTimeout(value), "LOGGER_FLUSH_TIMEOUT must be");
  });
});
