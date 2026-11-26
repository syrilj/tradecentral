# Run the API on an Oracle Always Free VM

The Cloudflare Worker serves the dashboard. This VM runs the Python API on
loopback, and Cloudflare Tunnel connects the two. Model training stays on GCP
Vertex (`tools/submit_vertex_job.py`, `tools/run_gcp_training_suite.sh`); the
VM only serves.

## 1. Create the VM (Oracle console)

1. Sign up at cloud.oracle.com. A card is required for verification.
   Optional: upgrade to Pay-As-You-Go. Always Free usage stays free, and Oracle
   stops reclaiming idle Always Free VMs.
2. Compute → Instances → Create instance:
   - Image: **Canonical Ubuntu 22.04** (aarch64). Python 3.10 matches the frozen
     research environment.
   - Shape: **VM.Standard.A1.Flex**, 4 OCPU, 24 GB.
   - Add your SSH public key.
   - If you get "out of host capacity", pick another availability domain or retry later.
3. No ingress rules are needed. The tunnel dials out, so leave port 8787 closed.

## 2. Put the code and data on it

From your machine:

```bash
ssh ubuntu@<vm-ip> 'git clone git@github.com:syrilj/tradecentral.git edge'
```

```bash
rsync -avz edge/data/ ubuntu@<vm-ip>:edge/data/
```

If you use the live LSE feed, also clone `TradingWork` into `~/TradingWork` on
the VM, next to `~/edge`.

## 3. Install

```bash
ssh ubuntu@<vm-ip>
```

```bash
bash ~/edge/deploy/oracle/setup.sh
```

Fill in `~/edge/.env` from `~/edge/.env.template`, then:

```bash
sudo systemctl enable --now tradecentral-api
```

Check the service is healthy:

```bash
curl -s http://127.0.0.1:8787/api/health
```

## 4. Tunnel

```bash
cloudflared tunnel login
```

```bash
bash ~/edge/cloudflare/setup_tunnel.sh api.your-domain.example 8787
```

When it shows the tunnel running, stop it with Ctrl-C and install it as a service:

```bash
sudo mkdir -p /etc/cloudflared && sudo cp ~/.cloudflared/* /etc/cloudflared/ && sudo sed -i "s#$HOME/.cloudflared#/etc/cloudflared#" /etc/cloudflared/config.yml && sudo cloudflared service install
```

Protect `api.your-domain.example` with Cloudflare Access (Zero Trust → Access
→ Applications).

## 5. Point the Worker at it

In `cloudflare/wrangler.toml` deploy settings (not committed defaults), set
`API_PROXY_ENABLED=true`, `PUBLIC_ORIGIN` to the Worker's HTTPS origin, and
`API_UPSTREAM=https://api.your-domain.example`. Then follow
`docs/CLOUDFLARE_DEPLOYMENT.md`.

## Operate

```bash
journalctl -u tradecentral-api -f
```

```bash
cd ~/edge && git pull && sudo systemctl restart tradecentral-api
```
