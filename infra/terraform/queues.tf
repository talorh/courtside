# The queues Stream's events come to (src/jobs/stream-events.ts), one for each site: <worker>-stream-events for the live
# Worker and staging-<worker>-stream-events for staging's, whose queue triggers (cloudflare.config.ts) read them. They
# must exist before the first deploy. Adopting an install cf made imports them by name (imports.tf). Stream's event
# subscriptions, which send to them, have no Terraform resource in this provider: the setup runbook's cf command makes
# them after the apply (docs/runbooks/cloudflare-setup.md §3, Stream's events).
locals {
  stream_events = { live = "${var.worker}-stream-events", staging = "staging-${var.worker}-stream-events" }
}

resource "cloudflare_queue" "stream_events" {
  for_each   = local.stream_events
  account_id = var.account_id
  queue_name = each.value
}
