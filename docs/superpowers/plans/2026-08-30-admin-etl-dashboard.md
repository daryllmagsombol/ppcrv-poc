# Admin ETL Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an admin-only `/etl-dashboard` web page for uploading ETL CSVs to S3 (with progress), triggering the ref-load and aggregate+seed pipelines manually via the trigger Lambda, monitoring parse history, and showing live run phase status — replacing the S3 auto-trigger.

**Architecture:** API module (`apps/api/src/modules/etl`) mints presigned S3 PUT URLs and invokes the existing trigger Lambda in a new manual mode (`job_type`); the Lambda RunTasks either `ppcrv-prod-etl` or `ppcrv-prod-load-ref`; the ETL orchestrator reports phases to Redis which the API surfaces for the phase stepper. Terraform removes the S3 notification and grants the API task role presign/invoke/describe permissions.

**Tech Stack:** NestJS 11 + `@aws-sdk/client-{s3,lambda,ecs}` + `@aws-sdk/s3-request-presigner`; Python 3.12 (boto3, redis); Terraform; Next.js 15 App Router + Tailwind design tokens.

**Spec:** `docs/superpowers/specs/2026-08-30-admin-etl-dashboard-design.md`

## Global Constraints

- Node >= 20, pnpm >= 9 monorepo (Turborepo). Python 3.12 for `apps/etl`.
- API tests: jest 30 + ts-jest, spec files under `src/**/__tests__/*.spec.ts`; mock AWS SDK modules at top with `jest.mock`; controllers tested with `Test.createTestingModule` + `useValue` (see root `AGENTS.md`).
- ETL tests: pytest, stub `boto3`/`redis`/`botocore` via `sys.modules` (pattern in `apps/etl/tests/test_lambda_trigger.py`).
- Web (`apps/web`): NO test framework — do not add tests there. ESLint bans 6-digit hex literals outside `src/design-tokens/**` and `tailwind.config.ts`; use design-token utility classes only.
- Web conventions: `'use client'` pages, hand-rolled controlled inputs with `<label htmlFor>` + `useId()`, `role="alert"` errors, `Readonly<{}>` prop types, kebab-case files, `globalThis` instead of `window`, `Number.parseInt()` not global `parseInt`, no nested ternaries, no array-index keys, no `role="link"` on non-anchors.
- Auth: routes protected by global `JwtAuthGuard` + `RolesGuard`; use `@Roles(UserRole.ADMIN)` from `src/modules/auth/roles.decorator.ts`; `@Public()` from `src/modules/auth/public.decorator.ts`.
- S3 key whitelist is server-side only (see Task 1); never derive keys from client input.
- Local guardrail: `ETL_ACTIONS_ENABLED` defaults to `false`; all POST endpoints 403 when unset/false.
- Do NOT touch `~/.aws/credentials` or `~/.aws/config`.
- Commit after each task with the exact message given.

---

### Task 1: API — ETL module (capabilities, upload-url, run, status) with local-mode guard

**Files:**
- Modify: `apps/api/package.json` (dependencies)
- Create: `apps/api/src/modules/etl/etl.types.ts`
- Create: `apps/api/src/modules/etl/dto/upload-url.dto.ts`
- Create: `apps/api/src/modules/etl/dto/run-job.dto.ts`
- Create: `apps/api/src/modules/etl/etl.service.ts`
- Create: `apps/api/src/modules/etl/etl.controller.ts`
- Create: `apps/api/src/modules/etl/etl.module.ts`
- Modify: `apps/api/src/modules/redis/redis.service.ts` (add 2 generic read methods)
- Modify: `apps/api/src/app.module.ts` (import EtlModule)
- Modify: `apps/api/.env.example`
- Test: `apps/api/src/modules/etl/__tests__/etl.service.spec.ts`
- Test: `apps/api/src/modules/etl/__tests__/etl.controller.spec.ts`

**Interfaces:**
- Consumes: `RedisService` (global module) — new methods `hgetallRaw(key: string): Promise<Record<string, string>>`, `lrangeRaw(key: string, start: number, stop: number): Promise<string[]>`.
- Produces: `EtlService` with `getCapabilities(): EtlCapabilities`, `getUploadUrl(dto: UploadUrlDto): Promise<UploadUrlResponse>`, `runJob(dto: RunJobDto): Promise<RunJobResponse>`, `getJobStatus(jobId?: string): Promise<EtlJobStatus>`; controller routes `GET /api/etl/capabilities`, `POST /api/etl/upload-url`, `POST /api/etl/run`, `GET /api/etl/status`. Types exported from `etl.types.ts` (used by Task 8/9).

- [ ] **Step 1: Add AWS SDK dependencies**

In `apps/api/package.json`, add to `"dependencies"` (keep alphabetical order):

```json
    "@aws-sdk/client-ecs": "^3.700.0",
    "@aws-sdk/client-lambda": "^3.700.0",
    "@aws-sdk/client-s3": "^3.700.0",
    "@aws-sdk/s3-request-presigner": "^3.700.0",
```

Then run: `pnpm install --filter @ppcrv/api`
Expected: install succeeds, lockfile updated.

- [ ] **Step 2: Create `etl.types.ts`**

```ts
export type EtlUploadFile = 'results' | 'precincts' | 'candidates' | 'parties' | 'contest';

export type EtlUploadTarget = 'uploads' | 'ref';

export type EtlJobType = 'aggregate' | 'ref_load';

export interface EtlCapabilities {
  uploadsEnabled: boolean;
  runsEnabled: boolean;
}

export interface UploadUrlResponse {
  url: string;
  key: string;
  expiresIn: number;
}

export interface RunJobResponse {
  jobId: string;
  jobType: EtlJobType;
  taskArn: string;
}

export interface EtlPhaseEvent {
  phase: string;
  detail: string;
  updatedAt: number;
}

export type EtlRunState = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';

export interface EtlJobStatus {
  jobId: string;
  jobType: EtlJobType;
  status: EtlRunState;
  phase: string | null;
  phaseHistory: EtlPhaseEvent[];
  ecsState: string | null;
  stopCode: string | null;
  exitCode: number | null;
  taskArn: string | null;
  startedAt: number | null;
  updatedAt: number | null;
}

/**
 * Server-side whitelist: the ONLY (target, file) combinations the API will
 * presign. The key is never taken from client input. The aggregate section's
 * optional candidates.csv goes to ref/ because the cloud aggregate job reads
 * candidates from ref/candidates.csv by default (run_etl_job.py
 * DEFAULT_CANDIDATES_KEY).
 */
export const S3_KEY_WHITELIST: Readonly<Record<string, string>> = {
  'uploads:results': 'uploads/results.csv',
  'uploads:precincts': 'uploads/precincts.csv',
  'ref:results': 'ref/results.csv',
  'ref:precincts': 'ref/precincts.csv',
  'ref:candidates': 'ref/candidates.csv',
  'ref:parties': 'ref/parties.csv',
  'ref:contest': 'ref/contest.csv',
};

export const PRESIGN_EXPIRES_SECONDS = 900;
```

- [ ] **Step 3: Create DTOs**

`apps/api/src/modules/etl/dto/upload-url.dto.ts`:

```ts
import { IsIn } from 'class-validator';

export class UploadUrlDto {
  @IsIn(['results', 'precincts', 'candidates', 'parties', 'contest'])
  file!: string;

  @IsIn(['uploads', 'ref'])
  target!: string;
}
```

`apps/api/src/modules/etl/dto/run-job.dto.ts`:

```ts
import { IsIn } from 'class-validator';

export class RunJobDto {
  @IsIn(['aggregate', 'ref_load'])
  jobType!: string;
}
```

- [ ] **Step 4: Add generic Redis read methods**

In `apps/api/src/modules/redis/redis.service.ts`, append after `getResultsVersion()` (before `onModuleDestroy`):

```ts
  // --- ETL dashboard (generic reads) ---

  async hgetallRaw(key: string): Promise<Record<string, string>> {
    const c = await this.ensureClient();
    if (!c) return {};
    return await c.hgetall(key);
  }

  async lrangeRaw(key: string, start: number, stop: number): Promise<string[]> {
    const c = await this.ensureClient();
    if (!c) return [];
    return await c.lrange(key, start, stop);
  }
```

- [ ] **Step 5: Write the failing service tests**

Create `apps/api/src/modules/etl/__tests__/etl.service.spec.ts`:

