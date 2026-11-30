import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { HVAC_PROTOCOLS } from "@/utils/hvacProtocol";
import { hvacSchema as currentSchema } from "@/components/Pages/Onboarding/Components/onboarding.types";
import { hvacSchema as originalSchema } from "./TenantRegistration/Onboarding";
import UpdateHvacModal, { type EditHvacForm } from "./UpdateTenants/UpdateHvacModal";
import HvacForm from "@/components/Pages/Onboarding/Components/HvacForm";
import AddHvacModal from "./UpdateTenants/AddHvacModal";
import HvacProtocolOptions from "./HvacProtocolOptions";
import { BmsApi } from "@/api/bms";
const auth = vi.hoisted(() => ({ role: "TECHNICIAN" }));
vi.mock("@/utils/siteNavigation", () => ({ hasNavigationRole: (...roles: string[]) => roles.includes(auth.role) }));
vi.mock("@/api/bms", () => ({ BmsApi: { updateHvac: vi.fn(), addHvacToExistingSite: vi.fn() } }));
afterEach(() => { auth.role = "TECHNICIAN"; cleanup(); vi.clearAllMocks(); });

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
      const [form, setForm] = useState<EditHvacForm>({ hvacName: "Unit", deviceId: "unit-1", unitType: "AHU", protocol });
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

it.each(["ADMIN", "BMS_ADMIN", "ROOT_ADMIN", "TECHNICIAN"])("scopes subtype editing to administrator roles (%s)", async (role) => {
  auth.role = role;
  function Editor() {
    const [form, setForm] = useState<EditHvacForm>({ hvacName: "Unit", deviceId: "unit-1", unitType: "FAN_COIL", protocol: "MODBUS_RTU" });
    return <UpdateHvacModal open tenantId="t" siteId="s" hvacId="h" hvac={{ hvacId: "h", visualEquipmentSubtype: "CEILING_CASSETTE" }}
      form={form} setForm={setForm} onClose={() => {}} onUpdated={() => {}} />;
  }
  render(<Editor />);
  const field = screen.queryByRole("combobox", { name: "Visual equipment subtype" });
  if (role === "TECHNICIAN") {
    expect(field).toBeNull();
  } else {
    expect(field).toHaveValue("keep");
    fireEvent.change(field!, { target: { value: "" } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Update HVAC" }));
  await waitFor(() => expect(BmsApi.updateHvac).toHaveBeenCalledWith("t", "s", "h", expect.objectContaining({
    unitType: "FAN_COIL", protocol: "MODBUS_RTU",
    visualEquipmentSubtype: role === "TECHNICIAN" ? undefined : null,
  })));
});

it("validates the onboarding subtype and retains the functional unit type", () => {
  const input = { hvacName: "Unit", deviceId: "unit-1", unitType: "SPLIT", protocol: "BACNET" };
  expect(currentSchema.parse({ ...input, visualEquipmentSubtype: "WALL_MOUNTED_AC" })).toMatchObject({
    unitType: "SPLIT", visualEquipmentSubtype: "WALL_MOUNTED_AC",
  });
  expect(currentSchema.safeParse({ ...input, visualEquipmentSubtype: "fan" }).success).toBe(false);
  expect(currentSchema.parse(input)).not.toHaveProperty("visualEquipmentSubtype");
});

it("submits a subtype in the site creation modal with the original functional type", async () => {
  auth.role = "BMS_ADMIN";
  render(<AddHvacModal open tenantId="t" siteId="s" onClose={() => undefined} />);
  fireEvent.change(screen.getByLabelText("HVAC Name"), { target: { value: "Unit" } });
  fireEvent.change(screen.getByLabelText("Device ID"), { target: { value: "unit-1" } });
  fireEvent.change(screen.getByLabelText("Unit Type"), { target: { value: "SPLIT" } });
  fireEvent.change(screen.getByLabelText("Visual equipment subtype"), { target: { value: "WALL_MOUNTED_AC" } });
  fireEvent.click(screen.getByRole("button", { name: "Add HVAC" }));
  await waitFor(() => expect(BmsApi.addHvacToExistingSite).toHaveBeenCalledExactlyOnceWith("t", "s", {
    hvacName: "Unit", deviceId: "unit-1", protocol: "BACNET", unitType: "SPLIT", visualEquipmentSubtype: "WALL_MOUNTED_AC",
  }));
});

it.each(["BMS_ADMIN", "ADMIN", "TECHNICIAN"])("applies creation endpoint role rules during onboarding (%s)", async (role) => {
  auth.role = role;
  const onAdd = vi.fn();
  render(<HvacForm busy={false} tenant={{ tenantId: "t", name: "Tenant" }} site={{ tenantId: "t", siteId: "s", siteName: "Site" }}
    onAdd={onAdd} onBack={() => undefined} onFinish={() => undefined} />);
  fireEvent.change(screen.getByLabelText("HVAC Name"), { target: { value: "Unit" } });
  fireEvent.change(screen.getByLabelText("Device ID"), { target: { value: "unit-1" } });
  const field = screen.queryByLabelText("Visual equipment subtype");
  if (role === "BMS_ADMIN") {
    fireEvent.change(field!, { target: { value: "PACKAGED_UNIT" } });
  } else {
    expect(field).toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "Add HVAC" }));
  await waitFor(() => expect(onAdd).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    unitType: "OTHER", visualEquipmentSubtype: role === "BMS_ADMIN" ? "PACKAGED_UNIT" : undefined,
  })));
});
