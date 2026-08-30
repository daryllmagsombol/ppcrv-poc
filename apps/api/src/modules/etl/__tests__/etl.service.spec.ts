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

    it('maps an AWS presign failure to 502', async () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      process.env.ETL_S3_BUCKET = 'etl-bucket';
      mockGetSignedUrl.mockRejectedValueOnce(new Error('AccessDenied: kms'));

      await expect(service.getUploadUrl({ file: 'results', target: 'uploads' })).rejects.toThrow(
        expect.objectContaining({ status: 502 }),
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

    it('maps an AWS SDK invoke failure (e.g. AccessDenied) to 502', async () => {
      process.env.ETL_ACTIONS_ENABLED = 'true';
      process.env.ETL_TRIGGER_LAMBDA_NAME = 'ppcrv-prod-etl-trigger';
      const denied = new Error('User is not authorized to perform: lambda:InvokeFunction');
      denied.name = 'AccessDeniedException';
      mockLambdaSend.mockRejectedValueOnce(denied);

      await expect(service.runJob({ jobType: 'ref_load' })).rejects.toThrow(
        expect.objectContaining({ status: 502 }),
      );
      delete process.env.ETL_TRIGGER_LAMBDA_NAME;
      delete process.env.ETL_ACTIONS_ENABLED;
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
