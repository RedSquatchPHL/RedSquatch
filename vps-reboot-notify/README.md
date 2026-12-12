# VPS reboot-notify

Backup of the reboot/update notifier running on the RedSquatch VPS (`vps3168853`). Secrets and Tailscale addresses are **not** in this repo; use `etc/config.env.example`.

`sbin/reboot-notify` is byte-identical to the installed copy (sha256 `0dada16b…c52162`, 15503 bytes).

## What it does
- **Warn:** `unattended-upgrades` reboots at 09:00 UTC (`Automatic-Reboot "true"`, `Automatic-Reboot-Time "09:00"`). If a reboot is scheduled, `reboot-notify warn` runs at 08:55 UTC and sends a Pushover alert linking to the button page.
- **Weekly upgrade:** Sundays 03:00 America/New_York, with Docker packages held back. Reboots 5 min after if needed.
- **Docker upgrade:** Thursdays 18:00 America/New_York, only if Docker updates are waiting. Checks containers afterwards and reports anything not running or unhealthy.
- **Button page:** a small HTTP page built into the script, bound to the server's Tailscale IP on port 8765, started on demand and shut down after 1 hour. Buttons: check for updates, upgrade (optionally reboot), reboot now, cancel scheduled reboot. Only IPs in `ALLOWED_CLIENTS` (the phone) can press buttons; the server's own IP can view only. A CSRF token and Host check guard the POSTs.
- Jobs run as the transient unit `reboot-notify-job` (via `systemd-run`, no unit file). Last result is stored in `/var/lib/reboot-notify/last-result.txt`.

## Schedule
| Timer | When |
|---|---|
| reboot-notify-warn | daily 08:55 UTC |
| reboot-notify-weekly | Sun 03:00 America/New_York |
| reboot-notify-docker | Thu 18:00 America/New_York |

## Layout and install paths (all root-owned)
| Repo | VPS |
|---|---|
| `sbin/reboot-notify` | `/usr/local/sbin/reboot-notify` (755) |
| `etc/config.env.example` | `/etc/reboot-notify/config.env` (600, dir 700) |
| `systemd/*` | `/etc/systemd/system/` (644) |

## Dependencies
- Tailscale running on the VPS and the phone (button page is tailnet-only; check `tailscale status` first if links don't open).
- DNS/outbound HTTPS to `api.pushover.net`.
- Python 3, `apt-get`, `docker` CLI, systemd.
- `unattended-upgrades` with `Unattended-Upgrade::Automatic-Reboot "true"` and `Automatic-Reboot-Time "09:00"`.

## Restore
1. Install Tailscale, join the tailnet, note `tailscale ip -4` for the VPS and for the phone.
2. `sudo install -m 755 sbin/reboot-notify /usr/local/sbin/reboot-notify`
3. `sudo install -d -m 700 /etc/reboot-notify && sudo install -m 600 etc/config.env.example /etc/reboot-notify/config.env`, then edit it: Pushover user key and app token, `BIND_IP`, `PORT`, `ALLOWED_CLIENTS`.
4. `sudo install -m 644 systemd/* /etc/systemd/system/ && sudo systemctl daemon-reload`
5. `sudo systemctl enable --now reboot-notify-warn.timer reboot-notify-weekly.timer reboot-notify-docker.timer` (the button and `*.service` units are started by the script or timers; don't enable them).
6. Confirm unattended-upgrades reboot settings above.
7. Test: `sudo /usr/local/sbin/reboot-notify test` (sends a Pushover; the page buttons are real), then `systemctl list-timers 'reboot-notify-*'`.

## Rotating the Pushover token
Edit `/etc/reboot-notify/config.env`, then `sudo reboot-notify test`. No restart needed; the config is read on each run.
