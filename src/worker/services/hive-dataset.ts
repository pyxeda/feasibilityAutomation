import type { Env } from "../types";
import { effectiveStaffQuality } from "../repositories/staff-quality";
import { WorkspaceService } from "./workspace";

function excerpt(value: unknown, length: number) {
  return typeof value === "string" ? value.trim().slice(0, length) || null : null;
}

function referenceUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 800) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      !url.search && !url.hash ? url.href : null;
  } catch {
    return null;
  }
}

export async function readHiveDataset(
  env: Env,
  id: string,
  lookup = (env: Env, id: string) => new WorkspaceService(env).repo.dataset(id),
) {
  if (typeof id === "string" && /^study:[a-z0-9_-]{1,114}$/i.test(id)) {
    const row = await env.DB.prepare(
      `SELECT title,domain,updated_at,modality,summary,dataset_url,report_url,submitted_at,
      ${effectiveStaffQuality("c")} AS rating,
      NULLIF(TRIM(student_name),'') IS NOT NULL AS assigned
      FROM completed_feasibilities c WHERE project_code=?`,
    )
      .bind(id.slice(6))
      .first<{
        title: string;
        domain: string;
        updated_at: string;
        rating: string;
        assigned: number;
        modality: string;
        summary: string;
        dataset_url: string;
        report_url: string;
        submitted_at: string | null;
      }>();
    return row
      ? {
          dataset: {
            id,
            name: row.title,
            subject_area: row.domain,
            source_provider: "Staff study",
            source_repository: id.slice(6),
            stage: "completed",
            feasibility: ["good", "poor"].includes(row.rating)
              ? row.rating
              : "unknown",
            updated_at: row.updated_at,
            assigned: Boolean(row.assigned),
            has_dataset: false,
            evidence: {
              modality: excerpt(row.modality, 120),
              summary: excerpt(row.summary, 2500),
              reviewDecision: excerpt(row.rating, 80),
              datasetUrl: referenceUrl(row.dataset_url),
              reportUrl: referenceUrl(row.report_url),
              submittedAt: excerpt(row.submitted_at, 80),
            },
          },
        }
      : null;
  }
  if (typeof id !== "string" || !/^[a-z0-9_-]{1,120}$/i.test(id))
    throw new Error("Invalid dataset ID");
  const p = await lookup(env, id);
  if (!p) return null;
  // Return the record fields Hive displays, without assignment identities,
  // artifact keys, run input configuration, or raw run results.
  return {
    dataset: {
      id: p.id,
      name: p.name,
      subject_area: p.subject_area,
      source_provider: p.source_provider,
      source_repository: p.source_repository,
      stage: p.stage,
      feasibility: p.feasibility,
      accuracy: p.accuracy,
      measured_threshold: p.measured_threshold,
      sample_count: p.sample_count,
      dataset_bytes: p.dataset_bytes,
      current_run_status: p.current_run_status,
      updated_at: p.updated_at,
      fetched_at: p.fetched_at,
      analyzed_at: p.analyzed_at,
      assigned: Boolean(p.assigned_to?.trim()),
      has_dataset: Boolean(p.dataset_key),
      evidence: {
        reviewDecision: excerpt(p.catalog_decision, 80),
        reviewReason: excerpt(p.catalog_reason, 2500),
        datasetUrl: referenceUrl(p.catalog_dataset_url),
        reportUrl: referenceUrl(p.catalog_report_url),
        publicationTarget: excerpt(p.catalog_target_name, 500),
        publicationTargetUrl: referenceUrl(p.catalog_target_url),
      },
    },
  };
}

// Reuse the dashboard classification, including staff studies and catalog
// decisions. Its inventory already folds in linked studies without duplicates.
export async function listHiveGoodProjects(env: Env) {
  const inventory = new WorkspaceService(env).repo.dashboardInventory;
  const { results } = await env.DB.prepare(
    inventory +
      `
    SELECT CASE source WHEN 'staff' THEN 'study:' || upper(project_code) ELSE id END AS reference,
      name, subject_area AS subject, dashboard_state='assigned_good' AS assigned
    FROM inventory WHERE dashboard_state IN ('assigned_good','unassigned_good','suggested_good')
    ORDER BY reference LIMIT 2001`,
  ).all<{
    reference: string;
    name: string;
    subject: string;
    assigned: number;
  }>();
  if (results.length > 2000)
    throw new Error("Good project inventory is too large");
  return results.map((row) => ({ ...row, assigned: Boolean(row.assigned) }));
}
