import { Test, TestingModule } from '@nestjs/testing';
import { ParseHistoryController } from '../parse-history.controller';
import { ParseHistoryService } from '../parse-history.service';

describe('ParseHistoryController', () => {
  let controller: ParseHistoryController;
  let service: jest.Mocked<Pick<ParseHistoryService, 'getLatestParse' | 'getHistory'>>;

  beforeEach(async () => {
    service = {
      getLatestParse: jest.fn(),
      getHistory: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ParseHistoryController],
      providers: [{ provide: ParseHistoryService, useValue: service }],
    }).compile();

    controller = module.get<ParseHistoryController>(ParseHistoryController);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getLastUpdated', () => {
    it('delegates to service.getLatestParse and returns its result', async () => {
      const mockResult = { updatedAt: '2026-08-06T12:00:00Z', filename: 'results.csv', hash: 'abc', rowCount: 24000000, version: 3 };
      service.getLatestParse.mockResolvedValue(mockResult);

      const result = await controller.getLastUpdated();

      expect(result).toEqual(mockResult);
      expect(service.getLatestParse).toHaveBeenCalledTimes(1);
    });

    it('returns null when service returns null', async () => {
      service.getLatestParse.mockResolvedValue(null);

      const result = await controller.getLastUpdated();

      expect(result).toBeNull();
    });
  });

  describe('getHistory', () => {
    it('delegates to service.getHistory with default limit 20', async () => {
      const mockRows = [{ id: 1, filename: 'results.csv', sha256_hash: 'abc', csv_row_count: null, parsed_at: '2026-08-06T00:00:00Z', status: 'SUCCESS', error_message: null, etl_version: 3 }];
      service.getHistory.mockResolvedValue(mockRows);

      const result = await controller.getHistory();

      expect(result).toEqual(mockRows);
      expect(service.getHistory).toHaveBeenCalledWith(20);
    });

    it('delegates to service.getHistory with custom limit from query', async () => {
      service.getHistory.mockResolvedValue([]);

      await controller.getHistory('5');

      expect(service.getHistory).toHaveBeenCalledWith(5);
    });

    it('falls back to default limit when query param is not a number', async () => {
      service.getHistory.mockResolvedValue([]);

      await controller.getHistory('invalid');

      expect(service.getHistory).toHaveBeenCalledWith(20);
    });
  });
});
