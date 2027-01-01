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

**2. Install the hub.** This starts nothing and only shows what answers.

```bash
cd buzzair/hub && npm ci --omit=dev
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
- Don't `pm2 save` in any of these. A reboot then goes back to the setup that
  was saved before, and nothing of BuzzAir is stored in pm2's list.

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
  player, who can press either. Only one press counts, and a lockout (wrong
  answer or early press) covers both.
- An early press, when the game has the penalty on, costs that player the rest
  of the window, also when everyone may buzz. When everyone on the list was
  early, no one can win. The game needs the same rule (PR 10).
- **`both` is not proven fair.** Each side judges its own buzzers and the hub
  takes the first win to arrive. The two take different routes to the server
  (the Pi over Tailscale, BuzzAir by radio and the internet), so the gap could
  be tens to hundreds of ms. It has not been measured. Until it is, don't use
  `both` where wired and wireless players race each other for real. Within
  one kind, nothing changes.
- **It follows how the judge works today.** The hub mirrors the early-buzz and
  eligibility rules of `judgeController.ts`. If those change, the Pi, this hub
  and the Bridge's copy of the judge have to follow.
- **PR 10 brings this hub and the game's judge to the same early-press rule.**
  Update the game on the server and the Pi, and restart the hub, together. The
  BuzzAir Bridge gets its matching firmware (1.2.5) afterwards; the hub works
  with the older Bridge until then.
- On `/buzzer-diagnostics`, a simulated press goes to the first side that is
  connected, usually the wired one.

## The relay: only while BuzzAir is in use

BuzzAir needs `buzzair/relay` running, on public port 3003. For now that link
is plain `ws://`, and its token has already crossed the internet that way. So:

- Start it for a test or a game and stop it after (`pm2 delete
  buzzair-relay`). Never `pm2 save` it. The commands are in
  [AGENT.md](AGENT.md), under "Later, with Dave".
- With the token, someone could pose as the Bridge while the relay runs: fake
  presses, or knock the real one off. It gives no login to the server.
- Before the relay is left on for good, it gets TLS and a new token.

## Remove

```bash
./buzzers.sh wired          # also removes the hub
pm2 delete buzzair-relay    # if it is running
```
