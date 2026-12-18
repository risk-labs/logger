const { assert } = require("chai");
const BN = require("bn.js");
const { bigNumberFormatter, errorStackTracerFormatter } = require("../../dist/logger/Formatters");

describe("Formatters", function () {
  it("errorStackTracerFormatter replaces errors with their stacks, flattening nested arrays", function () {
    const [a, b, c] = [new Error("a"), new Error("b"), new Error("c")];
    assert.equal(errorStackTracerFormatter({ error: a }).error, a.stack);
    assert.deepEqual(errorStackTracerFormatter({ error: [[a, b], [c]] }).error, [a.stack, b.stack, c.stack]);
    assert.equal(errorStackTracerFormatter({ error: { message: "plain object" } }).error, "plain object");
    assert.equal(errorStackTracerFormatter({ error: "a string" }).error, "a string");
    const rpcError = { code: -32000, reason: "nonce too low" };
    assert.deepEqual(errorStackTracerFormatter({ error: { message: rpcError } }).error, rpcError);
    assert.equal(errorStackTracerFormatter({ error: { message: 404 } }).error, 404);
  });

  it("bigNumberFormatter keeps symbol properties and serializes toJSON values when it copies", function () {
    const level = Symbol.for("level");
    const info = { level: "info", message: "m", [level]: "info", amount: new BN("5"), at: new Date(0) };
    const out = bigNumberFormatter(info);
    assert.notStrictEqual(out, info);
    assert.equal(out[level], "info");
    assert.deepEqual(Object.keys(out), ["level", "message", "amount", "at"]);
    assert.equal(out.amount, "5");
    assert.equal(out.at, "1970-01-01T00:00:00.000Z");
  });
});
