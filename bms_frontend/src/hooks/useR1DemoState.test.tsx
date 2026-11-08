import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { requestR1State } from "@/api/r1Demo";
import { useR1DemoState } from "./useR1DemoState";
vi.mock("@/api/r1Demo", () => ({ requestR1State: vi.fn() }));
vi.mock("@/keycloak", () => ({ keycloak: { authenticated: true, hasRealmRole: () => true }, onSessionLoss: () => () => {} }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });
it("invalidates cached activation while a periodic refresh is pending, without browser persistence", async () => {
  vi.useFakeTimers();
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const id = "5172fff5-4857-11f1-98be-9ae775ca2678";
  vi.mocked(requestR1State).mockResolvedValue({ edgeControllerId: id, edgeKey: "key", epoch: 1, mode: "DEMO", gateState: "OPEN", activationId: id });
  const { result } = renderHook(() => useR1DemoState("t", "s", id));
  await act(async () => {});
  expect(result.current.state?.gateState).toBe("OPEN");
  vi.mocked(requestR1State).mockReturnValue(new Promise(() => {}));
  await act(async () => { vi.advanceTimersByTime(15_000); });
  expect(result.current.state).toBeNull();
  expect(requestR1State).toHaveBeenLastCalledWith("t", "s", "state");
  expect(storage).not.toHaveBeenCalled();
});

it("expires presentation during a stalled check and ignores superseded responses and unmount", async () => {
  vi.useFakeTimers();
  vi.mocked(requestR1State).mockReset();
  const state = { edgeControllerId: "edge", edgeKey: "key", epoch: 1, mode: "DEMO", gateState: "OPEN", activationId: "a" };
  vi.mocked(requestR1State).mockResolvedValueOnce(state);
  const { result, unmount } = renderHook(() => useR1DemoState("t", "s", "edge"));
  await act(async () => {});
  let old!: (value: typeof state) => void;
  let latest!: (value: typeof state) => void;
  vi.mocked(requestR1State)
    .mockReturnValueOnce(new Promise(resolve => { old = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { latest = resolve; }));
  await act(async () => { vi.advanceTimersByTime(15_000); });
  expect(result.current.verifying).toBe(true);
  expect(result.current.backgroundVerification).toBe(true);
  expect(result.current.state).toBeNull();
  expect(result.current.displayState?.gateState).toBe("OPEN");
  await act(async () => { vi.advanceTimersByTime(15_000); });
  expect(result.current.displayState).toBeNull();
  expect(result.current.expired).toBe(true);
  await act(async () => { old(state); });
  expect(result.current.state).toBeNull();
  await act(async () => { latest({ ...state, gateState: "CLOSED" }); });
  expect(result.current.state?.gateState).toBe("CLOSED");
  expect(result.current.expired).toBe(false);
  expect(requestR1State).toHaveBeenCalledTimes(3);
  let late!: (value: typeof state) => void;
  vi.mocked(requestR1State).mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
  let pending!: ReturnType<typeof result.current.refresh>;
  act(() => { pending = result.current.refresh(); });
  unmount();
  await act(async () => { late(state); expect(await pending).toBeNull(); vi.advanceTimersByTime(60_000); });
  expect(requestR1State).toHaveBeenCalledTimes(4);
});

it("protects foreground verification from polling and focus, then resumes background checks", async () => {
  vi.useFakeTimers();
  vi.mocked(requestR1State).mockReset();
  const state = { edgeControllerId: "edge", edgeKey: "key", epoch: 1, mode: "DEMO", gateState: "OPEN", activationId: "a" };
  vi.mocked(requestR1State).mockResolvedValueOnce(state);
  const { result } = renderHook(() => useR1DemoState("t", "s", "edge"));
  await act(async () => {});
  let finish!: (value: typeof state) => void;
  vi.mocked(requestR1State).mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(state);
  let pending!: ReturnType<typeof result.current.refresh>;
  act(() => { pending = result.current.refresh(); });
  await act(async () => {
    vi.advanceTimersByTime(15_000);
    window.dispatchEvent(new Event("focus"));
  });
  expect(requestR1State).toHaveBeenCalledTimes(2);
  expect(result.current.state).toBeNull();
  await act(async () => { finish(state); expect(await pending).toEqual(state); });
  expect(result.current.state?.gateState).toBe("OPEN");
  await act(async () => { vi.advanceTimersByTime(15_000); });
  expect(requestR1State).toHaveBeenCalledTimes(3);
});

it("releases foreground protection after failed verification without authorizing cached state", async () => {
  vi.mocked(requestR1State).mockReset();
  const state = { edgeControllerId: "edge", edgeKey: "key", epoch: 1, mode: "DEMO", gateState: "OPEN", activationId: "a" };
  vi.mocked(requestR1State).mockResolvedValue(state);
  const { result } = renderHook(() => useR1DemoState("t", "s", "edge"));
  await act(async () => {});
  vi.mocked(requestR1State).mockRejectedValueOnce(new Error("failed verification"));
  await act(async () => { expect(await result.current.refresh()).toBeNull(); });
  expect(result.current.state).toBeNull();
  expect(result.current.error).toBeTruthy();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(requestR1State).toHaveBeenCalledTimes(3);
  expect(result.current.state?.gateState).toBe("OPEN");
});