```ts
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

const mockGetSignedUrl = jest.fn();
const mockLambdaSend = jest.fn();
const mockEcsSend = jest.fn();

jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({})),
  PutObjectCommand: jest.fn().mockImplementation((input) => input),
}));

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: (...args: unknown[]) => mockGetSignedUrl(...args),
}));

jest.mock('@aws-sdk/client-lambda', () => ({
  LambdaClient: jest.fn().mockImplementation(() => ({ send: mockLambdaSend })),
  InvokeCommand: jest.fn().mockImplementation((input) => input),
}));

jest.mock('@aws-sdk/client-ecs', () => ({
  ECSClient: jest.fn().mockImplementation(() => ({ send: mockEcsSend })),
  DescribeTasksCommand: jest.fn().mockImplementation((input) => input),
}));

import { EtlService } from '../etl.service';

const REDIS_JOBS = {
  lrangeRaw: jest.fn(),
  hgetallRaw: jest.fn(),
};

describe('EtlService', () => {
  let service: EtlService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new EtlService(REDIS_JOBS as any);
  });

  describe('getCapabilities', () => {
    it('reports disabled when ETL_ACTIONS_ENABLED is unset (local default)', () => {
      delete process.env.ETL_ACTIONS_ENABLED;
      expect(service.getCapabilities()).toEqual({ uploadsEnabled: false, runsEnabled: false });
    });

    it('reports enabled when ETL_ACTIONS_ENABLED=true', () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      expect(service.getCapabilities()).toEqual({ uploadsEnabled: true, runsEnabled: true });
      delete process.env.ETL_ACTIONS_ENABLED;
    });
  });

  describe('getUploadUrl', () => {
    it('throws ForbiddenException when actions disabled', async () => {
      delete process.env.ETL_ACTIONS_ENABLED;
      await expect(service.getUploadUrl({ file: 'results', target: 'uploads' })).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('throws BadRequestException for a non-whitelisted combination', async () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      await expect(service.getUploadUrl({ file: 'parties', target: 'uploads' })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('presigns a PutObjectCommand for the whitelisted key', async () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      process.env.ETL_S3_BUCKET = 'etl-bucket';
      mockGetSignedUrl.mockResolvedValue('https://signed.example/put');

      const res = await service.getUploadUrl({ file: 'results', target: 'uploads' });

      expect(res).toEqual({
        url: 'https://signed.example/put',
        key: 'uploads/results.csv',
        expiresIn: 900,
      });
      expect(mockGetSignedUrl).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          Bucket: 'etl-bucket',
          Key: 'uploads/results.csv',
          ContentType: 'text/csv',
        }),
        { expiresIn: 900 },
      );
      delete process.env.ETL_S3_BUCKET;
      delete process.env.ETL_ACTIONS_ENABLED;
    });
  });

  describe('runJob', () => {
    it('throws ForbiddenException when actions disabled', async () => {
      delete process.env.ETL_ACTIONS_ENABLED;
      await expect(service.runJob({ jobType: 'aggregate' })).rejects.toThrow(ForbiddenException);
    });

    it('invokes the trigger Lambda with job_type and returns jobId/taskArn', async () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      process.env.ETL_TRIGGER_LAMBDA_NAME = 'ppcrv-prod-etl-trigger';
      mockLambdaSend.mockResolvedValue({
        FunctionError: undefined,
        Payload: new TextEncoder().encode(
          JSON.stringify({ status: 'ok', job_id: 'job-1', job_type: 'aggregate', task_arn: 'arn:task' }),
        ),
      });

      const res = await service.runJob({ jobType: 'aggregate' });

      expect(res).toEqual({ jobId: 'job-1', jobType: 'aggregate', taskArn: 'arn:task' });
      expect(mockLambdaSend).toHaveBeenCalledWith(
        expect.objectContaining({
          FunctionName: 'ppcrv-prod-etl-trigger',
          Payload: JSON.stringify({ job_type: 'aggregate' }),
        }),
      );
      delete process.env.ETL_TRIGGER_LAMBDA_NAME;
      delete process.env.ETL_ACTIONS_ENABLED;
    });

    it('throws ConflictException when the Lambda dedup lock is held', async () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      process.env.ETL_TRIGGER_LAMBDA_NAME = 'ppcrv-prod-etl-trigger';
      mockLambdaSend.mockResolvedValue({
        Payload: new TextEncoder().encode(
          JSON.stringify({ status: 'skipped', reason: 'lock-held', job_id: 'x' }),
        ),
      });

      await expect(service.runJob({ jobType: 'ref_load' })).rejects.toThrow(
        expect.objectContaining({ status: 409 }),
      );
      delete process.env.ETL_TRIGGER_LAMBDA_NAME;
      delete process.env.ETL_ACTIONS_ENABLED;
    });

    it('throws BadGatewayException on Lambda FunctionError', async () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      process.env.ETL_TRIGGER_LAMBDA_NAME = 'ppcrv-prod-etl-trigger';
      mockLambdaSend.mockResolvedValue({
        FunctionError: 'Unhandled',
        Payload: new TextEncoder().encode(JSON.stringify({ errorMessage: 'boom' })),
      });

      await expect(service.runJob({ jobType: 'aggregate' })).rejects.toThrow(
        expect.objectContaining({ status: 502 }),
      );
      delete process.env.ETL_TRIGGER_LAMBDA_NAME;
      delete process.env.ETL_ACTIONS_ENABLED;
    });
  });

  describe('getJobStatus', () => {
    it('throws NotFoundException when no jobs recorded', async () => {
      REDIS_JOBS.lrangeRaw.mockResolvedValue([]);
      await expect(service.getJobStatus()).rejects.toThrow(NotFoundException);
    });

    it('returns the latest job with phase info and ECS state', async () => {
      REDIS_JOBS.lrangeRaw.mockResolvedValue([
        JSON.stringify({
          job_id: 'job-1',
          job_type: 'aggregate',
          status: 'RUNNING',
          task_arn: 'arn:aws:ecs:::task/abc',
          triggered_at: 1700000000,
        }),
      ]);
      REDIS_JOBS.hgetallRaw.mockResolvedValue({
        phase: 'aggregate',
        detail: '',
        updated_at: '1700000100',
        history: JSON.stringify([
          { phase: 'download', detail: '', updatedAt: 1700000050 },
          { phase: 'aggregate', detail: '', updatedAt: 1700000100 },
        ]),
      });
      mockEcsSend.mockResolvedValue({
        tasks: [{ lastStatus: 'RUNNING', stopCode: '', containers: [{ exitCode: undefined }] }],
        failures: [],
      });

      const status = await service.getJobStatus();

      expect(status.jobId).toBe('job-1');
      expect(status.jobType).toBe('aggregate');
      expect(status.status).toBe('RUNNING');
      expect(status.phase).toBe('aggregate');
      expect(status.phaseHistory).toHaveLength(2);
      expect(status.ecsState).toBe('RUNNING');
    });

    it('derives SUCCEEDED from phase=done without ECS access', async () => {
      REDIS_JOBS.lrangeRaw.mockResolvedValue([
        JSON.stringify({ job_id: 'j2', job_type: 'ref_load', status: 'RUNNING', task_arn: 'arn:t' }),
      ]);
      REDIS_JOBS.hgetallRaw.mockResolvedValue({ phase: 'done', history: '[]' });
      mockEcsSend.mockRejectedValue(new Error('ecs down'));

      const status = await service.getJobStatus('j2');
      expect(status.status).toBe('SUCCEEDED');
    });

    it('derives SUCCEEDED from a stopped task with exit code 0 (ref_load has no phase hash)', async () => {
      REDIS_JOBS.lrangeRaw.mockResolvedValue([
        JSON.stringify({ job_id: 'j3', job_type: 'ref_load', status: 'RUNNING', task_arn: 'arn:t' }),
      ]);
      REDIS_JOBS.hgetallRaw.mockResolvedValue({});
      mockEcsSend.mockResolvedValue({
        tasks: [{ lastStatus: 'STOPPED', stopCode: '', containers: [{ exitCode: 0 }] }],
        failures: [],
      });

      const status = await service.getJobStatus('j3');
      expect(status.status).toBe('SUCCEEDED');
    });

    it('derives FAILED from a stopped task with non-zero exit code', async () => {
      REDIS_JOBS.lrangeRaw.mockResolvedValue([
        JSON.stringify({ job_id: 'j4', job_type: 'aggregate', status: 'RUNNING', task_arn: 'arn:t' }),
      ]);
      REDIS_JOBS.hgetallRaw.mockResolvedValue({});
      mockEcsSend.mockResolvedValue({
        tasks: [{ lastStatus: 'STOPPED', stopCode: 'EssentialContainerExit', containers: [{ exitCode: 1 }] }],
        failures: [],
      });

      const status = await service.getJobStatus('j4');
      expect(status.status).toBe('FAILED');
    });
  });
});
```

- [ ] **Step 6: Run tests to verify they fail**

Run: `pnpm --filter @ppcrv/api -- exec jest src/modules/etl --coverage=false`
Expected: FAIL — `Cannot find module '../etl.service'` (or similar).

- [ ] **Step 7: Implement `etl.service.ts`**

```ts
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { ECSClient, DescribeTasksCommand } from '@aws-sdk/client-ecs';
import { RedisService } from '../redis/redis.service';
import {
  EtlCapabilities,
  EtlJobStatus,
  EtlJobType,
  EtlPhaseEvent,
  EtlRunState,
  PRESIGN_EXPIRES_SECONDS,
  RunJobResponse,
  S3_KEY_WHITELIST,
  UploadUrlResponse,
} from './etl.types';
import { RunJobDto } from './dto/run-job.dto';
import { UploadUrlDto } from './dto/upload-url.dto';

interface EtlJobRecord {
  job_id: string;
  job_type: EtlJobType;
  status: string;
  task_arn?: string;
  triggered_at?: number;
}

const AWS_REGION = process.env.AWS_REGION || 'ap-southeast-1';

@Injectable()
export class EtlService {
  private readonly logger = new Logger(EtlService.name);
  private readonly s3: S3Client;
  private readonly lambda: LambdaClient;
  private readonly ecs: ECSClient;

  constructor(private readonly redis: RedisService) {
    this.s3 = new S3Client({ region: AWS_REGION });
    this.lambda = new LambdaClient({ region: AWS_REGION });
    this.ecs = new ECSClient({ region: AWS_REGION });
  }

  getCapabilities(): EtlCapabilities {
    const enabled = process.env.ETL_ACTIONS_ENABLED === 'true';
    return { uploadsEnabled: enabled, runsEnabled: enabled };
  }

  private assertActionsEnabled(): void {
    if (process.env.ETL_ACTIONS_ENABLED !== 'true') {
      throw new ForbiddenException(
        'ETL actions are disabled in this environment (local mode). Deploy to cloud for full testing.',
      );
    }
  }

  async getUploadUrl(dto: UploadUrlDto): Promise<UploadUrlResponse> {
    this.assertActionsEnabled();
    const key = S3_KEY_WHITELIST[`${dto.target}:${dto.file}`];
    if (!key) {
      throw new BadRequestException(`No whitelisted S3 key for ${dto.target}/${dto.file}`);
    }
    const bucket = process.env.ETL_S3_BUCKET;
    if (!bucket) {
      throw new BadRequestException('ETL_S3_BUCKET is not configured');
    }
    const url = await getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: 'text/csv' }),
      { expiresIn: PRESIGN_EXPIRES_SECONDS },
    );
    return { url, key, expiresIn: PRESIGN_EXPIRES_SECONDS };
  }

  async runJob(dto: RunJobDto): Promise<RunJobResponse> {
    this.assertActionsEnabled();
    const functionName = process.env.ETL_TRIGGER_LAMBDA_NAME;
    if (!functionName) {
      throw new BadRequestException('ETL_TRIGGER_LAMBDA_NAME is not configured');
    }
    const result = await this.lambda.send(
      new InvokeCommand({
        FunctionName: functionName,
        Payload: JSON.stringify({ job_type: dto.jobType }),
      }),
    );
    if (result.FunctionError) {
      this.logger.warn(`Trigger Lambda failed: FunctionError=${result.FunctionError}`);
      throw new BadGatewayException('Failed to start ETL run (trigger Lambda error)');
    }
    const payload = JSON.parse(new TextDecoder().decode(result.Payload || new Uint8Array())) as {
      status?: string;
      job_id?: string;
      job_type?: EtlJobType;
      task_arn?: string;
    };
    if (payload.status === 'skipped') {
      throw new ConflictException(
        'An ETL job of this type was triggered recently. Wait a few minutes and try again.',
      );
    }
    if (payload.status !== 'ok' || !payload.job_id) {
      throw new BadGatewayException('Failed to start ETL run (unexpected trigger response)');
    }
    return {
      jobId: payload.job_id,
      jobType: payload.job_type ?? (dto.jobType as EtlJobType),
      taskArn: payload.task_arn ?? '',
    };
  }

  async getJobStatus(jobId?: string): Promise<EtlJobStatus> {
    const raw = await this.redis.lrangeRaw('etl:jobs', 0, 49);
    const jobs = raw
      .map((line) => this.safeParse<EtlJobRecord>(line))
      .filter((j): j is EtlJobRecord => j !== null && typeof j.job_id === 'string');
    if (jobs.length === 0) {
      throw new NotFoundException('No ETL jobs recorded yet');
    }
    const job = jobId ? jobs.find((j) => j.job_id === jobId) : jobs[0];
    if (!job) {
      throw new NotFoundException(`ETL job ${jobId} not found`);
    }

    const hash = await this.redis.hgetallRaw(`etl:job:${job.job_id}`);
    const phase = hash.phase || null;
    const phaseHistory: EtlPhaseEvent[] = this.safeParse<EtlPhaseEvent[]>(hash.history || '[]') ?? [];

    let ecsState: string | null = null;
    let stopCode: string | null = null;
    let exitCode: number | null = null;
    if (job.task_arn) {
      try {
        const res = await this.ecs.send(
          new DescribeTasksCommand({
            cluster: process.env.ECS_CLUSTER,
            tasks: [job.task_arn],
          }),
        );
        const task = (res.tasks || [])[0];
        if (task) {
          ecsState = task.lastStatus ?? null;
          stopCode = task.stopCode ?? null;
          exitCode = task.containers?.[0]?.exitCode ?? null;
        }
      } catch (err) {
        this.logger.warn(`ECS DescribeTasks failed: ${err instanceof Error ? err.message : err}`);
      }
    }

    return {
      jobId: job.job_id,
      jobType: job.job_type,
      status: this.deriveState(phase, ecsState, exitCode),
      phase,
      phaseHistory,
      ecsState,
      stopCode,
      exitCode,
      taskArn: job.task_arn ?? null,
      startedAt: job.triggered_at ?? null,
      updatedAt: hash.updated_at ? Number.parseInt(hash.updated_at, 10) : null,
    };
  }

  private deriveState(phase: string | null, ecsState: string | null, exitCode: number | null): EtlRunState {
    if (phase === 'done') return 'SUCCEEDED';
    if (phase === 'failed') return 'FAILED';
    if (ecsState === 'STOPPED') return exitCode === 0 ? 'SUCCEEDED' : 'FAILED';
    if (ecsState === 'RUNNING' || ecsState === 'PROVISIONING' || ecsState === 'PENDING') {
      return 'RUNNING';
    }
    return 'UNKNOWN';
  }

  private safeParse<T>(raw: string): T | null {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
}
```

