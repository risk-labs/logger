const { assert } = require("chai");
const sinon = require("sinon");
const { createSlackTransport } = require("../../dist/logger/SlackTransport");

describe("SlackTransport: formatting", function () {
  afterEach(() => sinon.restore());

  // Logs one message and returns the blocks of each post it produced.
  async function postedBlocks(fields) {
    const post = sinon.stub(globalThis, "fetch").callsFake(async () => new Response("ok"));
    const transport = createSlackTransport({ defaultWebHookUrl: "https://hooks.slack.com/x" });
    transport.log({ level: "info", at: "Bot", message: "m", ...fields }, () => {});
    while (!transport.isFlushed) await new Promise((resolve) => setImmediate(resolve));
    return post.getCalls().map((call) => JSON.parse(call.args[1].body).blocks);
  }

  it("shows falsy and empty values", async function () {
    const [blocks] = await postedBlocks({ balance: 0, ok: false, note: "", missing: null });
    const texts = blocks.map((block) => block.text?.text);
    for (const line of [" • _balance_: 0\n", " • _ok_: false\n", " • _note_: \n", " • _missing_: null\n"])
      assert.include(texts, line);
  });

  it("keeps each post within Slack's 50-block limit", async function () {
    // 30 truthy and 25 falsy short fields: 57 blocks with the heading and divider.
    const fields = Object.fromEntries(Array.from({ length: 55 }, (_, i) => [`k${i}`, i < 30 ? 1 : 0]));
    const posts = await postedBlocks(fields);
    assert.equal(posts.flat().length, 57);
    for (const blocks of posts) assert.isAtMost(blocks.length, 50);
  });
});
