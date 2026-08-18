# AGENTS.md

## Sonar Quality Gate

When the user asks you to fix SonarQube quality gate issues:
1. Fix the reported issues in source code
2. Update `docs/sonar/sonar-guidelines.md` with the detection rule and fix pattern so the same issue is avoided in the future

## Testing

- All mock-based tests go in `__tests__/` directories adjacent to source
- Modules using external services (pg, ioredis, duckdb) must have mock-based unit tests that run without the service
- Integration tests (real DB) should silently skip when the service is unavailable: `itDb()` pattern
- Test file naming: `*.spec.ts` for module tests, `*.unit.spec.ts` for mock-only tests
- Service unit tests: mock external modules at the top with `jest.mock('pg', ...)`, instantiate directly with `new ServiceClass()`
- Controller unit tests: use `Test.createTestingModule` with `useValue` mocks for thin pass-through controllers

## Code Style

- Use `Number.parseInt()` instead of global `parseInt()`
- Form `<label>` elements must have `htmlFor` matching an `<input>` `id`
- No nested ternary operations in JSX — extract to named helper functions
- No array index as React key — derive keys from data (e.g. `${item.id}-${item.name}`)
- No `role="link"` on non-anchor elements — use `<a href>` or Next.js `<Link>` instead
- Use `globalThis` instead of `window` for browser globals
- Class members assigned only in the constructor should be marked `readonly`
  (e.g. `private readonly pool: Pool` instead of `private pool: Pool`)
- Use `node:` prefix for Node.js built-in module imports (e.g. `node:util`, `node:child_process`)

## Coverage

- Target: >80% line coverage
- Frontend (`apps/web/**`) excluded from Sonar coverage (no test framework)
- Bootstrap files (`main.ts`, `app.module.ts`, `*.module.ts`) excluded from coverage
  via `coveragePathIgnorePatterns` in jest config

## AWS Tooling

For any AWS-related task (infrastructure, services, IAM, deployment), prefer the `aws` MCP server tools (configured in `opencode.jsonc`) over guessing at AWS APIs:

- Use the `aws` MCP doc-search tool before writing AWS resource configurations, so you reference current API behavior rather than training-cutoff knowledge.
- Use the `aws` MCP CLI execution tool to verify resources/state in the `ap-southeast-1` account when a read would confirm a plan (e.g., check whether a resource already exists before declaring `terraform apply` will create it).
- Never write AWS SDK calls or Terraform resources for services newer than your training cutoff (e.g., Aurora Serverless v2 specifics, S3 Tables, Bedrock AgentCore) without first fetching current docs via the `aws` MCP.
- Keep secrets in SSM Parameter Store (SecureString, KMS-encrypted) — never hardcode credentials or the `ChangeMeNow!2026` literal in Terraform, Dockerfiles, or env files committed to the repo.
