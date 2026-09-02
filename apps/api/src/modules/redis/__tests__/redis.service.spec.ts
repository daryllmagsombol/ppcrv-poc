import { RedisService } from '../redis.service';

jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    status: 'ready',
    on: jest.fn(),
    quit: jest.fn().mockResolvedValue(undefined),
    connect: jest.fn().mockResolvedValue(undefined),
    ping: jest.fn().mockResolvedValue('PONG'),
    hgetall: jest.fn().mockResolvedValue({}),
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    subscribe: jest.fn().mockResolvedValue(undefined),
    duplicate: jest.fn(),
  }));
});

import Redis from 'ioredis';

const createMockRedis = (overrides: Partial<Record<string, any>> = {}): any => ({
  status: 'ready',
  on: jest.fn(),
  quit: jest.fn().mockResolvedValue(undefined),
  connect: jest.fn().mockResolvedValue(undefined),
  ping: jest.fn().mockResolvedValue('PONG'),
  hgetall: jest.fn().mockResolvedValue({}),
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue('OK'),
  subscribe: jest.fn().mockResolvedValue(undefined),
  duplicate: jest.fn(),
  ...overrides,
});

describe('RedisService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('without REDIS_URL', () => {
    it('isAvailable returns false', async () => {
      delete process.env.REDIS_URL;

      const service = new RedisService();
      const result = await service.isAvailable();

      expect(result).toBe(false);
    });

    it('subscribeToResultsChanged registers the handler and is inert without Redis', async () => {
      delete process.env.REDIS_URL;
      const service = new RedisService();
      const received: Array<number | null> = [];
      const unsub = service.subscribeToResultsChanged((v) => received.push(v));
      await Promise.resolve();
      await service.onModuleDestroy();
      unsub();
      expect(received).toEqual([]);
    });
  });

  describe('with REDIS_URL', () => {
    let service: RedisService;
    let mockRedis: any;

    beforeEach(() => {
      mockRedis = createMockRedis();
      (Redis as unknown as jest.Mock).mockReturnValue(mockRedis);
      process.env.REDIS_URL = 'redis://localhost:6379';
      service = new RedisService();
    });

    afterEach(() => {
      delete process.env.REDIS_URL;
    });

    describe('isAvailable', () => {
      it('returns true when Redis is connected and ping succeeds', async () => {
        const result = await service.isAvailable();
        expect(result).toBe(true);
      });

      it('returns false when ping fails', async () => {
        mockRedis.ping = jest.fn().mockRejectedValue(new Error('connection lost'));
        const result = await service.isAvailable();
        expect(result).toBe(false);
      });

      it('connects when status is not ready', async () => {
        mockRedis.status = 'wait';
        mockRedis.connect = jest.fn().mockResolvedValue(undefined);

        const result = await service.isAvailable();
        expect(result).toBe(true);
        expect(mockRedis.connect).toHaveBeenCalled();
      });
    });

    describe('hgetallGeoStatus', () => {
      it('returns parsed geo status data', async () => {
        const geoData = JSON.stringify({ totalPrecincts: 100, reportedPrecincts: 80, completionRate: 80 });
        (mockRedis as any).hgetall = jest.fn().mockResolvedValue({ NCR: geoData });

        const result = await service.hgetallGeoStatus('analytics:geo:regions');
        expect(result).toEqual({
          NCR: { totalPrecincts: 100, reportedPrecincts: 80, completionRate: 80 },
        });
      });

      it('returns empty object when Redis returns empty hash', async () => {
        (mockRedis as any).hgetall = jest.fn().mockResolvedValue({});
        const result = await service.hgetallGeoStatus('analytics:geo:regions');
        expect(result).toEqual({});
      });

      it('skips fields with invalid JSON', async () => {
        (mockRedis as any).hgetall = jest.fn().mockResolvedValue({ NCR: '{invalid', CAR: '{"totalPrecincts":10}' });
        const result = await service.hgetallGeoStatus('analytics:geo:regions');
        expect(Object.keys(result)).toEqual(['CAR']);
      });
    });

    describe('getVoteShare', () => {
      it('returns parsed vote share data', async () => {
        const data = { contest: '00399000', contestName: 'SENATOR', totalVotes: 1000, candidates: [] };
        (mockRedis as any).get = jest.fn().mockResolvedValue(JSON.stringify(data));

        const result = await service.getVoteShare('analytics:votes:00399000:nat');
        expect(result).toEqual(data);
      });

      it('returns null when key not found', async () => {
        (mockRedis as any).get = jest.fn().mockResolvedValue(null);
        const result = await service.getVoteShare('missing');
        expect(result).toBeNull();
      });

      it('returns null when JSON is malformed', async () => {
        (mockRedis as any).get = jest.fn().mockResolvedValue('not-json');
        const result = await service.getVoteShare('bad');
        expect(result).toBeNull();
      });
    });

    describe('hgetallContests', () => {
      it('returns contest hash data', async () => {
        (mockRedis as any).hgetall = jest.fn().mockResolvedValue({ '00399000': 'SENATOR' });
        const result = await service.hgetallContests();
        expect(result).toEqual({ '00399000': 'SENATOR' });
        expect((mockRedis as any).hgetall).toHaveBeenCalledWith('analytics:contests');
      });

      it('returns empty object when client is null', async () => {
        const svc2 = new RedisService();
        delete process.env.REDIS_URL;
        const result = await svc2.hgetallContests();
        expect(result).toEqual({});
      });
    });

    describe('getCachedResult', () => {
      it('returns parsed cached result', async () => {
        const data = { level: 'national', filters: {}, contests: [] };
        (mockRedis as any).get = jest.fn().mockResolvedValue(JSON.stringify(data));

        const result = await service.getCachedResult('results:cache:v1:results:national');
        expect(result).toEqual(data);
      });

      it('returns null when key not found', async () => {
        (mockRedis as any).get = jest.fn().mockResolvedValue(null);
        const result = await service.getCachedResult('missing');
        expect(result).toBeNull();
      });

      it('returns null when JSON is malformed', async () => {
        (mockRedis as any).get = jest.fn().mockResolvedValue('not-json');
        const result = await service.getCachedResult('bad');
        expect(result).toBeNull();
      });
    });

    describe('setCachedResult', () => {
      it('sets value with TTL', async () => {
        const value = { foo: 'bar' };
        await service.setCachedResult('key', value, 3600);

        expect((mockRedis as any).set).toHaveBeenCalledWith('key', JSON.stringify(value), 'EX', 3600);
      });
    });

    describe('getResultsVersion', () => {
      it('returns version number from Redis', async () => {
        (mockRedis as any).get = jest.fn().mockResolvedValue('5');
        const result = await service.getResultsVersion();
        expect(result).toBe(5);
        expect((mockRedis as any).get).toHaveBeenCalledWith('results:version');
      });

      it('returns 1 when key not found', async () => {
        (mockRedis as any).get = jest.fn().mockResolvedValue(null);
        const result = await service.getResultsVersion();
        expect(result).toBe(1);
      });
    });

    describe('subscribeToResultsChanged', () => {
      let mockSub: any;

      beforeEach(() => {
        mockSub = {
          on: jest.fn(),
          subscribe: jest.fn().mockResolvedValue(undefined),
          quit: jest.fn().mockResolvedValue(undefined),
        };
        (mockRedis as any).duplicate = jest.fn().mockReturnValue(mockSub);
      });

      it('subscribes on a duplicate client and forwards parsed versions', async () => {
        const received: Array<number | null> = [];
        const unsub = service.subscribeToResultsChanged((v) => received.push(v));

        await Promise.resolve(); // flush ensureSubscriber() chain
        expect((mockRedis as any).duplicate).toHaveBeenCalled();
        expect(mockSub.subscribe).toHaveBeenCalledWith('results:changed');

        const messageHandler = mockSub.on.mock.calls.find(
          (c: unknown[]) => c[0] === 'message',
        )![1] as (channel: string, message: string) => void;
        messageHandler('results:changed', '9');
        expect(received).toEqual([9]);

        unsub();
        messageHandler('results:changed', '10');
        expect(received).toEqual([9]);
      });

      it('forwards null for non-numeric payloads', async () => {
        const received: Array<number | null> = [];
        service.subscribeToResultsChanged((v) => received.push(v));
        await Promise.resolve();

        const messageHandler = mockSub.on.mock.calls.find(
          (c: unknown[]) => c[0] === 'message',
        )![1] as (channel: string, message: string) => void;
        messageHandler('results:changed', 'not-a-number');
        expect(received).toEqual([null]);
      });

      it('registers handler even when subscribe fails (retryable)', async () => {
        mockSub.subscribe = jest.fn().mockRejectedValue(new Error('boom'));
        const received: Array<number | null> = [];
        const unsub = service.subscribeToResultsChanged((v) => received.push(v));
        await Promise.resolve();
        expect(received).toEqual([]); // no events delivered, no throw
        unsub();
      });

      it('quits the subscriber client on module destroy', async () => {
        service.subscribeToResultsChanged(() => {});
        await Promise.resolve();
        await service.onModuleDestroy();
        expect(mockSub.quit).toHaveBeenCalled();
      });

      it('does not re-subscribe when quit emits end during module destroy', async () => {
        service.subscribeToResultsChanged(() => {});
        await Promise.resolve();
        expect((mockRedis as any).duplicate).toHaveBeenCalledTimes(1);

        const endHandler = mockSub.on.mock.calls.find(
          (c: unknown[]) => c[0] === 'end',
        )![1] as () => void;
        (mockSub as any).quit = jest.fn().mockImplementation(async () => {
          endHandler();
        });

        await service.onModuleDestroy();

        expect((mockRedis as any).duplicate).toHaveBeenCalledTimes(1);
      });

      it('re-subscribes after the subscriber connection emits end', async () => {
        const received: Array<number | null> = [];
        service.subscribeToResultsChanged((v) => received.push(v));
        await Promise.resolve();

        expect((mockRedis as any).duplicate).toHaveBeenCalledTimes(1);
        const endHandler = mockSub.on.mock.calls.find(
          (c: unknown[]) => c[0] === 'end',
        )![1] as () => void;
        endHandler();
        await Promise.resolve();
        await Promise.resolve();

        expect((mockRedis as any).duplicate).toHaveBeenCalledTimes(2);
        expect(mockSub.subscribe).toHaveBeenCalledWith('results:changed');

        const messageHandler = mockSub.on.mock.calls.find(
          (c: unknown[]) => c[0] === 'message',
        )![1] as (channel: string, message: string) => void;
        messageHandler('results:changed', '11');
        expect(received).toEqual([11]);
      });
    });

    describe('onModuleDestroy', () => {
      it('calls quit on Redis client', async () => {
        await service.onModuleDestroy();
        expect(mockRedis.quit).toHaveBeenCalled();
      });
    });
  });
});
