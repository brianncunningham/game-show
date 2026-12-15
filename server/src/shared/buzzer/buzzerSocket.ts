/**
 * Buzzer WebSocket channel — /ws/buzzer
 *
 * Broadcasts all judge events to connected clients.
 * Sends a STATE snapshot on each new connection.
 */

import type { Server as HttpServer } from 'http';
import { WebSocket } from 'ws';
import { judgeController } from './judgeController.js';
import { gameShowStore } from '../../modes/nameThatTune/store.js';
import { registerWsPath, initWebSocketManager } from '../services/webSocketManager.js';
import type { JudgeToAppMessage } from './types.js';

const sockets = new Set<WebSocket>();

const broadcast = (message: JudgeToAppMessage) => {
  const raw = JSON.stringify(message);
  for (const socket of sockets) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(raw);
    }
  }
};

export const attachBuzzerSocket = (server: HttpServer): void => {
  initWebSocketManager(server);

  judgeController.onEvent((message) => {
    // Clear penalties when a new window opens (client handles adding via API on BUZZ_EARLY)
    if (message.type === 'WINDOW_STATE') {
      const payload = message.payload as { windowState: string; isSteal?: boolean; eligibleControllers?: string[]; lockedOutControllers?: string[] };
      if (payload.windowState === 'WAITING' && payload.isSteal) {
        // Clear penalties for controllers that are eligible again. No list = everyone
        // eligible; an empty list = nobody left. Never clear one locked out of this window.
        const eligible = payload.eligibleControllers;
        const lockedOut = payload.lockedOutControllers ?? [];
        const penalized = gameShowStore.getState().roundState.penalizedControllerIds;
        const toRemove = (eligible ? penalized.filter(id => eligible.includes(id)) : penalized)
          .filter(id => !lockedOut.includes(id));
        for (const id of toRemove) {
          gameShowStore.removePenalizedController(id);
        }
      } else if (payload.windowState === 'WAITING' && !payload.isSteal) {
        // Fresh round — clear all penalties
        const penalized = [...gameShowStore.getState().roundState.penalizedControllerIds];
        for (const id of penalized) {
          gameShowStore.removePenalizedController(id);
        }
      }
    }
    broadcast(message);
  });

  registerWsPath('/ws/buzzer', (socket) => {
    sockets.add(socket);
    const { windowId, windowState } = judgeController.getWindowState();
    socket.send(JSON.stringify({
      type: 'WINDOW_STATE',
      timestamp: new Date().toISOString(),
      payload: { windowId, windowState },
    }));
    socket.on('close', () => sockets.delete(socket));
  });
};
