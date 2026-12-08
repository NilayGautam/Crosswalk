resource "azurerm_resource_group" "main" {
  name     = "rg-crosswalk"
  location = var.location
}

resource "random_string" "suffix" {
  length  = 6
  special = false
  upper   = false
}

resource "azurerm_container_registry" "main" {
  name                = "crcrosswalk${random_string.suffix.result}"
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  sku                 = "Basic"
  admin_enabled       = false
}

resource "azurerm_user_assigned_identity" "app" {
  name                = "id-crosswalk"
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
}

resource "azurerm_role_assignment" "pull" {
  scope                = azurerm_container_registry.main.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.app.principal_id
}

data "azurerm_container_app_environment" "shared" {
  name                = var.shared_environment
  resource_group_name = var.shared_resource_group
}

data "azurerm_postgresql_flexible_server" "shared" {
  name                = var.shared_postgres_server
  resource_group_name = var.shared_resource_group
}

resource "azurerm_container_app" "main" {
  name                         = "ca-crosswalk"
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = data.azurerm_container_app_environment.shared.id
  revision_mode                = "Single"

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.app.id]
  }

  registry {
    server   = azurerm_container_registry.main.login_server
    identity = azurerm_user_assigned_identity.app.id
  }

  secret {
    name  = "database-url"
    value = var.database_url
  }
  secret {
    name  = "auth-secret"
    value = var.auth_secret
  }
  secret {
    name  = "ai-key-secret"
    value = var.ai_key_secret
  }
  secret {
    name  = "resend-api-key"
    value = var.resend_api_key
  }

  ingress {
    external_enabled = true
    target_port      = 8080
    transport        = "http"
    traffic_weight {
      latest_revision = true
      percentage      = 100
    }
  }

  template {
    # Live sessions are held in this one process's memory, so there is never more than one.
    # One copy stays awake, so nobody waits for the container to start, until the
    # site has moved to Cloudflare Workers and this container is removed.
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "crosswalk"
      image  = var.image_tag == "bootstrap" ? "mcr.microsoft.com/k8se/quickstart:latest" : "${azurerm_container_registry.main.login_server}/crosswalk:${var.image_tag}"
      cpu    = 0.5
      memory = "1Gi"

      env {
        name  = "CROSSWALK_PUBLIC_URL"
        value = "https://${var.hostname}"
      }
      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name        = "CROSSWALK_AUTH_SECRET"
        secret_name = "auth-secret"
      }
      env {
        name        = "CROSSWALK_AI_KEY_SECRET"
        secret_name = "ai-key-secret"
      }
      env {
        name        = "CROSSWALK_RESEND_API_KEY"
        secret_name = "resend-api-key"
      }
      env {
        name  = "CROSSWALK_EMAIL_FROM"
        value = var.email_from
      }
    }
  }

  depends_on = [azurerm_role_assignment.pull]

  lifecycle {
    # The custom domain and its certificate are bound with the Azure CLI (see infra/README.md).
    # The image is rolled forward by the Deploy workflow, so Terraform does not put it back.
    ignore_changes = [ingress[0].custom_domain, template[0].container[0].image]
  }
}

# The server reaches the database from the environment's outbound addresses only.
resource "azurerm_postgresql_flexible_server_firewall_rule" "app" {
  for_each         = toset(azurerm_container_app.main.outbound_ip_addresses)
  name             = "crosswalk-${replace(each.value, ".", "-")}"
  server_id        = data.azurerm_postgresql_flexible_server.shared.id
  start_ip_address = each.value
  end_ip_address   = each.value
}

resource "cloudflare_dns_record" "app" {
  zone_id = var.cloudflare_zone_id
  name    = var.hostname
  type    = "CNAME"
  content = azurerm_container_app.main.ingress[0].fqdn
  ttl     = 300
  # Not proxied: Azure issues the certificate and must see its own address.
  proxied = false
}

resource "cloudflare_dns_record" "verify" {
  zone_id = var.cloudflare_zone_id
  name    = "asuid.${var.hostname}"
  type    = "TXT"
  content = "\"${azurerm_container_app.main.custom_domain_verification_id}\""
  ttl     = 300
}
