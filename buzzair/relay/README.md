# BuzzAir judge relay

Lets the game run with no Pi. The BuzzAir Hive Bridge judges presses at
the venue and dials out to this relay over Wi-Fi; the relay answers the
game server exactly as the Pi did, on `/api/buzzer` and `/ws/buzzer`. The
game server needs **no code change**, only `JUDGE_URL`.

```
host, TV -> game server --HTTP/WS--> relay (this VPS) <--wss-- Hive Bridge <-> Hive <-radio-> controllers
            JUDGE_URL=http://127.0.0.1:3002
```

These files are copies. The source is `dbetts-dev/BuzzAir`
(`tools/judge_relay`, private), where the relay's tests live. For a change,
ask @dbettinger.

## Install (once)

Needs Node 18+ (the game server's Node is fine) and Tailscale on the VPS.

```bash
cd ~/game-show && git pull
cd buzzair/relay && npm ci --omit=dev        # installs ws only

sudo cp relay.env.example /etc/buzzair-relay.env
sudo chmod 600 /etc/buzzair-relay.env
sudo nano /etc/buzzair-relay.env             # set HIVE_TOKEN (openssl rand -hex 24)

sudo cp buzzair-relay.service /etc/systemd/system/
sudo systemctl edit --full buzzair-relay     # set User and WorkingDirectory
sudo systemctl daemon-reload
sudo systemctl enable --now buzzair-relay
journalctl -u buzzair-relay -n 20
```

Pass: the journal shows `bridge side 127.0.0.1:3003/ws/hive` and
`game side JUDGE_URL=http://127.0.0.1:3002`.

## Let the Bridge reach it

Only the bridge side (port 3003) is published, with TLS, through
Tailscale Funnel. The game side (3002) stays on localhost.

```bash
tailscale funnel --bg --https=8443 http://127.0.0.1:3003
tailscale funnel status
```

**Not on 443:** other dashboards on this machine share it and would become
public. Funnel must be allowed for this machine in the tailnet's access
controls. The Bridge then uses `wss://<machine>.<tailnet>.ts.net:8443/ws/hive`.

On the Bridge's USB serial (or as the BuzzAir docs describe):
`uplink wss://<machine>.<tailnet>.ts.net:8443/ws/hive <HIVE_TOKEN>`.
Pass: the relay's journal shows `bridge connected`.

## Switch the game to the Bridge

In the game server's environment on this VPS:

```ini
JUDGE_URL=http://127.0.0.1:3002
```

Leave `BIND_ADDR` unset while `JUDGE_URL` points at the relay. If it must
stay set, give the relay the same address instead (`PI_HOST=<that address>`
in `/etc/buzzair-relay.env`) and point `JUDGE_URL` there. Restart the game
server. Its log shows
`[Judge] Proxying /api/buzzer → http://127.0.0.1:3002` and, once the Bridge
is connected, `[PiSniffer] connected`.

**Switch back to the Pi:** set `JUDGE_URL` (and `BIND_ADDR`, if used) back
to what they were, restart the game server. The relay can keep running.

## What to expect

| Situation | What happens |
| --- | --- |
| Bridge not connected | `/api/buzzer` answers 503 and the buzzer socket is refused, as when the Pi is off; the game server's buzzer link retries every 3 s |
| Bridge connects | Next reconnect from the game server succeeds; nothing old is replayed |
| Relay restarted | Bridge redials within about 2 s; game reconnects within 3 s |
| Lost mid-round | The Bridge still picks and lights a winner; after 30 s it closes the window and resets the lights. Results from the gap are not replayed |

Only the judge's commands pass from the game to the Bridge. The relay cannot
send the Hive settings or tests.

## Keeping in step with the judge

The Bridge runs a port of `server/src/shared/buzzer/judgeController.ts`. A
change to how judging works there (windows, lockout, early buzz) needs the
same change in the BuzzAir firmware; please flag it to @dbettinger.

## Remove

```bash
sudo systemctl disable --now buzzair-relay
sudo rm /etc/systemd/system/buzzair-relay.service /etc/buzzair-relay.env
tailscale funnel --https=8443 off
```
