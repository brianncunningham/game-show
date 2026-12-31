const BASE = (import.meta.env['VITE_JUDGE_URL'] as string | undefined)
  ? `${import.meta.env['VITE_JUDGE_URL'] as string}/api/buzzer`
  : '/api/buzzer';

// ---------------------------------------------------------------------------
// Protocol v2 — window-based commands
// ---------------------------------------------------------------------------

export interface OpenWindowParams {
  windowId: string;
  eligibleControllers: string[];
  earlyBuzzPenalty: boolean;
  isSteal?: boolean;
}

/** Open a new buzzing window in WAITING state. Any existing window is closed first. */
export const openWindow = (params: OpenWindowParams): Promise<void> =>
  postCommand('open-window', params);

/** Arm the active window — WAITING → ARMED. Song has resumed; buzzes are now accepted. */
export const armWindow = (windowId: string): Promise<void> =>
  postCommand('arm-window', { windowId });

/** Close the active window without a winner (before a steal window or round end). */
export const closeWindow = (windowId: string): Promise<void> =>
  postCommand('close-window', { windowId });

/** Hard reset — close any active window and return to idle. */
export const resetJudge = (): Promise<void> => postCommand('reset');

// ---------------------------------------------------------------------------
// Failure reporting for the window commands above
//
// Each command rejects with a BuzzerCommandError when the judge can't be
// reached or doesn't answer 2xx (Pi down → proxy 502, judge silent → 504,
// BuzzAir relay with no Hive Bridge → 503). Every failure is also passed to
// onBuzzerCommandError listeners, so the host screen can show it once rather
// than every caller handling it.
// ---------------------------------------------------------------------------

export class BuzzerCommandError extends Error {
  constructor(
    public readonly command: string,
    public readonly status: number | null,
    detail: string,
  ) {
    super(`Buzzer ${command} failed: ${detail}`);
    this.name = 'BuzzerCommandError';
  }
}

type BuzzerErrorListener = (error: BuzzerCommandError) => void;
const errorListeners = new Set<BuzzerErrorListener>();

/** Be told about every failed window command. Returns an unsubscribe function. */
export const onBuzzerCommandError = (listener: BuzzerErrorListener): (() => void) => {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
};

function fail(error: BuzzerCommandError): never {
  console.warn(`[BuzzerApi] ${error.message}`);
  errorListeners.forEach(listener => listener(error));
  throw error;
}

async function postCommand(command: string, body?: unknown): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/${command}`, {
      method: 'POST',
      ...(body === undefined ? {} : {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
  } catch (err) {
    fail(new BuzzerCommandError(command, null, err instanceof Error ? err.message : String(err)));
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    fail(new BuzzerCommandError(command, response.status, `${response.status} ${text}`.trim()));
  }
}

// ---------------------------------------------------------------------------
// Diagnostics / legacy
// ---------------------------------------------------------------------------

/** @deprecated Use openWindow + armWindow instead. */
export const armJudge = async (): Promise<void> => {
  await fetch(`${BASE}/arm`, { method: 'POST' });
};

export const simulateBuzz = async (controllerId: string): Promise<void> => {
  await fetch(`${BASE}/simulate/${encodeURIComponent(controllerId)}`, {
    method: 'POST',
  });
};

export const ledTest = async (active: boolean): Promise<void> => {
  await fetch(`${BASE}/led-test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active }),
  });
};

export const ledEffect = async (effect: string, params: Record<string, unknown> = {}): Promise<void> => {
  await fetch(`${BASE}/led-effect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ effect, ...params }),
  });
};

export const ledPixel = async (index: number): Promise<void> => {
  await fetch(`${BASE}/led-pixel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ index }),
  });
};
