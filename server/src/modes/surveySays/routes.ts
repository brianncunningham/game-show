import { Router } from 'express';
import { request as httpRequest } from 'http';
import { surveySaysStore } from './store.js';
import { createSSSave, deleteSSSave, listSSSaves, loadSSSave, patchSSSaveConfig, updateSSSave } from './saveService.js';
import { addKnownPlayers, deleteKnownPlayer, listKnownPlayers } from '../../shared/services/knownPlayersService.js';
import { sendToPico } from '../../shared/buzzer/inputs/hardwareInput.js';
import { judgeController } from '../../shared/buzzer/judgeController.js';
import { getActiveJudgeUrl } from '../../shared/buzzer/judgeRouter.js';
import type { SurveySaysConfig, SurveyTeam } from './types.js';

const router = Router();

// When running as hardware relay on Pi (HARDWARE_INPUT=1), this process is a dumb judge only.
// All game logic (LEDs, recordBuzz) must run via the VPS sniffer to avoid double-firing.
const IS_PI = process.env['HARDWARE_INPUT'] === '1';

// ─── Auto-record face-off buzz from hardware ─────────────────────────────────
// When a wand buzzes in during the ss-faceoff window, BUZZ_ACCEPTED fires.
// Map the controllerId → teamId and call recordBuzz automatically.
export function handlePiWandTestBuzz(controllerId: string): void {
  const { teams, config, controllerAssignments } = surveySaysStore.getState();
  let teamId: string | undefined;
  if (config.buzzerMode === 'hardware-team') {
    teamId = teams[Number(controllerId) - 1]?.id;
  } else {
    teamId = controllerAssignments.find(a => a.controllerId === controllerId)?.teamId;
  }
  if (teamId) piLed({ effect: 'flash', color: teamColor(teamId), flashes: 2, on_ms: 150, off_ms: 80 });
}

export function handlePiBuzzAccepted(windowId: string | null, controllerId: string): void {
  if (windowId !== 'ss-faceoff') return;
  const { controllerAssignments, teams, config } = surveySaysStore.getState();
  // Team hardware: controller 1 → team-1, controller 2 → team-2
  const teamIdFromTeamMode = config.buzzerMode === 'hardware-team'
    ? teams[Number(controllerId) - 1]?.id ?? null
    : null;
  const assignment = controllerAssignments.find(a => a.controllerId === controllerId);
  const teamId = teamIdFromTeamMode ?? assignment?.teamId ?? teams.find(t =>
    t.players.some((_, i) => String(i + 1) === controllerId || String(5 + i + 1) === controllerId)
  )?.id;
  if (!teamId) {
    console.warn(`[SS] BUZZ_ACCEPTED on ss-faceoff: no team found for controller ${controllerId}`);
    return;
  }
  console.log(`[SS] Auto-recording faceoff buzz: controller ${controllerId} → team ${teamId}`);
  const color = teamColor(teamId);
  piLed({ effect: 'flash', color, flashes: 3, on_ms: 120, off_ms: 80 });
  surveySaysStore.recordBuzz(teamId);
  // Close window immediately so subsequent presses get DISABLED (not LOCKED) → no red flash on Pico
  judgeController.closeWindow('ss-faceoff');
  piJudge('close-window', { windowId: 'ss-faceoff' });
}

judgeController.onEvent((event) => {
  if (IS_PI || getActiveJudgeUrl()) return;
  if (event.type !== 'BUZZ_ACCEPTED') return;
  const payload = event.payload as { windowId: string | null; controllerId: string };
  if (payload.windowId === 'ss-wand-test') {
    // Local (non-proxy) mode: judge fires on VPS directly; use same LED handler
    handlePiWandTestBuzz(payload.controllerId);
    return;
  }
  handlePiBuzzAccepted(payload.windowId, payload.controllerId);
});

// ─── Buzzer helpers ───────────────────────────────────────────────────────────

/**
 * Returns the controller IDs eligible to buzz for the current face-off.
 * Looks up each team's face-off player by index in controllerAssignments.
 * Falls back to [] (all eligible) if no assignments exist.
 */
