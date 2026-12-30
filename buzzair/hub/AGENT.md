# Task: set up the BuzzAir relay and buzzer hub on this server

For an AI agent working on the game server (VPS) on Brian's behalf. Background
is in [README.md](README.md). Work through the steps in order. Each has a
check: if it fails, **stop there, change nothing else, and report**.

## Goal

1. `buzzair-relay` runs under pm2 and survives a reboot.
2. The hub is installed but **not** started.
3. The game listens to BuzzAir, or to the wired buzzers, as Brian chooses.

## Limits

- Ask Brian before steps 2 and 5. **Never restart the game during a game.**
- Touch only `game-show-server`, `buzzair-relay` and `buzzer-hub` in pm2.
  Leave every other process, and all `tailscale serve` settings, alone.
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
- `503 no bridge`: the relay is fine, but no Bridge has reached it. It retries
  every 2 seconds, so wait a minute and try again. Still 503: ask Dave whether
  the Bridge is on, and Brian whether the hosting firewall allows TCP 3003.
  Go on with step 4 meanwhile.

### 4. Install the hub (starts nothing)

```bash
cd $GS/buzzair/hub
npm ci --omit=dev
WIRED_URL=http://<the Pi's address>:3001 ./buzzers.sh status
```

Check: it prints five lines. `hub off` is right. `wired (Pi)` shows
`windowState` if the Pi is on, and is blank if it is off.

### 5. Switch the game (restarts it: ask Brian first)

Only if step 3 gave `200`:

```bash
./buzzers.sh buzzair
```

Check: `Answer:` shows `windowState`. If not, go back at once with
`./buzzers.sh wired`, then report. Tell Brian to reload the host page.

**Don't run `./buzzers.sh both` yet.** Dave and Brian try that together on
Thursday.

### 6. Keep it over a reboot

`pm2 save` stores the whole process list, so first check that `pm2 ls` shows
every process Brian expects. Then:

```bash
pm2 save
systemctl list-unit-files 'pm2-*' --no-pager
```

If no `pm2-` unit is listed, a reboot would start nothing. Report that, and
let Brian decide about `pm2 startup`, which needs sudo.

## Undo

```bash
cd $GS/buzzair/hub && ./buzzers.sh wired    # the game back on the Pi
pm2 delete buzzair-relay                    # only if Brian wants it gone
pm2 save
```

## Report back to Brian and Dave

- The old `JUDGE_URL`, and the one in use now.
- `pm2 ls` lines for `game-show-server` and `buzzair-relay`.
- The step 3 answer (`200` or `503`).
- The output of `./buzzers.sh status`.
- Anything that failed or was skipped, with its exact message.
