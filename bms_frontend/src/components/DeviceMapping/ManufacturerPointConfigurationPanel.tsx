import { legacyPointFields, parentMappingRequest, pointConflict, type LegacyPointField } from "@/utils/manufacturerPointMapping";
import { canonicalProtocol, protocolError } from "@/utils/hvacProtocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BmsApi, type HvacPointMappingResponse } from "@/api/bms";
import { HvacManufacturerPointsApi as pointsApi, manufacturerPointError, type ManufacturerPoint, type ManufacturerPointRequest, type PointScope } from "@/api/hvacManufacturerPoints";
import { keycloak } from "@/keycloak";
import { BmsButton, BmsCard, BmsInput, BmsSelect, BmsTextarea, BmsFormModal, BmsConfirmDeleteModal } from "@/components/UI";

const MODBUS = ["MODBUS_TCP", "MODBUS_RTU"];
const BACNET = ["BACNET"];
const TYPES = ["bool", "int16", "uint16", "int32", "uint32", "float32", "float64"];
const initialPoint = (): ManufacturerPointRequest => ({
  pointKey: "", displayName: "", manufacturerRef: null, manufacturerMetadata: null,
  description: null, engineeringUnit: null, protocolRef: "", dataType: "float32", scaleFactor: 1, valueOffset: 0,
  byteOrder: null, wordOrder: null, readable: true, writable: false, minValue: null, maxValue: null, enabled: true,
});

// Defaults are interpreted for validation only. Existing null fields survive replacement PUTs.
export function validateManufacturerPoint(point: ManufacturerPointRequest, protocol: string): string | null {
  if (![...MODBUS, ...BACNET].includes(protocol)) return "Manufacturer points require a supported physical parent protocol.";
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(point.pointKey)) return "Point key must be 1–100 ASCII characters, starting with a letter; use letters, numbers, underscore, dot or hyphen.";
  if (!point.displayName.trim() || point.displayName.length > 150) return "Display name is required and must be at most 150 characters.";
  if (point.engineeringUnit != null && (!point.engineeringUnit.trim() || point.engineeringUnit.length > 64)) return "Engineering unit must be nonblank and at most 64 characters, or unspecified.";
  if ((point.manufacturerRef?.length ?? 0) > 255 || (point.description?.length ?? 0) > 500) return "Manufacturer reference is limited to 255 characters and description to 500.";
  if (!point.protocolRef.trim() || point.protocolRef.length > 255) return "Protocol reference is required and limited to 255 characters.";
  const type = point.dataType.toLowerCase();
  if (!(BACNET.includes(protocol) ? [...TYPES, "string"] : TYPES).includes(type)) return "Unsupported datatype for this protocol.";
  for (const field of ["scaleFactor", "valueOffset", "minValue", "maxValue"] as const) {
    if (point[field] !== null && !Number.isFinite(point[field])) return `${field} must be a finite number.`;
  }
  if (point.scaleFactor === 0) return "Scale factor cannot be zero.";
  if (point.minValue !== null && point.maxValue !== null && point.minValue > point.maxValue) return "Minimum value must not exceed maximum value.";
  if (!(point.readable ?? true) && !(point.writable ?? false)) return "A point must be readable or writable.";
  if (["bool", "string"].includes(type) && ((point.scaleFactor ?? 1) !== 1 || (point.valueOffset ?? 0) !== 0 || point.minValue !== null || point.maxValue !== null)) return "Boolean and string points cannot have scaling, offsets or bounds.";
  if ([point.byteOrder, point.wordOrder].some((order) => order !== null && order !== "big" && order !== "little")) return "Order must be big or little.";
  if (BACNET.includes(protocol)) {
    const match = /^(analogInput|analogValue|binaryInput|binaryValue|multiStateInput|multiStateValue):(\d+)$/.exec(point.protocolRef);
    if (!match || Number(match[2]) > 4194303) return "Use BACnet objectType:instance with instance 0–4194303.";
    if (point.byteOrder !== null || point.wordOrder !== null) return "BACnet points cannot have byte or word order.";
    if (point.writable && match[1].endsWith("Input")) return "BACnet Input objects cannot be writable.";
  } else {
    const match = /^(holdingRegister|inputRegister|coil|discreteInput):([+-]?\d+)$/.exec(point.protocolRef);
    if (!match) return "Use Modbus registerType:address without datatype or option suffixes.";
    let address = Number(match[2]);
    if (match[1] === "holdingRegister" && address >= 40001 && address <= 49999) address -= 40000;
    if (match[1] === "inputRegister" && address >= 30001 && address <= 39999) address -= 30000;
    const width = type === "float64" ? 4 : ["int32", "uint32", "float32"].includes(type) ? 2 : 1;
    if (!Number.isSafeInteger(address) || address < 1 || address + width - 1 > 65535) return "Modbus address span must fit within 1–65535.";
    const bit = ["coil", "discreteInput"].includes(match[1]);
    if (bit && type !== "bool") return "Coil and discrete input points require bool.";
    if (!bit && type === "bool") return "Register points cannot use bool.";
    if (bit && (point.byteOrder !== null || point.wordOrder !== null)) return "Bit points cannot have byte or word order.";
    if (point.writable && ["inputRegister", "discreteInput"].includes(match[1])) return "Input registers and discrete inputs cannot be writable.";
  }
  return null;
}

