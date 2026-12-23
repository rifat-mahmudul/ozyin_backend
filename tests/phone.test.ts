import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { normalizeBangladeshPhone } from "../src/utils/phone.js";

describe("normalizeBangladeshPhone", () => {
  it("normalizes valid Bangladeshi mobile formats to 01XXXXXXXXX", () => {
    assert.equal(normalizeBangladeshPhone("01831794709"), "01831794709");
    assert.equal(normalizeBangladeshPhone("+8801831794709"), "01831794709");
    assert.equal(normalizeBangladeshPhone("8801831794709"), "01831794709");
    assert.equal(normalizeBangladeshPhone("008801831794709"), "01831794709");
    assert.equal(normalizeBangladeshPhone("01831-794709"), "01831794709");
    assert.equal(normalizeBangladeshPhone("+880 1711-223344"), "01711223344");
  });

  it("returns null for invalid numbers", () => {
    assert.equal(normalizeBangladeshPhone("01234567890"), null);
    assert.equal(normalizeBangladeshPhone("0183179470"), null);
    assert.equal(normalizeBangladeshPhone("018317947099"), null);
    assert.equal(normalizeBangladeshPhone("abcdefghijk"), null);
    assert.equal(normalizeBangladeshPhone(""), null);
    assert.equal(normalizeBangladeshPhone("01700000000"), null);
    assert.equal(normalizeBangladeshPhone("01700000001"), null);
    assert.equal(normalizeBangladeshPhone("01711111111"), null);
    assert.equal(normalizeBangladeshPhone("+8801888888888"), null);
    assert.equal(normalizeBangladeshPhone("01999999999"), null);
    assert.equal(normalizeBangladeshPhone("N/A"), null);
  });
});
