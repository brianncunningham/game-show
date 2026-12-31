/**
 * useBuzzerJudge
 *
 * Connects to the judge WebSocket in non-manual buzzer modes.
 * On BUZZ_ACCEPTED: resolves the controllerId → teamId server-side and sets the buzz winner.
 * On BUZZ_EARLY: logs to console (app penalty handling is future work).
 *
 * Only active when buzzerMode is 'phone' or 'hardware'.
 *
 * The socket reconnects by itself (1 s, 2 s, 4 s … up to 10 s apart) when it
 * drops — the judge may be across Wi-Fi and the internet. Recording the
 * winner is retried; if it still fails, the hook reports the winner as
 * unrecorded so the host can record it by hand instead of the round sticking.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { BuzzerMode } from '../../modes/nameThatTune/types';

const GAME_API = '/api/game-show';

const getBuzzerSocketUrl = () => {
  const judgeUrl = import.meta.env['VITE_JUDGE_URL'] as string | undefined;
  if (judgeUrl) return judgeUrl.replace(/^http/, 'ws') + '/ws/buzzer';
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = window.location.port === '4174'
    ? `${window.location.hostname}:3001`
    : window.location.host;
  return `${protocol}//${host}/ws/buzzer`;
};

interface JudgeMessage {
  type: string;
  payload: Record<string, unknown>;
}

interface UseBuzzerJudgeOptions {
  buzzerMode: BuzzerMode;
  /** Called after the buzz winner has been set server-side (for Spotify pause etc.) */
  onBuzzAccepted?: (controllerId: string) => void;
  /** Called when a BUZZ_EARLY is detected (app may apply penalty in future). */
  onBuzzEarly?: (windowId: string, controllerId: string) => void;
}

export interface BuzzerJudgeStatus {
  /** True while the judge socket is open. Always false in manual mode. */
  connected: boolean;
  /** A controller the judge accepted but the game could not record, or null. */
  unrecordedWinner: string | null;
  /** Try recording the unrecorded winner again. */
  retryRecordWinner: () => void;
  /** Dismiss the unrecorded winner warning. */
  dismissUnrecordedWinner: () => void;
}

const RECONNECT_MAX_MS = 10_000;
/** Delays between tries when recording the winner (first try is immediate). */
const RECORD_RETRY_DELAYS_MS = [500, 1500];

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export const useBuzzerJudge = ({ buzzerMode, onBuzzAccepted, onBuzzEarly }: UseBuzzerJudgeOptions): BuzzerJudgeStatus => {
  const onBuzzAcceptedRef = useRef(onBuzzAccepted);
  const onBuzzEarlyRef = useRef(onBuzzEarly);
  onBuzzAcceptedRef.current = onBuzzAccepted;
  onBuzzEarlyRef.current = onBuzzEarly;

  const [connected, setConnected] = useState(false);
  const [unrecordedWinner, setUnrecordedWinner] = useState<string | null>(null);

  /** POST the winner to the game, retrying; on final failure mark it unrecorded. */
  const recordWinner = useCallback(async (controllerId: string) => {
    const url = `${GAME_API}/buzz/controller/${encodeURIComponent(controllerId)}`;
    for (let attempt = 0; attempt <= RECORD_RETRY_DELAYS_MS.length; attempt++) {
      if (attempt > 0) await sleep(RECORD_RETRY_DELAYS_MS[attempt - 1]);
      try {
        const r = await fetch(url, { method: 'POST', credentials: 'include' });
        if (r.ok) {
          setUnrecordedWinner(current => (current === controllerId ? null : current));
          onBuzzAcceptedRef.current?.(controllerId);
          return;
        }
        console.warn(`[BuzzerJudge] buzz/controller/${controllerId} responded ${r.status} (try ${attempt + 1})`);
      } catch (err) {
        console.warn(`[BuzzerJudge] buzz/controller/${controllerId} failed (try ${attempt + 1})`, err);
      }
    }
    setUnrecordedWinner(controllerId);
  }, []);

  useEffect(() => {
    if (buzzerMode === 'manual') {
      setConnected(false);
      return;
    }

    let socket: WebSocket | null = null;
    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectDelayMs = 1000;

    const connect = () => {
      socket = new WebSocket(getBuzzerSocketUrl());

      socket.onopen = () => {
        if (cancelled) return;
        reconnectDelayMs = 1000;
        setConnected(true);
      };

      socket.onclose = () => {
        if (cancelled) return;
        setConnected(false);
        console.warn(`[BuzzerJudge] WebSocket closed — reconnecting in ${reconnectDelayMs / 1000}s`);
        reconnectTimer = setTimeout(connect, reconnectDelayMs);
        reconnectDelayMs = Math.min(reconnectDelayMs * 2, RECONNECT_MAX_MS);
      };

      socket.onmessage = (event: MessageEvent<string>) => {
        if (cancelled) return;
        let msg: JudgeMessage;
        try {
          msg = JSON.parse(event.data) as JudgeMessage;
        } catch {
          return;
        }

        if (msg.type === 'BUZZ_ACCEPTED') {
          const controllerId = msg.payload.controllerId as string | undefined;
          if (!controllerId) return;
          console.log(`[BuzzerJudge] BUZZ_ACCEPTED controllerId=${controllerId} — resolving to team`);
          void recordWinner(controllerId);
        }

        if (msg.type === 'BUZZ_EARLY') {
          const windowId = msg.payload.windowId as string | undefined;
          const controllerId = msg.payload.controllerId as string | undefined;
          if (windowId && controllerId) {
            console.warn(`[BuzzerJudge] BUZZ_EARLY windowId=${windowId} controllerId=${controllerId}`);
            void fetch(`${GAME_API}/penalized-controller/${encodeURIComponent(controllerId)}`, {
              method: 'POST',
              credentials: 'include',
            });
            onBuzzEarlyRef.current?.(windowId, controllerId);
          }
        }
      };

      // An error is always followed by onclose, which schedules the reconnect.
      socket.onerror = () => {
        if (!cancelled) console.warn('[BuzzerJudge] WebSocket error');
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
      setConnected(false);
    };
  }, [buzzerMode, recordWinner]);

  const retryRecordWinner = useCallback(() => {
    if (unrecordedWinner) void recordWinner(unrecordedWinner);
  }, [unrecordedWinner, recordWinner]);

  const dismissUnrecordedWinner = useCallback(() => {
    setUnrecordedWinner(null);
  }, []);

  return { connected, unrecordedWinner, retryRecordWinner, dismissUnrecordedWinner };
};
