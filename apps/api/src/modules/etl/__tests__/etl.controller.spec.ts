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
