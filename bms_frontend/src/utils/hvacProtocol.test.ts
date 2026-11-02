import { describe, expect, it } from "vitest";
import { canonicalProtocol, protocolIssue, protocolError } from "./hvacProtocol";
describe("protocol compatibility", () => {
  it.each(["SIMULATOR", "BACNET", "MODBUS_TCP", "MODBUS_RTU"])("accepts matching %s", p => expect(protocolIssue(p, p, p)).toBeNull());
  it.each([null, undefined, "", "MODBUS", "BACNET_IP", "UNKNOWN"])("rejects ambiguous %s", p => expect(protocolIssue(p, "MODBUS_RTU")).toContain("Configuration Review Required"));
  it("rejects an incompatible persisted parent", () => expect(protocolIssue("MODBUS_RTU", "MODBUS_RTU", "SIMULATOR")).toContain("incompatible"));
  it.each(["MODBUS", "BACNET_IP"])("rejects legacy %s in every compatibility position", p => {
    expect(canonicalProtocol(p)).toBeNull();
    expect(protocolIssue(p, p, p)).toContain("Configuration Review Required");
    expect(protocolIssue("BACNET", p)).toContain("Configuration Review Required");
    expect(protocolIssue("BACNET", "BACNET", p)).toContain("Configuration Review Required");
  });
  it("leaves unrelated errors to callers", () => expect(protocolError({ status: 403 })).toBeNull());
});
