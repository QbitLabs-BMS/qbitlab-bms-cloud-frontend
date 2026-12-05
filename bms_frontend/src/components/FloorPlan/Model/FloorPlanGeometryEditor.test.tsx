import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash, webcrypto } from "node:crypto";

import FloorPlanGeometryEditor from "./FloorPlanGeometryEditor";
import { emptyManualGeometry, manualGeometryIssue, type GeometryDocument, type SourcePoint } from "./geometry";

const verifyRaster = vi.hoisted(() => vi.fn());
vi.mock("./sourcePlanImage", async (importOriginal) => ({
  ...await importOriginal<typeof import("./sourcePlanImage")>(),
  verifiedSourceRaster: verifyRaster,
}));
vi.mock("@/hooks/useProtectedImageUrl", () => ({
  useProtectedImageUrl: () => ({ resolvedImageUrl: "blob:wrapper", imageLoadError: null, imageLoading: false }),
}));

const geometry: GeometryDocument = {
  schemaVersion: "1.0",
  source: {
    revision: 1, sha256: "a".repeat(64), width: 100, height: 80,
    coordinateFrame: { origin: "top-left", positiveX: "right", positiveY: "down", unit: "source-pixel" },
  },
  scale: { calibrated: false, metersPerPixel: null },
  suitability: { classification: "architectural_candidate", manualReview: true },
  wallHeightMeters: 3,
  buildingBoundary: { polygon: [[0, 0], [100, 0], [100, 80], [0, 80]], uncertain: true },
  rooms: [{ id: "Room", polygon: [[10, 10], [90, 10], [90, 70], [10, 70]], manualReview: true }],
  walls: [
    { id: "left", start: [0, 10], end: [30, 10], thicknessPx: 4 },
    { id: "right", start: [50, 10], end: [100, 10], thicknessPx: 4 },
  ],
  doors: [{ id: "Door", start: [30, 10], end: [50, 10], wallRefs: ["left", "right"], widthPx: 20, uncertain: true }],
  windows: [{ id: "Window", start: [30, 10], end: [50, 10], wallRefs: ["left", "right"], widthPx: 20, manualReview: true }],
  reviewConfirmed: true,
};

function open(initial = geometry, repairTarget?: { issueId?: string; wallId?: string }, manual = false) {
  const verification = vi.fn();
  const changed = vi.fn<(document: GeometryDocument) => void>();
  function Harness() {
    const [history, setHistory] = useState<{ current: GeometryDocument; before?: GeometryDocument; after?: GeometryDocument }>(
      { current: initial },
    );
    return <FloorPlanGeometryEditor imageUrl="/plan/file" geometry={history.current} busy={false}
      repairTarget={repairTarget} manual={manual}
      onChange={(next) => { changed(next); setHistory({ current: next, before: history.current }); }}
      undo={history.before ? () => setHistory({ current: history.before!, after: history.current }) : undefined}
      redo={history.after ? () => setHistory({ current: history.after!, before: history.current }) : undefined}
      onVerification={verification} />;
  }
  render(<Harness />);
  return { verification, changed, current: () => changed.mock.lastCall?.[0] };
}

async function loadPlan(width = 100, height = 80) {
  const photo = await screen.findByRole("img", { name: "Original floor plan" });
  Object.defineProperties(photo, { naturalWidth: { value: width }, naturalHeight: { value: height } });
  fireEvent.load(photo);
}

function planClick([x, y]: SourcePoint, bounds = new DOMRect(20, 40, 500, 400)) {
  const overlay = screen.getByLabelText("Geometry overlay");
  const [, , width, height] = overlay.getAttribute("viewBox")!.split(" ").map(Number);
  overlay.getBoundingClientRect = () => bounds;
  fireEvent.click(overlay, { clientX: bounds.x + x * bounds.width / width, clientY: bounds.y + y * bounds.height / height });
}

function button(name: string | RegExp) {
  return screen.getByRole("button", { name });
}

function select(layer: string, id: string | null = null) {
  fireEvent.change(screen.getByLabelText("Editing target"), { target: { value: JSON.stringify([layer, id]) } });
}

function selectAlignedWalls(first: string, second: string) {
  fireEvent.change(screen.getByLabelText("First wall"), { target: { value: first } });
  fireEvent.change(screen.getByLabelText("Second wall"), { target: { value: second } });
}

beforeEach(() => {
  verifyRaster.mockResolvedValue(new Blob());
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, blob: async () => ({ text: async () => "wrapper" }) }));
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: vi.fn(() => "blob:raster") },
    revokeObjectURL: { configurable: true, value: vi.fn() },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  verifyRaster.mockReset();
});

it("registers source coordinates and creates, edits and removes a wall", async () => {
  const { current, verification } = open();
  expect(button("Add wall")).toBeDisabled();
  await loadPlan();
  expect(verification).toHaveBeenCalledWith(true);
  expect(screen.getByLabelText("Geometry overlay")).toHaveAttribute("viewBox", "0 0 100 80");
  expect(screen.getByLabelText("Geometry overlay").querySelector('polygon[stroke-dasharray="6 3"]')).toBeTruthy();
  fireEvent.click(button("Add wall"));
  planClick([10, 20]);
  planClick([60, 20]);
  expect(current()?.walls[2]).toMatchObject({ start: [10, 20], end: [60, 20], uncertain: true, manualReview: true });
  expect(current()?.reviewConfirmed).toBe(false);
  fireEvent.click(button("Move End"));
  planClick([60, 30]);
  fireEvent.change(screen.getByLabelText("Wall thickness (px)"), { target: { value: "8" } });
  expect(current()?.walls[2]).toMatchObject({ end: [60, 30], thicknessPx: 8 });
  const addedId = current()!.walls[2].id;
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(button(/^Remove Wall 3/));
  expect(confirm).toHaveBeenCalledWith(`Remove Wall 3 (${addedId}) from this draft?`);
  expect(current()?.walls).toHaveLength(2);
  select("walls", "left");
  expect(button(/^Remove Wall/)).toBeDisabled();
});

