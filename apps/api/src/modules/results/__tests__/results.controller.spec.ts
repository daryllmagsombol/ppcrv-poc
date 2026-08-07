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
    getGeoDistinct: jest.fn(),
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

  it('GET /api/regions should call cacheService.getGeoDistinct', async () => {
    mockCacheService.getGeoDistinct.mockResolvedValue(['NCR', 'CAR']);
    const result = await controller.getRegions();
    expect(result).toEqual(['NCR', 'CAR']);
    expect(mockCacheService.getGeoDistinct).toHaveBeenCalledWith('region', 'reg_name');
  });

  it('GET /api/regions/:reg/provinces should call getGeoDistinct', async () => {
    mockCacheService.getGeoDistinct.mockResolvedValue(['MANILA']);
    const result = await controller.getProvinces('NCR');
    expect(result).toEqual(['MANILA']);
    expect(mockCacheService.getGeoDistinct).toHaveBeenCalledWith('province', 'prv_name', { reg_name: 'NCR' });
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

  it('GET /api/regions/:reg/provinces/:prv/municipalities delegates to getGeoDistinct', async () => {
    mockCacheService.getGeoDistinct.mockResolvedValue(['MANILA', 'QUEZON CITY']);
    const result = await controller.getMunicipalities('NCR', 'METRO MANILA');
    expect(result).toEqual(['MANILA', 'QUEZON CITY']);
    expect(mockCacheService.getGeoDistinct).toHaveBeenCalledWith('municipality', 'mun_name', {
      reg_name: 'NCR',
      prv_name: 'METRO MANILA',
    });
  });

  it('GET /api/regions/:reg/provinces/:prv/municipalities/:mun/barangays delegates to getGeoDistinct', async () => {
    mockCacheService.getGeoDistinct.mockResolvedValue(['BRGY 1', 'BRGY 2']);
    const result = await controller.getBarangays('NCR', 'METRO MANILA', 'MANILA');
    expect(result).toEqual(['BRGY 1', 'BRGY 2']);
    expect(mockCacheService.getGeoDistinct).toHaveBeenCalledWith('barangay', 'brgy_name', {
      reg_name: 'NCR',
      prv_name: 'METRO MANILA',
      mun_name: 'MANILA',
    });
  });

  it('GET /api/barangays/:brgy/voting-centers delegates to getGeoDistinct', async () => {
    mockCacheService.getGeoDistinct.mockResolvedValue(['VC 1']);
    const result = await controller.getVotingCenters('BRGY 1', 'NCR', 'METRO MANILA', 'MANILA');
    expect(result).toEqual(['VC 1']);
    expect(mockCacheService.getGeoDistinct).toHaveBeenCalledWith('precinct', 'pollplace', {
      brgy_name: 'BRGY 1',
      reg_name: 'NCR',
      prv_name: 'METRO MANILA',
      mun_name: 'MANILA',
    });
  });

  it('GET /api/barangays/:brgy/voting-centers throws when missing query params', async () => {
    await expect(controller.getVotingCenters('BRGY 1')).rejects.toThrow('voting-centers requires reg, prv, and mun query params');
    await expect(controller.getVotingCenters('BRGY 1', 'NCR')).rejects.toThrow('voting-centers requires reg, prv, and mun query params');
    await expect(controller.getVotingCenters('BRGY 1', 'NCR', 'METRO MANILA')).rejects.toThrow('voting-centers requires reg, prv, and mun query params');
  });
});