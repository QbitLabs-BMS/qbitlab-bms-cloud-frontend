import { describe, expect, it } from "vitest";
import { pointConflict } from "./manufacturerPointMapping";
import type { ManufacturerPointRequest, ManufacturerPoint } from "@/api/hvacManufacturerPoints";
import type { HvacPointMappingResponse } from "@/api/bms";
const point = { pointKey: "pressure", protocolRef: "inputRegister:2", dataType: "int16" } as ManufacturerPointRequest;
const parent = { protocol: "MODBUS_RTU", temperaturePoint: "inputRegister:30001:float32:scale=0.1" } as HvacPointMappingResponse;
describe("point identity and physical address conflicts", () => {
  it("detects multi-register legacy overlap and classic address aliases", () => {
    expect(pointConflict(point, [], parent, null, null)).toContain("legacy temperaturePoint");
    expect(pointConflict({ ...point, protocolRef: "inputRegister:3" }, [], parent, null, null)).toBeNull();
    expect(pointConflict(point, [], parent, null, "temperaturePoint")).toBeNull();
  });
  it("reserves disabled child keys and spans, excluding the point being edited", () => {
    const child = { ...point, id: "p", protocolRef: "inputRegister:1", dataType: "float32", enabled: false } as ManufacturerPoint;
    expect(pointConflict(point, [child], { ...parent, temperaturePoint: null }, null, null)).toContain("already exists");
    expect(pointConflict({ ...point, pointKey: "other" }, [child], { ...parent, temperaturePoint: null }, null, null)).toContain("Address overlaps");
    expect(pointConflict(point, [child], { ...parent, temperaturePoint: null }, "p", null)).toBeNull();
  });
  it("reserves the backend's ambientTemperature legacy identity", () => {
    expect(pointConflict({ ...point, pointKey: "ambientTemperature", protocolRef: "inputRegister:99" }, [], { ...parent, ambientTempPoint: "inputRegister:8" }, null, null)).toContain("reserved");
  });
  it("compares BACnet object types and numeric instances", () => {
    const mapping = { protocol: "BACNET", temperaturePoint: "analogInput:001" } as HvacPointMappingResponse;
    expect(pointConflict({ ...point, protocolRef: "analogInput:1" }, [], mapping, null, null)).toContain("overlaps");
    expect(pointConflict({ ...point, protocolRef: "analogValue:1" }, [], mapping, null, null)).toBeNull();
  });
});