it("corrects openings and polygons without clearing review flags or creating orphan references", async () => {
  const { current } = open();
  await loadPlan();
  select("doors", "Door");
  fireEvent.click(button("Move Start"));
  planClick([31, 10]);
  expect(current()?.doors[0]).toMatchObject({ start: [31, 10], widthPx: 19, uncertain: true, wallRefs: ["left", "right"] });
  select("windows", "Window");
  fireEvent.click(button("Move End"));
  planClick([51, 10]);
  expect(current()?.windows[0]).toMatchObject({ end: [51, 10], manualReview: true });
  select("walls", "right");
  expect(button(/^Remove Wall/)).toBeDisabled();
  select("rooms", "Room");
  fireEvent.click(button("Move Vertex 2"));
  planClick([10, 10]);
  expect(screen.getByRole("alert")).toHaveTextContent(/outline must enclose/);
  planClick([95, 10]);
  expect(current()?.rooms[0]).toMatchObject({ polygon: [[10, 10], [95, 10], [90, 70], [10, 70]], manualReview: true });
  select("buildingBoundary");
  fireEvent.click(button("Insert after Vertex 1"));
  planClick([50, 0]);
  expect(current()?.buildingBoundary.polygon[1]).toEqual([50, 0]);
  fireEvent.click(button("Remove Vertex 2"));
  expect(current()?.buildingBoundary).toEqual({ ...geometry.buildingBoundary, manualReview: true });
});

it("draws and corrects a complete manual model in the registered image's pixel frame", async () => {
  const originalBytes = Uint8Array.from(Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yOuEAAAAASUVORK5CYII=", "base64",
  ));
  const sha256 = createHash("sha256").update(originalBytes).digest("hex");
  vi.stubGlobal("crypto", webcrypto);
  vi.mocked(fetch).mockResolvedValue({
    ok: true, blob: async () => ({ arrayBuffer: async () => originalBytes.buffer }),
  } as Response);
  const initial = emptyManualGeometry({ ...geometry.source, sha256 });
  const { current } = open(initial, undefined, true);
  expect(button("Draw building boundary")).toBeDisabled();
  expect(initial.buildingBoundary.polygon).toEqual([]);
  expect(initial.walls).toEqual([]);
  await loadPlan();
  expect(verifyRaster).not.toHaveBeenCalled();

  fireEvent.click(button("Draw building boundary"));
  const boundary: SourcePoint[] = [[5, 5], [95, 5], [95, 75], [5, 75]];
  boundary.forEach((point) => planClick(point));
  fireEvent.click(button("Finish outline"));
  fireEvent.click(button("Add room"));
  [[8, 15], [92, 15], [92, 70], [8, 70]].forEach(([x, y]) => planClick([x, y]));
  fireEvent.click(button("Finish outline"));
  fireEvent.click(button("Move Vertex 2"));
  planClick([91, 15]);
  expect(current()?.rooms[0].polygon[1]).toEqual([91, 15]);
  expect(current()?.buildingBoundary.polygon).toEqual(boundary);

  for (const [start, end] of [[5, 30], [50, 95]]) {
    fireEvent.click(button("Add wall"));
    planClick([start, 10]);
    planClick([end, 10]);
  }
  fireEvent.click(button("Add door"));
  planClick([29, 10]);
  planClick([70, 18]);
  expect(screen.getByRole("alert")).toHaveTextContent(/Select a wall endpoint beside the gap/);
  expect(screen.queryByRole("button", { name: "Confirm opening placement" })).not.toBeInTheDocument();
  planClick([51, 10]);
  expect(screen.getByLabelText("Snapped first edge")).toHaveAttribute("cx", "30");
  expect(screen.getByLabelText("Snapped second edge")).toHaveAttribute("cx", "50");
  expect(current()?.doors).toHaveLength(0);
  fireEvent.click(button("Confirm opening placement"));
  fireEvent.click(button("Move End"));
  planClick([51, 10]);
  expect(current()?.doors[0]).toMatchObject({
    start: [30, 10], end: [51, 10], widthPx: 21, placementMode: "ALIGNED_GAP", wallRefs: current()?.walls.map(({ id }) => id),
  });
  expect(manualGeometryIssue(current()!)).toBeUndefined();
  expect(current()?.reviewConfirmed).toBe(false);
});

it("confirms each selected element and suitability before overall review, then reopens corrected geometry", async () => {
  const { current } = open();
  await loadPlan();
  const overall = screen.getByRole("checkbox", { name: "Confirm overall model review" });
  expect(overall).toBeDisabled();
  for (const [layer, id] of [["buildingBoundary", null], ["rooms", "Room"], ["walls", "left"], ["walls", "right"], ["doors", "Door"], ["windows", "Window"]] as const) {
    select(layer, id);
    fireEvent.click(button("Confirm editing target"));
    expect(screen.queryByRole("button", { name: "Confirm editing target" })).not.toBeInTheDocument();
  }
  expect(screen.getByText(/0 elements require review\./)).toBeVisible();
  expect(overall).toBeDisabled();
  fireEvent.click(button("Confirm architectural suitability"));
  expect(overall).toBeEnabled();
  expect(overall).not.toBeChecked();
  fireEvent.click(overall);
  expect(current()?.reviewConfirmed).toBe(true);
  expect(screen.getByLabelText("Geometry overlay").querySelector("[stroke-dasharray]")).toBeNull();

  select("doors", "Door");
  fireEvent.click(button("Move Start"));
  planClick([31, 10]);
  expect(current()?.doors[0]).toMatchObject({ uncertain: true, manualReview: true });
  expect(current()?.windows[0]).toMatchObject({ uncertain: false, manualReview: false });
  expect(current()?.reviewConfirmed).toBe(false);
  expect(overall).toBeDisabled();
  expect(screen.getByText(/1 element requires review\./)).toBeVisible();
});