function faceOffWandIds(): string[] {
  const { teams, roundState, controllerAssignments, config } = surveySaysStore.getState();
  // Team hardware: fixed mapping — controller 1 = team 1, controller 2 = team 2
  if (config.buzzerMode === 'hardware-team') return ['1', '2'];
  if (!controllerAssignments.length) return [];
  const idx = roundState.faceOffPlayerIndex;
  const ids: string[] = [];
  for (const team of teams) {
    if (!team.players.length) continue;
    const playerName = team.players[idx % team.players.length];
    const assignment = controllerAssignments.find(a => a.teamId === team.id && a.playerName === playerName);
    if (assignment) ids.push(assignment.controllerId);
  }
  return ids.length === 2 ? ids : [];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Relay a buzzer command to the Pi's judge over HTTP.
 * Awaits the response and retries once on failure (network hiccup / Pi busy),
 * logging clearly on final failure so a missed arm during real gameplay is
 * diagnosable instead of silently swallowed.
 */
function piJudge(path: string, body: Record<string, unknown>, attempt = 1): Promise<boolean> {
  const judgeUrl = getActiveJudgeUrl();
  if (!judgeUrl) return Promise.resolve(true); // local mode: VPS judge handles it directly

  const attemptOnce = (): Promise<boolean> => new Promise((resolve) => {
    try {
      const u = new URL(judgeUrl);
      const bodyStr = JSON.stringify(body);
      const req = httpRequest({
        hostname: u.hostname,
        port: Number(u.port) || 3001,
        path: `/api/buzzer/${path}`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bodyStr) },
        timeout: 2000,
      }, (res) => {
        res.resume();
        resolve((res.statusCode ?? 500) < 400);
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', (err) => {
        console.warn(`[SS] piJudge ${path} (attempt ${attempt}) failed: ${err.message}`);
        resolve(false);
      });
      req.write(bodyStr);
      req.end();
    } catch (err) {
      console.warn(`[SS] piJudge ${path} (attempt ${attempt}) threw: ${(err as Error).message}`);
      resolve(false);
    }
  });

  return attemptOnce().then(async (ok) => {
    if (ok) return true;
    if (getActiveJudgeUrl() !== judgeUrl) return false;
    if (attempt < 2) {
      console.warn(`[SS] piJudge ${path} retrying (attempt ${attempt + 1})...`);
      return piJudge(path, body, attempt + 1);
    }
    console.error(`[SS] piJudge ${path} FAILED after ${attempt} attempts — Pi hardware buzzers may not be armed! body=${JSON.stringify(body)}`);
    return false;
  });
}

function piLed(params: Record<string, unknown>): void {
  const judgeUrl = getActiveJudgeUrl();
  if (judgeUrl) {
    try {
      const u = new URL(judgeUrl);
      const body = JSON.stringify(params);
      const req = httpRequest({
        hostname: u.hostname,
        port: Number(u.port) || 3001,
        path: '/api/buzzer/led-effect',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      });
      req.on('error', () => { /* fire and forget */ });
      req.write(body);
      req.end();
    } catch { /* ignore */ }
  } else {
    sendToPico({ event: 'LED_EFFECT', ...params });
  }
}

const TEAM_COLORS: Record<string, number[]> = {
  'team-1': [0, 229, 255],   // cyan
  'team-2': [255, 106, 0],   // orange
};

const teamColor = (teamId: string): number[] =>
  TEAM_COLORS[teamId] ?? [255, 255, 255];

// ─── State ───────────────────────────────────────────────────────────────────

router.get('/state', (_req, res) => {
  res.json(surveySaysStore.getState());
});

router.post('/reset', (_req, res) => {
  res.json(surveySaysStore.reset());
});

// ─── Config ──────────────────────────────────────────────────────────────────

router.patch('/config', (req, res) => {
  const patch = req.body as Partial<SurveySaysConfig>;
  const current = surveySaysStore.getState();
  res.json(surveySaysStore.updateConfig({ config: { ...current.config, ...patch } }));
});

router.patch('/teams/:teamId/name', (req, res) => {
  const { name } = req.body as { name?: string };
  if (!name?.trim()) { res.status(400).json({ error: 'name required' }); return; }
  res.json(surveySaysStore.setTeamName(req.params.teamId, name.trim()));
});

