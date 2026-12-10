# CapDeck Remote Access & Phone Approvals

CapDeck binds strictly to loopback (`127.0.0.1`) by default. Use `node bin/capdeck.mjs remote-init` to generate ready-to-review gateway files in a private local directory without hardcoding any IPs or secrets.

Choose whichever access channel fits your network — all four modes work with the exact same CapDeck installation:

## 1. Same-Wi-Fi LAN HTTPS Pairing (No Cloud Server Needed)

```sh
node bin/capdeck.mjs remote-init --mode lan --bind 192.168.10.20 --host desk.lan.example \
  --tls-cert /etc/capdeck/tls/cert.pem --tls-key /etc/capdeck/tls/key.pem --out ./lan-setup
```

- Apply the generated `ACC_ALLOWED_HOSTS` environment variable and run `node lan-setup/lan-gateway.mjs`.
- It prints a single-use 5-minute pairing URL (and generates `pairing.png` when `qrencode` is installed). Scan once on your phone to establish an 8-hour authenticated session.

## 2. Cloud VPS SSH Reverse Tunnel + Nginx (Works Everywhere, Ideal for Mainland China Clouds)

```sh
node bin/capdeck.mjs remote-init --mode ssh-cn --host desk.example.com --jump-host gateway.example.com \
  --ssh-user capdeck --tls-cert /etc/capdeck/tls/cert.pem --tls-key /etc/capdeck/tls/key.pem --out ./ssh-setup
```

- Uses a dedicated unprivileged SSH account and loopback-only reverse port forward (`-R 127.0.0.1:14100:127.0.0.1:4100`).
- Generated Nginx config enables gzip compression for static/JSON payloads, disables SSE buffering (`proxy_buffering off`), enforces BasicAuth, and sets an 8-second keepalive timeout (`keepalive_timeout 8s`) for reliable mobile connections.

## 3. Tailscale Serve (Private Tailnet)

```sh
node bin/capdeck.mjs remote-init --mode tailscale --host desk.tailnet.example --out ./tailscale-setup
```

- Expose CapDeck only inside your private tailnet with Tailscale ACL grants.

## 4. Cloudflare Named Tunnel + Access JWT Enforcement

```sh
node bin/capdeck.mjs remote-init --mode cloudflare --host desk.example.com \
  --access-team "${ACCESS_TEAM}" --access-aud "${ACCESS_APP_AUD}" --out ./cloudflare-setup
```

- Generates a `cloudflared.yml` requiring Cloudflare Access JWT validation on the connector side (`required: true`) before traffic reaches loopback. See [Cloudflare origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/).
