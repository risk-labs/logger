const { assert } = require("chai");
const sinon = require("sinon");
const { createSlackTransport } = require("../../dist/logger/SlackTransport");

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// Logs one event and returns the texts of every block posted to Slack.
async function postedTexts(fields) {
  const post = sinon.stub(globalThis, "fetch").callsFake(async () => new Response("ok"));
  const transport = createSlackTransport({ defaultWebHookUrl: "https://hooks.slack.com/x" });
  transport.log({ level: "info", at: "Bot", message: "m", ...fields }, () => {});
  while (!transport.isFlushed) await new Promise((resolve) => setImmediate(resolve));
  return post.getCalls().flatMap((call) => JSON.parse(call.args[1].body).blocks.map((block) => block.text?.text ?? ""));
}

describe("SlackTransport: redaction of long lines", function () {
  afterEach(() => sinon.restore());

  it("redacts a line whose JSON escapes straddle the cut", async function () {
    const texts = await postedTexts({ data: { payload: "x" + '"'.repeat(3000) } });
    assert.isTrue(texts.some((text) => text.includes("-MESSAGE REDACTED DUE TO LENGTH-")));
  });

  it("does not split a surrogate pair", async function () {
    const texts = await postedTexts({ note: "x" + "🙂".repeat(2000) });
    assert.isTrue(texts.some((text) => text.includes("-MESSAGE REDACTED DUE TO LENGTH-")));
    assert.isFalse(texts.some((text) => loneSurrogate.test(text)));
  });
});
