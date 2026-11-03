import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { HvacFaultMappingPage } from "./HvacFaultMappingPage";
import { HvacFaultApi, type HvacFaultMappingDto } from "@/api/hvacFaults";
import { api } from "@/api/http";
vi.mock("@/api/http", () => ({ api: vi.fn() }));
beforeEach(() => {
  vi.spyOn(HvacFaultApi, "listFaultMappings").mockResolvedValue([]);
  vi.mocked(api).mockReset().mockResolvedValue({});
  vi.spyOn(HvacFaultApi, "createFaultMapping");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("enables all four canonical protocols with clear labels and no legacy substitution", async () => {
  render(<HvacFaultMappingPage tenantId="t" siteId="s" hvacId="h" />);
  const select = screen.getAllByRole("combobox")[0];
  expect(within(select).getAllByRole("option").map(o => (o as HTMLOptionElement).value)).toEqual(["SIMULATOR", "BACNET", "MODBUS_TCP", "MODBUS_RTU"]);
  expect(within(select).getAllByRole("option").map(o => o.textContent)).toEqual(["Simulator", "BACnet/IP", "Modbus TCP", "Modbus RTU"]);
  expect(within(select).getByRole("option", { name: "Modbus TCP" })).toBeEnabled();
  fireEvent.change(select, { target: { value: "MODBUS_TCP" } });
  expect(select).toHaveValue("MODBUS_TCP");
  expect(screen.getByLabelText("Protocol Ref")).toHaveAttribute("placeholder", "holdingRegister:40021:uint16:bit=3");
  await waitFor(() => expect(HvacFaultApi.listFaultMappings).toHaveBeenCalled());
  expect(HvacFaultApi.createFaultMapping).not.toHaveBeenCalled();
});
it.each([["SIMULATOR", "fanFault"], ["BACNET", "binaryInput:9"], ["MODBUS_TCP", "holdingRegister:40021:uint16:bit=3"], ["MODBUS_RTU", "discreteInput:12:bool"]])("sends canonical %s unchanged to the fault API", async (protocol, ref) => {
  render(<HvacFaultMappingPage tenantId="t" siteId="s" hvacId="h" externalDeviceId="device" />);
  fireEvent.change(screen.getAllByRole("combobox")[0], { target: { value: protocol } });
  fireEvent.change(screen.getByLabelText("Protocol Ref"), { target: { value: ref } });
  fireEvent.change(screen.getByLabelText("Component Name"), { target: { value: "Fan" } });
  fireEvent.change(screen.getByLabelText("Internal Fault Code"), { target: { value: "FAN-1" } });
  fireEvent.click(screen.getByRole("button", { name: "Create mapping" }));
  await waitFor(() => expect(HvacFaultApi.createFaultMapping).toHaveBeenCalledWith(expect.objectContaining({ protocol, protocolRef: ref, tenantId: "t", siteId: "s", hvacId: "h" })));
  expect(api).toHaveBeenCalledWith("/api/hvac-fault-mappings", expect.objectContaining({ method: "POST", body: expect.any(String) }));
  const options = vi.mocked(api).mock.calls[0][1];
  expect(JSON.parse(options!.body as string)).toMatchObject({ protocol, protocolRef: ref });
});

it.each(["MODBUS", "BACNET_IP"] as const)("keeps historical %s readable and filterable without offering it for new mappings", async protocol => {
  const mapping: HvacFaultMappingDto = {
    id: "legacy", tenantId: "t", siteId: "s", hvacId: "h", externalDeviceId: "legacy-device",
    protocol, protocolRef: "legacy-reference", componentType: "FAN", componentName: "Historical fan",
    faultType: "FAN_FAILURE", internalFaultCode: "FAN-OLD", severity: "WARNING", activeValue: "1", enabled: true,
  };
  vi.mocked(HvacFaultApi.listFaultMappings).mockResolvedValue([mapping]);
  render(<HvacFaultMappingPage tenantId="t" siteId="s" hvacId="h" />);
  expect(await screen.findByText(`${protocol} · legacy-device`)).toBeInTheDocument();
  const createProtocol = screen.getAllByRole("combobox")[0];
  const filterProtocol = screen.getAllByRole("combobox").find(select =>
    within(select).queryByRole("option", { name: `${protocol} — legacy` })
  )!;
  expect(within(createProtocol).queryByRole("option", { name: new RegExp(protocol + " — legacy") })).not.toBeInTheDocument();
  fireEvent.change(filterProtocol, { target: { value: protocol } });
  expect(screen.getByText("Historical fan")).toBeInTheDocument();
  // A stale/injected legacy choice must not become a new compatibility decision.
  const injected = document.createElement("option");
  injected.value = protocol;
  createProtocol.appendChild(injected);
  fireEvent.change(createProtocol, { target: { value: protocol } });
  expect(createProtocol).toHaveValue("BACNET");
  expect(HvacFaultApi.createFaultMapping).not.toHaveBeenCalled();
  expect(mapping.protocol).toBe(protocol);
});
