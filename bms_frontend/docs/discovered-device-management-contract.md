# Discovered physical-device management

The backend owner confirmed the Windows Acer implementation is healthy with
Flyway V21 applied. The frontend uses the supplied site-scoped contract:

`/api/admin/tenants/{tenantId}/sites/{siteId}/hvac-device-mapping/discovered-devices/{discoveredDeviceId}`

- PUT sends only `adminDisplayName`, `adminDescription`, and
  `expectedMetadataVersion` from the displayed GET record.
- DELETE requires explicit confirmation and supplies `expectedMetadataVersion`
  as a query parameter. Backend dependency and version checks are authoritative.
- The existing discovered-device GET supplies administrator metadata and
  `metadataVersion`. The frontend refreshes this list after a successful change;
  it does not remove records locally on a refused or uncertain deletion.

The existing Device Mapping route now admits ROOT_ADMIN alongside its existing
roles. Only authenticated ROOT_ADMIN and ADMIN users see mutation controls;
backend authorization enforces tenant/site access. BMS_ADMIN-only users retain
existing mapping access. Controls require a scoped opaque record ID and a valid
metadata version. Simulator cards retain their existing behavior without these
physical-record controls. Existing mapped-device filtering is preserved.

Edit displays discovered name, manufacturer, model, protocol, opaque physical
identity, network/serial identifier, and controller device ID as read-only. The
controller device ID is labelled as returned, rather than assuming it is a Modbus
unit ID; no physical identity or unit/address setting is included in mutations.
Only administrator name override and description are editable. The display-name
override is used on discovered cards without changing their drag identity.

HTTP 400, 401, 403, 404, and 409 have explicit messages. A 409 explains stale
metadata or protected dependencies and disables repeated submission from that
snapshot. The user must close and refresh to review current state. There are no
automatic retries, forced deletes, unmapping side effects, or physical writes.
A successful change followed by a failed refresh is reported separately.

No backend files or physical-command execution paths are modified. Simulator,
DEMO/PRODUCTION selection, logical HVACs, historical telemetry, and existing
mapping operations retain their existing APIs.
