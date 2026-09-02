import { Test } from '@nestjs/testing';
import type { MessageEvent } from '@nestjs/common';
import { EventsController } from '../events.controller';
import { RedisService } from '../../redis/redis.service';

describe('EventsController', () => {
  let controller: EventsController;
  let handlers: Array<(version: number | null) => void>;
  let unsubscribes: jest.Mock[];

  beforeEach(async () => {
    handlers = [];
    unsubscribes = [];
    const redisMock: Partial<RedisService> = {
      getResultsVersion: jest.fn().mockResolvedValue(7),
      subscribeToResultsChanged: jest.fn(
        (handler: (version: number | null) => void) => {
          handlers.push(handler);
          const unsub = jest.fn();
          unsubscribes.push(unsub);
          return unsub;
        },
      ),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [EventsController],
      providers: [{ provide: RedisService, useValue: redisMock }],
    }).compile();

    controller = moduleRef.get<EventsController>(EventsController);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  it('emits an initial results event with the current version', async () => {
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await flush();

    expect(events[0]).toMatchObject({ type: 'results', data: { version: 7 } });
    sub.unsubscribe();
  });

  it('forwards published versions as results events', async () => {
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await flush();

    for (const handler of handlers) handler(8);

    expect(events[1]).toMatchObject({ type: 'results', data: { version: 8 } });
    sub.unsubscribe();
  });

  it('unsubscribes the Redis handler on teardown', async () => {
    const sub = controller.results().subscribe();
    await flush();
    expect(unsubscribes).toHaveLength(1);
    expect(unsubscribes[0]).not.toHaveBeenCalled();
    sub.unsubscribe();
    expect(unsubscribes[0]).toHaveBeenCalled();
  });

  it('does not emit after teardown', async () => {
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await flush();
    sub.unsubscribe();

    for (const handler of handlers) handler(9);
    await flush();

    expect(events).toHaveLength(1); // initial event only
  });

  it('emits a ping heartbeat every 25 seconds', async () => {
    jest.useFakeTimers();
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(25000);

    const pings = events.filter((e) => e.type === 'ping');
    expect(pings).toHaveLength(1);
    expect(pings[0]).toMatchObject({ type: 'ping', data: '' });
    sub.unsubscribe();
  });
});
