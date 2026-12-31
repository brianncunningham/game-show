export type HardwareSource = 'wired' | 'buzzair' | 'both';

interface SourceStatus {
  connected: boolean;
  detail: string;
  url: string | null;
}

const legacyUrl = process.env['JUDGE_URL'] || null;
const buzzAirUrl = process.env['BUZZAIR_JUDGE_URL'] || 'http://127.0.0.1:3002';
const hubUrl = process.env['HUB_JUDGE_URL'] || 'http://127.0.0.1:3004';

function getLegacySource(): HardwareSource {
  const url = legacyUrl?.replace(/\/$/, '');
  if (url === buzzAirUrl.replace(/\/$/, '') || url?.endsWith(':3002')) return 'buzzair';
  if (url === hubUrl.replace(/\/$/, '') || url?.endsWith(':3004')) return 'both';
  return 'wired';
}

const legacySource = getLegacySource();
const urls: Record<HardwareSource, string | null> = {
  wired: process.env['WIRED_JUDGE_URL'] || (legacySource === 'wired' ? legacyUrl : null),
  buzzair: process.env['BUZZAIR_JUDGE_URL'] || (legacySource === 'buzzair' ? legacyUrl : buzzAirUrl),
  both: process.env['HUB_JUDGE_URL'] || (legacySource === 'both' ? legacyUrl : hubUrl),
};

export const isHardwareSource = (value: unknown): value is HardwareSource =>
  value === 'wired' || value === 'buzzair' || value === 'both';

const configuredSource = process.env['HARDWARE_SOURCE'];
let source: HardwareSource = isHardwareSource(configuredSource) ? configuredSource : legacySource;
const listeners = new Set<(source: HardwareSource, activeUrl: string | null) => void>();

export const getHardwareSource = (): HardwareSource => source;
export const getActiveJudgeUrl = (): string | null => urls[source];

export function setHardwareSource(next: HardwareSource): void {
  if (next === source) return;
  source = next;
  for (const listener of listeners) listener(source, getActiveJudgeUrl());
}

export function onHardwareSourceChange(listener: (source: HardwareSource, activeUrl: string | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

async function probe(source: HardwareSource): Promise<SourceStatus> {
  const url = urls[source];
  if (!url) return { connected: true, detail: 'Local judge', url };

  const offline = { connected: false, detail: 'Offline', url };
  try {
    const base = new URL(url);
    base.port ||= '3001';
    const signal = AbortSignal.timeout(1500);
    const get = (endpoint: string) => fetch(new URL(`/api/buzzer/${endpoint}`, base), { signal });
    if (source === 'both') {
      const response = await get('sources');
      if (response.ok) {
        const status = await response.json().catch(() => null);
        if (status && typeof status.wired === 'boolean' && typeof status.buzzair === 'boolean') {
          return {
            connected: status.wired || status.buzzair,
            detail: status.wired && status.buzzair ? 'Connected'
              : status.wired ? 'Wired only'
              : status.buzzair ? 'BuzzAir only'
              : 'Offline',
            url,
          };
        }
      } else {
        await response.body?.cancel();
      }
    }
    const response = await get('state');
    await response.body?.cancel();
    if (response.ok) return { connected: true, detail: 'Connected', url };
    if (source === 'buzzair' && response.status === 503) return { ...offline, detail: 'Bridge offline' };
  } catch {
    return offline;
  }
  return offline;
}

export async function getSourceStatus(): Promise<Record<HardwareSource, SourceStatus>> {
  const [wired, buzzair, both] = await Promise.all([probe('wired'), probe('buzzair'), probe('both')]);
  return { wired, buzzair, both };
}
