import { Test, TestingModule } from '@nestjs/testing';
import { ResultsController } from '../results.controller';
import { ResultsService } from '../results.service';
import { ResultsCacheService } from '../results-cache.service';

describe('ResultsController', () => {
  let controller: ResultsController;

  const mockResultsService = {
    getDistinctValues: jest.fn(),
  };

  const mockCacheService = {
    getResults: jest.fn(),
    getContests: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ResultsController],
      providers: [
        { provide: ResultsService, useValue: mockResultsService },
        { provide: ResultsCacheService, useValue: mockCacheService },
      ],
    }).compile();

    controller = module.get<ResultsController>(ResultsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('GET /api/results should call cacheService.getResults', async () => {
    const dto = { level: 'national' };
    const cached = { level: 'national', filters: {}, contests: [] };
    mockCacheService.getResults.mockResolvedValue(cached);
    const result = await controller.getResults(dto as any);
    expect(mockCacheService.getResults).toHaveBeenCalledWith(dto);
    expect(result).toEqual(cached);
  });

  it('GET /api/regions should call resultsService.getDistinctValues', () => {
    mockResultsService.getDistinctValues.mockReturnValue(['NCR', 'CAR']);
    const result = controller.getRegions();
    expect(result).toEqual(['NCR', 'CAR']);
    expect(mockResultsService.getDistinctValues).toHaveBeenCalledWith('region', 'reg_name');
  });

  it('GET /api/regions/:reg/provinces should call getDistinctValues', () => {
    mockResultsService.getDistinctValues.mockReturnValue(['MANILA']);
    const result = controller.getProvinces('NCR');
    expect(result).toEqual(['MANILA']);
    expect(mockResultsService.getDistinctValues).toHaveBeenCalledWith('province', 'prv_name', { reg_name: 'NCR' });
  });

  it('GET /api/contests should call cacheService.getContests with query params', async () => {
    const cached = [{ code: '00399000', name: 'SENATOR', category: 'Senator' }];
    mockCacheService.getContests.mockResolvedValue(cached);
    const result = await controller.getContests('NCR', 'METRO MANILA', undefined, undefined);
    expect(mockCacheService.getContests).toHaveBeenCalledWith({
      reg: 'NCR',
      prv: 'METRO MANILA',
    });
    expect(result).toEqual(cached);
  });

  it('GET /api/contests should work with no params', async () => {
    mockCacheService.getContests.mockResolvedValue([]);
    const result = await controller.getContests();
    expect(mockCacheService.getContests).toHaveBeenCalledWith({});
  });
});