import { describe, expect, test } from "bun:test";
import { setting, stateDir } from "./paths";

describe("setting", () => {
  test("the WHISTLE_ name wins over the old name", () => {
    expect(setting("CORGI_BIN", "BIN", { WHISTLE_CORGI_BIN: "/new", CORGI_INBOX_BIN: "/old" })).toBe("/new");
  });
  test("the old CORGI_INBOX_ name is the fallback", () => {
    expect(setting("SUMMARY_MODEL", "CARD_MODEL", { CORGI_INBOX_CARD_MODEL: "m" })).toBe("m");
    expect(setting("READONLY", "READONLY", { CORGI_INBOX_READONLY: "1" })).toBe("1");
  });
  test("neither set, or both empty, gives undefined", () => {
    expect(setting("MODEL", "MODEL", {})).toBeUndefined();
    expect(setting("MODEL", "MODEL", { WHISTLE_MODEL: "", CORGI_INBOX_MODEL: "" })).toBeUndefined();
  });
  test("stateDir: WHISTLE_STATE, else CORGI_INBOX_STATE, else XDG_STATE_HOME/whistle", () => {
    expect(stateDir({ WHISTLE_STATE: "/a", CORGI_INBOX_STATE: "/b" })).toBe("/a");
    expect(stateDir({ CORGI_INBOX_STATE: "/b" })).toBe("/b");
    expect(stateDir({ XDG_STATE_HOME: "/x" })).toBe("/x/whistle");
  });
});
