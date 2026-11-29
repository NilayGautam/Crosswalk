output "registry" {
  value = azurerm_container_registry.main.login_server
}

output "registry_name" {
  value = azurerm_container_registry.main.name
}

output "app_fqdn" {
  value = azurerm_container_app.main.ingress[0].fqdn
}
