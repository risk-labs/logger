const { assert } = require("chai");
const sinon = require("sinon");
const { createSlackTransport } = require("../../dist/logger/SlackTransport");

describe("SlackTransport: formatting", function () {
  afterEach(() => sinon.restore());

  it("shows falsy and empty values", async function () {
    const post = sinon.stub(globalThis, "fetch").callsFake(async () => new Response("ok"));
    const transport = createSlackTransport({ defaultWebHookUrl: "https://hooks.slack.com/x" });
    transport.log({ level: "info", at: "Bot", message: "m", balance: 0, ok: false, note: "", missing: null }, () => {});
    while (!transport.isFlushed) await new Promise((resolve) => setImmediate(resolve));
    const texts = JSON.parse(post.firstCall.args[1].body).blocks.map((block) => block.text?.text);
    for (const line of [" • _balance_: 0\n", " • _ok_: false\n", " • _note_: \n", " • _missing_: null\n"])
      assert.include(texts, line);
  });
});