it("highlights individually and group-selected elements and reviews only those explicitly confirmed", async () => {
  const { changed, current } = open();
  await loadPlan();
  const progress = screen.getByRole("progressbar", { name: "Element review progress" });
  const confirm = button("Confirm checked elements");
  const boundary = screen.getByRole("checkbox", { name: "Building boundary" });
  const overlay = screen.getByLabelText("Geometry overlay");
  const highlighted = () => overlay.querySelectorAll('[stroke="#c084fc"]');

  expect(progress).toHaveAttribute("max", "6");
  expect(progress).toHaveAttribute("value", "0");
  expect(confirm).toBeDisabled();
  fireEvent.click(boundary);
  fireEvent.click(button("Select all walls"));
  expect(highlighted()).toHaveLength(3);
  fireEvent.click(screen.getByRole("checkbox", { name: "Wall 2 (right)" }));
  expect(highlighted()).toHaveLength(2);
  expect(changed).not.toHaveBeenCalled();

  fireEvent.click(confirm);
  expect(current()?.buildingBoundary).toMatchObject({ manualReview: false, uncertain: false });
  expect(current()?.walls[0]).toMatchObject({ manualReview: false, uncertain: false });
  expect(current()?.walls[1]).toEqual(geometry.walls[1]);
  expect(highlighted()).toHaveLength(0);
  expect(progress).toHaveAttribute("value", "2");
  expect(screen.getByText(/2 of 6 reviewed. 4 elements require review/)).toBeVisible();

  for (const layer of ["rooms", "doors", "windows"]) fireEvent.click(button(`Select all ${layer}`));
  expect(highlighted()).toHaveLength(3);
  fireEvent.click(button("Clear review selection"));
  expect(confirm).toBeDisabled();
  expect(highlighted()).toHaveLength(0);
  expect(changed).toHaveBeenCalledTimes(1);
  fireEvent.click(button("Select all elements"));
  expect(highlighted()).toHaveLength(6);
  expect(progress).toHaveAttribute("value", "2");
  fireEvent.click(confirm);
  expect(progress).toHaveAttribute("value", "6");
  expect(current()?.reviewConfirmed).toBe(false);

  const overall = screen.getByRole("checkbox", { name: "Confirm overall model review" });
  expect(overall).toBeDisabled();
  fireEvent.click(button("Confirm architectural suitability"));
  fireEvent.click(overall);
  expect(current()?.reviewConfirmed).toBe(true);
  fireEvent.click(button("Select all elements"));
  select("walls", "left");
  fireEvent.change(screen.getByLabelText("Wall thickness (px)"), { target: { value: "8" } });
  expect(highlighted()).toHaveLength(0);
  expect(progress).toHaveAttribute("value", "1");
  for (const element of [current()?.walls[0], current()?.doors[0], current()?.windows[0], current()?.rooms[0], current()?.buildingBoundary]) {
    expect(element).toMatchObject({ manualReview: true, uncertain: true });
  }
  expect(current()?.reviewConfirmed).toBe(false);
  expect(overall).toBeDisabled();
});

