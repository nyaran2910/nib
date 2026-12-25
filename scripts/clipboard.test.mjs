import assert from "node:assert/strict";
import { test } from "node:test";
import { copyPreparedText } from "../src/utils/clipboard.ts";

test("starts the clipboard write synchronously while the value is pending", async () => {
  const original = globalThis.ClipboardItem;
  class TestClipboardItem {
    constructor(types) { this.types = types; }
  }
  globalThis.ClipboardItem = TestClipboardItem;
  try {
    let finish;
    let called = false;
    const text = new Promise(resolve => { finish = resolve; });
    const copy = copyPreparedText(() => text, {
      write: async ([item]) => {
        called = true;
        assert.equal(await (await item.types["text/plain"]).text(), "nib-vault:FAKE_TEST");
      },
      writeText: async () => { assert.fail("writeText loses the user gesture"); },
    });
    assert.equal(called, true);
    finish("nib-vault:FAKE_TEST");
    await copy;
  } finally {
    globalThis.ClipboardItem = original;
  }
});

test("falls back to writing plain text on older webviews", async () => {
  let copied = "";
  await copyPreparedText(async () => "nib-vault:FAKE_TEST", {
    writeText: async (text) => { copied = text; },
  });
  assert.equal(copied, "nib-vault:FAKE_TEST");
});
