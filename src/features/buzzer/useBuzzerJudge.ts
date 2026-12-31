/**
 * useBuzzerJudge
 *
 * Connects to the judge WebSocket in non-manual buzzer modes.
 * On BUZZ_ACCEPTED: resolves the controllerId → teamId server-side and sets the buzz winner.
 * On BUZZ_EARLY: logs to console (app penalty handling is future work).
 *
 * Only active when buzzerMode is 'phone' or 'hardware'.
 */

import { useEffect, useRef } from 'react';
import type { BuzzerMode } from '../../modes/nameThatTune/types';
import { connectBuzzerSocket } from './buzzerConnection';

const GAME_API = '/api/game-show';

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

export const useBuzzerJudge = ({ buzzerMode, onBuzzAccepted, onBuzzEarly }: UseBuzzerJudgeOptions) => {
  const onBuzzAcceptedRef = useRef(onBuzzAccepted);
  const onBuzzEarlyRef = useRef(onBuzzEarly);
  onBuzzAcceptedRef.current = onBuzzAccepted;
  onBuzzEarlyRef.current = onBuzzEarly;

  useEffect(() => {
    if (buzzerMode === 'manual') return;

    let cancelled = false;
    const disconnect = connectBuzzerSocket({
      onMessage: (event) => {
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
          void fetch(`${GAME_API}/buzz/controller/${encodeURIComponent(controllerId)}`, {
            method: 'POST',
            credentials: 'include',
          }).then(r => {
            if (!r.ok) {
              console.warn(`[BuzzerJudge] buzz/controller/${controllerId} responded ${r.status}`);
            } else if (!cancelled) {
              onBuzzAcceptedRef.current?.(controllerId);
            }
          });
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
      },
    });

    return () => {
      cancelled = true;
      disconnect();
    };
  }, [buzzerMode]);
};
