# Task: set up the BuzzAir relay and buzzer hub on this server

For an AI agent working on the game server (VPS) on Brian's behalf. Background
is in [README.md](README.md). Work through the steps in order. Each has a
check: if it fails, **stop there, change nothing else, and report**.

## Goal

Everything set up and tested here, with a **pretend BuzzAir**, so Dave is only
needed for the real controllers.

1. `buzzair-relay` runs under pm2 and survives a reboot.
2. The hub passes its self-test, then a practice run with the real game and
   the real wired buzzers.
3. The game ends up back on the wired buzzers, as before.

## Limits

- Steps 6 and 7 restart the game. Ask Brian first, and **never during a game**.
- Touch only `game-show-server`, `buzzair-relay`, `buzzer-hub` and
  `buzzer-practice` in pm2. Leave every other process, and all `tailscale serve` settings, alone.
- Don't edit the game's code, rebuild it, or change anything on the Pi.
- `~/buzzair-relay.env` holds a secret token. Never print it, copy it into a
  report or make a new one. Don't run `pm2 env` on `buzzair-relay`, which
  prints it.
- Don't start a second relay, and don't send test connections to port 3003:
  they can disconnect the real Bridge.

## Steps

Set this in every new shell:

```bash
export PATH="$HOME/.npm-global/bin:$PATH"
GS=~/.openclaw/workspace/projects/game-show
```

### 1. Look (changes nothing)

```bash
pm2 ls
pm2 env "$(pm2 id game-show-server | tr -dc 0-9)" | grep -E "JUDGE_URL|BIND_ADDR"
test -s ~/buzzair-relay.env && echo "token file ok"
git -C $GS status --short
ls $GS/buzzair/hub
```

Check:
- `game-show-server` is `online`.
- `token file ok` is printed.
- `BIND_ADDR` is not listed.
- `buzzair/hub` exists. If not, Brian has to merge the pull request and
  `git pull` first. If the pull is blocked by local changes, stop: don't
  discard them.

**Write down `JUDGE_URL`.** It is the way back. If it is not `127.0.0.1` or
`localhost`, it is the Pi's address, needed in step 4. Otherwise ask Brian for
the Pi's address.

### 2. Start the relay

Skip this if `pm2 ls` shows `buzzair-relay` as `online`. The `tmux` line ends
the old hand-started copy, if there is one.

```bash
cd $GS/buzzair/relay
[ -d node_modules ] || npm ci --omit=dev
tmux kill-session -t buzzair-relay 2>/dev/null
( set -a; . ~/buzzair-relay.env; set +a
  HUB_HOST=0.0.0.0 pm2 start relay.mjs --name buzzair-relay )
sleep 3
pm2 logs buzzair-relay --lines 10 --nostream
ss -ltn | grep -E ':(3002|3003) '
```

Check: `buzzair-relay` is `online` and not restarting over and over, port 3003
listens on `0.0.0.0`, and port 3002 only on `127.0.0.1`.

### 3. Is the BuzzAir Bridge connected?

```bash
curl -s -m 5 -w ' %{http_code}\n' http://127.0.0.1:3002/api/buzzer/state
```

- `200` with `windowState`: connected.
- `503 no bridge`: the relay works, but no Bridge has reached it. That is
  **fine for now**: Dave's may be off. Note it and go on. Nothing below needs
  it.

### 4. Install the hub (starts nothing)

```bash
cd $GS/buzzair/hub
npm ci --omit=dev
WIRED_URL=http://<the Pi's address>:3001 ./buzzers.sh status
```

Check: it lists the game, the Pi, BuzzAir and the hub. `hub off` is right. `wired (Pi)` shows
`windowState` if the Pi is on, and is blank if it is off.

### 5. Self-test (the live game is not touched)

```bash
ss -ltn | grep -E ':310[1-7] ' && echo "ports busy: stop" || node hub_test.mjs
```

Takes about a minute. Check: the last line is `ALL PASS`. It uses a temporary
copy of the game, so scores and saves are safe. If it says `server/dist` is
missing, stop and report.

### 6. Practice with the real game and wired buzzers (restarts the game: ask Brian)

Needs the Pi on. Close every host page first, or it will react to the test
rounds.

```bash
./buzzers.sh practice
```

Check: `Connected:` shows `"wired":true,"buzzair":true`, and `Answer:` shows
`windowState`. Then, with Brian at the wired buzzers (10 is an example: use
the number of buttons he has):

```bash
./buzzers.sh check 10
```

Tell Brian to press each wired button once when it asks. If you can't show him
its output as it runs, have him start pressing 30 seconds after you start it.
Check: `ALL PASS`.

Then Brian plays a round in each game mode he will use, on the real pages:

1. Open the host page, with the buzzer mode set to hardware.
2. Win one round with a wired button.
3. Win one round with the pretend BuzzAir: when Brian says "now", run
   `./buzzers.sh press <n>`, where `n` is the number of a player in the game.
4. Try a wrong answer and a steal, one from each side.

Check: the right player is shown every time.

### 7. Back to normal

```bash
./buzzers.sh wired
./buzzers.sh status
```

Check: `game uses` shows the Pi's address from step 1, the hub is `off`, and
no `PRACTICE` line is shown. Brian reloads the host page and wins one round
with a wired button.

### 8. Keep it over a reboot

Not while in practice. `pm2 save` stores the whole process list, so first
check that `pm2 ls` shows every process Brian expects, and no `buzzer-hub` or
`buzzer-practice`. Then:

```bash
pm2 save
systemctl list-unit-files 'pm2-*' --no-pager
```

If no `pm2-` unit is listed, a reboot would start nothing. Report that, and
let Brian decide about `pm2 startup`, which needs sudo.

## Later, with Dave

- `./buzzers.sh buzzair`: only when step 3 gives `200`. Dave can press his
  controllers from home, and they show on the game's `/buzzer-diagnostics`
  page.
- `./buzzers.sh both`: wired and real BuzzAir together.

After either, reload the host page. `./buzzers.sh wired` always goes back.

## Undo everything

```bash
cd $GS/buzzair/hub && ./buzzers.sh wired
pm2 delete buzzair-relay
pm2 save
```

## Report back to Brian and Dave

- The old `JUDGE_URL`, and the one in use now.
- `pm2 ls` lines for `game-show-server` and `buzzair-relay`.
- The step 3 answer (`200` or `503`).
- The last line of step 5, all of `check` from step 6, and what Brian saw in
  the practice rounds.
- The final output of `./buzzers.sh status`.
- Anything that failed or was skipped, with its exact message.