router.post('/teams/:teamId/score/adjust', (req, res) => {
  const { delta } = req.body as { delta?: number };
  if (typeof delta !== 'number') { res.status(400).json({ error: 'delta required' }); return; }
  res.json(surveySaysStore.adjustScore(req.params.teamId, delta));
});

// ─── Intro ───────────────────────────────────────────────────────────────────

router.post('/intro/hide', (_req, res) => {
  res.json(surveySaysStore.setShowIntro(false));
});

router.post('/intro/show', (_req, res) => {
  piLed({ effect: 'marquee', color: [160, 0, 255], color2: [255, 200, 0], bulb_size: 4, gap_size: 3, speed_ms: 28 });
  res.json(surveySaysStore.setShowIntro(true));
});

router.post('/wand-test/show', (_req, res) => {
  const { config } = surveySaysStore.getState();
  const isTeamMode = config.buzzerMode === 'hardware-team';
  const eligible = isTeamMode ? ['1', '2'] : [];
  // Keep window in WAITING state (not armed): no game_armed() blue pulse, no LOCKED state.
  // BUZZ_RECEIVED fires for every press; VPS sniffer handles team-color LED via handlePiWandTestBuzz.
  // Ineligible controllers get BUZZ_REJECTED(INELIGIBLE) → no Pico red flash.
  judgeController.openWindow({ windowId: 'ss-wand-test', eligibleControllers: eligible, earlyBuzzPenalty: false });
  piJudge('open-window', { windowId: 'ss-wand-test', eligibleControllers: eligible, earlyBuzzPenalty: false });
  res.json(surveySaysStore.showWandTest());
});

router.post('/wand-test/hide', (_req, res) => {
  judgeController.closeWindow('ss-wand-test');
  piJudge('close-window', { windowId: 'ss-wand-test' });
  res.json(surveySaysStore.hideWandTest());
});

// ─── Board management ────────────────────────────────────────────────────────

router.post('/boards', (req, res) => {
  const { boards } = req.body as { boards?: unknown[] };
  if (!Array.isArray(boards)) { res.status(400).json({ error: 'boards array required' }); return; }
  res.json(surveySaysStore.setBoards(boards as import('./types.js').SurveyBoard[]));
});

router.post('/board/load/:boardId', (req, res) => {
  const { boardId } = req.params;
  const board = surveySaysStore.getState().boards.find(b => b.id === boardId);
  if (!board) { res.status(404).json({ error: 'Board not found' }); return; }
  piLed({ effect: 'flash', color: [0, 80, 220], flashes: 2, on_ms: 150, off_ms: 80 });
  res.json(surveySaysStore.loadBoard(boardId));
});

// ─── Face-off ────────────────────────────────────────────────────────────────

router.post('/faceoff/show-board', (_req, res) => {
  res.json(surveySaysStore.showBoard());
});

// Reveal the question AND arm the buzzers in one step. No arming LED (by design).
router.post('/faceoff/reveal-question', (_req, res) => {
  const { config } = surveySaysStore.getState();
  const eligible = faceOffWandIds();
  judgeController.openWindow({ windowId: 'ss-faceoff', eligibleControllers: eligible, earlyBuzzPenalty: false });
  judgeController.armWindow('ss-faceoff');
  // Also open/arm on Pi's judge (proxy mode — Pi handles physical buzzes).
  // Sequential + awaited (with retry) so a dropped request can't leave the
  // real hardware window un-armed while the host believes buzzers are live.
  void (async () => {
    const opened = await piJudge('open-window', { windowId: 'ss-faceoff', eligibleControllers: eligible, earlyBuzzPenalty: false });
    if (!opened) return; // failure already logged; don't arm a window that was never opened
    const armed = await piJudge('arm-window', { windowId: 'ss-faceoff' });
    if (armed && config.buzzerMode !== 'manual') piLed({ effect: 'off' });
  })();
  res.json(surveySaysStore.revealQuestion());
});

