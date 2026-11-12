# PRODUCTION site selection integration

The existing Edge Controller Setup page sends the bodyless PUT to
`/api/admin/tenants/{tenantId}/sites/{siteId}/edge-assignments/{edgeControllerId}/production-site`
using the shared Keycloak-authenticated API client. Only authenticated ROOT_ADMIN
or ADMIN users see the action; backend authorization remains authoritative for
tenant and assignment access. Confirmation and HTTP error messages are preserved.

After acceptance, the page refreshes the existing GET
`/api/admin/tenants/{tenantId}/sites/{siteId}/edge-controller`.
Its response is the authority for selection; PUT success alone never determines
ownership. The old status is hidden while refreshing and after a failed refresh.

The backend read contract supplied by the backend owner (implemented locally on
Windows Acer; the inspected GitHub branch still has the older DTO) adds nullable
UUID fields `productionTenantId`, `productionSiteId`, boolean
`productionSiteSelected`, and string `productionSiteSelectionState`:

| State | Display |
| --- | --- |
| UNASSIGNED | No PRODUCTION Site Selected |
| SELECTED_HERE | Current PRODUCTION Site |
| SELECTED_OTHER_SITE | Another PRODUCTION Site Selected |
| INVALID | PRODUCTION Site Configuration Invalid |
| REDACTED | PRODUCTION Site Selected — Details Restricted |

For SELECTED_OTHER_SITE, only identities actually returned by the authorized GET
are displayed. REDACTED and INVALID never display identity fields. Missing,
unknown, inconsistent current-site, or mismatched assignment responses show
selection unavailable. Fields are optional in the frontend type to support older
servers without inventing ownership. No extra read endpoint is used.

Deployment requires the backend read extension described above. No backend files
were modified. Simulator, DEMO activation, mapping, registration, and physical
command APIs are unchanged.