- [ ] **Step 8: Implement controller and module**

`apps/api/src/modules/etl/etl.controller.ts`:

```ts
import { Controller, Get, Post, Body, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { EtlService } from './etl.service';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../auth/auth.types';
import { UploadUrlDto } from './dto/upload-url.dto';
import { RunJobDto } from './dto/run-job.dto';
import {
  EtlCapabilities,
  EtlJobStatus,
  RunJobResponse,
  UploadUrlResponse,
} from './etl.types';

@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
@Roles(UserRole.ADMIN)
@Controller('api/etl')
export class EtlController {
  constructor(private readonly etl: EtlService) {}

  @Get('capabilities')
  getCapabilities(): EtlCapabilities {
    return this.etl.getCapabilities();
  }

  @Post('upload-url')
  async getUploadUrl(@Body() dto: UploadUrlDto): Promise<UploadUrlResponse> {
    return this.etl.getUploadUrl(dto);
  }

  @Post('run')
  async runJob(@Body() dto: RunJobDto): Promise<RunJobResponse> {
    return this.etl.runJob(dto);
  }

  @Get('status')
  async getJobStatus(@Query('jobId') jobId?: string): Promise<EtlJobStatus> {
    return this.etl.getJobStatus(jobId || undefined);
  }
}
```

`apps/api/src/modules/etl/etl.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { EtlController } from './etl.controller';
import { EtlService } from './etl.service';

@Module({
  controllers: [EtlController],
  providers: [EtlService],
})
export class EtlModule {}
```

(`RedisModule` is `@Global()` so `RedisService` injects without an import.)

- [ ] **Step 9: Wire module + env example**

In `apps/api/src/app.module.ts`: add `import { EtlModule } from './modules/etl/etl.module';` and add `EtlModule,` to `imports` after `ParseHistoryModule`.

In `apps/api/.env.example`, append:

```
# --- ETL dashboard (admin) ---
# Bucket that presigned upload URLs target (prod value set by Terraform).
ETL_S3_BUCKET=
# Trigger Lambda the API invokes for run actions (prod value set by Terraform).
ETL_TRIGGER_LAMBDA_NAME=
# Master guardrail: false (default) makes ALL /api/etl POST endpoints return 403.
# Set true ONLY in the deployed environment (Terraform does this).
ETL_ACTIONS_ENABLED=false
# ECS cluster name for DescribeTasks run-status polling.
ECS_CLUSTER=
```

- [ ] **Step 10: Run tests to verify they pass**

Run: `pnpm --filter @ppcrv/api -- exec jest src/modules/etl --coverage=false`
Expected: PASS (all suites green).

- [ ] **Step 11: Write controller test**

Create `apps/api/src/modules/etl/__tests__/etl.controller.spec.ts`:

```ts
import { Test, TestingModule } from '@nestjs/testing';
import { EtlController } from '../etl.controller';
import { EtlService } from '../etl.service';

describe('EtlController', () => {
  let controller: EtlController;
  let service: jest.Mocked<Pick<EtlService, 'getCapabilities' | 'getUploadUrl' | 'runJob' | 'getJobStatus'>>;

  beforeEach(async () => {
    service = {
      getCapabilities: jest.fn(),
      getUploadUrl: jest.fn(),
      runJob: jest.fn(),
      getJobStatus: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EtlController],
      providers: [{ provide: EtlService, useValue: service }],
    }).compile();

    controller = module.get<EtlController>(EtlController);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('capabilities delegates to service', () => {
    const caps = { uploadsEnabled: true, runsEnabled: true };
    service.getCapabilities.mockReturnValue(caps);
    expect(controller.getCapabilities()).toEqual(caps);
  });

  it('upload-url delegates with dto', async () => {
    const res = { url: 'https://x', key: 'ref/parties.csv', expiresIn: 900 };
    service.getUploadUrl.mockResolvedValue(res);
    expect(await controller.getUploadUrl({ file: 'parties', target: 'ref' })).toEqual(res);
    expect(service.getUploadUrl).toHaveBeenCalledWith({ file: 'parties', target: 'ref' });
  });

  it('run delegates with dto', async () => {
    const res = { jobId: 'j1', jobType: 'aggregate' as const, taskArn: 'arn:t' };
    service.runJob.mockResolvedValue(res);
    expect(await controller.runJob({ jobType: 'aggregate' })).toEqual(res);
  });

  it('status passes jobId through (undefined when absent)', async () => {
    service.getJobStatus.mockResolvedValue({ jobId: 'j1' } as any);
    await controller.getJobStatus('j1');
    expect(service.getJobStatus).toHaveBeenCalledWith('j1');
    await controller.getJobStatus(undefined);
    expect(service.getJobStatus).toHaveBeenCalledWith(undefined);
  });
});
```

- [ ] **Step 12: Run full API test suite**

Run: `pnpm --filter @ppcrv/api test`
Expected: PASS (new suites pass; existing suites unaffected).

- [ ] **Step 13: Lint + commit**

Run: `pnpm --filter @ppcrv/api -- exec tsc --noEmit -p tsconfig.json`

```bash
git add apps/api/package.json pnpm-lock.yaml apps/api/src/modules/etl apps/api/src/modules/redis/redis.service.ts apps/api/src/app.module.ts apps/api/.env.example
git commit -m "feat(api): ETL admin module — presigned uploads, manual run trigger, run status"
```

---

### Task 2: API — make `/api/parse-history` admin-only (keep `/api/last-updated` public)

**Files:**
- Modify: `apps/api/src/modules/parse-history/parse-history.controller.ts`
- Test: `apps/api/src/modules/parse-history/__tests__/parse-history.controller.spec.ts`

**Interfaces:**
- Consumes: `@Roles(UserRole.ADMIN)`, `@Public()` decorators (existing).
- Produces: `GET /api/parse-history` requires ADMIN (web Task 8 consumes); `GET /api/last-updated` stays `@Public()` (results/analytics pages consume it).

- [ ] **Step 1: Update the controller spec first (failing test)**

In `parse-history.controller.spec.ts`, add after the imports:

```ts
import { Reflector } from '@nestjs/core';
import { PUBLIC_KEY, ROLES_KEY } from '../../auth/jwt-auth.guard';
```

(Verify the metadata key exports in `src/modules/auth/jwt-auth.guard.ts` — if the constants are not exported, import `Reflector` only and read metadata via the string keys used there, e.g. `'isPublic'` / `'roles'`.)

Add this test inside `describe('ParseHistoryController')`:

```ts
  describe('route metadata', () => {
    it('parse-history requires ADMIN; last-updated is public', () => {
      const reflector = new Reflector();
      const handler = ParseHistoryController.prototype.getHistory;
      const lastUpdated = ParseHistoryController.prototype.getLastUpdated;

      expect(reflector.get('roles', handler)).toEqual(['ADMIN']);
      expect(reflector.get('isPublic', lastUpdated)).toBe(true);
    });
  });
```

Run: `pnpm --filter @ppcrv/api -- exec jest src/modules/parse-history --coverage=false`
Expected: FAIL — metadata `roles` missing (controller is currently class-level `@Public()`).

- [ ] **Step 2: Implement the gating**

Replace `parse-history.controller.ts` contents:

```ts
import { Controller, Get, Query } from '@nestjs/common';
import { ParseHistoryService, LastUpdated, ParseRecord } from './parse-history.service';
import { Public } from '../auth/public.decorator';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../auth/auth.types';

@Controller('api')
export class ParseHistoryController {
  constructor(private readonly parseHistory: ParseHistoryService) {}

  // Consumed by public results/analytics pages — stays public.
  @Public()
  @Get('last-updated')
  async getLastUpdated(): Promise<LastUpdated | null> {
    return this.parseHistory.getLatestParse();
  }

  // ETL dashboard monitoring — admin only.
  @Roles(UserRole.ADMIN)
  @Get('parse-history')
  async getHistory(@Query('limit') limit?: string): Promise<ParseRecord[]> {
    const parsedLimit = Number.parseInt(limit || '20', 10);
    return this.parseHistory.getHistory(Number.isNaN(parsedLimit) ? 20 : parsedLimit);
  }
}
```

If the metadata-key assertion names from Step 1 don't match the guard implementation, align the test's string keys with what `jwt-auth.guard.ts` actually uses (`SetMetadata` keys) rather than changing the guard.

- [ ] **Step 3: Run tests**

Run: `pnpm --filter @ppcrv/api test`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/modules/parse-history
git commit -m "feat(api): gate /api/parse-history to ADMIN; keep /api/last-updated public"
```

---

### Task 3: ETL Lambda — manual invocation mode (`job_type: aggregate | ref_load`)

**Files:**
- Modify: `apps/etl/lambda/index.py`
- Test: `apps/etl/tests/test_lambda_trigger.py`

**Interfaces:**
- Consumes: env `ECS_REF_TASK_DEFINITION_ARN` (new, wired in Task 6), existing `ECS_CLUSTER`, `ECS_SUBNETS`, `ECS_SG`, `S3_BUCKET`, `REDIS_URL`, `SNS_TOPIC_ARN`.
- Produces: manual Lambda payload `{ "job_type": "aggregate" | "ref_load" }` → response `{ status: "ok", job_id, job_type, task_arn }` (consumed by API Task 1 `runJob`). Audit records in Redis list `etl:jobs` now carry `job_type`, `status: "RUNNING"`, `task_arn` (consumed by API `getJobStatus`). Phase-hash writing is done by the ETL task itself (Task 4), NOT the Lambda.

- [ ] **Step 1: Write failing tests**

In `apps/etl/tests/test_lambda_trigger.py`, extend the `base_env` fixture (add one line):

```python
    monkeypatch.setenv("ECS_REF_TASK_DEFINITION_ARN", "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-load-ref:1")
