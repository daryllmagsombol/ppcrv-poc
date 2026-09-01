import { Controller, MessageEvent, Sse } from '@nestjs/common';
import { Observable } from 'rxjs';
import { Public } from '../auth/public.decorator';
import { RedisService } from '../redis/redis.service';

const HEARTBEAT_INTERVAL_MS = 25000;

@Public()
@Controller()
export class EventsController {
  constructor(private readonly redis: RedisService) {}

  /**
   * Push channel for result changes. Named SSE events only:
   * - `results` — data: {"version":<number>}; emitted once on connect (current
   *   version) and on every ETL publish of `results:changed`.
   * - `ping` — keepalive comment-equivalent every 25 s so the ALB idle timeout
   *   (60 s default) never cuts the connection. Clients never listen for it.
   */
  @Sse('api/events/results')
  results(): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let tornDown = false;
      const teardowns: Array<() => void> = [];

      void this.redis
        .getResultsVersion()
        .then((version) => {
          if (!tornDown) subscriber.next({ type: 'results', data: { version } });
        })
        .catch(() => {
          // Initial version unavailable (Redis down) — the web client's
          // mount fetch + 5-minute safety net cover staleness.
        });

      teardowns.push(
        this.redis.subscribeToResultsChanged((version) => {
          if (!tornDown) subscriber.next({ type: 'results', data: { version } });
        }),
      );

      const heartbeat = setInterval(() => {
        if (!tornDown) subscriber.next({ type: 'ping', data: '' });
      }, HEARTBEAT_INTERVAL_MS);
      teardowns.push(() => clearInterval(heartbeat));

      return () => {
        tornDown = true;
        for (const teardown of teardowns) teardown();
      };
    });
  }
}
