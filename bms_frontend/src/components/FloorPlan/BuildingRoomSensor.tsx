import { useEffect, useState, type FormEvent } from "react";
import { buildingError, buildingsApi, type BuildingScope, type RoomTemperature } from "@/api/buildings";
import type { HvacDto } from "@/api/bms";
import { HvacManufacturerPointsApi, type ManufacturerPoint } from "@/api/hvacManufacturerPoints";
import { actionClass, fieldClass } from "./FloorPlanUploadValidation";

export default function BuildingRoomSensor({ scope, buildingId, levelId, roomId, modelRevisionId, administrator, hvacs }: {
  scope: BuildingScope; buildingId: string; levelId: string; roomId: string; modelRevisionId: string;
  administrator: boolean; hvacs: readonly HvacDto[];
}) {
  const { tenantId, siteId } = scope;
  const [temperature, setTemperature] = useState<RoomTemperature | null>();
  const [readError, setReadError] = useState("");
  const [writeError, setWriteError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [hvacId, setHvacId] = useState("");
  const [pointKey, setPointKey] = useState("");
  const [points, setPoints] = useState<ManufacturerPoint[]>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timeout: number;
    async function read() {
      try {
        const result = await buildingsApi.roomTemperature({ tenantId, siteId }, buildingId, levelId, roomId, controller.signal);
        if (controller.signal.aborted) return;
        setTemperature(result.sensor.modelRevisionId.toLowerCase() === modelRevisionId.toLowerCase() ? result : null);
        setReadError("");
      } catch (failure) {
        if (controller.signal.aborted) return;
        setTemperature(null);
        setReadError(typeof failure === "object" && failure && "status" in failure && failure.status === 404
          ? "" : buildingError(failure, "Could not read room temperature."));
      } finally {
        if (!controller.signal.aborted) timeout = window.setTimeout(() => void read(), 15_000);
      }
    }
    void read();
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [buildingId, levelId, modelRevisionId, revision, roomId, siteId, tenantId]);

  useEffect(() => {
    if (!administrator || !editing || !hvacId) return;
    let active = true;
    void HvacManufacturerPointsApi.list({ tenantId, siteId, hvacId }).then(items => {
      if (active) setPoints(items.filter(point => point.enabled && point.readable &&
        ["C", "CELSIUS", "DEGC", "°C"].includes((point.engineeringUnit ?? "").toUpperCase())));
    }).catch(failure => {
      if (active) setWriteError(buildingError(failure, "Could not load this equipment’s mapped points."));
    });
    return () => { active = false; };
  }, [administrator, editing, hvacId, siteId, tenantId]);

  async function bind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!administrator || busy || !hvacId || !points?.some(point => point.pointKey === pointKey)) return;
    setBusy(true);
    setWriteError("");
    try {
      const sensor = await buildingsApi.bindRoomSensor(scope, buildingId, levelId, roomId, { hvacId, pointKey, modelRevisionId });
      setTemperature({ sensor, celsius: null, observedAt: null, stale: true });
      setEditing(false);
      setRevision(value => value + 1);
    } catch (failure) {
      setWriteError(buildingError(failure, "The temperature sensor could not be verified."));
    } finally { setBusy(false); }
  }

  const inventory = hvacs.filter(asset => asset.hvacId && asset.lifecycleStatus !== "DECOMMISSIONED" &&
    (!asset.tenantId || asset.tenantId === tenantId) && (!asset.siteId || asset.siteId === siteId));

  return <section className="space-y-2 border-b border-white/10 px-3 py-2 text-sm" aria-label="Room temperature">
    <p role="status">{readError || (temperature === undefined ? "Checking the room sensor…"
      : temperature === null ? "No verified temperature sensor for this room."
      : temperature.celsius === null ? "Verified sensor · Awaiting a temperature reading."
      : `${temperature.celsius.toLocaleString(undefined, { maximumFractionDigits: 2 })} °C${temperature.stale ? " · Stale reading" : ""}`)}</p>
    {temperature?.observedAt && <p>Observed at {temperature.observedAt}</p>}
    {administrator && (editing ? <form onSubmit={bind} className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1">Sensor equipment
        <select className={fieldClass} value={hvacId} required disabled={busy} onChange={event => {
          setHvacId(event.target.value); setPointKey(""); setPoints(undefined); setWriteError("");
        }}>
          <option value="">Select equipment</option>
          {inventory.map(asset => <option key={asset.hvacId} value={asset.hvacId}>{asset.hvacName || asset.name || asset.hvacId}</option>)}
        </select>
      </label>
      <label className="grid gap-1">Celsius point
        <select className={fieldClass} value={pointKey} required disabled={busy || !points?.length}
          onChange={event => setPointKey(event.target.value)}>
          <option value="">{points?.length === 0 ? "No enabled readable Celsius points" : "Select point"}</option>
          {points?.map(point => <option key={point.id} value={point.pointKey}>{point.displayName} ({point.pointKey})</option>)}
        </select>
      </label>
      <button className={actionClass} disabled={busy || !pointKey}>Verify and link sensor</button>
      <button type="button" className={actionClass} disabled={busy} onClick={() => setEditing(false)}>Cancel</button>
    </form> : <button type="button" className={actionClass} onClick={() => {
      setHvacId(temperature?.sensor.hvacId ?? ""); setPointKey(temperature?.sensor.pointKey ?? "");
      setPoints(undefined); setWriteError(""); setEditing(true);
    }}>{temperature ? "Change room sensor" : "Link room sensor"}</button>)}
    {editing && writeError && <p role="alert">{writeError}</p>}
  </section>;
}