```

Append at end of file:

```python
def test_manual_aggregate_runs_etl_task(base_env):
    _reset_all()
    S3_CLIENT.head_object.side_effect = None

    result = index.handler({"job_type": "aggregate"}, None)

    assert result["status"] == "ok"
    assert result["job_type"] == "aggregate"
    assert result["task_arn"]
    kwargs = ECS_CLIENT.run_task.call_args.kwargs
    assert kwargs["taskDefinition"] == "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-etl:1"
    env_pairs = kwargs["overrides"]["containerOverrides"][0]["environment"]
    env_map = {p["name"]: p["value"] for p in env_pairs}
    assert env_map["RESULTS_KEY"] == "uploads/results.csv"
    assert env_map["PRECINCTS_KEY"] == "uploads/precincts.csv"
    assert "JOB_ID" in env_map
    record = json.loads(REDIS_CLIENT.lpush.call_args.args[1])
    assert record["job_type"] == "aggregate"
    assert record["status"] == "RUNNING"
    assert record["task_arn"] == result["task_arn"]
    lock_key = REDIS_CLIENT.set.call_args.args[0]
    assert lock_key == "etl:trigger:lock:aggregate"


def test_manual_ref_load_runs_load_ref_task(base_env):
    _reset_all()

    result = index.handler({"job_type": "ref_load"}, None)

    assert result["status"] == "ok"
    assert result["job_type"] == "ref_load"
    kwargs = ECS_CLIENT.run_task.call_args.kwargs
    assert kwargs["taskDefinition"] == "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-load-ref:1"
    assert kwargs["overrides"]["containerOverrides"][0]["environment"] == []
    lock_key = REDIS_CLIENT.set.call_args.args[0]
    assert lock_key == "etl:trigger:lock:ref_load"


def test_manual_skips_when_lock_held(base_env):
    _reset_all()
    REDIS_CLIENT.set.return_value = False

    result = index.handler({"job_type": "aggregate"}, None)

    assert result["status"] == "skipped"
    assert result["reason"] == "lock-held"
    ECS_CLIENT.run_task.assert_not_called()


def test_manual_invalid_job_type_no_op(base_env):
    _reset_all()

    result = index.handler({"job_type": "bogus"}, None)

    assert result["status"] == "no-op"
    ECS_CLIENT.run_task.assert_not_called()


def test_manual_publishes_sns_on_runtask_failure(base_env):
    _reset_all()
    ECS_CLIENT.run_task.side_effect = RuntimeError("capacity")

    with pytest.raises(RuntimeError):
        index.handler({"job_type": "ref_load"}, None)

    SNS_CLIENT.publish.assert_called_once()
```

Add `import json` at the top imports if not already present.

Run: `cd apps/etl && python3 -m pytest tests/test_lambda_trigger.py -v -k manual`
Expected: FAIL — `AttributeError: module 'index' has no attribute ...` / status mismatch (manual mode not implemented).

- [ ] **Step 2: Implement manual mode in `lambda/index.py`**

Add after the existing constants (line ~30):

```python
RESULTS_KEY = "uploads/results.csv"
PRECINCTS_KEY = "uploads/precincts.csv"
LOCK_KEY = "etl:trigger:lock"
LOCK_TTL_SECONDS = 300
JOBS_LIST_KEY = "etl:jobs"
DEFAULT_REGION = "ap-southeast-1"

REF_LOCK_KEY_PREFIX = "etl:trigger:lock:"
```

Add after `_run_task_kwargs`:

```python
def _network_config() -> dict:
    subnets = [s for s in _env("ECS_SUBNETS").split(",") if s]
    return {
        "subnets": subnets,
        "securityGroups": [_env("ECS_SG")],
        "assignPublicIp": "DISABLED",
    }


def _manual_job_specs(job_type: str) -> tuple[str, str, list, str]:
    """Return (task_def_env_name, container_name, env_overrides, lock_key)."""
    if job_type == "aggregate":
        return (
            "ECS_TASK_DEFINITION_ARN",
            "etl",
            [
                {"name": "RESULTS_KEY", "value": RESULTS_KEY},
                {"name": "PRECINCTS_KEY", "value": PRECINCTS_KEY},
                {"name": "JOB_ID", "value": "{job_id}"},
            ],
            REF_LOCK_KEY_PREFIX + job_type,
        )
    if job_type == "ref_load":
        return ("ECS_REF_TASK_DEFINITION_ARN", "load-ref", [], REF_LOCK_KEY_PREFIX + job_type)
    return ("", "", [], "")


def _run_manual_job(job_type: str, job_id: str) -> dict:
    task_def_env, container_name, env_overrides, lock_key = _manual_job_specs(job_type)
    if not task_def_env:
        return {"status": "no-op", "reason": "unknown-job-type", "job_id": job_id,
                "job_type": job_type}

    task_def_arn = _env(task_def_env)
    if not task_def_arn:
        _publish_failure(RuntimeError(f"{task_def_env} not configured"), job_id)
        raise RuntimeError(f"{task_def_env} not configured")

    redis_client = None
    try:
        redis_client = _connect_redis()
        if not _acquire_lock(redis_client, job_id, key=lock_key):
            return {"status": "skipped", "reason": "lock-held", "job_id": job_id,
                    "job_type": job_type}
    except Exception as exc:
        logger.warning("Redis unavailable (%r); proceeding WITHOUT lock", exc)
        redis_client = None

    resolved_env = [
        {"name": p["name"], "value": p["value"].replace("{job_id}", job_id)}
        if "{job_id}" in p["value"] else p
        for p in env_overrides
    ]

    try:
        ecs = _make_ecs_client()
        response = ecs.run_task(
            cluster=_env("ECS_CLUSTER"),
            taskDefinition=task_def_arn,
            launchType="FARGATE",
            networkConfiguration={"awsvpcConfiguration": _network_config()},
            overrides={
                "containerOverrides": [
                    {"name": container_name, "environment": resolved_env}
                ]
            },
        )
        failures = response.get("failures") or []
        if failures:
            raise RuntimeError(f"ecs:RunTask reported failures: {json.dumps(failures)}")
        tasks = response.get("tasks") or []
        task_arn = tasks[0]["taskArn"] if tasks else ""
    except Exception as exc:
        _publish_failure(exc, job_id)
        raise

    job_record = {
        "job_id": job_id,
        "job_type": job_type,
        "status": "RUNNING",
        "bucket": _env("S3_BUCKET"),
        "task_arn": task_arn,
        "triggered_at": int(time.time()),
    }
    if redis_client is not None:
        try:
            _record_job(redis_client, job_record)
        except Exception as exc:
            logger.warning("LPUSH audit failed (%r); continuing", exc)

    return {"status": "ok", "job_id": job_id, "job_type": job_type, "task_arn": task_arn}
```

Change `_acquire_lock` to accept an optional key (backward compatible with the S3 path):

```python
def _acquire_lock(redis_client, job_id: str, key: str = LOCK_KEY) -> bool:
    # SET <key> <value> NX EX <ttl> -> True if acquired, None if held.
    return bool(redis_client.set(key, job_id, nx=True, ex=LOCK_TTL_SECONDS))
```

Add `import json` is already present. At the top of `handler`, before the S3-event logic, add:

```python
    job_type = event.get("job_type") if isinstance(event, dict) else None
    if job_type:
        return _run_manual_job(str(job_type), job_id)
```

- [ ] **Step 3: Run the full lambda test file**

Run: `cd apps/etl && python3 -m pytest tests/test_lambda_trigger.py -v`
Expected: PASS — new manual-mode tests AND all existing S3-event tests (backward compatible).

- [ ] **Step 4: Commit**

```bash
git add apps/etl/lambda/index.py apps/etl/tests/test_lambda_trigger.py
git commit -m "feat(etl): Lambda manual invoke mode (aggregate / ref_load) with per-type Redis dedup lock"
```

---

### Task 4: ETL orchestrator — Redis phase reporting, contest-names regeneration, FAILED parse_history row

**Files:**
- Modify: `apps/etl/scripts/run_etl_job.py`
- Test: `apps/etl/tests/test_run_etl_job.py`

**Interfaces:**
- Consumes: env `CONTEST_CSV_KEY` (replaces `CONTEST_NAMES_KEY`, default `ref/contest.csv`); existing PG env (`PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`); `JOB_ID`, `REDIS_URL`.
- Produces: Redis hash `etl:job:<JOB_ID>` with fields `phase`, `detail`, `updated_at`, `history` (JSON array of `{phase, detail, updatedAt}`) — consumed by API `getJobStatus` (Task 1). Phase names in order: `download`, `aggregate`, `sync_s3`, `publish_efs`, `seed_redis`, `done`, `failed`. Also inserts a `parse_history` row with `status='FAILED'` on uncaught failure (read by `/api/parse-history`).

- [ ] **Step 1: Write failing tests**

In `apps/etl/tests/test_run_etl_job.py`, add a redis stub next to the boto3 stub (after `BOTO3_STUB, S3_CLIENT, SNS_CLIENT = _install_boto3_stub()`):

```python
def _install_redis_stub() -> tuple[types.ModuleType, MagicMock]:
    redis_stub = types.ModuleType("redis")
    redis_client = MagicMock(name="redis_client")
    redis_stub.Redis = MagicMock(name="Redis")
    redis_stub.Redis.from_url.return_value = redis_client
    sys.modules["redis"] = redis_stub
    return redis_stub, redis_client


REDIS_STUB, REDIS_CLIENT = _install_redis_stub()


def _install_psycopg2_stub() -> MagicMock:
    pg_mod = types.ModuleType("psycopg2")
    pg_conn = MagicMock(name="pg_conn")
    pg_mod.connect = MagicMock(return_value=pg_conn)
    sys.modules["psycopg2"] = pg_mod
    return pg_conn


PG_CONN = _install_psycopg2_stub()
```

Append at end of file:

```python
class TestGenerateContestNames:
    def test_writes_code_to_name_map(self, tmp_path):
        src = tmp_path / "contest.csv"
        src.write_text(
            'CONTEST_CODE,CONTEST_NAME\n'
            '0000000001,"President"\n'
            '0000000002,"Vice-President, Philippines"\n'
        )
        dest = tmp_path / "contest-names.json"

        run_etl_job.generate_contest_names(src, dest)

        import json
        assert json.loads(dest.read_text()) == {
            "0000000001": "President",
            "0000000002": "Vice-President, Philippines",
        }


class TestPhaseReporter:
    def test_reports_phase_and_history(self):
        REDIS_CLIENT.reset_mock()
        REDIS_CLIENT.hget.return_value = None

        reporter = run_etl_job.PhaseReporter("redis://red-ish:6379", "job-1")
        reporter.report("download", "")
        reporter.report("aggregate", "started")

        first_call = REDIS_CLIENT.hset.call_args_list[0]
        mapping = first_call.kwargs["mapping"]
        assert mapping["phase"] == "download"
        assert mapping["history"] == json.dumps(
            [{"phase": "download", "detail": "", "updatedAt": mapping["updated_at"]}]
        )
        REDIS_CLIENT.expire.assert_called_with("etl:job:job-1", 86400)

    def test_redis_failure_never_raises(self):
        REDIS_CLIENT.reset_mock()
        REDIS_CLIENT.hset.side_effect = RuntimeError("redis down")

        reporter = run_etl_job.PhaseReporter("redis://red-ish:6379", "job-2")
        reporter.report("aggregate")  # must not raise


