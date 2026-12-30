# Buzzer hub: wired, BuzzAir, or both

Lets the game take the wired buzzers, BuzzAir controllers, or both in the
same round. **No change to the game server or the Pi**, and nothing runs
until you start it.

    game server --JUDGE_URL--> hub --> the Pi             (wired buzzers)
                                   \-> buzzair/relay      (BuzzAir)

The hub sits at the one address the game listens to (`JUDGE_URL`), sends each
command to both sides, takes the first winner it receives and closes the
other side. If one side is off, the other plays on.

These files are copies from `dbetts-dev/BuzzAir` (`tools/buzzer_hub`). For a change, ask @dbettinger.

## Set up (once, on the game server)

**If an AI agent does this, give it [AGENT.md](AGENT.md)**: the same steps with
checks, limits and what to report.

Merging and pulling this needs no rebuild of the game. Use the account that
runs the game under pm2.

**1. Look first.** Note the current `JUDGE_URL`: it should be the Pi's
address. If `~/buzzair-relay.env` is missing, or `BIND_ADDR` is set, stop and
ask Dave.

```bash
cd ~/.openclaw/workspace/projects/game-show && git pull
export PATH="$HOME/.npm-global/bin:$PATH"
pm2 ls
pm2 env $(pm2 id game-show-server | tr -dc 0-9) | grep -E "JUDGE_URL|BIND_ADDR"
ls -l ~/buzzair-relay.env
```

**2. Start the relay under pm2.** It ran in tmux before, so a restart stopped
it. Skip this if `pm2 ls` already shows `buzzair-relay`.

```bash
cd ~/.openclaw/workspace/projects/game-show/buzzair/relay
[ -d node_modules ] || npm ci --omit=dev
tmux kill-session -t buzzair-relay 2>/dev/null
( set -a; . ~/buzzair-relay.env; set +a
  HUB_HOST=0.0.0.0 pm2 start relay.mjs --name buzzair-relay )
pm2 save
```

Port 3003 must be open in the hosting firewall, as it was on Dec 14.

**3. Install the hub.** This starts nothing and only shows what answers.

```bash
cd ../hub && npm ci --omit=dev
WIRED_URL=http://<the Pi's address>:3001 ./buzzers.sh status
```

## Switch

```bash
./buzzers.sh wired      # as today: straight to the Pi
./buzzers.sh buzzair    # straight to the relay
./buzzers.sh both       # through the hub
./buzzers.sh status
```

- Each switch restarts the game server, so do it between games, then
  **reload the host page**.
- `wired` and `buzzair` bypass the hub. They are the way back.
- `pm2 save` keeps the current choice over a reboot. Without it, a reboot
  goes back to the last saved one.

## Test it without any BuzzAir hardware

```bash
node hub_test.mjs          # about a minute; spare ports and a copy of the game
./buzzers.sh practice      # the real game and Pi, with a pretend BuzzAir
./buzzers.sh check 10      # automatic rounds, then waits for 10 wired buttons
./buzzers.sh press 12      # press pretend BuzzAir controller 12
./buzzers.sh wired         # done: back to today's setup
```

[AGENT.md](AGENT.md) has these as steps, with what a pass looks like.
Only the real BuzzAir radio and the Bridge's internet link are left for
testing with Dave.

## Good to know

- The game knows a controller only by its number. For different players, use
  different numbers across both kinds. The same number on both is the same
  player.
- In a very close call between a wired and a wireless press, the wired one
  has a small head start. Within one kind, nothing changes.

## Remove

```bash
./buzzers.sh wired && pm2 delete buzzer-hub && pm2 save
```
