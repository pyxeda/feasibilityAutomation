# Advanced feasibility feedback: release decisions

## Live image workflow

- A completed analysis with measured holdout accuracy gets an evidence PDF even when it falls below the bar. A reproducibility notebook is produced automatically when the score meets the threshold recorded for that run. A human approval or manually changed Good label cannot alter the gate. Failed/import-only runs are not qualifying analyses.
- Exports are generated after the trainer slot is freed. If the export fails transiently or the run predates this release, the same authenticated download can render it on demand. Neither path retrains, changes eligibility, publishes anything, or sends notifications.
- A result links to the exact eligible snapshot through its verified run/project association, not whatever snapshot is now current. The notebook includes a bounded trusted runner and saved config, no dataset rows or credentials, with split/manifest checks and warnings where historical replay differs. A small holdout is flagged as weak evidence rather than interpreted as scientific approval.
- Keep the existing asynchronous Publications workflow. Only compare metric values after dataset, split and metric definitions align; the PDF labels this as an outstanding validation step, not a claim of novelty or that a paper score was exceeded. This release does not change image augmentation or rerun the Colab comparison.

## Tabular pilot

Launch under Advanced or from Feasibility check. Keep the first version local to the browser, focused on independently sampled, numeric-feature classification from bounded plain CSV inputs. Users pick the known label and features that would be available at prediction time; the pipeline does not guess a scientific target. Existing image-classification workflows, auto-crawler rules and billing are unchanged.

Use deterministic five-fold development validation plus a disjoint holdout, preprocessing fitted only on training rows, and compare with a majority baseline. Report held-out accuracy, balanced accuracy, macro F1 and sample support. Generate a local notebook without human approval when the holdout measure meets the configured threshold, has support, and beats the simple baseline; include the exact split and verify the original CSV. The pilot does not upload, retain or process private CSVs on the server.

## Defer deliberately

Do not let an AI choose and install arbitrary packages or execute generated scripts against uploaded data. The controlled runner and versioned templates are easier to audit and reproduce. Regression, other data modalities, time/group splits, full publication-comparison extraction and automated claims about novel research need their own evaluation criteria. This release prioritizes the existing image flow and uses a contained tabular pilot, not a new universal research platform.
