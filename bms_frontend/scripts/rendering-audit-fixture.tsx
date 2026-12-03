import { BrowserRouter, Route, Routes } from "react-router-dom";
import ViewFloorPlan from "@/components/FloorPlan/ViewFloorPlan";
import UserViewFloorPlan from "@/components/Buildings/FloorPlans/UserViewFloorPlan";
import UploadFloorPlanPage from "@/components/FloorPlan/UploadFloorPlanPage";
import { useState } from "react";
import { _roots } from "@react-three/fiber";
import { Box3, Raycaster, Vector3 } from "three";
import { keycloak } from "@/keycloak";
import FloorPlanCanvas from "@/components/FloorPlan/Pages/FloorPlanCanvas";
import { floorPlanEquipmentDragType } from "@/components/FloorPlan/Pages/FloorPlanItemsPanel";
import { createRoot } from "react-dom/client";
import "@/index.css";
import FloorPlanModelPanel from "@/components/FloorPlan/Model/FloorPlanModelPanel";
import { decodeFloorPlanDraft, type GeometryDocument } from "@/components/FloorPlan/Model/geometry";
import { equipmentDimensions } from "@/components/Equipment/equipmentPlacement";
import type { EquipmentLayer } from "@/components/Equipment/equipmentPlacement";
import type { FloorPlanModelReader } from "@/components/FloorPlan/Model/useFloorPlanModel";

const mode = new URLSearchParams(location.search);
const reviewed = { uncertain: false, manualReview: false };
const raster = document.createElement("canvas");
raster.width = 950;
raster.height = 600;
const drawing = raster.getContext("2d")!;
drawing.fillStyle = "#e2e8f0";
drawing.fillRect(0, 0, raster.width, raster.height);
if (mode.has("buildings-assets")) drawing.lineWidth = 6;
drawing.strokeRect(50, 70, 800, 470);
const png = raster.toDataURL("image/png");
const bytes = Uint8Array.from(atob(png.split(",")[1]), (character) => character.charCodeAt(0));
const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  (byte) => byte.toString(16).padStart(2, "0")).join("");
const wrapper = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" preserveAspectRatio="xMidYMid meet">' +
  `<image x="0" y="0" width="1000" height="1000" href="${png}"/></svg>`;
