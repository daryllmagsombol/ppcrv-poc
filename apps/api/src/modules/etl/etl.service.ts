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
    let url: string;
    try {
      url = await getSignedUrl(
        this.s3,
        new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: 'text/csv' }),
        { expiresIn: PRESIGN_EXPIRES_SECONDS },
      );
    } catch (err) {
      this.logger.error(`Presign failed for ${key}: ${err instanceof Error ? err.message : err}`);
      throw new BadGatewayException('Failed to create upload URL (AWS error)');
    }
    return { url, key, expiresIn: PRESIGN_EXPIRES_SECONDS };
  }

  async runJob(dto: RunJobDto): Promise<RunJobResponse> {
    this.assertActionsEnabled();
    const functionName = process.env.ETL_TRIGGER_LAMBDA_NAME;
    if (!functionName) {
      throw new BadRequestException('ETL_TRIGGER_LAMBDA_NAME is not configured');
    }
    let result;
    try {
      result = await this.lambda.send(
        new InvokeCommand({
          FunctionName: functionName,
          Payload: JSON.stringify({ job_type: dto.jobType }),
        }),
      );
    } catch (err) {
      // SDK-level failures (AccessDenied, throttling, network) must surface as
      // a clean 502 with a logged cause — not a raw 500 from the default filter.
      this.logger.error(
        `Trigger Lambda invoke failed (${dto.jobType}): ${err instanceof Error ? err.message : err}`,
      );
      throw new BadGatewayException('Failed to start ETL run (AWS error)');
    }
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