it("keeps the editing target by ID after reordering and confirms exactly that room", async () => {
  const first = geometry.rooms[0];
  const second = { ...first, id: "Dining" };
  const third = { ...first, id: "Living" };
  const initial = { ...geometry, rooms: [first, second, third] };
  const onChange = vi.fn();
  const props = { imageUrl: "/plan/file", busy: false, onChange, onVerification: vi.fn() };
  const page = render(<FloorPlanGeometryEditor {...props} geometry={initial} />);
  await loadPlan();
  select("rooms", "Dining");
  fireEvent.click(screen.getByRole("checkbox", { name: "Room 3 (Living)" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Room 2 (Dining)" }));
  expect(screen.getByLabelText("Editing target outline")).toHaveAttribute("stroke", "#22d3ee");

  page.rerender(<FloorPlanGeometryEditor {...props} geometry={{ ...initial, rooms: [second, third, first] }} />);
  expect(screen.getByLabelText("Editing target")).toHaveValue(JSON.stringify(["rooms", "Dining"]));
  expect(screen.getByRole("checkbox", { name: "Room 2 (Living)" })).toBeChecked();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const remove = button("Remove Room 1 (Dining)");
  fireEvent.click(remove);
  expect(confirm).toHaveBeenCalledWith("Remove Room 1 (Dining) from this draft?");
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(remove);
  expect(onChange.mock.lastCall?.[0].rooms.map(({ id }: { id: string }) => id)).toEqual(["Living", "Room"]);
});

it("removes only the confirmed room when a saved draft repeats a room ID", async () => {
  const first = geometry.rooms[0];
  const repeat = { ...first, polygon: [[12, 12], [80, 12], [80, 65], [12, 65]] as SourcePoint[] };
  const { current } = open({ ...geometry, rooms: [first, repeat] });
  await loadPlan();
  const secondOption = screen.getByRole("option", { name: /Room 2 \(Room\)/ }) as HTMLOptionElement;
  fireEvent.change(screen.getByLabelText("Editing target"), { target: { value: secondOption.value } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(button("Remove Room 2 (Room)"));
  expect(confirm).toHaveBeenCalledWith("Remove Room 2 (Room) from this draft?");
  expect(current()?.rooms).toEqual([first]);
  expect(screen.getByLabelText("Editing target")).toHaveValue(JSON.stringify(["buildingBoundary", null]));
});

it("calibrates from two original pixels and allows global wall-height edits", async () => {
  const { current } = open();
  await loadPlan();
  fireEvent.click(button("Pick calibration points"));
  planClick([10, 10]);
  planClick([10, 10]);
  expect(screen.getByRole("alert")).toHaveTextContent(/at least one source pixel/);
  planClick([40, 50]);
  const distance = screen.getByLabelText(/Known distance/);
  fireEvent.change(distance, { target: { value: "0" } });
  fireEvent.click(button("Apply calibration"));
  expect(current()).toBeUndefined();
  fireEvent.change(distance, { target: { value: "5" } });
  fireEvent.click(button("Apply calibration"));
  expect(current()?.scale).toEqual({ calibrated: true, metersPerPixel: 0.1 });
  fireEvent.change(screen.getByLabelText("Global wall height (m)"), { target: { value: "4.5" } });
  expect(current()?.wallHeightMeters).toBe(4.5);
});

it("keeps editing and calibration disabled on source dimension mismatch", async () => {
  const { verification, changed } = open();
  await loadPlan(100, 81);
  expect(screen.getByRole("alert")).toHaveTextContent(/dimensions do not match/);
  expect(verification).toHaveBeenCalledWith(false);
  expect(button("Add wall")).toBeDisabled();
  expect(button("Pick calibration points")).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});

it("keeps editing disabled when the raster verification fails", async () => {
  verifyRaster.mockRejectedValueOnce(new Error("The original image does not match this draft."));
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent(/does not match/);
  expect(button("Add wall")).toBeDisabled();
  expect(screen.queryByLabelText("Geometry overlay")).toBeNull();
});

it("previews pointer movement, snaps endpoints and commits each drag once", async () => {
  const initial = { ...geometry, doors: [], windows: [], walls: [
    { id: "drag", start: [15, 25] as SourcePoint, end: [50, 25] as SourcePoint, thicknessPx: 4 },
    { id: "peer", start: [65, 39] as SourcePoint, end: [65, 65] as SourcePoint, thicknessPx: 4 },
  ] };
  const { changed, current } = open(initial);
  await loadPlan();
  const overlay = screen.getByLabelText("Geometry overlay") as unknown as SVGSVGElement;
  overlay.getBoundingClientRect = () => new DOMRect(20, 40, 500, 400);
  overlay.setPointerCapture = vi.fn();
  const pointer = ([x, y]: SourcePoint) => ({ pointerId: 1, button: 0, clientX: 20 + x * 5, clientY: 40 + y * 5 });
  fireEvent.pointerDown(overlay.querySelector('[aria-label="Wall 1 (drag)"]')!, pointer([30, 25]));
  fireEvent.pointerMove(overlay, pointer([35, 37]));
  expect(overlay.querySelector('[aria-label="Wall 1 (drag)"]')).toHaveAttribute("points", "20,37 55,37");
  expect(changed).not.toHaveBeenCalled();
  fireEvent.pointerUp(overlay, pointer([35, 37]));
  expect(changed).toHaveBeenCalledTimes(1);

  fireEvent.pointerDown(screen.getByLabelText("Drag end endpoint"), pointer([55, 37]));
  fireEvent.pointerMove(overlay, pointer([64, 39]));
  expect(screen.getByLabelText("Endpoint snap")).toHaveAttribute("cx", "65");
  fireEvent.pointerUp(overlay, pointer([64, 39]));
  expect(current()?.walls[0]).toMatchObject({ start: [20, 37], end: [65, 39] });
  expect(current()?.walls[1]).toBe(initial.walls[1]);
  expect(changed).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole("checkbox", { name: "Snapping" }));
  fireEvent.pointerDown(screen.getByLabelText("Drag end endpoint"), pointer([65, 39]));
  fireEvent.pointerMove(overlay, pointer([64, 38]));
  expect(screen.queryByLabelText("Endpoint snap")).toBeNull();
  fireEvent.pointerUp(overlay, pointer([64, 38]));
  expect(current()?.walls[0].end).toEqual([64, 38]);
});

it("requires an explicit join after the drawing shows the proposed merged segment", async () => {
  const { changed, current } = open({
    ...geometry, doors: [], windows: [], walls: [
      { id: "keep", start: [8, 20], end: [45, 20], thicknessPx: 4 },
      { id: "fragment", start: [48, 20], end: [95, 20], thicknessPx: 4 },
    ],
  });
  await loadPlan();
  const overlay = screen.getByLabelText("Geometry overlay");
  overlay.getBoundingClientRect = () => new DOMRect(20, 40, 500, 400);
  fireEvent.click(overlay.querySelector('[aria-label="Wall 1 (keep)"]')!);
  fireEvent.click(button("Join with another wall"));
  fireEvent.click(overlay.querySelector('[aria-label="Wall 2 (fragment)"]')!);
  expect(screen.getByLabelText("Joined wall preview")).toHaveAttribute("points", "8,20 95,20");
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button("Confirm join"));
  expect(current()?.walls).toMatchObject([{ id: "keep", start: [8, 20], end: [95, 20] }]);
});

it("locates verified issue walls, previews changes and applies only the selected repair", async () => {
  const repairPlan: GeometryDocument = {
    ...geometry, source: { ...geometry.source, width: 500, height: 400 },
    scale: { calibrated: true, metersPerPixel: 0.02 }, doors: [], windows: [],
    walls: [
      { id: "first", start: [15, 20], end: [34, 20], thicknessPx: 6 },
      { id: "second", start: [35, 20], end: [75, 20], thicknessPx: 6 },
      { id: "third", start: [20, 60], end: [30, 60], thicknessPx: 6 },
      { id: "fourth", start: [31, 60], end: [70, 60], thicknessPx: 6 },
    ],
  };
  const { current, changed } = open(repairPlan, { wallId: "second" });
  expect(screen.queryByLabelText("Issue wall second")).toBeNull();
  await loadPlan(500, 400);
  expect(screen.getByLabelText("Editing target")).toHaveValue(JSON.stringify(["walls", "second"]));
  expect(screen.getByLabelText("Issue wall second")).toBeVisible();
  expect(screen.getByLabelText("Current wall first")).toHaveAttribute("points", "15,20 34,20");
  expect(screen.getByLabelText("Proposed wall first")).toHaveAttribute("points", "15,20 34.5,20");
  fireEvent.click(button("Next issue"));
  expect(screen.getByLabelText("Issue wall third")).toBeVisible();
  fireEvent.click(button("Previous issue"));
  expect(screen.getByLabelText("Issue wall first")).toBeVisible();
  expect(button("Apply Selected Repairs")).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Walls first and second/ }));
  fireEvent.click(button("Apply Selected Repairs"));
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button("Confirm batch"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(current()?.walls[0].end).toEqual([34.5, 20]);
  expect(current()?.walls[2]).toBe(repairPlan.walls[2]);
  expect(screen.getByText("1 unresolved issue · 1 safe repair")).toBeVisible();
  expect(screen.queryByLabelText("Proposed wall first")).toBeNull();
});

it("stages numeric coordinates, an exact endpoint snap, and a drawn wall for one confirmed application", async () => {
  const initial: GeometryDocument = {
    ...geometry, source: { ...geometry.source, width: 900, height: 800 },
    buildingBoundary: { polygon: [[0, 0], [900, 0], [900, 800], [0, 800]] }, windows: [],
    walls: [
      { id: "Wall 7", start: [100, 653], end: [303, 653], thicknessPx: 6 },
      { id: "Wall 14", start: [300.1, 525], end: [300.1, 652.9], thicknessPx: 6 },
      { id: "upper", start: [300.1, 400], end: [300.1, 490], thicknessPx: 6 },
      { id: "numeric", start: [120, 720], end: [200, 720], thicknessPx: 6 },
    ],
    doors: [{ id: "Door", placementMode: "ALIGNED_GAP", start: [300.1, 490], end: [300.1, 525],
      widthPx: 35, wallRefs: ["upper", "Wall 14"] }],
  };
  const { changed, current } = open(initial, { wallId: "Wall 14" });
  await loadPlan(900, 800);
  expect(screen.getByLabelText("Endpoint on Wall 14")).toHaveValue("end");
  fireEvent.change(screen.getByLabelText("Snap target endpoint"), { target: { value: '["Wall 7","end"]' } });
  fireEvent.click(button("Stage endpoint snap"));
  expect(screen.getByLabelText("Proposed wall Wall 14")).toHaveAttribute("points", "300.1,525 303,653");
  select("walls", "numeric");
  fireEvent.change(screen.getByLabelText("Endpoint on numeric"), { target: { value: "end" } });
  fireEvent.change(screen.getByLabelText("Endpoint X (px)"), { target: { value: "225.5" } });
  fireEvent.submit(screen.getByRole("form", { name: "Wall endpoint coordinates" }));
  fireEvent.click(button("Add wall"));
  planClick([440, 330]);
  planClick([480, 330]);
  expect(screen.getByLabelText("Proposed wall numeric")).toHaveAttribute("points", "120,720 225.5,720");
  expect(screen.getByLabelText("Staged corrections")).toHaveTextContent("Add wall (440, 330)");
  fireEvent.click(button("Apply Selected Repairs"));
  fireEvent.click(button("Cancel confirmation"));
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button("Apply Selected Repairs"));
  expect(screen.getByRole("group", { name: "Confirm repair batch" })).toHaveTextContent("3 selected corrections");
  fireEvent.click(button("Confirm batch"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(current()?.walls[1]).toMatchObject({ start: [300.1, 525], end: [303, 653] });
  expect(current()?.walls[3].end).toEqual([225.5, 720]);
  expect(current()?.walls).toHaveLength(5);
  expect(current()?.doors[0]).toMatchObject(initial.doors[0]);
});

it("blocks confirmation when two staged coordinates edit the same endpoint", async () => {
  const { changed } = open(geometry, { wallId: "right" });
  await loadPlan();
  const x = screen.getByLabelText("Endpoint X (px)");
  const form = screen.getByRole("form", { name: "Wall endpoint coordinates" });
  fireEvent.change(x, { target: { value: "51" } });
  fireEvent.submit(form);
  fireEvent.change(x, { target: { value: "52" } });
  fireEvent.submit(form);
  expect(screen.getByText(/same wall endpoint/)).toBeVisible();
  expect(button("Apply Selected Repairs")).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});

it.each([["end", "start"], ["start", "end"]])(
  "composes the reported Wall 14 coordinates in %s–%s order with one undo and redo",
  async (first, second) => {
    const initial: GeometryDocument = {
      ...geometry, source: { ...geometry.source, width: 900, height: 800 },
      scale: { calibrated: true, metersPerPixel: 0.02 },
      buildingBoundary: { polygon: [[0, 0], [900, 0], [900, 800], [0, 800]] }, windows: [],
      walls: [
        { id: "Wall 7", start: [100, 653], end: [303, 653], thicknessPx: 4 },
        { id: "Wall 14", start: [302.8, 634], end: [302.8, 652.8], thicknessPx: 4 },
        { id: "west", start: [400, 500], end: [500, 500], thicknessPx: 6 },
        { id: "east", start: [501, 500], end: [600, 500], thicknessPx: 6 },
      ],
      doors: [{ id: "Door", placementMode: "WALL_CUT", start: [300.25, 641], end: [300.25, 648],
        widthPx: 7, wallRefs: ["Wall 14"] }],
    };
    const { changed, current } = open(initial, { wallId: "Wall 14" });
    await loadPlan(900, 800);
    fireEvent.click(screen.getByRole("checkbox", { name: /Walls west and east/ }));
    for (const edge of [first, second]) {
      fireEvent.change(screen.getByLabelText("Endpoint on Wall 14"), { target: { value: edge } });
      fireEvent.change(screen.getByLabelText("Endpoint X (px)"), { target: { value: "303" } });
      fireEvent.change(screen.getByLabelText("Endpoint Y (px)"), { target: { value: edge === "end" ? "653" : "636" } });
      fireEvent.submit(screen.getByRole("form", { name: "Wall endpoint coordinates" }));
    }
    expect(screen.getByLabelText("Proposed wall Wall 14")).toHaveAttribute("points", "303,636 303,653");
    expect(screen.queryAllByRole("alert").map((alert) => alert.textContent)).toEqual([]);
    fireEvent.click(button("Apply Selected Repairs"));
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(button("Confirm batch"));
    expect(changed).toHaveBeenCalledTimes(1);
    expect(current()?.doors[0]).toMatchObject(initial.doors[0]);
    expect(current()?.walls[2].end).toEqual([500.5, 500]);
    fireEvent.click(button("Undo"));
    expect(screen.getByLabelText("Wall 2 (Wall 14)")).toHaveAttribute("points", "302.8,634 302.8,652.8");
    expect(button("Undo")).toBeDisabled();
    fireEvent.click(button("Redo"));
    expect(screen.getByLabelText("Wall 2 (Wall 14)")).toHaveAttribute("points", "303,636 303,653");
    expect(button("Redo")).toBeDisabled();
  },
);

it("composes a selected Wall 14 alignment with a deliberate move of its already aligned far end", async () => {
  const initial: GeometryDocument = {
    ...geometry, source: { ...geometry.source, width: 900, height: 800 },
    scale: { calibrated: true, metersPerPixel: 0.02 },
    buildingBoundary: { polygon: [[0, 0], [900, 0], [900, 800], [0, 800]] }, doors: [], windows: [],
    walls: [
      { id: "upper", start: [303, 570], end: [303, 636], thicknessPx: 6 },
      { id: "Wall 14", start: [303.5, 636.5], end: [303.0000005, 652.9], thicknessPx: 6 },
    ],
  };
  const { current } = open(initial, { wallId: "Wall 14" });
  await loadPlan(900, 800);
  fireEvent.click(screen.getByRole("checkbox", { name: /Walls upper and Wall 14 have misaligned ends/ }));
  fireEvent.change(screen.getByLabelText("Endpoint on Wall 14"), { target: { value: "end" } });
  fireEvent.change(screen.getByLabelText("Endpoint X (px)"), { target: { value: "303" } });
  fireEvent.change(screen.getByLabelText("Endpoint Y (px)"), { target: { value: "653" } });
  fireEvent.submit(screen.getByRole("form", { name: "Wall endpoint coordinates" }));
  expect(screen.queryByText(/same wall endpoint/)).toBeNull();
  fireEvent.click(button("Apply Selected Repairs"));
  fireEvent.click(button("Confirm batch"));
  expect(current()?.walls[1]).toMatchObject({ start: [303, 636], end: [303, 653] });
});

it("stages a canvas endpoint at the original opposite end and blocks confirmation until the final wall is valid", async () => {
  const initial: GeometryDocument = { ...geometry, doors: [], windows: [] };
  const { changed, current } = open(initial, { wallId: "right" });
  await loadPlan();
  fireEvent.click(button("Move Start"));
  planClick([100, 10]);
  expect(screen.getByLabelText("Staged corrections")).toHaveTextContent("right start");
  expect(button("Apply Selected Repairs")).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button("Move End"));
  planClick([100, 40]);
  expect(screen.queryAllByRole("alert").map((alert) => alert.textContent)).toEqual([]);
  fireEvent.click(button("Apply Selected Repairs"));
  fireEvent.click(button("Confirm batch"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(current()?.walls[1]).toMatchObject({ start: [100, 10], end: [100, 40] });
});

it("composes canvas moves to two boundary vertices and two jambs in one batch", async () => {
  const initial: GeometryDocument = {
    ...geometry, windows: [],
    doors: [{ id: "Door", placementMode: "WALL_CUT", start: [12, 20], end: [20, 20], widthPx: 8, wallRefs: ["left"] }],
  };
  const { changed, current } = open(initial, { wallId: "left" });
  await loadPlan();
  select("buildingBoundary");
  fireEvent.click(button("Move Vertex 1"));
  planClick([0, 2]);
  fireEvent.click(button("Move Vertex 2"));
  planClick([100, 2]);
  select("doors", "Door");
  fireEvent.click(button("Move Start"));
  planClick([10, 10]);
  expect(button("Apply Selected Repairs")).toBeDisabled();
  fireEvent.click(button("Move End"));
  planClick([22, 10]);
  expect(screen.queryAllByRole("alert").map((alert) => alert.textContent)).toEqual([]);
  fireEvent.click(button("Apply Selected Repairs"));
  fireEvent.click(button("Confirm batch"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(current()?.buildingBoundary.polygon).toEqual([[0, 2], [100, 2], [100, 80], [0, 80]]);
  expect(current()?.doors[0]).toMatchObject({ start: [10, 10], end: [22, 10], widthPx: 12, wallRefs: ["left"] });
});

function navigationViewport() {
  const viewport = screen.getByLabelText("Plan viewport") as HTMLDivElement;
  const overlay = screen.getByLabelText("Geometry overlay");
  viewport.getBoundingClientRect = () => new DOMRect(20, 40, 500, 400);
  overlay.parentElement!.getBoundingClientRect = () => new DOMRect(20, 40, 500 * view().zoom, 400 * view().zoom);
  viewport.setPointerCapture = vi.fn();
  const view = () => {
    const [x, y, zoom] = overlay.parentElement!.style.transform.match(/-?[\d.]+/g)!.map(Number);
    return { zoom, center: [0.5 - x / zoom / 100, 0.5 - y / zoom / 100] };
  };
  return { viewport, overlay, view };
}

it("plan navigation pans at fit zoom and consumes temporary pan gestures before editing", async () => {
  const { changed } = open();
  await loadPlan();
  const { viewport, overlay, view } = navigationViewport();
  const start = { pointerId: 1, clientX: 270, clientY: 240 };
  const end = { ...start, clientX: 770, clientY: 640 };
  const drag = (target: Element, mouseButton: number) => {
    fireEvent.pointerDown(target, { ...start, button: mouseButton });
    expect(viewport).toHaveClass("cursor-grabbing");
    fireEvent.pointerMove(viewport, end);
    fireEvent.pointerUp(viewport, { ...end, button: mouseButton });
  };

  fireEvent.click(button("Pan"));
  expect(viewport).toHaveClass("cursor-grab");
  drag(viewport, 0);
  expect(view()).toEqual({ zoom: 1, center: [0, 0] });
  expect(button("Fit to screen")).toBeEnabled();
  fireEvent.click(button("Fit to screen"));
  expect(view()).toEqual({ zoom: 1, center: [0.5, 0.5] });

  fireEvent.click(button("Select / drag"));
  fireEvent.click(button("Add wall"));
  drag(overlay, 1);
  fireEvent(overlay, new MouseEvent("auxclick", { button: 1, bubbles: true }));
  expect(screen.getByText(/Select the wall's start point/)).toBeVisible();
  expect(view()).toEqual({ zoom: 1, center: [0, 0] });

  fireEvent.click(button("Fit to screen"));
  fireEvent.pointerOver(viewport);
  fireEvent.keyDown(window, { code: "Space" });
  expect(viewport).toHaveClass("cursor-grab");
  drag(overlay, 0);
  fireEvent.click(overlay, { clientX: 270, clientY: 240 });
  fireEvent.keyUp(window, { code: "Space" });
  expect(viewport).not.toHaveClass("cursor-grab");
  expect(viewport).not.toHaveClass("cursor-grabbing");
  expect(screen.getByText(/Select the wall's start point/)).toBeVisible();
  expect(changed).not.toHaveBeenCalled();
});

it.each(["Add door", "Add window"])("%s restores canvas picking after an interrupted Space pan", async (tool) => {
  const { changed } = open({ ...geometry, doors: [], windows: [] });
  await loadPlan();
  const { viewport, overlay, view } = navigationViewport();
  viewport.hasPointerCapture = vi.fn().mockReturnValue(true);
  viewport.releasePointerCapture = vi.fn();
  fireEvent.click(button("Expand editor"));
  fireEvent.click(button("Zoom in"));
  const previousView = view();
  fireEvent.pointerOver(viewport);
  fireEvent.keyDown(window, { code: "Space" });
  fireEvent.pointerDown(viewport, { pointerId: 3, button: 0, clientX: 270, clientY: 240 });
  expect(viewport).toHaveClass("cursor-grabbing");
  expect(overlay.parentElement).toHaveStyle({ pointerEvents: "none" });

  fireEvent.click(button(tool));
  fireEvent.keyDown(window, { code: "Space", repeat: true });
  expect(viewport.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(3);
  expect(overlay.parentElement).not.toHaveStyle({ pointerEvents: "none" });
  expect(view()).toEqual(previousView);
  planClick([30, 10]);
  planClick([50, 10]);
  expect(screen.getByLabelText("Snapped first edge")).toHaveAttribute("cx", "30");
  expect(screen.getByLabelText("Snapped second edge")).toHaveAttribute("cx", "50");

  fireEvent.click(button("Cancel point selection"));
  fireEvent.keyDown(window, { code: "Space" });
  expect(overlay.parentElement).toHaveStyle({ pointerEvents: "none" });
  fireEvent.click(button("Select / drag"));
  expect(overlay.parentElement).not.toHaveStyle({ pointerEvents: "none" });
  fireEvent.click(overlay.querySelector('[aria-label="Wall 2 (right)"]')!);
  expect(screen.getByLabelText("Editing target")).toHaveValue(JSON.stringify(["walls", "right"]));
  expect(changed).not.toHaveBeenCalled();
});

it("clears interrupted navigation on blur and tab hiding while retaining intentional Pan mode", async () => {
  open({ ...geometry, doors: [], windows: [] });
  await loadPlan();
  const { viewport, overlay, view } = navigationViewport();
  viewport.hasPointerCapture = vi.fn().mockReturnValue(false);
  viewport.releasePointerCapture = vi.fn();
  fireEvent.click(button("Add door"));
  fireEvent.pointerOver(viewport);
  fireEvent.keyDown(window, { code: "Space" });
  fireEvent.pointerDown(viewport, { pointerId: 3, button: 0, clientX: 270, clientY: 240 });

  fireEvent.blur(window);
  expect(viewport.releasePointerCapture).not.toHaveBeenCalled();
  expect(overlay.parentElement).not.toHaveStyle({ pointerEvents: "none" });
  planClick([30, 10]);
  expect(screen.getByText("Choose the facing aligned wall endpoint beside the gap.")).toBeVisible();
  fireEvent.click(button("Cancel point selection"));

  fireEvent.click(button("Pan"));
  fireEvent.pointerDown(viewport, { pointerId: 4, button: 0, clientX: 270, clientY: 240 });
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  visibility.mockRestore();
  expect(button("Pan")).toHaveAttribute("aria-pressed", "true");
  expect(viewport).toHaveClass("cursor-grab");
  expect(viewport).not.toHaveClass("cursor-grabbing");
  fireEvent.pointerDown(viewport, { pointerId: 5, button: 0, clientX: 270, clientY: 240 });
  fireEvent.pointerMove(viewport, { pointerId: 5, clientX: 320, clientY: 280 });
  fireEvent.pointerUp(viewport, { pointerId: 5, button: 0, clientX: 320, clientY: 280 });
  expect(view()).toEqual({ zoom: 1, center: [0.4, 0.4] });
});

it("plan navigation anchors wheel zoom at the pointer and keeps position for button zoom", async () => {
  open();
  await loadPlan();
  const { viewport, view } = navigationViewport();
  const pointer = [0.2, -0.2];
  fireEvent.wheel(viewport, { clientX: 370, clientY: 160, deltaY: -240 });
  const zoomed = view();
  expect(zoomed.zoom).toBeGreaterThan(1);
  expect(zoomed.center[0] + pointer[0] / zoomed.zoom).toBeCloseTo(0.7);
  expect(zoomed.center[1] + pointer[1] / zoomed.zoom).toBeCloseTo(0.3);
  fireEvent.click(button("Zoom in"));
  expect(view().zoom).toBeCloseTo(zoomed.zoom * 1.5);
  expect(view().center[0]).toBeCloseTo(zoomed.center[0]);
  expect(view().center[1]).toBeCloseTo(zoomed.center[1]);
  fireEvent.click(button("Zoom out"));
  expect(view().zoom).toBeCloseTo(zoomed.zoom);
  fireEvent.click(button("Fit to screen"));
  expect(view()).toEqual({ zoom: 1, center: [0.5, 0.5] });
});

it("plan navigation centres the located wall and follows next and previous issues", async () => {
  open({
    ...geometry, doors: [], windows: [], scale: { calibrated: true, metersPerPixel: 0.02 },
    walls: [
      { id: "north-a", start: [5, 15], end: [20, 15], thicknessPx: 6 },
      { id: "north-b", start: [21, 15], end: [45, 15], thicknessPx: 6 },
      { id: "south-a", start: [50, 60], end: [70, 60], thicknessPx: 6 },
      { id: "south-b", start: [71, 60], end: [96, 60], thicknessPx: 6 },
    ],
  }, { wallId: "north-b" });
  await loadPlan();
  const { view } = navigationViewport();
  expect(view().center[0]).toBeCloseTo(0.33);
  expect(view().center[1]).toBeCloseTo(15 / 80);
  fireEvent.click(button("Next issue"));
  expect(view().center[0]).toBeCloseTo(0.6);
  expect(view().center[1]).toBeCloseTo(0.75);
  fireEvent.click(button("Previous issue"));
  expect(view().center[0]).toBeCloseTo(0.125);
  expect(view().center[1]).toBeCloseTo(15 / 80);
});

it("preserves the editing target, review selection and snapped wall-cut operation across viewport changes", async () => {
  const { current, changed, verification } = open({
    ...geometry, doors: [], windows: [], walls: [
      { id: "carrier", start: [10, 30], end: [90, 30], thicknessPx: 6, manualReview: true },
    ],
  });
  await loadPlan();
  select("walls", "carrier");
  const review = screen.getByRole("checkbox", { name: "Building boundary" });
  fireEvent.click(review);
  fireEvent.click(button("Zoom in"));
  const overlay = screen.getByLabelText("Geometry overlay");
  const transform = overlay.parentElement!.style.transform;
  fireEvent.click(button("Add window"));
  fireEvent.change(screen.getByLabelText("Placement mode"), { target: { value: "WALL_CUT" } });
  planClick([23, 30]);
  fireEvent.click(button("Expand editor"));
  fireEvent.change(screen.getByLabelText("Properties panel width"), { target: { value: "36" } });
  fireEvent.click(button("Collapse properties"));
  fireEvent.click(button("Show properties"));
  expect(screen.getByLabelText("Geometry overlay")).toBe(overlay);
  expect(overlay.parentElement!.style.transform).toBe(transform);
  expect(review).toBeChecked();
  expect(screen.getByLabelText("Editing target")).toHaveValue(JSON.stringify(["walls", "carrier"]));
  planClick([46, 30], new DOMRect(60, 85, 800, 640));
  fireEvent.click(button("Restore editor"));
  expect(screen.getByLabelText("Snapped first edge")).toHaveAttribute("cx", "23");
  expect(screen.getByLabelText("Snapped second edge")).toHaveAttribute("cx", "46");
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button("Confirm opening placement"));
  expect(current()?.walls).toHaveLength(1);
  expect(current()?.windows[0]).toMatchObject({ placementMode: "WALL_CUT", wallRefs: ["carrier"],
    start: [23, 30], end: [46, 30], widthPx: 23 });
  expect(verification).toHaveBeenCalledTimes(1);
});

it("previews and applies the entrance reassignment and obsolete wall removal as one reversible edit", async () => {
  const original: GeometryDocument = {
    ...geometry, windows: [],
    source: { ...geometry.source, width: 329, height: 711 },
    walls: [
      { id: "wall-candidate-009", start: [45.4, 411.5], end: [45.4, 513], thicknessPx: 6.7 },
      { id: "wall-candidate-004", start: [91, 508.9], end: [146.5, 508.9], thicknessPx: 6.7 },
      { id: "wall-14", start: [45.4, 508.9], end: [70, 508.9], thicknessPx: 6.7 },
    ],
    doors: [{ id: "entrance", start: [70, 508.9], end: [91, 508.9], widthPx: 21, wallRefs: ["wall-14", "wall-candidate-004"] }],
  };
  const commit = vi.fn();
  function Harness() {
    const [history, setHistory] = useState({ current: original } as
      { current: GeometryDocument; before?: GeometryDocument; after?: GeometryDocument });
    return <FloorPlanGeometryEditor imageUrl="/plan/file" geometry={history.current} busy={false}
      onChange={(current) => { commit(current); setHistory({ current, before: history.current }); }}
      onVerification={() => undefined}
      undo={history.before ? () => setHistory({ current: history.before!, after: history.current }) : undefined}
      redo={history.after ? () => setHistory({ current: history.after!, before: history.current }) : undefined} />;
  }
  render(<Harness />);
  await loadPlan(329, 711);
  select("doors", "entrance");
  fireEvent.click(button("Reassign opening"));
  fireEvent.change(screen.getByLabelText("Placement mode"), { target: { value: "CORNER_GAP" } });
  fireEvent.change(screen.getByLabelText("Perpendicular wall"), { target: { value: "wall-candidate-009" } });
  fireEvent.change(screen.getByLabelText("Aligned wall"), { target: { value: "wall-candidate-004" } });
  const pickEdges = () => {
    planClick([45.4, 505.85]);
    planClick([91, 508.9]);
  };
  pickEdges();
  expect(screen.getByRole("alert")).toHaveTextContent(/obstructed by wall wall-14/);
  fireEvent.change(screen.getByLabelText("Remove old supporting wall"), { target: { value: "wall-14" } });
  pickEdges();
  expect(screen.getByLabelText("Snapped opening preview")).toBeVisible();
  expect(screen.getByLabelText("Wall to remove: wall-14")).toBeVisible();
  expect(commit).not.toHaveBeenCalled();
  fireEvent.click(button("Confirm reassignment and wall removal"));
  expect(commit).toHaveBeenCalledTimes(1);
  expect(commit.mock.lastCall?.[0].doors[0]).toMatchObject({ id: "entrance", placementMode: "CORNER_GAP",
    wallRefs: ["wall-candidate-009", "wall-candidate-004"], manualReview: true });
  expect(screen.queryByLabelText("Wall 3 (wall-14)")).toBeNull();
  fireEvent.click(button("Undo"));
  expect(screen.getByLabelText("Geometry overlay").querySelector('[aria-label="Wall 3 (wall-14)"]')).toBeVisible();
  fireEvent.click(button("Redo"));
  expect(screen.queryByLabelText("Wall 3 (wall-14)")).toBeNull();
});

it("previews coordinated wall and opening changes and rejects an invalid subsequent move", async () => {
  const { changed, current } = open({
    ...geometry, windows: [],
    doors: [{ ...geometry.doors[0], placementMode: "ALIGNED_GAP" }],
  });
  await loadPlan();
  select("walls", "right");
  fireEvent.click(button("Move Start"));
  planClick([56, 10]);
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(button("Confirm wall move"));
  expect(current()?.doors[0]).toMatchObject({ id: "Door", wallRefs: ["left", "right"] });
  expect(current()?.doors[0].end[0]).toBeCloseTo(56, 10);
  expect(current()?.doors[0].widthPx).toBeCloseTo(26, 10);
  fireEvent.click(button("Move Start"));
  planClick([55, 35]);
  expect(screen.getByRole("alert")).toHaveTextContent(/Aligned gap requires/);
  expect(screen.queryByRole("button", { name: "Confirm wall move" })).toBeNull();
  expect(changed).toHaveBeenCalledTimes(1);
});

it("previews the supplied kitchen gap from the two wall selections and requires confirmation", async () => {
  const walls: GeometryDocument["walls"] = [
    { id: "wall-candidate-004", start: [91, 508.9], end: [146.5, 508.9], thicknessPx: 6.7 },
    { id: "wall-candidate-005", start: [189, 505.6], end: [298.7, 505.6], thicknessPx: 4.8 },
  ];
  const { changed, current } = open({
    ...geometry, walls, doors: [], windows: [], source: { ...geometry.source, width: 329, height: 711 },
  });
  await loadPlan(329, 711);
  fireEvent.click(button("Expand editor"));
  fireEvent.click(button("Zoom in"));
  fireEvent.click(button("Add door"));
  selectAlignedWalls(walls[0].id, walls[1].id);
  expect(screen.getByLabelText("Snapped first edge")).toHaveAttribute("cx", "146.5");
  expect(screen.getByLabelText("Snapped second edge")).toHaveAttribute("cy", "505.6");
  expect(changed).not.toHaveBeenCalled();

  fireEvent.click(button("Pick endpoints on plan"));
  expect(screen.queryByLabelText("Snapped opening preview")).toBeNull();
  planClick([146.5, 508.9]);
  planClick([189, 505.6]);
  expect(screen.getByLabelText("Snapped opening preview")).toBeVisible();
  fireEvent.click(button("Use selected wall endpoints"));
  expect(screen.getByLabelText("Snapped opening preview")).toBeVisible();
  fireEvent.click(button("Confirm opening placement"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(current()?.doors[0]).toMatchObject({ placementMode: "ALIGNED_GAP",
    wallRefs: walls.map(({ id }) => id), start: [146.5, 508.9], end: [189, 505.6] });
  expect(current()?.walls).toEqual(walls);
});

it("offers each valid pair for short supports and blocks confirmation until one is chosen", async () => {
  const { changed } = open({ ...geometry, doors: [], windows: [], walls: [
    { id: "left", start: [10, 30], end: [14, 30], thicknessPx: 2 },
    { id: "right", start: [19, 30], end: [23, 30], thicknessPx: 2 },
  ] });
  await loadPlan();
  fireEvent.click(button("Add window"));
  selectAlignedWalls("left", "right");
  const pair = screen.getByLabelText("Endpoint pair");
  expect(screen.queryByRole("button", { name: "Confirm opening placement" })).toBeNull();
  expect(pair.querySelectorAll("option")).toHaveLength(5);
  fireEvent.change(pair, { target: { value: "10,30 23,30" } });
  expect(screen.getByLabelText("Snapped first edge")).toHaveAttribute("cx", "10");
  expect(screen.getByLabelText("Snapped second edge")).toHaveAttribute("cx", "23");
  fireEvent.click(button("Cancel point selection"));
  expect(changed).not.toHaveBeenCalled();
});

it("shows the validator's obstruction message and keeps manual picking available", async () => {
  const { changed } = open({ ...geometry, doors: [], windows: [], walls: [...geometry.walls,
    { id: "blocker", start: [40, 5], end: [40, 15], thicknessPx: 4 },
  ] });
  await loadPlan();
  fireEvent.click(button("Add door"));
  selectAlignedWalls("left", "right");
  expect(screen.getByRole("alert")).toHaveTextContent("Opening is obstructed by wall blocker.");
  expect(screen.queryByRole("button", { name: "Confirm opening placement" })).toBeNull();
  fireEvent.click(button("Pick endpoints on plan"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(changed).not.toHaveBeenCalled();
});