class TestFailedParseHistory:
    def test_inserts_failed_row(self, monkeypatch):
        REDIS_CLIENT.reset_mock()
        PG_CONN.reset_mock()
        PG_CONN.cursor.return_value.__enter__.return_value.execute.assert_not_called()

        run_etl_job._insert_failed_parse_history(
            {"results_key": "uploads/results.csv", "etl_version": "1"},
            RuntimeError("boom"),
        )

        sql = PG_CONN.cursor.return_value.__enter__.return_value.execute.call_args.args[0]
        assert "INSERT INTO parse_history" in sql
        params = PG_CONN.cursor.return_value.__enter__.return_value.execute.call_args.args[1]
        assert params[0] == "uploads/results.csv"
        assert params[3] == "FAILED"
        assert "boom" in params[4]
        PG_CONN.commit.assert_called_once()

    def test_pg_failure_never_raises(self):
        PG_CONN.reset_mock()
        PG_CONN.cursor.side_effect = RuntimeError("pg down")

        run_etl_job._insert_failed_parse_history(
            {"results_key": "uploads/results.csv", "etl_version": "1"},
            RuntimeError("boom"),
        )
```

Add `import json` to the test file imports. Add `run_etl_job._REPORTER = None` reset in a fixture if needed so `main()`-level tests are unaffected.

Run: `cd apps/etl && python3 -m pytest tests/test_run_etl_job.py -v -k "GenerateContestNames or PhaseReporter or FailedParseHistory"`
Expected: FAIL — attributes don't exist yet.

- [ ] **Step 2: Implement in `run_etl_job.py`**

a) Add to imports (top): `import csv` and `import json`.

b) In `get_config()`, replace the `contest_names_key` entry:

```python
        "contest_csv_key": os.environ.get("CONTEST_CSV_KEY", "ref/contest.csv"),
```

c) Replace `download_inputs` contest target:

```python
        (contest_key, "/tmp/contest.csv"),
```

(and rename the parameter `contest_key` → `contest_csv_key` in the signature and call site.)

d) Add after `download_inputs`:

```python
def generate_contest_names(src_csv: Path, dest_json: Path) -> int:
    """Regenerate contest-names.json from ref/contest.csv (same CONTEST_CODE →
    CONTEST_NAME map as scripts/generate-contest-names.mjs) so the dashboard's
    contest.csv upload is the single source of truth — no separate
    contest-names.json upload step."""
    names: dict[str, str] = {}
    with open(src_csv, newline="") as f:
        for row in csv.DictReader(f):
            code = (row.get("CONTEST_CODE") or "").strip()
            name = (row.get("CONTEST_NAME") or "").strip()
            if code and name:
                names[code] = name
    dest_json.write_text(json.dumps(names, indent=2))
    _log(f"Generated {len(names)} contest names -> {dest_json}")
    return len(names)


class PhaseReporter:
    """Best-effort phase progress reporter. Writes the Redis hash
    etl:job:<JOB_ID> (phase, detail, updated_at, history JSON array) — read by
    the API's GET /api/etl/status for the dashboard phase stepper. Redis
    failures are logged and swallowed: progress reporting must never break the
    pipeline."""

    def __init__(self, redis_url: str, job_id: str) -> None:
        import redis

        self._job_key = f"etl:job:{job_id}"
        self._redis = redis.Redis.from_url(redis_url, decode_responses=True)

    def report(self, phase: str, detail: str = "") -> None:
        try:
            updated_at = int(time.time())
            raw_history = self._redis.hget(self._job_key, "history")
            history = json.loads(raw_history) if raw_history else []
            history.append({"phase": phase, "detail": detail, "updatedAt": updated_at})
            self._redis.hset(
                self._job_key,
                mapping={
                    "phase": phase,
                    "detail": detail,
                    "updated_at": updated_at,
                    "history": json.dumps(history),
                },
            )
            self._redis.expire(self._job_key, 86400)
        except Exception as exc:
            _log(f"WARNING: phase report failed ({phase}): {exc!r}")


_REPORTER: PhaseReporter | None = None


def _report_phase(phase: str, detail: str = "") -> None:
    if _REPORTER is not None:
        _REPORTER.report(phase, detail)


def _insert_failed_parse_history(cfg: dict, exc: BaseException) -> None:
    """Best-effort FAILED row in parse_history so the dashboard history shows
    failed runs (previously failures only reached SNS)."""
    try:
        import psycopg2

        conn = psycopg2.connect("")  # uses PG* env vars incl. PGPASSWORD
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO parse_history (filename, sha256_hash, csv_row_count, status, error_message, etl_version) "
                "VALUES (%s, %s, %s, %s, %s, %s)",
                (
                    cfg["results_key"],
                    "-",
                    None,
                    "FAILED",
                    repr(exc)[:5000],
                    int(cfg["etl_version"]) if str(cfg.get("etl_version", "")).strip().isdigit() else None,
                ),
            )
        conn.commit()
        conn.close()
        _log("Recorded FAILED row in parse_history")
    except Exception as pg_exc:
        _log(f"WARNING: could not record FAILED parse_history row: {pg_exc!r}")
```

e) Wire phases in `main()`. In the `try:` block (line ~312):

```python
        global _REPORTER
        _REPORTER = PhaseReporter(cfg["redis_url"], cfg["job_id"])
        _report_phase("download")
        download_inputs(...)
        generate_contest_names(Path("/tmp/contest.csv"), Path("/tmp/contest-names.json"))
        ...
        _report_phase("aggregate")
        result = aggregate_all_levels(...)
        ...
        if cloud_mode:
            _report_phase("sync_s3")
            s3_count = _aws_s3_sync(...)
            _report_phase("publish_efs")
            new_version_dir = ...
            _aws_s3_sync(...)
            _atomic_activate_version(...)
            _report_phase("seed_redis")
            seed_env = build_seed_env(cfg)
            ...
            run_seed(seed_env)
            ...
        else:
            _report_phase("sync_s3")
            s3_count = sync_parquet_to_s3(...)
            _report_phase("seed_redis")
            run_seed(build_seed_env(cfg))

        _report_phase("done")
        _log("=== ETL job SUCCESS ===")
```

f) In the `except BaseException as exc:` block, before `publish_failure`:

```python
        _report_phase("failed", repr(exc)[:500])
        _insert_failed_parse_history(cfg, exc)
```

- [ ] **Step 3: Run tests**

Run: `cd apps/etl && python3 -m pytest tests/test_run_etl_job.py -v`
Expected: PASS — new tests pass AND all existing orchestrator tests still pass (they may need the `_REPORTER` global reset if they call `main()`; fix by adding `run_etl_job._REPORTER = None` in their fixture if failures appear).

- [ ] **Step 4: Commit**

```bash
git add apps/etl/scripts/run_etl_job.py apps/etl/tests/test_run_etl_job.py
git commit -m "feat(etl): orchestrator phase reporting to Redis, contest-names regeneration, FAILED parse_history row"
```

---

### Task 5: Terraform — remove S3 auto-trigger, wire load-ref to Lambda, grant API ETL permissions

**Files:**
- Modify: `infra/terraform/modules/etl-trigger/main.tf` (+ `variables.tf`)
- Modify: `infra/terraform/modules/fargate-etl/main.tf` (env rename)
- Modify: `infra/terraform/modules/fargate-api/main.tf` (+ `variables.tf`)
- Modify: `infra/terraform/main.tf` (root wiring)

**Interfaces:**
- Produces: API task env `ETL_S3_BUCKET`, `ETL_TRIGGER_LAMBDA_NAME`, `ETL_ACTIONS_ENABLED=true`, `ECS_CLUSTER`, `AWS_REGION`; Lambda env `ECS_REF_TASK_DEFINITION_ARN`; `fargate-etl` env `CONTEST_CSV_KEY=ref/contest.csv` (replaces `CONTEST_NAMES_KEY`).

- [ ] **Step 1: `etl-trigger` module — remove S3 notification, add load-ref**

In `infra/terraform/modules/etl-trigger/main.tf`:

a) DELETE the `aws_lambda_permission "allow_s3"` resource and the `aws_s3_bucket_notification "this"` resource (lines ~241-261).

b) Extend the `data "aws_iam_policy_document" "ecs_run_task"` — add the load-ref task def to RunTask resources and both load-ref roles to PassRole:

```hcl
data "aws_iam_policy_document" "ecs_run_task" {
  statement {
    sid    = "RunTask"
    effect = "Allow"
    actions = [
      "ecs:RunTask",
    ]
    resources = [
      var.ecs_task_definition_arn,
      var.ref_task_definition_arn,
    ]
  }

  statement {
    sid    = "PassRole"
    effect = "Allow"
    actions = [
      "iam:PassRole",
    ]
    resources = [
      var.etl_exec_role_arn,
      var.etl_task_role_arn,
      var.ref_exec_role_arn,
      var.ref_task_role_arn,
    ]
  }
}
```

c) Add `ECS_REF_TASK_DEFINITION_ARN` to the Lambda environment variables block:

```hcl
      ECS_REF_TASK_DEFINITION_ARN = var.ref_task_definition_arn
```

d) In `infra/terraform/modules/etl-trigger/variables.tf`, add:

```hcl
variable "ref_task_definition_arn" {
  description = "load-ref Fargate task definition ARN (manual ref_load RunTask target)"
  type        = string
}

variable "ref_exec_role_arn" {
  description = "load-ref execution role ARN (iam:PassRole target)"
  type        = string
}

variable "ref_task_role_arn" {
  description = "load-ref task role ARN (iam:PassRole target)"
  type        = string
}
```

- [ ] **Step 2: `fargate-etl` module — contest CSV env**

In `infra/terraform/modules/fargate-etl/main.tf`, replace in the etl container `environment`:

```hcl
        { name = "CONTEST_NAMES_KEY", value = "ref/contest-names.json" },
```

with:

```hcl
        # The orchestrator regenerates /tmp/contest-names.json from this CSV
        # (run_etl_job.py generate_contest_names) — contest.csv is the single
        # upload source for contest names.
        { name = "CONTEST_CSV_KEY", value = "ref/contest.csv" },
```

- [ ] **Step 3: `fargate-api` module — task role permissions + env**

In `infra/terraform/modules/fargate-api/main.tf`, add after the `api_task_efs_read` policy:

```hcl
# ------------------------------------------------------------------
# ETL dashboard (admin page): presign uploads into the ETL bucket,
# invoke the trigger Lambda (manual runs), and DescribeTasks for run
# status. Scoped to the exact ETL bucket / Lambda / cluster.
# ------------------------------------------------------------------
data "aws_iam_policy_document" "api_task_etl" {
  statement {
    sid       = "EtlUploadPresign"
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = ["${var.etl_bucket_arn}/uploads/*", "${var.etl_bucket_arn}/ref/*"]
  }

  statement {
    sid       = "InvokeEtlTrigger"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [var.etl_trigger_lambda_arn]
  }

  statement {
    sid       = "DescribeEtlTasks"
    effect    = "Allow"
    actions   = ["ecs:DescribeTasks"]
    resources = [var.ecs_cluster_arn]
  }
}

