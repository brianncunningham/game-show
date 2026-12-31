import { useEffect, useState } from 'react';
import { Chip, Stack, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from '@mui/material';

const OPTIONS = [
  { value: 'wired', label: 'Wired' },
  { value: 'buzzair', label: 'BuzzAir' },
  { value: 'both', label: 'Both' },
] as const;

type HardwareSource = typeof OPTIONS[number]['value'];
interface SourceState {
  source: HardwareSource;
  statuses: Record<HardwareSource, { connected: boolean; detail: string }>;
}

async function fetchSource(options: RequestInit): Promise<SourceState> {
  const response = await fetch('/api/buzzer-source', options);
  if (!response.ok) throw new Error(`Buzzer source request failed (${response.status})`);
  return response.json() as Promise<SourceState>;
}

export function HardwareSourceSelector() {
  const [state, setState] = useState<SourceState | null>(null);
  const [pending, setPending] = useState<HardwareSource | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [switchError, setSwitchError] = useState(false);

  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const next = await fetchSource({ signal: controller.signal });
        if (controller.signal.aborted) return;
        setState(next);
        setStatusError(false);
      } catch {
        if (!controller.signal.aborted) setStatusError(true);
      }
    };
    void refresh();
    const interval = setInterval(() => { void refresh(); }, 5000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [pending]);

  const select = async (source: HardwareSource | null) => {
    if (!source || pending) return;
    setPending(source);
    setSwitchError(false);
    try {
      setState(await fetchSource({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      }));
      setStatusError(false);
    } catch {
      setSwitchError(true);
    } finally {
      setPending(null);
    }
  };

  return (
    <Stack spacing={0.75} alignItems="flex-start">
      <Typography variant="subtitle2" color="text.secondary">Hardware Source</Typography>
      <ToggleButtonGroup
        aria-label="Hardware Source"
        exclusive
        size="small"
        value={pending ?? state?.source ?? null}
        disabled={pending !== null}
        onChange={(_event, source: HardwareSource | null) => { void select(source); }}
      >
        {OPTIONS.map(({ value, label }) => {
          const status = statusError ? undefined : state?.statuses[value];
          const detail = status?.detail ?? (statusError ? 'Unknown' : 'Checking…');
          const partial = detail === 'Wired only' || detail === 'BuzzAir only';
          const color = status?.connected && !partial ? 'success' : status ? 'warning' : 'default';
          return (
            <ToggleButton key={value} value={value} sx={{ flexDirection: 'column', gap: 0.5, textTransform: 'none' }}>
              {label}
              <Tooltip title={detail}>
                <Chip component="span" label={detail} color={color} variant="outlined" size="small" />
              </Tooltip>
            </ToggleButton>
          );
        })}
      </ToggleButtonGroup>
      {(switchError || statusError) && (
        <Typography role="alert" variant="caption" color="error">
          {switchError ? 'Could not change hardware source. Try again.' : 'Could not load hardware source status.'}
        </Typography>
      )}
    </Stack>
  );
}
