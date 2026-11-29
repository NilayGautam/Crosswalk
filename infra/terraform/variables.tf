variable "azure_subscription_id" {
  type = string
}

variable "location" {
  description = "Azure for Students allows only some regions; France Central is one."
  type        = string
  default     = "francecentral"
}

variable "cloudflare_api_token" {
  description = "DNS edit on nilaygautam.com. Read from the macOS Keychain, never written to a file."
  type        = string
  sensitive   = true
}

variable "cloudflare_zone_id" {
  type = string
}

variable "hostname" {
  type    = string
  default = "crosswalk.nilaygautam.com"
}

variable "image_tag" {
  description = "The tag of the server image in the registry, set by each deploy."
  type        = string
  default     = "bootstrap"
}

variable "database_url" {
  description = "The crosswalk database on the shared Postgres server, with its own login."
  type        = string
  sensitive   = true
}

variable "auth_secret" {
  type      = string
  sensitive = true
}

variable "ai_key_secret" {
  description = "Seals users' AI keys. Losing it makes every stored key unreadable."
  type        = string
  sensitive   = true
}

# Shared with Stepwise: one container environment and one Postgres server for both projects.
variable "shared_resource_group" {
  type    = string
  default = "rg-stepwise"
}

variable "shared_environment" {
  type    = string
  default = "cae-stepwise"
}

variable "shared_postgres_server" {
  type    = string
  default = "psql-stepwise-q1umj6"
}

variable "resend_api_key" {
  description = "A Resend API key allowed to send email. Kept in the macOS Keychain as resend-api-key."
  type        = string
  sensitive   = true
}

variable "email_from" {
  description = "Where Crosswalk's email comes from, on a domain verified in Resend."
  type        = string
  default     = "Crosswalk <noreply@crosswalk.nilaygautam.com>"
}
