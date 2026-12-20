import { describe, expect, it, vi } from "vitest";
import { readHiveDataset } from "../src/worker/services/hive-dataset";
import { DiscussionService } from "../src/worker/services/discussions";
import type { Env } from "../src/worker/types";

const env = {} as Env;

describe("Hive Dataset RPC", () => {
  it("rejects invalid identifiers and returns null for an unknown dataset", async () => {
    const lookup = vi.fn(async () => null);
    await expect(readHiveDataset(env, "../example", lookup)).rejects.toThrow(
      "Invalid dataset ID",
    );
    expect(lookup).not.toHaveBeenCalled();
    await expect(readHiveDataset(env, "missing", lookup)).resolves.toBeNull();
  });

  it("exposes feasibility metadata without assignees, artifact keys, or run payloads", async () => {
    const lookup = vi.fn(async (_env, id) => ({
      id,
      name: "Example",
      feasibility: "good",
      accuracy: 0.91,
      assigned_to: "private@example.invalid",
      dataset_key: "private-key",
      config: "private-run-data",
    }));
    const result = await readHiveDataset(env, "example", lookup);
    expect(result?.dataset).toMatchObject({
      id: "example",
      name: "Example",
      feasibility: "good",
      accuracy: 0.91,
      assigned: true,
      has_dataset: true,
    });
    expect(JSON.stringify(result)).not.toMatch(/private/);
  });

  it("keeps catalog review evidence separate from the automated run", async () => {
    const result = await readHiveDataset(env, "example", async () => ({
      id: "example",
      stage: "failed",
      feasibility: "unknown",
      catalog_decision: "good",
      catalog_reason: "Independent benchmark on grouped training folds.",
      catalog_target_name: "Candidate venue",
      catalog_target_url: "https://example.org/venue",
      catalog_report_url: "https://example.org/report?token=private",
    }));
    expect(result?.dataset).toMatchObject({
      stage: "failed",
      feasibility: "unknown",
      evidence: {
        reviewDecision: "good",
        reviewReason: "Independent benchmark on grouped training folds.",
        publicationTarget: "Candidate venue",
        publicationTargetUrl: "https://example.org/venue",
        reportUrl: null,
      },
    });
  });

  it("answers a linked study question without reading or saving Feasibility chats", async () => {
    const first = vi.fn(async () => ({
      title: "Example study", domain: "Ecology", modality: "Imagery", assigned: 1,
      rating: "good", summary: "Private assignment summary", updated_at: "2026-12-01",
    }));
    const prepare = vi.fn(() => ({ bind: () => ({ first }) }));
    const run = vi.fn(async (_model: string, _input: unknown) => ({ response: "The study uses imagery." }));
    const service = new DiscussionService({ DB: { prepare }, AI: { run } } as unknown as Env);
    await expect(service.answerForHive("study:EXAMPLE", "What modality?")).resolves.toEqual({answer:"The study uses imagery."});
    expect(prepare).toHaveBeenCalledOnce();
    expect(prepare.mock.calls.flat().join()).not.toMatch(/dataset_discussion_turns|INSERT|UPDATE/);
    expect(JSON.stringify(run.mock.calls)).toContain("What modality?");
    expect(JSON.stringify(run.mock.calls)).not.toContain("Private assignment summary");
  });
});