router.post('/faceoff/buzz/:teamId', (req, res) => {
  const color = teamColor(req.params.teamId);
  piLed({ effect: 'flash', color, flashes: 3, on_ms: 120, off_ms: 80 });
  judgeController.closeWindow('ss-faceoff');
  piJudge('close-window', { windowId: 'ss-faceoff' });
  res.json(surveySaysStore.recordBuzz(req.params.teamId));
});

// The currently-answering team gave a correct answer (rank). Resolution is automatic.
router.post('/faceoff/answer/:rank', (req, res) => {
  const rank = parseInt(req.params.rank, 10);
  if (isNaN(rank)) { res.status(400).json({ error: 'rank must be a number' }); return; }
  piLed({ effect: 'flash', color: [0, 255, 60], flashes: 3, on_ms: 150, off_ms: 80 });
  res.json(surveySaysStore.faceOffAnswer(rank));
});

// The currently-answering team was wrong. Turn passes / resolves automatically.
router.post('/faceoff/strike', (_req, res) => {
  piLed({ effect: 'flash', color: [255, 20, 0], flashes: 4, on_ms: 120, off_ms: 80 });
  res.json(surveySaysStore.faceOffStrike());
});

// ─── Play or Pass ─────────────────────────────────────────────────────────────

router.post('/playorpass/:choice', (req, res) => {
  const choice = req.params.choice as 'play' | 'pass';
  if (choice !== 'play' && choice !== 'pass') {
    res.status(400).json({ error: 'choice must be play or pass' });
    return;
  }
  res.json(surveySaysStore.setPlayOrPass(choice));
});

// ─── Main Play ───────────────────────────────────────────────────────────────

router.post('/answer/reveal/:rank', (req, res) => {
  const rank = parseInt(req.params.rank, 10);
  if (isNaN(rank)) { res.status(400).json({ error: 'rank must be a number' }); return; }
  piLed({ effect: 'flash', color: [0, 255, 60], flashes: 3, on_ms: 150, off_ms: 80 });
  res.json(surveySaysStore.revealAnswer(rank));
});

router.post('/answer/reveal-post/:rank', (req, res) => {
  const rank = parseInt(req.params.rank, 10);
  if (isNaN(rank)) { res.status(400).json({ error: 'rank must be a number' }); return; }
  res.json(surveySaysStore.revealAnswerPostRound(rank));
});

router.post('/strike', (_req, res) => {
  piLed({ effect: 'flash', color: [255, 20, 0], flashes: 4, on_ms: 120, off_ms: 80 });
  res.json(surveySaysStore.addStrike());
});

// ─── Steal ───────────────────────────────────────────────────────────────────

router.post('/steal/team/:teamId', (req, res) => {
  const color = teamColor(req.params.teamId);
  piLed({ effect: 'marquee', color, speed_ms: 30 });
  res.json(surveySaysStore.setStealingTeam(req.params.teamId));
});

router.post('/steal/success/:rank', (req, res) => {
  const rank = parseInt(req.params.rank, 10);
  const { stealingTeamId } = surveySaysStore.getState().roundState;
  const color = teamColor(stealingTeamId ?? 'team-1');
  piLed({ effect: 'sparkle', color, density: 0.2, speed_ms: 30 });
  res.json(surveySaysStore.resolveSteal(true, isNaN(rank) ? undefined : rank));
});

router.post('/steal/fail', (_req, res) => {
  piLed({ effect: 'flash', color: [255, 20, 0], flashes: 3, on_ms: 120, off_ms: 80 });
  res.json(surveySaysStore.resolveSteal(false));
});

// ─── Round transitions ────────────────────────────────────────────────────────

router.post('/round/next', (_req, res) => {
  piLed({ effect: 'rainbow', speed_ms: 15, brightness: 0.9, duration_ms: 4000 });
  res.json(surveySaysStore.advanceRound());
});

router.post('/game/new', (_req, res) => {
  piLed({ effect: 'marquee', color: [160, 0, 255], color2: [255, 200, 0], bulb_size: 4, gap_size: 3, speed_ms: 28 });
  res.json(surveySaysStore.newGame());
});

router.post('/undo', (_req, res) => {
  res.json(surveySaysStore.undo());
});

