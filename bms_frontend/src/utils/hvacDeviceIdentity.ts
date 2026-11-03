/** Use the same opaque identifier in the drag source and assignment lookup. */
export function discoveredDeviceDragId(device: { discoveredDeviceId?: string; externalDeviceId?: string }): string | null {
  if (typeof device.discoveredDeviceId === "string" && device.discoveredDeviceId.trim()) return device.discoveredDeviceId;
  if (typeof device.externalDeviceId === "string" && device.externalDeviceId.trim()) return device.externalDeviceId;
  return null;
}
