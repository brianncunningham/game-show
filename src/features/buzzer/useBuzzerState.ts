import { useEffect, useState } from 'react';
import { connectBuzzerSocket } from './buzzerConnection';

export type JudgeState = 'IDLE' | 'ARMED' | 'LOCKED';

export interface BuzzerEvent {
  type: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

const MAX_LOG = 50;

export const useBuzzerState = () => {
  const [judgeState, setJudgeState] = useState<JudgeState>('IDLE');
  const [eventLog, setEventLog] = useState<BuzzerEvent[]>([]);
  useEffect(() => {
    const onMessage = (ev: MessageEvent<string>) => {
      const msg = JSON.parse(ev.data) as BuzzerEvent;

      setEventLog(prev => [msg, ...prev].slice(0, MAX_LOG));

      if (msg.type === 'STATE') {
        const payload = msg.payload as { state: JudgeState };
        setJudgeState(payload.state);
      }
      if (msg.type === 'BUZZ_ACCEPTED') {
        setJudgeState('LOCKED');
      }
    };

    return connectBuzzerSocket({ onMessage });
  }, []);

  return { judgeState, eventLog };
};