const imageUrl = URL.createObjectURL(new Blob([wrapper], { type: "image/svg+xml" }));
keycloak.updateToken = async () => false;
keycloak.token = "local-rendering-fixture";
keycloak.authenticated = true;
keycloak.hasRealmRole = role => role === (location.pathname.endsWith("/user") ? "TECHNICIAN" : "BMS_ADMIN");
const boundary = [[50, 70], [850, 70], [850, 540], [50, 540]];
const geometry: GeometryDocument = {
  schemaVersion: "1.0",
  source: { revision: 1, sha256, width: 950, height: 600,
    coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" } },
  scale: mode.has("uncalibrated") ? { metersPerPixel: null } : { calibrated: true, metersPerPixel: 0.022 },
  wallHeightMeters: 3.15,
  buildingBoundary: { polygon: boundary as GeometryDocument["buildingBoundary"]["polygon"], ...reviewed },
  suitability: { classification: "architectural_candidate", ...reviewed },
  reviewConfirmed: true,
  rooms: [
    { id: "north", polygon: [[50, 70], [850, 70], [850, 325], [50, 325]], ...reviewed },
    { id: "south", polygon: [[50, 315], [850, 315], [850, 540], [50, 540]], ...reviewed },
  ],
  walls: [
    { id: "north-a", start: [50, 70], end: [370, 70], thicknessPx: 12 },
    { id: "north-b", start: [435, 70], end: [850, 70], thicknessPx: 12 },
    { id: "door-obstruction", start: [290, 72], end: [515, 72], thicknessPx: 8 },
    { id: "west", start: [50, 71], end: [50, 540], thicknessPx: 12 },
    { id: "east", start: [850, 70], end: [850, 540], thicknessPx: 14 },
    { id: "south-a", start: [50, 540], end: [650, 540], thicknessPx: 14 },
    { id: "south-b", start: [735, 540], end: [850, 540], thicknessPx: 14 },
    { id: "cross", start: [510, 70], end: [510, 540], thicknessPx: 10 },
    { id: "mid", start: [50, 320], end: [850, 320], thicknessPx: 8 },
    { id: "tee", start: [220, 320], end: [220, 455], thicknessPx: 16 },
  ].map((wall) => ({ ...reviewed, ...wall })) as GeometryDocument["walls"],
  doors: [{ id: "door", start: [370, 70], end: [435, 70], widthPx: 65, wallRefs: ["north-a", "north-b"], ...reviewed }],
  windows: [{ id: "window", start: [650, 540], end: [735, 540], widthPx: 85, wallRefs: ["south-a", "south-b"], ...reviewed }],
};
if (mode.has("invalid")) geometry.rooms.push({ id: "invalid-room", polygon: [[150, 150], [250, 250], [150, 250], [250, 150]] });
const revision = (revisionNo: number) => decodeFloorPlanDraft({ geometry, revisionNo,
  revisionId: `00000000-0000-4000-8000-00000000000${revisionNo}`, sourceRevision: 1, sourceSha256: sha256 }, 1);
const published = revision(1);
const publishedAudience = mode.has("user");
const writes: string[] = [];
Object.assign(window, { auditWrites: writes });
const reader: FloorPlanModelReader = {
  getStatus: async () => ({ state: "DRAFT", recognitionEnabled: true, canGenerate: false, sourceRevision: 1 }),
  getDraft: async () => mode.has("bad-draft") ? decodeFloorPlanDraft({}) : revision(2),
  getPublishedRevision: async () => published,
  getPublished: async () => published.scene,
  requestGeneration: async () => { writes.push("generate"); throw Error("Unexpected generation"); },
  correctDraft: async () => { writes.push("correct"); throw Error("Unexpected correction"); },
  publishDraft: async () => { writes.push("publish"); throw Error("Unexpected publication"); },
};
const subtypes = Object.keys(equipmentDimensions);
const equipment: EquipmentLayer = {
  hvacs: subtypes.map((subtype, index) => ({ hvacId: String(index), hvacName: subtype, visualEquipmentSubtype: subtype })) as EquipmentLayer["hvacs"],
  placements: subtypes.map((subtype, index) => ({
    itemId: String(index), itemName: subtype, itemType: "HVAC", x: 15 + index * 10, y: index % 2 ? 34 : 69,
    coordinateFrame: "SOURCE_IMAGE_PERCENT_V1", alignmentStatus: "CURRENT_SOURCE", sourceRevision: 1, locked: false,
  })) as EquipmentLayer["placements"],
};
function sceneState() {
  const canvas = document.querySelector("main canvas");
  return canvas && _roots.get(canvas)?.store.getState();
}

Object.assign(window, {
  auditReadScene() {
    const state = sceneState();
    if (!state) return;
    const { camera, controls, gl, scene } = state;
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    if (!controls || !("target" in controls) || !(controls.target instanceof Vector3)) return;
    const models = subtypes.map((subtype, index) => {
      const model = scene.getObjectByName(`equipment:${index}`);
      if (!model) return null;
      const box = new Box3().setFromObject(model, true);
      const size = box.getSize(new Vector3()).toArray();
      const elevation = box.min.y;
      const corners = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        corners.push(new Vector3(x, y, z).project(camera).toArray());
      }
      return { subtype, size, elevation, corners, expected: equipmentDimensions[subtype as keyof typeof equipmentDimensions].size };
    });
    const surface = scene.children.filter((child) => child.type === "Mesh");
    const wall = surface.find((child) => child.renderOrder === 2);
    const wallProbe = (origin: number[], direction: number[]) => wall &&
      new Raycaster(new Vector3(...origin), new Vector3(...direction)).intersectObject(wall);
    const scale = published.scene.worldUnitsPerSourcePixel;
    const modelBox = new Box3().setFromObject(scene, true);
    const buildingCorners = [];
    for (const x of [modelBox.min.x, modelBox.max.x]) for (const y of [modelBox.min.y, modelBox.max.y]) {
      for (const z of [modelBox.min.z, modelBox.max.z]) buildingCorners.push(new Vector3(x, y, z).project(camera).toArray());
    }
    const context = gl.getContext();
    const debug = context.getExtension("WEBGL_debug_renderer_info");
    return {
      canvasCount: _roots.size,
      camera: camera.position.toArray(), target: controls.target.toArray(),
      renderer: debug && context.getParameter(debug.UNMASKED_RENDERER_WEBGL), models, buildingCorners,
      drawCalls: gl.info.render.calls,
      probes: {
        door: wallProbe([400 * scale, 1, 0], [0, 0, 1])?.filter(({ distance }) => distance < 95 * scale).length,
        doorLintel: wallProbe([400 * scale, 2.6, 0], [0, 0, 1])?.filter(({ distance }) => distance < 95 * scale).length,
        corner: wallProbe([47.2 * scale, 5, 66.1 * scale], [0, -1, 0])?.length,
        tee: wallProbe([220.3 * scale, 5, 321.2 * scale], [0, -1, 0])?.length,
        cross: wallProbe([509.1 * scale, 5, 319.4 * scale], [0, -1, 0])?.length,
        floor: surface.filter((child) => child !== wall).flatMap((floor) =>
          new Raycaster(new Vector3(149.3 * scale, 6, 321.3 * scale), new Vector3(0, -1, 0)).intersectObject(floor)).length,
      },
    };
  },
  auditProject(x: number, y: number, z: number) {
    const state = sceneState()!;
    const { camera, gl } = state;
    const bounds = gl.domElement.getBoundingClientRect();
    const point = new Vector3(x, y, z).project(camera);
    return [bounds.left + (point.x + 1) * bounds.width / 2, bounds.top + (1 - point.y) * bounds.height / 2];
  },
  auditFailDrawing() {
    const state = sceneState()!;
    state.gl.render = () => { throw new Error("Fixture draw failure"); };
    state.invalidate();
  },
  auditDropType: floorPlanEquipmentDragType,
  auditAssets: { geometry, sha256, png, wrapper },
  auditReadBuilding(names: string[]) {
    const state = sceneState();
    if (!state || state.gl.info.render.calls === 0) return;
    const { scene, camera, gl } = state;
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const groups = names.flatMap(name => {
      const group = scene.getObjectByName(name);
      if (!group) return [];
      const points = [[0, 0, 0], [2, 0, 0], [0, 0, 3]].map(value =>
        group.localToWorld(new Vector3(...value)).toArray());
      const box = new Box3().setFromObject(group, true);
      const corners = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        corners.push(new Vector3(x, y, z).project(camera).toArray());
      }
      const equipment: { id: string; elevation: number }[] = [];
      group.traverse(object => {
        if (object.name.startsWith("equipment:")) equipment.push({ id: object.name, elevation: new Box3().setFromObject(object, true).min.y });
      });
      return [{ name, points, corners, equipment }];
    });
    const context = gl.getContext();
    const debug = context.getExtension("WEBGL_debug_renderer_info");
    return { groups, canvasCount: _roots.size, drawCalls: gl.info.render.calls,
      renderer: debug && context.getParameter(debug.UNMASKED_RENDERER_WEBGL) };
  },
});

