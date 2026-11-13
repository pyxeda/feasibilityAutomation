# Project workflow

- Work directly on `main`, as requested by Amit. Preserve unrelated work.
- Run `npm run validate:release` before pushing. It includes TypeScript, populated migration checks, Worker/client and catalog tests, the production build, and Python tests. Set `FEASIBILITY_PYTHON` if the project's Python environment is elsewhere.
- Push to `origin/main` after required checks pass. Amit has authorized this workflow; no per-push confirmation is needed within the requested scope.
- Add behavioral regression tests for affected failure modes, concurrency, persistence, authentication and compatibility. Do not substitute a coverage percentage for these checks.
- For database, trainer or dispatch changes, verify a bounded live workflow and preserve active jobs. Update concise product/engineering/deployment/troubleshooting docs when behavior changes.