export default function ManufacturerPointConfigurationPanel({ tenantId, siteId, hvacId, compatibilityIssue, onParentChanged }: PointScope & { compatibilityIssue?: string | null; onParentChanged?: () => void }) {
  const scope = useMemo(() => ({ tenantId, siteId, hvacId }), [tenantId, siteId, hvacId]);
  const hasRole = (role: string) => Boolean(keycloak.authenticated && (keycloak.hasRealmRole(role) || keycloak.hasResourceRole(role, "bms-frontend")));
  const canManagePoints = () => hasRole("ROOT_ADMIN") || hasRole("BMS_ADMIN");
  const canModify = canManagePoints();
  const canRead = canModify || hasRole("SITE_MANAGER");
  const [parent, setParent] = useState<HvacPointMappingResponse | null>(null);
  const [points, setPoints] = useState<ManufacturerPoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ALL");
  const [access, setAccess] = useState("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [form, setForm] = useState<ManufacturerPointRequest | null>(null);
  const [converting, setConverting] = useState<LegacyPointField | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [metadata, setMetadata] = useState("");
  const [metadataChanged, setMetadataChanged] = useState(false);
  const [deleting, setDeleting] = useState<ManufacturerPoint | null>(null);
  const generation = useRef(0);
  const mutationLock = useRef(false);
  const protocol = canonicalProtocol(parent?.protocol) ?? parent?.protocol ?? "UNKNOWN";
  const physical = !compatibilityIssue && [...MODBUS, ...BACNET].includes(protocol);

  const refresh = useCallback(async () => {
    const request = ++generation.current;
    setLoading(true); setReady(false); setError(null);
    try {
      const mapping = await BmsApi.getHvacPointMapping(scope.tenantId, scope.siteId, scope.hvacId);
      if (mapping && (mapping.tenantId !== scope.tenantId || mapping.siteId !== scope.siteId || mapping.hvacId !== scope.hvacId)) throw new Error("Parent mapping scope mismatch");
      // No child request for a missing or simulator parent.
      const children = mapping && [...MODBUS, ...BACNET].includes(canonicalProtocol(mapping.protocol) ?? "UNKNOWN") ? await pointsApi.list(scope) : [];
      if (request === generation.current) { setParent(mapping); setPoints(children); setReady(true); }
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [scope]);

  useEffect(() => {
    setForm(null); setDeleting(null); setPoints([]); setParent(null); setNotice(null); setPage(1);
    if (canRead) void refresh().catch((failure: unknown) => setError((protocolError(failure) ?? manufacturerPointError(failure))));
    else { setLoading(false); setReady(false); }
    return () => { generation.current++; };
  }, [refresh, canRead]);

  const filtered = useMemo(() => {
    const query = search.toLowerCase().trim();
    return points.filter((point) =>
      (!query || [point.pointKey, point.displayName, point.protocolRef, point.manufacturerRef, point.description, point.engineeringUnit, point.dataType].some((value) => value?.toLowerCase().includes(query))) &&
      (status === "ALL" || (point.enabled ?? true) === (status === "ENABLED")) &&
      (access === "ALL" || (access === "WRITABLE" ? point.writable : point.readable ?? true)));
  }, [points, search, status, access]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  useEffect(() => { setPage((value) => Math.min(value, totalPages)); }, [totalPages]);

  function openEditor(point?: ManufacturerPoint) {
    if (!canModify || !ready || !physical || busy) return;
    if (point) {
      const { id, ...request } = point;
      setEditingId(id); setForm(request);
      setMetadata(request.manufacturerMetadata === null ? "" : JSON.stringify(request.manufacturerMetadata, null, 2));
    } else { setEditingId(null); setForm(initialPoint()); setMetadata(""); }
    setConverting(null); setMetadataChanged(false); setError(null); setNotice(null);
  }
  const field = <K extends keyof ManufacturerPointRequest>(name: K, value: ManufacturerPointRequest[K]) => setForm((previous) => previous ? { ...previous, [name]: value } : previous);

  async function mutate(action: () => Promise<unknown>) {
    if (!canModify || !canManagePoints() || !ready || !physical || mutationLock.current) return;
    mutationLock.current = true; setBusy(true); setError(null); setNotice(null);
    const current = generation.current;
    try {
      await action();
      if (current !== generation.current) return;
      setForm(null); setDeleting(null); setNotice("Point change saved.");
      try { await refresh(); }
      catch (failure) { setError(`Point change saved, but refresh failed. ${(protocolError(failure) ?? manufacturerPointError(failure))} Use Refresh; do not repeat the mutation.`); }
    } catch (failure) { if (current === generation.current) setError(failure instanceof Error ? failure.message : (protocolError(failure) ?? manufacturerPointError(failure))); }
    finally { mutationLock.current = false; setBusy(false); }
  }
  async function save() {
    if (!form || !canModify) return;
    const request = { ...form };
    if (metadataChanged) {
      try {
        const parsed: unknown = metadata.trim() ? JSON.parse(metadata) : null;
        if (parsed !== null && (typeof parsed !== "object" || Array.isArray(parsed))) throw new Error();
        request.manufacturerMetadata = parsed as Record<string, unknown> | null;
      } catch { setError("Manufacturer metadata must be a JSON object or null."); return; }
    }
    const validation = validateManufacturerPoint(request, protocol);
    if (validation) { setError(validation); return; }
    const conflict = parent && pointConflict(request, points, parent, editingId, converting);
    if (conflict) { setError(conflict); return; }
    if (converting && !window.confirm(`Convert legacy ${converting} at configuration version ${parent?.configVersion ?? "unknown"}? This first clears only ${converting} using the complete parent mapping, then creates this child point. These are separate requests. A failed child creation requires manual review and recovery. Physical command gates remain OFF / NO-GO.`)) return;
    await mutate(async () => {
      const current = generation.current;
      const freshParent = await BmsApi.getHvacPointMapping(tenantId, siteId, hvacId);
      const freshPoints = await pointsApi.list(scope);
      if (current !== generation.current || !canManagePoints()) return;
      if (!freshParent || freshParent.tenantId !== tenantId || freshParent.siteId !== siteId || freshParent.hvacId !== hvacId || freshParent.externalDeviceId !== parent?.externalDeviceId || freshParent.protocol !== parent.protocol) throw new Error("Parent mapping changed. Refresh and review before saving.");
      if (editingId && !freshPoints.some(point => point.id === editingId)) throw new Error("This point no longer exists. Refresh before editing.");
      const freshConflict = pointConflict(request, freshPoints, freshParent, editingId, converting);
      if (freshConflict) throw new Error(freshConflict);
      if (converting) {
        if (freshParent.configVersion !== parent.configVersion || JSON.stringify(parentMappingRequest(freshParent)) !== JSON.stringify(parentMappingRequest(parent)) || !freshParent[converting]) throw new Error("Parent configuration changed. Refresh and review before converting a legacy point.");
        let cleared = false;
        try {
          await BmsApi.upsertHvacPointMapping(tenantId, siteId, hvacId, { ...parentMappingRequest(freshParent), [converting]: null });
          cleared = true;
          if (current !== generation.current || !canManagePoints()) return;
          onParentChanged?.();
          await pointsApi.create(scope, request);
        } catch (failure) {
          if (current !== generation.current) return;
          setReady(false);
          throw new Error(`${cleared ? `Legacy ${converting} was cleared, but child creation failed.` : "The parent update could not be confirmed."} ${manufacturerPointError(failure)} Conversion is not atomic. Refresh parent and child points before retrying. If the child is absent, either add it using the reviewed configuration or explicitly restore the original legacy reference ${freshParent[converting]} in the legacy editor. Do not repeat conversion blindly.`);
        }
      } else if (editingId) await pointsApi.replace(scope, editingId, request);
      else await pointsApi.create(scope, request);
    });
  }

  if (!canRead) return <BmsCard variant="section" className="mt-6 p-5">Manufacturer Point Configuration requires ROOT_ADMIN, BMS_ADMIN or SITE_MANAGER access. Only ROOT_ADMIN or BMS_ADMIN can modify points.</BmsCard>;
  return <BmsCard variant="section" className="mt-6 space-y-4 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-semibold text-white">Manufacturer Point Configuration</h2><p className="text-sm text-slate-400">{protocol} · Configuration version: {ready ? parent?.configVersion ?? "—" : "—"}</p></div><div className="flex gap-2"><BmsButton disabled={loading || busy} onClick={() => { setForm(null); setDeleting(null); void refresh().catch((failure: unknown) => setError((protocolError(failure) ?? manufacturerPointError(failure)))); }}>Refresh points</BmsButton>{canModify && physical && <BmsButton variant="primary" disabled={!ready || loading || busy} onClick={() => openEditor()}>Add point</BmsButton>}</div></div>
    <p className="text-sm text-slate-400">Read/write flags describe point configuration. They do not authorize equipment commands. Existing legacy points and disabled points reserve their keys and addresses. Physical command gates remain OFF / NO-GO.</p>
    {compatibilityIssue && <p role="alert" className="text-amber-300">{compatibilityIssue}</p>}
    {notice && <p role="status" className="text-emerald-300">{notice}</p>}
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {loading ? <p>Loading manufacturer points...</p> : ready && !parent ? <p>Save a parent point mapping in the legacy editor before adding manufacturer points.</p> : ready && !physical ? <p>{protocol === "SIMULATOR" ? "Simulator uses the existing seven legacy points; manufacturer points are unavailable." : "Configuration Review Required: unsupported or missing saved parent protocol. Review the persisted configuration before making changes."}</p> : ready && <>
      <div className="grid gap-3 md:grid-cols-3"><BmsInput label="Search points" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /><BmsSelect label="Enabled filter" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="ALL">All statuses</option><option value="ENABLED">Enabled</option><option value="DISABLED">Disabled</option></BmsSelect><BmsSelect label="Permission filter" value={access} onChange={(e) => { setAccess(e.target.value); setPage(1); }}><option value="ALL">All permissions</option><option value="READABLE">Readable</option><option value="WRITABLE">Writable</option></BmsSelect></div>
      <div className="overflow-x-auto rounded-2xl border border-white/10"><table className="min-w-full text-left text-sm"><thead className="bg-white/5"><tr>{["Point", "Address / datatype", "Scale / offset", "Order", "Bounds", "Permissions / status", "Actions"].map((title) => <th key={title} className="p-3">{title}</th>)}</tr></thead><tbody>{visible.map((point) => <tr key={point.id} className="border-t border-white/10"><td className="p-3"><div>{point.displayName}</div><div className="text-slate-400">{point.pointKey}</div><div>{point.manufacturerRef}</div></td><td className="p-3">{point.protocolRef} / {point.dataType}<div>{point.engineeringUnit}</div></td><td className="p-3">{point.scaleFactor ?? 1} / {point.valueOffset ?? 0}</td><td className="p-3">{point.byteOrder ?? "default"} / {point.wordOrder ?? "default"}</td><td className="p-3">{point.minValue ?? "—"} / {point.maxValue ?? "—"}</td><td className="p-3">{(point.readable ?? true) ? "Readable" : "Unreadable"} / {point.writable ? "Writable" : "Read only"} / {(point.enabled ?? true) ? "Enabled" : "Disabled"}</td><td className="p-3">{canModify && <div className="flex gap-2"><BmsButton disabled={busy || !ready || !physical} onClick={() => openEditor(point)}>Edit {point.pointKey}</BmsButton><BmsButton variant="danger" disabled={busy || !ready || !physical} onClick={() => { setError(null); setDeleting(point); }}>Delete {point.pointKey}</BmsButton></div>}</td></tr>)}</tbody></table>{!filtered.length && <p className="p-4">No matching points.</p>}</div>
      <div className="flex flex-wrap items-center gap-3"><span>{filtered.length} of {points.length} points · Page {currentPage} of {totalPages}</span><BmsSelect label="Points per page" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}>{[25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}</BmsSelect><BmsButton disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Previous</BmsButton><BmsButton disabled={currentPage === totalPages} onClick={() => setPage(currentPage + 1)}>Next</BmsButton></div>
    </>}
    <BmsFormModal constrainToViewport open={Boolean(form)} eyebrow="Manufacturer point" title={editingId ? "Edit point" : "Add point"} saving={busy} onClose={() => setForm(null)}>
      {form && <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="space-y-4">
        {error && <p className="text-rose-300">{error}</p>}
        {!editingId && <BmsSelect label="Legacy reference to convert (optional)" disabled={busy} value={converting ?? ""} onChange={event => {
          const value = event.target.value as LegacyPointField | "";
          setConverting(value || null);
          if (value && parent?.[value]) field("protocolRef", parent[value]!.split(":").slice(0, 2).join(":"));
        }}><option value="">None — add independent point</option>{legacyPointFields.filter(name => parent?.[name]).map(name => <option key={name} value={name}>{name}: {parent?.[name]}</option>)}</BmsSelect>}
        {converting && <p className="text-amber-300">Explicit conversion clears only {converting}. Review datatype and scaling before confirming. Parent PUT and child POST are not atomic.</p>}
        <fieldset disabled={busy || !canModify} className="grid gap-3 md:grid-cols-2">
          {([['pointKey', 'Point key'], ['displayName', 'Display name'], ['manufacturerRef', 'Manufacturer reference'], ['description', 'Description'], ['engineeringUnit', 'Engineering unit'], ['protocolRef', 'Protocol reference']] as const).map(([name, label]) => <BmsInput key={name} label={label} value={form[name] ?? ""} onChange={(e) => field(name, name === "engineeringUnit" && e.target.value === "" ? null : e.target.value)} />)}
          <BmsSelect label="Datatype" value={form.dataType.toLowerCase()} onChange={(e) => field("dataType", e.target.value)}>{(BACNET.includes(protocol) ? [...TYPES, "string"] : TYPES).map((type) => <option key={type}>{type}</option>)}</BmsSelect>
          {([['scaleFactor', 'Scale factor'], ['valueOffset', 'Value offset'], ['minValue', 'Minimum value'], ['maxValue', 'Maximum value']] as const).map(([name, label]) => <BmsInput key={name} label={label} type="number" step="any" value={form[name] ?? ""} onChange={(e) => field(name, e.target.value === "" ? null : Number(e.target.value))} />)}
          {([['byteOrder', 'Byte order'], ['wordOrder', 'Word order']] as const).map(([name, label]) => <BmsSelect key={name} label={label} value={form[name] ?? ""} onChange={(e) => field(name, (e.target.value || null) as ManufacturerPointRequest[typeof name])}><option value="">Default / unspecified</option><option value="big">big</option><option value="little">little</option></BmsSelect>)}
          {([['readable', 'Readable', true], ['writable', 'Writable', false], ['enabled', 'Enabled', true]] as const).map(([name, label, fallback]) => <label key={name} className="flex items-center gap-2"><input type="checkbox" checked={form[name] ?? fallback} onChange={(e) => field(name, e.target.checked)} />{label}</label>)}
          <BmsTextarea label="Manufacturer metadata (JSON object or null)" value={metadata} onChange={(e) => { setMetadata(e.target.value); setMetadataChanged(true); }} />
        </fieldset><div className="flex justify-end gap-3"><BmsButton type="button" disabled={busy} onClick={() => setForm(null)}>Cancel</BmsButton><BmsButton type="submit" variant="primary" disabled={busy || !ready || !canModify || !physical}>Save point</BmsButton></div>
      </form>}
    </BmsFormModal>
    <BmsConfirmDeleteModal open={Boolean(deleting)} title="Delete manufacturer point" entityLabel="Point" entityName={deleting?.displayName} description="This permanently deletes this individual manufacturer point." deleting={busy} error={error} onClose={() => setDeleting(null)} onConfirmDelete={() => deleting ? mutate(() => pointsApi.delete(scope, deleting.id)) : undefined} />
  </BmsCard>;
}