function Fixture() {
  const [drafts, setDrafts] = useState<EquipmentLayer["placements"]>([]);
  const active = { ...equipment, placements: equipment.placements.map((item) => drafts.find(({ itemId }) => itemId === item.itemId) ?? item), drafts };
  function stage(next: EquipmentLayer["placements"][number]) {
    setDrafts((items) => [...items.filter(({ itemId }) => itemId !== next.itemId), next]);
  }
  function discard(id: string) {
    setDrafts((items) => items.filter(({ itemId }) => itemId !== id));
  }
  return <main className="p-5">
    <FloorPlanModelPanel scope={{ tenantId: "audit", siteId: "audit", floorPlanId: "audit" }}
      audience={publishedAudience ? "published" : "admin"} reader={reader} equipment={active}
      imageUrl={imageUrl}
      equipmentEditing={publishedAudience ? undefined : {
        disabled: false, draftIds: drafts.map(({ itemId }) => itemId), feedback: null, onChange: stage,
        onSave: () => { writes.push("placement"); }, onUnlock: () => { writes.push("unlock"); }, onDiscard: discard,
      }}>
      {(source) => <>
        <p>Fixture 2D plan</p>
        <FloorPlanCanvas imageUrl={imageUrl} floorPlanId="audit" source={source} canAlign={!publishedAudience}
          hvacs={[...equipment.hvacs]} placements={[...active.placements]} drafts={[...drafts]}
          placementControlsDisabled={false} selectedItemId={null} onVisualChange={() => undefined}
          onDiscardDraft={discard} onToggleLock={() => { writes.push("unlock"); }} onSaveDraft={() => { writes.push("placement"); }}
          onPlaceItem={(id, x, y) => {
            const item = equipment.placements.find(({ itemId }) => itemId === id);
            if (item) stage({ ...item, x, y });
          }}
          onMoveItem={(id, x, y) => {
            const item = active.placements.find(({ itemId }) => itemId === id);
            if (item) stage({ ...item, x, y });
          }} />
      </>}
    </FloorPlanModelPanel>
  </main>;
}

createRoot(document.getElementById("root")!).render(
  <BrowserRouter><Routes>
    <Route path="/audit" element={<Fixture />} />
    <Route path="/audit/:tenantId/:siteId/admin" element={<main className="p-5"><ViewFloorPlan /></main>} />
    <Route path="/audit/:tenantId/:siteId/user" element={<main className="p-5"><UserViewFloorPlan /></main>} />
    <Route path="/audit/:tenantId/:siteId/upload" element={<UploadFloorPlanPage />} />
  </Routes></BrowserRouter>,
);
