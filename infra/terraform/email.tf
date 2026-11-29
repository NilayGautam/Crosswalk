# Email: Azure Communication Services sends the sign-up verification and
# password reset emails, from crosswalk@<mail_domain>. The sending domain is a
# subdomain of nilaygautam.com, so its SPF, DKIM, and DMARC records leave the
# root domain's mail alone. After a first apply adds the records, the domain is
# verified once with the Azure CLI (see infra/README.md).

variable "mail_domain" {
  type    = string
  default = "mail.nilaygautam.com"
}

resource "azurerm_email_communication_service" "main" {
  name                = "ecs-crosswalk"
  resource_group_name = azurerm_resource_group.main.name
  data_location       = "Europe"
}

resource "azurerm_email_communication_service_domain" "main" {
  name              = var.mail_domain
  email_service_id  = azurerm_email_communication_service.main.id
  domain_management = "CustomerManaged"
}

resource "azurerm_email_communication_service_domain_sender_username" "crosswalk" {
  name                    = "crosswalk"
  email_service_domain_id = azurerm_email_communication_service_domain.main.id
  display_name            = "Crosswalk"
}

resource "azurerm_communication_service" "main" {
  name                = "acs-crosswalk"
  resource_group_name = azurerm_resource_group.main.name
  data_location       = "Europe"
}

resource "azurerm_communication_service_email_domain_association" "main" {
  communication_service_id = azurerm_communication_service.main.id
  email_service_domain_id  = azurerm_email_communication_service_domain.main.id
}

locals {
  mail_records = azurerm_email_communication_service_domain.main.verification_records[0]
  # Azure gives names relative to the domain ("@" for the domain itself).
  mail_name = {
    for kind in ["domain", "spf", "dkim", "dkim2", "dmarc"] :
    kind => (
      local.mail_records[kind][0].name == "@"
      ? var.mail_domain
      : "${local.mail_records[kind][0].name}.${var.mail_domain}"
    )
  }
}

resource "cloudflare_dns_record" "mail_verify" {
  zone_id = var.cloudflare_zone_id
  name    = local.mail_name["domain"]
  type    = "TXT"
  content = "\"${local.mail_records.domain[0].value}\""
  ttl     = 300
}

resource "cloudflare_dns_record" "mail_spf" {
  zone_id = var.cloudflare_zone_id
  name    = local.mail_name["spf"]
  type    = "TXT"
  content = "\"${local.mail_records.spf[0].value}\""
  ttl     = 300
}

resource "cloudflare_dns_record" "mail_dkim" {
  for_each = toset(["dkim", "dkim2"])
  zone_id  = var.cloudflare_zone_id
  name     = local.mail_name[each.key]
  type     = "CNAME"
  content  = local.mail_records[each.key][0].value
  proxied  = false
  ttl      = 300
}

resource "cloudflare_dns_record" "mail_dmarc" {
  zone_id = var.cloudflare_zone_id
  name    = "_dmarc.${var.mail_domain}"
  type    = "TXT"
  content = "\"v=DMARC1; p=quarantine; adkim=s; aspf=s\""
  ttl     = 300
}

output "mail_sender" {
  value = "${azurerm_email_communication_service_domain_sender_username.crosswalk.name}@${var.mail_domain}"
}
