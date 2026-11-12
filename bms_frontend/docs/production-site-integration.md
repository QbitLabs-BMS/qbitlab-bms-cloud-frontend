# PRODUCTION site selection integration

The existing Edge Controller Setup page sends the confirmed bodyless PUT to
`/api/admin/tenants/{tenantId}/sites/{siteId}/edge-assignments/{edgeControllerId}/production-site`
using the shared Keycloak-authenticated API client. Only authenticated ROOT_ADMIN
or ADMIN users see the action; backend authorization remains authoritative for
tenant and assignment access. The action neither reassigns a controller nor calls
Simulator, DEMO activation, mapping, registration, or physical command APIs.

After acceptance, the page re-reads the existing assigned-controller endpoint.
Selection remains explicitly unavailable; no browser state is used as ownership
proof. Failed refresh is distinguished from a failed selection request.

## Backend contract gap

GitHub could not resolve commit `257feb0` (422: No commit found for SHA).
Read-only inspection of branch `8-c7a3-qualification-closure-backend`, at tree
`e9a28921c3b4f54c53027809222f6533d3c591c6`, found:

- GET `/api/admin/tenants/{tenantId}/sites/{siteId}/edge-controller` returns
  `EdgeControllerViewResponse`, with controller, assignment, tenant/site,
  active, and telemetry metadata, but no selected PRODUCTION site.
- GET `/api/admin/tenants/{tenantId}/sites/{siteId}/edge-assignment` returns
  `SiteEdgeAssignmentResponse`, also without PRODUCTION selection.
- GET `/api/admin/tenants/{tenantId}/sites/{siteId}/edge-assignments` returns
  assignment id, controller id, tenant/site id, active, and createdAt only.
- The remote branch's `EdgeSiteAssignmentController` does not yet contain the
  confirmed PUT. The frontend uses the user's confirmed local backend contract.

To display current ownership, the backend must supply a documented authorized
read response indicating whether this exact tenant/site/controller assignment is
currently selected for PRODUCTION (including explicit no-selection semantics).
If it instead returns the selected site identity, define the tenant/site scope and
cross-tenant disclosure rules. This can extend an existing response; no new
endpoint is assumed here. Also verify ROOT_ADMIN can read the setup endpoint:
the inspected GET annotation lists ADMIN, BMS_ADMIN, SITE_MANAGER only.

No backend files were modified.