resource "aws_iam_role_policy" "api_task_etl" {
  name   = "etl-dashboard"
  role   = aws_iam_role.api_task.id
  policy = data.aws_iam_policy_document.api_task_etl.json
}
```

Add to the api container `environment` list (after `CONTEST_NAMES_PATH`):

```hcl
            # ETL dashboard (admin) — see modules/etl-trigger manual mode.
            { name = "ETL_S3_BUCKET", value = var.etl_bucket_name },
            { name = "ETL_TRIGGER_LAMBDA_NAME", value = var.etl_trigger_lambda_name },
            { name = "ETL_ACTIONS_ENABLED", value = "true" },
            { name = "ECS_CLUSTER", value = var.cluster_name },
            { name = "AWS_REGION", value = var.region },
```

In `infra/terraform/modules/fargate-api/variables.tf`, add:

```hcl
variable "etl_bucket_name" {
  description = "ETL S3 bucket name (presigned upload target)"
  type        = string
}

variable "etl_bucket_arn" {
  description = "ETL S3 bucket ARN (presign PutObject policy scope)"
  type        = string
}

variable "etl_trigger_lambda_arn" {
  description = "etl-trigger Lambda ARN (lambda:InvokeFunction scope)"
  type        = string
}

variable "etl_trigger_lambda_name" {
  description = "etl-trigger Lambda function name (API env ETL_TRIGGER_LAMBDA_NAME)"
  type        = string
}

variable "ecs_cluster_arn" {
  description = "ECS cluster ARN (ecs:DescribeTasks scope)"
  type        = string
}
```

- [ ] **Step 4: Root wiring**

In `infra/terraform/main.tf`:

a) In `module "fargate_api"` add (e.g. after `redis_endpoint`):

```hcl
  etl_bucket_name         = module.etl_storage.bucket_name
  etl_bucket_arn          = module.etl_storage.bucket_arn
  etl_trigger_lambda_arn  = module.etl_trigger.function_arn
  etl_trigger_lambda_name = module.etl_trigger.function_name
  ecs_cluster_arn         = "arn:aws:ecs:${var.region}:${local.account_id}:cluster/${module.fargate_api.ecs_cluster_name}"
```

b) In `module "etl_trigger"` add:

```hcl
  ref_task_definition_arn = module.load_ref_task.task_definition_arn
  ref_exec_role_arn       = module.load_ref_task.exec_role_arn
  ref_task_role_arn       = module.load_ref_task.task_role_arn
```

and add `module.load_ref_task` to its `depends_on`.

- [ ] **Step 5: Validate terraform**

Run: `cd infra/terraform && terraform fmt -recursive && terraform validate`
Expected: `Success! The configuration is valid.`

NOTE: `module.etl_trigger.function_arn` referenced by `fargate_api` creates a module dependency graph edge but not a cycle (etl_trigger does not depend on fargate_api's task def). If `terraform validate` reports a cycle, restructure by passing the Lambda name/ARN via a `data "aws_lambda_function"` lookup inside `fargate-api` instead — do not reorder modules.

- [ ] **Step 6: Commit**

```bash
git add infra/terraform
git commit -m "feat(infra): manual ETL triggers — remove S3 notification, Lambda+API IAM, contest CSV env"
```

---

### Task 6: Web — API client extensions + S3 upload helper

**Files:**
- Modify: `apps/web/src/lib/api.ts`
- Create: `apps/web/src/lib/s3-upload.ts`

**Interfaces:**
- Consumes: API routes from Task 1/2 (response shapes match `etl.types.ts`).
- Produces: typed functions used by the dashboard page (Task 8): `getEtlCapabilities()`, `getEtlUploadUrl(file, target)`, `runEtlJob(jobType)`, `getEtlStatus(jobId?)`, `getParseHistory(limit?)`, `uploadFileToS3(url, file, onProgress)`.

- [ ] **Step 1: Extend `lib/api.ts`**

Append to `apps/web/src/lib/api.ts`:

```ts
// --- ETL dashboard types (kept in sync with apps/api etl.types.ts) ---

export type EtlUploadFile =
  | 'results'
  | 'precincts'
  | 'candidates'
  | 'parties'
  | 'contest';

export type EtlUploadTarget = 'uploads' | 'ref';

export type EtlJobType = 'aggregate' | 'ref_load';

export interface EtlCapabilities {
  uploadsEnabled: boolean;
  runsEnabled: boolean;
}

export interface EtlUploadUrlResponse {
  url: string;
  key: string;
  expiresIn: number;
}

export interface EtlRunJobResponse {
  jobId: string;
  jobType: EtlJobType;
  taskArn: string;
}

export interface EtlPhaseEvent {
  phase: string;
  detail: string;
  updatedAt: number;
}

export interface EtlJobStatus {
  jobId: string;
  jobType: EtlJobType;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  phase: string | null;
  phaseHistory: EtlPhaseEvent[];
  ecsState: string | null;
  stopCode: string | null;
  exitCode: number | null;
  taskArn: string | null;
  startedAt: number | null;
  updatedAt: number | null;
}

export interface EtlParseRecord {
  id: number;
  filename: string;
  sha256_hash: string;
  csv_row_count: number | null;
  parsed_at: string;
  status: string;
  error_message: string | null;
  etl_version: number | null;
}

export async function getEtlCapabilities(): Promise<EtlCapabilities> {
  return apiJson<EtlCapabilities>('/etl/capabilities');
}

export async function getEtlUploadUrl(
  file: EtlUploadFile,
  target: EtlUploadTarget,
): Promise<EtlUploadUrlResponse> {
  return apiJson<EtlUploadUrlResponse>('/etl/upload-url', {
    method: 'POST',
    body: JSON.stringify({ file, target }),
  });
}

export async function runEtlJob(jobType: EtlJobType): Promise<EtlRunJobResponse> {
  return apiJson<EtlRunJobResponse>('/etl/run', {
    method: 'POST',
    body: JSON.stringify({ jobType }),
  });
}

export async function getEtlStatus(jobId?: string): Promise<EtlJobStatus> {
  const qs = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
  return apiJson<EtlJobStatus>(`/etl/status${qs}`);
}

export async function getParseHistory(limit = 50): Promise<EtlParseRecord[]> {
  return apiJson<EtlParseRecord[]>(`/parse-history?limit=${encodeURIComponent(limit)}`);
}
```

- [ ] **Step 2: Create `lib/s3-upload.ts`**

```ts
import { ApiError } from './api';

export type UploadProgressHandler = (percent: number) => void;

/**
 * PUT a file straight to S3 with a presigned URL, reporting upload progress.
 * XHR (not fetch) is required for upload progress events.
 */
export function uploadFileToS3(
  url: string,
  file: File,
  onProgress: UploadProgressHandler,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'text/csv');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
      } else {
        reject(new ApiError(`Upload failed (HTTP ${xhr.status})`, xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError('Upload failed (network error)', 0));
    xhr.send(file);
  });
}
```

- [ ] **Step 3: Verify build**

Run: `pnpm --filter @ppcrv/web -- exec tsc --noEmit`
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/lib/api.ts apps/web/src/lib/s3-upload.ts
git commit -m "feat(web): ETL dashboard API client + presigned S3 upload helper"
```

---

### Task 7: Web — middleware gating + header nav link

**Files:**
- Modify: `apps/web/src/middleware.ts`
- Modify: `apps/web/src/app/(main)/app-header.tsx`

**Interfaces:**
- Consumes: existing `PROTECTED` list + admin-gate branch structure (middleware.ts:3, 60-68) and the nav link list in `app-header.tsx` (lines 20-34).

- [ ] **Step 1: Middleware**

In `src/middleware.ts`:

a) Add to `PROTECTED`:

```ts
const PROTECTED = ['/validate', '/compare', '/user-management', '/qr-scanner', '/etl-dashboard'];
```

b) Add to the admin-gate branch (condition #3, alongside `/user-management`):

```ts
  const ADMIN_ONLY = ['/user-management', '/etl-dashboard'];
  const isAdminOnly = ADMIN_ONLY.some(
    (p) => pathname === p || pathname.startsWith(p + '/'),
  );
  if (isAdminOnly && authenticated && session?.role !== 'ADMIN') {
    const res = NextResponse.redirect(new URL(VOLUNTEER_HOME, req.url));
    res.headers.set('Cache-Control', NO_STORE);
    return res;
  }
```

(replacing the existing `pathname === ADMIN_PATH` check; keep `ADMIN_PATH` for the login redirect + volunteer-tools bounce which stay unchanged).

c) Add `'/etl-dashboard'` to the `config.matcher` array.

- [ ] **Step 2: Header nav link**

In `app-header.tsx`, in the nav-links list, extend the admin entries (line ~33):

```ts
    ...(isAdmin
      ? [
          { href: '/user-management', label: 'User Management' },
          { href: '/etl-dashboard', label: 'ETL Dashboard' },
        ]
      : []),
```

(Adjust to the exact existing ternary shape at that line — keep it a single ternary, not nested.)

- [ ] **Step 3: Verify**

Run: `pnpm --filter @ppcrv/web -- exec tsc --noEmit && pnpm --filter @ppcrv/web lint`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/middleware.ts "apps/web/src/app/(main)/app-header.tsx"
git commit -m "feat(web): admin-gate /etl-dashboard (middleware) + header nav link"
```

---

### Task 8: Web — `/etl-dashboard` page (history card, upload cards, run status stepper)

**Files:**
- Create: `apps/web/src/app/(main)/etl-dashboard/page.tsx`
- Create: `apps/web/src/app/(main)/etl-dashboard/components/parse-history-card.tsx`
- Create: `apps/web/src/app/(main)/etl-dashboard/components/error-details-modal.tsx`
- Create: `apps/web/src/app/(main)/etl-dashboard/components/upload-section-card.tsx`
- Create: `apps/web/src/app/(main)/etl-dashboard/components/etl-run-status.tsx`
- Create: `apps/web/src/app/(main)/etl-dashboard/components/status-badge.tsx`
- Create: `apps/web/src/app/(main)/etl-dashboard/hooks/use-etl-uploads.ts`

**Interfaces:**
- Consumes: Task 6 client functions; Task 7 gating.
- Produces: route `/etl-dashboard`.

- [ ] **Step 1: `status-badge.tsx`**

```tsx
type BadgeVariant = 'success' | 'failed' | 'running' | 'neutral';

const BADGE_CLASS: Record<BadgeVariant, string> = {
  success: 'bg-statusActiveBg text-statusActiveText',
  failed: 'bg-alert/10 text-alert',
  running: 'bg-primary/10 text-primary',
  neutral: 'bg-zebra text-body',
};

