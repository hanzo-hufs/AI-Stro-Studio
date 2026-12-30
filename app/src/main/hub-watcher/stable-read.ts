import { createHash } from 'node:crypto';
import { HUB_TIMING } from '../../../contracts/hub-events';

export interface HubClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  schedule(fn: () => void, ms: number): () => void;
}

export const systemClock: HubClock = {
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  schedule(fn, ms) {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

export function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function retry(read: () => Promise<Uint8Array>, clock: HubClock, active: () => boolean): Promise<Uint8Array> {
  let attempt = 0;
  for (;;) {
    if (!active()) throw new Error('Observation superseded');
    try {
      return await read();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      const delay = HUB_TIMING.readRetryDelaysMs[attempt++];
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '') || delay === undefined) throw error;
      await clock.sleep(delay);
    }
  }
}

/** 연속 2회 읽기가 같을 때만 내용과 그 해시를 돌려준다. */
export async function readStableHashed(
  read: () => Promise<Uint8Array>, clock = systemClock, active = () => true,
): Promise<{ readonly bytes: Buffer; readonly hash: string }> {
  const deadline = clock.now() + HUB_TIMING.settleForceParseMs;
  do {
    const first = digest(await retry(read, clock, active));
    const second = Buffer.from(await retry(read, clock, active));
    if (first === digest(second)) return { bytes: second, hash: first };
    await clock.sleep(HUB_TIMING.settleMs);
  } while (clock.now() < deadline && active());
  throw new Error('No stable pair of reads within the settle window');
}

export async function readStable(read: () => Promise<Uint8Array>, clock = systemClock, active = () => true): Promise<Buffer> {
  return (await readStableHashed(read, clock, active)).bytes;
}
