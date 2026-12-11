# The queue Stream's events come to (src/jobs/stream-events.ts), <worker>-stream-events, read by the live Worker's queue
# trigger (cloudflare.config.ts). Stream allows one event subscription an account, so it's the live site's alone:
# staging has none. It must exist before the first deploy. Adopting an install cf made imports it by name (imports.tf).
# Stream's event subscription, which sends to it, has no Terraform resource in this provider: the setup runbook's cf
# command makes it after the first release (docs/runbooks/cloudflare-setup.md §3, Stream's events).
resource "cloudflare_queue" "stream_events" {
  account_id = var.account_id
  queue_name = "${var.worker}-stream-events"
}