export default function StatusBadge({
  label,
  variant,
}: Readonly<{ label: string; variant: BadgeVariant }>) {
  return (
    <span
      className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${BADGE_CLASS[variant]}`}
    >
      {label}
    </span>
  );
}

export function statusVariant(status: string): BadgeVariant {
  if (status === 'SUCCESS' || status === 'SUCCEEDED') return 'success';
  if (status === 'FAILED') return 'failed';
  if (status === 'RUNNING') return 'running';
  return 'neutral';
}
```

(If Tailwind lacks `alert/10` opacity support for a custom token color, use `bg-scrim` or add the needed token — never a raw hex.)

- [ ] **Step 2: `error-details-modal.tsx`**

```tsx
import { useEffect, useId } from 'react';

export default function ErrorDetailsModal({
  filename,
  parsedAt,
  errorMessage,
  onClose,
}: Readonly<{
  filename: string;
  parsedAt: string;
  errorMessage: string;
  onClose: () => void;
}>) {
  const titleId = useId();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg rounded-card bg-surface p-6 shadow-card"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="text-lg font-bold text-title">
          Error details
        </h2>
        <p className="mt-1 text-sm text-body">
          {filename} — {new Date(parsedAt).toLocaleString()}
        </p>
        <pre className="mt-4 max-h-72 overflow-auto whitespace-pre-wrap rounded-input bg-statBg p-3 text-xs text-title">
          {errorMessage}
        </pre>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-input bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: `parse-history-card.tsx`**

```tsx
'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  getParseHistory,
  type EtlParseRecord,
} from '@/lib/api';
import StatusBadge, { statusVariant } from './status-badge';
import ErrorDetailsModal from './error-details-modal';

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash;
}

export default function ParseHistoryCard({
  refreshSignal,
}: Readonly<{ refreshSignal: number }>) {
  const [rows, setRows] = useState<EtlParseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<EtlParseRecord | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await getParseHistory());
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.message : 'Failed to load parse history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  async function copyHash(hash: string) {
    try {
      await globalThis.navigator.clipboard.writeText(hash);
    } catch {
      // clipboard unavailable (e.g. insecure context) — silently ignore
    }
  }

  return (
    <section className="rounded-card bg-surface p-6 shadow-card">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-xl font-bold text-title">Parse History</h2>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="rounded-input border border-border px-3 py-1.5 text-sm font-semibold text-primary hover:bg-zebra disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-3 text-sm text-alert">
          {error}
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="bg-primary text-white">
              <th className="px-3 py-2">Filename</th>
              <th className="px-3 py-2">SHA-256</th>
              <th className="px-3 py-2">Rows</th>
              <th className="px-3 py-2">Parsed at</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Error</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.id}-${row.filename}`} className="border-b border-divider odd:bg-zebra">
                <td className="px-3 py-2 text-title">{row.filename}</td>
                <td className="px-3 py-2">
                  <button
                    type="button"
                    title={`Copy ${row.sha256_hash}`}
                    onClick={() => copyHash(row.sha256_hash)}
                    className="font-mono text-xs text-body underline hover:text-title"
                  >
                    {shortHash(row.sha256_hash)}
                  </button>
                </td>
                <td className="px-3 py-2 text-body">
                  {row.csv_row_count?.toLocaleString() ?? '—'}
                </td>
                <td className="px-3 py-2 text-body">
                  {new Date(row.parsed_at).toLocaleString()}
                </td>
                <td className="px-3 py-2">
                  <StatusBadge label={row.status} variant={statusVariant(row.status)} />
                </td>
                <td className="px-3 py-2">
                  {row.error_message ? (
                    <button
                      type="button"
                      onClick={() => setErrorDetail(row)}
                      className="text-xs font-semibold text-alert underline"
                    >
                      View error details
                    </button>
                  ) : (
                    <span className="text-body">—</span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && !loading && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-body">
                  No parse history recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {errorDetail && (
        <ErrorDetailsModal
          filename={errorDetail.filename}
          parsedAt={errorDetail.parsed_at}
          errorMessage={errorDetail.error_message ?? ''}
          onClose={() => setErrorDetail(null)}
        />
      )}
    </section>
  );
}
```

- [ ] **Step 4: `hooks/use-etl-uploads.ts`**

```ts
'use client';

import { useCallback, useRef, useState } from 'react';
import { ApiError, getEtlUploadUrl, type EtlUploadFile, type EtlUploadTarget } from '@/lib/api';
import { uploadFileToS3 } from '@/lib/s3-upload';

export interface UploadFieldSpec {
  file: EtlUploadFile;
  label: string;
  required: boolean;
  hint?: string;
}

export interface UploadEntryState {
  fileName: string;
  progress: number;
  done: boolean;
  error: string | null;
}

interface FilesLike {
  [field: string]: File | null;
}

export function useEtlUploads(target: EtlUploadTarget, specs: readonly UploadFieldSpec[]) {
  const [files, setFiles] = useState<FilesLike>({});
  const [entries, setEntries] = useState<Record<string, UploadEntryState>>({});
  const [uploading, setUploading] = useState(false);
  const [uploadsDone, setUploadsDone] = useState(false);
  const runIdRef = useRef(0);

  const allRequiredSelected = specs
    .filter((s) => s.required)
    .every((s) => files[s.file] !== null && files[s.file] !== undefined);

  const setFile = useCallback((field: EtlUploadFile, file: File | null) => {
    setFiles((prev) => ({ ...prev, [field]: file }));
    setUploadsDone(false);
    setEntries((prev) => ({
      ...prev,
      [field]: file
        ? { fileName: file.name, progress: 0, done: false, error: null }
        : { fileName: '', progress: 0, done: false, error: null },
    }));
  }, []);

  const uploadAll = useCallback(async () => {
    const runId = ++runIdRef.current;
    setUploading(true);
    setUploadsDone(false);
    let allOk = true;
    for (const spec of specs) {
      const file = files[spec.file];
      if (!file) continue;
      setEntries((prev) => ({
        ...prev,
        [spec.file]: { fileName: file.name, progress: 0, done: false, error: null },
      }));
      try {
        const { url } = await getEtlUploadUrl(spec.file, target);
        if (runIdRef.current !== runId) return;
        await uploadFileToS3(url, file, (pct) => {
          setEntries((prev) => ({
            ...prev,
            [spec.file]: { fileName: file.name, progress: pct, done: false, error: null },
          }));
        });
      } catch (e: unknown) {
        allOk = false;
        const message = e instanceof ApiError ? e.message : 'Upload failed.';
        setEntries((prev) => ({
          ...prev,
          [spec.file]: { fileName: file.name, progress: 0, done: false, error: message },
        }));
      }
    }
    if (runIdRef.current !== runId) return;
    setUploading(false);
    setUploadsDone(allOk);
  }, [files, specs, target]);

  return {
    specs,
    files,
    setFile,
    entries,
    uploading,
    uploadsDone,
    allRequiredSelected,
    uploadAll,
  };
}
```

- [ ] **Step 5: `upload-section-card.tsx`**

```tsx
'use client';

import { useId } from 'react';
import type { EtlJobType } from '@/lib/api';
import { runEtlJob } from '@/lib/api';
import type { UploadEntryState } from '../hooks/use-etl-uploads';

export type UseEtlUploadsLike = {
  specs: readonly { file: string; label: string; required: boolean; hint?: string }[];
  setFile: (field: never, file: File | null) => void;
  entries: Record<string, UploadEntryState>;
  uploading: boolean;
  uploadsDone: boolean;
  allRequiredSelected: boolean;
  uploadAll: () => Promise<void>;
};

function UploadRow({
  id,
  label,
  hint,
  required,
  entry,
  disabled,
  onChange,
}: Readonly<{
  id: string;
  label: string;
  hint?: string;
  required: boolean;
  entry?: UploadEntryState;
  disabled: boolean;
  onChange: (file: File | null) => void;
}>) {
  return (
    <div className="mb-3">
      <label htmlFor={id} className="block text-sm font-semibold text-title">
        {label}
        {required ? ' *' : ' (optional)'}
      </label>
      {hint && <p className="text-xs text-body">{hint}</p>}
      <input
        id={id}
        type="file"
        accept=".csv"
        disabled={disabled}
        onChange={(e) => onChange(e.target.files?.[0] ?? null)}
        className="mt-1 w-full rounded-input border border-border p-2 text-sm"
      />
      {entry && entry.fileName && (
        <div className="mt-1 text-xs text-body">
          <span>{entry.fileName}</span>
          {entry.error ? (
            <span role="alert" className="ml-2 text-alert">
              {entry.error}
            </span>
          ) : (
            <span className="ml-2">
              {entry.done ? 'Completed' : `Uploading… ${entry.progress}%`}
            </span>
          )}
        </div>
      )}
      {entry && entry.fileName && !entry.done && !entry.error && (
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-barTrack">
          <div
            className="h-full bg-primary transition-all"
            style={{ width: `${entry.progress}%` }}
          />
        </div>
      )}
    </div>
  );
}

export default function UploadSectionCard({
  title,
  description,
  uploads,
  actionsEnabled,
  runJobType,
  runLabel,
  onRunStarted,
}: Readonly<{
  title: string;
  description: string;
  uploads: UseEtlUploadsLike;
  actionsEnabled: boolean;
  runJobType: EtlJobType;
  runLabel: string;
  onRunStarted: (jobId: string, jobType: EtlJobType) => void;
}>) {
  const baseId = useId();
  const [runError, setRunError] = useState<string | null>(null);
  const [runBusy, setRunBusy] = useState(false);

  const uploadsDisabled = !actionsEnabled || uploads.uploading;

  async function onRun() {
    setRunError(null);
    setRunBusy(true);
    try {
      const res = await runEtlJob(runJobType);
      onRunStarted(res.jobId, res.jobType);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : 'Failed to start run.');
    } finally {
      setRunBusy(false);
    }
  }

  const runEnabled =
    actionsEnabled && uploads.uploadsDone && !runBusy && !uploads.uploading;

  return (
    <section className="rounded-card bg-surface p-6 shadow-card">
      <h2 className="text-xl font-bold text-title">{title}</h2>
      <p className="mt-1 text-sm text-body">{description}</p>

      <div className="mt-4">
        {uploads.specs.map((spec) => (
          <UploadRow
            key={spec.file}
            id={`${baseId}-${spec.file}`}
            label={spec.label}
            hint={spec.hint}
            required={spec.required}
            entry={uploads.entries[spec.file]}
            disabled={uploadsDisabled}
            onChange={(file) => uploads.setFile(spec.file as never, file)}
          />
        ))}
      </div>

      <button
        type="button"
        onClick={uploads.uploadAll}
        disabled={!actionsEnabled || uploads.uploading || !uploads.allRequiredSelected}
        title={
          !actionsEnabled
            ? 'Disabled in local mode'
            : uploads.allRequiredSelected
              ? ''
              : 'Select all required files first'
        }
        className="rounded-input bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {uploads.uploading ? 'Uploading…' : 'Upload to S3'}
      </button>

      <button
        type="button"
        onClick={onRun}
        disabled={!runEnabled}
        title={!actionsEnabled ? 'Disabled in local mode' : ''}
        className="ml-3 rounded-input bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {runBusy ? 'Starting…' : runLabel}
      </button>

      {runError && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {runError}
        </p>
      )}
    </section>
  );
}
```

- [ ] **Step 6: `etl-run-status.tsx`**

