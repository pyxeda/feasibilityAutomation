# Dashboard placement and staff ratings

From the dashboard, open a count under Good · unassigned, Good · suggested, or Good · assigned. Choose **Suggest or assign** (or **Change student placement**) on the row. A suggestion is a single current placement, not an assignment. Replacing it records the latest named student; prior transitions are audited. Switch to Unassigned to release the current placement. Nothing is sent to the student and file permissions do not change.

Automator assignments still respect the configured publication-evidence gate. A linked staff study follows the staff rating and uses the staff record as the canonical placement. On a linked transition, the old dataset-level placement is cleared transactionally so it cannot reappear. A stale save is rejected and must be retried against a freshly loaded row.

Use **Change rating** for a staff study without leaving the dashboard. A staff rating is distinct from any linked technical score, and changing it does not release a placement. A standalone dataset upload without a staff report is not a staff rating: a completed Poor evaluation stays Poor, unless it has an authoritative decision or existing assignment.

## Deployment and troubleshooting

Apply the additive D1 migration `0041_dashboard_suggestions.sql` before the Worker. It adds nullable suggestion columns and does not modify existing assignments or queue configuration. During rollback, leave the columns in place; the preceding Worker ignores them. After deployment, check the dashboard and a read-only drill-down; exercise assignment writes only on a local fixture. If the app says a project changed, close and reopen the list. If assigning is blocked by the publication-evidence gate, review the project's publication evidence instead of changing the staff rating to bypass it.