// ─── Players & teams ──────────────────────────────────────────────────────────

router.post('/players/pool', (req, res) => {
  const { pool } = req.body as { pool?: unknown };
  if (!Array.isArray(pool)) { res.status(400).json({ error: 'pool array required' }); return; }
  res.json(surveySaysStore.setPlayerPool(pool as string[]));
});

router.post('/players/assign', (req, res) => {
  const { teams } = req.body as { teams?: unknown };
  if (!Array.isArray(teams)) { res.status(400).json({ error: 'teams array required' }); return; }
  res.json(surveySaysStore.setTeams(teams as SurveyTeam[]));
});

router.post('/players/random-assign', (_req, res) => {
  const [c1, c2] = [teamColor('team-1'), teamColor('team-2')];
  piLed({ effect: 'spin', colors: [c2, c1], settle_colors: [c2, c1], duration_ms: 3000 });
  res.json(surveySaysStore.randomAssignPlayers());
});

router.get('/known-players', (_req, res) => {
  res.json(listKnownPlayers());
});

router.post('/known-players', (req, res) => {
  const { names } = req.body as { names?: string[] };
  if (!Array.isArray(names)) { res.status(400).json({ error: 'names array required' }); return; }
  res.json(addKnownPlayers(names));
});

router.delete('/known-players/:name', (req, res) => {
  res.json(deleteKnownPlayer(decodeURIComponent(req.params.name)));
});

router.post('/game/over', (_req, res) => {
  const state = surveySaysStore.getState();
  const winner = [...state.teams].sort((a, b) => b.score - a.score)[0];
  const color = teamColor(winner.id);
  piLed({ effect: 'sparkle', color, density: 0.2, speed_ms: 30 });
  res.json(surveySaysStore.setPhase('game_over'));
});

// Toggle /show between the victory screen and the board (so remaining answers can be revealed
// after the game has ended without losing the "Game Over" state).
router.post('/game-over/reveal-board', (req, res) => {
  const { reveal } = req.body as { reveal?: boolean };
  if (typeof reveal !== 'boolean') { res.status(400).json({ error: 'reveal (boolean) required' }); return; }
  res.json(surveySaysStore.setPostGameReveal(reveal));
});

// ─── Saves ────────────────────────────────────────────────────────────────────

router.get('/saves', (_req, res) => {
  res.json(listSSSaves());
});

router.post('/saves', (req, res) => {
  const { name } = req.body as { name?: string };
  if (!name?.trim()) { res.status(400).json({ error: 'name required' }); return; }
  const state = surveySaysStore.getState();
  res.json(createSSSave(name.trim(), state.boards, state.config));
});

router.post('/saves/:id/load', (req, res) => {
  const save = loadSSSave(req.params.id);
  if (!save) { res.status(404).json({ error: 'Save not found' }); return; }
  const state = surveySaysStore.setBoards(save.boards);
  if (save.config) surveySaysStore.updateConfig({ config: { ...state.config, ...save.config } });
  // Loading a game always starts fresh: scores 0, round 1, idle.
  piLed({ effect: 'marquee', color: [160, 0, 255], color2: [255, 200, 0], bulb_size: 4, gap_size: 3, speed_ms: 28 });
  res.json(surveySaysStore.newGame());
});

router.patch('/saves/:id/config', (req, res) => {
  const save = loadSSSave(req.params.id);
  if (!save) { res.status(404).json({ error: 'Save not found' }); return; }
  const patched = patchSSSaveConfig(save.id, surveySaysStore.getState().config);
  if (!patched) { res.status(500).json({ error: 'Failed to patch save' }); return; }
  res.json(patched);
});

router.patch('/saves/:id/boards', (req, res) => {
  const state = surveySaysStore.getState();
  const updated = updateSSSave(req.params.id, state.boards, state.config);
  if (!updated) { res.status(404).json({ error: 'Save not found' }); return; }
  res.json(updated);
});

router.delete('/saves/:id', (req, res) => {
  const ok = deleteSSSave(req.params.id);
  if (!ok) { res.status(404).json({ error: 'Save not found' }); return; }
  res.json({ ok: true });
});

export default router;