```tsx
'use client';

import { useEffect, useState } from 'react';
import { ApiError, getEtlStatus, type EtlJobStatus } from '@/lib/api';
import StatusBadge, { statusVariant } from './status-badge';

const PHASE_STEPS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'download', label: 'Download inputs' },
  { key: 'aggregate', label: 'Aggregate (DuckDB)' },
  { key: 'sync_s3', label: 'Publish to S3' },
  { key: 'publish_efs', label: 'Publish to EFS' },
  { key: 'seed_redis', label: 'Seed Redis' },
];

function phaseIndex(phase: string | null): number {
  if (!phase) return -1;
  return PHASE_STEPS.findIndex((s) => s.key === phase);
}

export default function EtlRunStatus({
  jobId,
  onSettled,
}: Readonly<{
  jobId: string;
  onSettled: () => void;
}>) {
  const [status, setStatus] = useState<EtlJobStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settledRef = useState({ done: false })[0];

  useEffect(() => {
    settledRef.done = false;
    let cancelled = false;

    async function poll() {
      try {
        const s = await getEtlStatus(jobId);
        if (cancelled) return;
        setStatus(s);
        setError(null);
        const terminal =
          s.status === 'SUCCEEDED' || s.status === 'FAILED';
        if (terminal && !settledRef.done) {
          settledRef.done = true;
          onSettled();
        }
      } catch (e: unknown) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) {
          setError('Job not found — it may have just been triggered. Retrying…');
        } else {
          setError(e instanceof ApiError ? e.message : 'Failed to fetch run status.');
        }
      }
    }

    poll();
    const timer = setInterval(poll, 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, onSettled, settledRef]);

  if (error && !status) {
    return (
      <p role="alert" className="mt-4 text-sm text-alert">
        {error}
      </p>
    );
  }
  if (!status) return null;

  const currentIdx = phaseIndex(status.phase);
  const failedIdx = status.status === 'FAILED' ? currentIdx : -1;

  return (
    <div className="mt-4 rounded-input border border-border p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-title">
          Run <span className="font-mono text-xs text-body">{status.jobId.slice(0, 8)}</span>
          {' '}({status.jobType === 'aggregate' ? 'aggregate & seed' : 'ref data load'})
        </p>
        <StatusBadge label={status.status} variant={statusVariant(status.status)} />
      </div>

      {status.jobType === 'aggregate' && (
        <ol className="mt-3 grid gap-2">
          {PHASE_STEPS.map((step, idx) => {
            const isDone = status.status !== 'UNKNOWN' && idx < currentIdx;
            const isCurrent = idx === currentIdx && status.status === 'RUNNING';
            const isFailed = idx === failedIdx && failedIdx >= 0;
            return (
              <li key={step.key} className="flex items-center gap-2 text-sm">
                <span
                  className={`inline-block h-2.5 w-2.5 rounded-full ${
                    isFailed
                      ? 'bg-alert'
                      : isDone
                        ? 'bg-statusActiveText'
                        : isCurrent
                          ? 'animate-pulse bg-primary'
                          : 'bg-barTrack'
                  }`}
                />
                <span className={isCurrent || isFailed ? 'font-semibold text-title' : 'text-body'}>
                  {step.label}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {status.jobType === 'aggregate' && status.status === 'RUNNING' && (
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-barTrack">
          <div
            className="h-full animate-pulse bg-primary"
            style={{
              width: `${Math.max(((currentIdx + 1) / PHASE_STEPS.length) * 100, 8)}%`,
            }}
          />
        </div>
      )}

      {status.status === 'FAILED' && (
        <p role="alert" className="mt-2 text-sm text-alert">
          Run failed. See the Parse History table for the error details (SNS was also notified).
        </p>
      )}
      {status.status === 'SUCCEEDED' && (
        <p className="mt-2 text-sm text-statusActiveText">Run completed successfully.</p>
      )}
    </div>
  );
}
```

- [ ] **Step 7: `page.tsx`**

```tsx
'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  getEtlCapabilities,
  type EtlJobType,
} from '@/lib/api';
import ParseHistoryCard from './components/parse-history-card';
import UploadSectionCard from './components/upload-section-card';
import EtlRunStatus from './components/etl-run-status';
import { useEtlUploads } from './hooks/use-etl-uploads';

const REF_SPECS = [
  { file: 'parties', label: 'parties.csv', required: true },
  { file: 'contest', label: 'contest.csv', required: true },
  { file: 'precincts', label: 'precincts.csv', required: true },
  { file: 'candidates', label: 'candidates.csv', required: true },
  { file: 'results', label: 'results.csv', required: true, hint: 'Provides TOTALIZATION_ORDER for ref_candidates.position' },
] as const;

const AGGREGATE_SPECS = [
  { file: 'results', label: 'results.csv', required: true },
  { file: 'precincts', label: 'precincts.csv', required: true },
  { file: 'candidates', label: 'candidates.csv', required: false, hint: 'Required for BARMM-format results (CANDIDATE_CODE)' },
] as const;

export default function EtlDashboardPage() {
  const [capabilities, setCapabilities] = useState({ uploadsEnabled: false, runsEnabled: false });
  const [capsLoaded, setCapsLoaded] = useState(false);
  const [runningJob, setRunningJob] = useState<{ jobId: string; jobType: EtlJobType } | null>(null);
  const [historyRefreshSignal, setHistoryRefreshSignal] = useState(0);

  useEffect(() => {
    getEtlCapabilities()
      .then(setCapabilities)
      .catch(() => setCapabilities({ uploadsEnabled: false, runsEnabled: false }))
      .finally(() => setCapsLoaded(true));
  }, []);

  const refUploads = useEtlUploads('ref', REF_SPECS);
  const aggregateUploads = useEtlUploads('uploads', AGGREGATE_SPECS);

  const onRunSettled = useCallback(() => {
    setHistoryRefreshSignal((n) => n + 1);
  }, []);

  function onRunStarted(jobId: string, jobType: EtlJobType) {
    setRunningJob({ jobId, jobType });
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 md:px-32">
      <header className="mb-6">
        <h1 className="text-center text-4xl font-extrabold text-primary md:text-left">
          ETL Dashboard
        </h1>
        <p className="mt-1 text-center text-sm text-body md:text-left">
          Upload official-results CSVs, refresh reference tables, and run the aggregation pipeline.
        </p>
      </header>

      {capsLoaded && !capabilities.runsEnabled && (
        <div className="mb-6 rounded-card border border-overvote bg-surface p-4 text-sm text-title" role="status">
          Local mode — uploads and runs are disabled. Deploy to cloud for full testing.
        </div>
      )}

      <div className="space-y-6">
        <UploadSectionCard
          title="Ref data upload (load_ref_data)"
          description="Uploads the 5 reference CSVs to s3://<etl-bucket>/ref/ and reloads the ref_* tables in Aurora."
          uploads={refUploads}
          actionsEnabled={capabilities.uploadsEnabled}
          runJobType="ref_load"
          runLabel="Run ref data load"
          onRunStarted={onRunStarted}
        />

        <UploadSectionCard
          title="Aggregate & seed upload"
          description="Uploads results.csv and precincts.csv to s3://<etl-bucket>/uploads/ and runs the full aggregate → publish → seed pipeline."
          uploads={aggregateUploads}
          actionsEnabled={capabilities.uploadsEnabled}
          runJobType="aggregate"
          runLabel="Run aggregate & seed"
          onRunStarted={onRunStarted}
        />

        {runningJob && (
          <section className="rounded-card bg-surface p-6 shadow-card">
            <h2 className="text-xl font-bold text-title">Current run</h2>
            <EtlRunStatus jobId={runningJob.jobId} onSettled={onRunSettled} />
          </section>
        )}

        <ParseHistoryCard refreshSignal={historyRefreshSignal} />
      </div>
    </main>
  );
}
```

- [ ] **Step 8: Verify build + lint**

Run: `pnpm --filter @ppcrv/web -- exec tsc --noEmit && pnpm --filter @ppcrv/web lint`
Expected: clean. Fix any hex-class or hook-dependency warnings without introducing raw hex values.

- [ ] **Step 9: Manual smoke check (local)**

Run `pnpm dev`; log in as admin; visit `/etl-dashboard`:
- Amber "Local mode" banner visible.
- Upload/run buttons disabled.
- Parse History card renders (empty state or seeded rows if local Postgres has them).
- Volunteer login is redirected to `/validate` when navigating to `/etl-dashboard`.

- [ ] **Step 10: Commit**

```bash
git add "apps/web/src/app/(main)/etl-dashboard"
git commit -m "feat(web): /etl-dashboard page — parse history, upload cards with progress, run phase stepper"
```

---

### Task 9: Docs update (api.md, etl.md, web.md)

**Files:**
- Modify: `docs/api.md` (§3 module table, §4 endpoint inventory)
- Modify: `docs/etl.md` (§4/§5 trigger description, §3 ref/ inputs)
- Modify: `docs/web.md` (§3.1 route tree, §4.2 endpoint table, §1 audiences)

- [ ] **Step 1: api.md** — add row to §3 module table: `etl | Admin ETL dashboard: presigned S3 uploads, manual run trigger (Lambda invoke), run status from Redis+ECS | etl.service.ts, etl.types.ts`. Add to §4 a `EtlController — @Controller('api/etl'), all @Roles(ADMIN)` table with the 4 routes from Task 1. Update the ParseHistory section: `/api/parse-history` now ADMIN-only; `/api/last-updated` still public.

- [ ] **Step 2: etl.md** — in §4 Lambda section + §5 Scheduling: replace the event-driven description with: S3 notification removed; Lambda now supports manual invocation `{job_type: aggregate|ref_load}` (per-type Redis dedup lock `etl:trigger:lock:<type>`); the API (`/api/etl/run`) invokes it; the orchestrator writes phase progress to Redis `etl:job:<JOB_ID>` and regenerates contest-names.json from `ref/contest.csv` (env `CONTEST_CSV_KEY`); failures insert a `parse_history` row with `status='FAILED'`. Update §3 "Cloud inputs" note: `ref/contest.csv` is downloaded instead of `ref/contest-names.json`.

- [ ] **Step 3: web.md** — add `/etl-dashboard` to the §3.1 route tree, the two endpoints (`GET/POST /api/etl/*`) to §4.2, and ETL-dashboard duties to the Admins bullet in §1.

- [ ] **Step 4: Commit**

```bash
git add docs
git commit -m "docs: ETL dashboard — API/ETL/web reference updates for manual trigger flow"
```

---

### Task 10: Full verification pass

- [ ] **Step 1:** `pnpm --filter @ppcrv/api test` — all suites pass, coverage gate OK.
- [ ] **Step 2:** `cd apps/etl && python3 -m pytest tests/ -v` — all pass.
- [ ] **Step 3:** `pnpm --filter @ppcrv/web -- exec tsc --noEmit && pnpm --filter @ppcrv/web lint` — clean.
- [ ] **Step 4:** `cd infra/terraform && terraform validate` — valid.
- [ ] **Step 5:** Fix anything found; commit remaining deltas as `fix: admin ETL dashboard verification pass` (or per-area messages).

**Deployment notes (for the user, not automated):**
1. Deploy API + ETL images (CI), then `terraform apply` in `infra/terraform` (removes the live S3 notification FIRST in the same apply — after apply, uploads no longer auto-trigger).
2. Verify in prod: upload the 5 `/sample-csv` files via the dashboard → Run ref data load → then aggregate section → Run aggregate & seed; watch the phase stepper; confirm a new `parse_history` SUCCESS row appears.
