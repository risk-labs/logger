const { assert } = require("chai");
const sinon = require("sinon");
const { createSlackTransport } = require("../../dist/logger/SlackTransport");

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// Logs one event and returns the blocks of each message posted to Slack.
async function postedMessages(fields) {
  const post = sinon.stub(globalThis, "fetch").callsFake(async () => new Response("ok"));
  const transport = createSlackTransport({ defaultWebHookUrl: "https://hooks.slack.com/x" });
  transport.log({ level: "info", at: "Bot", message: "m", ...fields }, () => {});
  while (!transport.isFlushed) await new Promise((resolve) => setImmediate(resolve));
  return post.getCalls().map((call) => JSON.parse(call.args[1].body).blocks);
}

async function postedTexts(fields) {
  return (await postedMessages(fields)).flat().map((block) => block.text?.text ?? "");
}

describe("SlackTransport: redaction of long lines", function () {
  afterEach(() => sinon.restore());

  it("redacts a line whose JSON escapes straddle the cut", async function () {
    const texts = await postedTexts({ data: { payload: "x" + '"'.repeat(3000) } });
    assert.isTrue(texts.some((text) => text.includes("-MESSAGE REDACTED DUE TO LENGTH-")));
  });

  it("keeps a line within Slack's text limit even if its JSON is over it", async function () {
    const payload = '"'.repeat(2900);
    const texts = await postedTexts({ note: payload });
    assert.isTrue(texts.some((text) => text.includes(payload)));
  });

  it("does not split a surrogate pair", async function () {
    const texts = await postedTexts({ note: "x" + "🙂".repeat(2000) });
    assert.isTrue(texts.some((text) => text.includes("-MESSAGE REDACTED DUE TO LENGTH-")));
    assert.isFalse(texts.some((text) => loneSurrogate.test(text)));
  });

  it("does not post an empty message when the first block is redacted", async function () {
    const messages = await postedMessages({ message: "x" + '"'.repeat(3000) });
    assert.isTrue(messages.flat().some((block) => block.text?.text.includes("-MESSAGE REDACTED DUE TO LENGTH-")));
    assert.isTrue(messages.every((blocks) => blocks.length > 0));
  });
});
