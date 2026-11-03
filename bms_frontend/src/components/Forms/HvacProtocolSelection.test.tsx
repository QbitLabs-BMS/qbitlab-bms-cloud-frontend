import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { HVAC_PROTOCOLS } from "@/utils/hvacProtocol";
import { hvacSchema as currentSchema } from "@/components/Pages/Onboarding/Components/onboarding.types";
import { hvacSchema as originalSchema } from "./TenantRegistration/Onboarding";
import UpdateHvacModal from "./UpdateTenants/UpdateHvacModal";
import HvacProtocolOptions from "./HvacProtocolOptions";
import { BmsApi, type EditHvacRequest } from "@/api/bms";
vi.mock("@/api/bms", () => ({ BmsApi: { updateHvac: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("HVAC canonical protocol selection", () => {
  it.each(HVAC_PROTOCOLS)("both onboarding schemas retain %s exactly", protocol => {
    const input = { hvacName: "Unit", deviceId: "unit-1", unitType: "AHU", protocol };
    for (const schema of [currentSchema, originalSchema]) expect(schema.parse(input).protocol).toBe(protocol);
  });
  it.each(["MODBUS", "BACNET_IP"])("both onboarding schemas reject new legacy %s", protocol => {
    for (const schema of [currentSchema, originalSchema]) expect(schema.safeParse({ hvacName: "Unit", deviceId: "unit-1", unitType: "AHU", protocol }).success).toBe(false);
  });
  it("renders exactly the four canonical values and friendly labels", () => {
    render(<select><HvacProtocolOptions /></select>);
    expect(screen.getAllByRole("option").map(o => [(o as HTMLOptionElement).value, o.textContent])).toEqual([
      ["SIMULATOR", "Simulator"], ["BACNET", "BACnet/IP"], ["MODBUS_TCP", "Modbus TCP"], ["MODBUS_RTU", "Modbus RTU"],
    ]);
  });
  it.each(["MODBUS", "BACNET_IP"])("preserves %s in the editor until an explicit reviewed selection", async protocol => {
    function Editor() {
      const [form, setForm] = useState<EditHvacRequest>({ hvacName: "Unit", deviceId: "unit-1", unitType: "AHU", protocol });
      return <UpdateHvacModal open tenantId="t" siteId="s" hvacId="h" hvac={{ hvacId: "h" }} form={form} setForm={setForm} onClose={() => {}} onUpdated={() => {}} />;
    }
    render(<Editor />);
    const select = screen.getAllByRole("combobox")[0];
    expect(select).toHaveValue(protocol);
    expect(screen.getByRole("alert")).toHaveTextContent("Configuration Review Required");
    expect(screen.getByRole("button", { name: "Update HVAC" })).toBeDisabled();
    expect(BmsApi.updateHvac).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: "MODBUS_RTU" } });
    fireEvent.click(screen.getByRole("button", { name: "Update HVAC" }));
    await waitFor(() => expect(BmsApi.updateHvac).toHaveBeenCalledWith("t", "s", "h", expect.objectContaining({ protocol: "MODBUS_RTU" })));
  });
});
