# GitHub Actions deploys with OpenID Connect, so no Azure secret is stored in GitHub.
# It signs in as a managed identity trusted only for this repository's production
# environment, may push images to Crosswalk's registry, and may change only rg-crosswalk.

# GitHub names the repository in its token by owner and repository ids as well as
# names, so a renamed or recreated repository of the same name is not trusted.
variable "github_repository" {
  type    = string
  default = "NilayGautam@210865144/Crosswalk@1473962356"
}

resource "azurerm_user_assigned_identity" "deploy" {
  name                = "id-crosswalk-github-deploy"
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
}

resource "azurerm_federated_identity_credential" "production" {
  name                = "github-production"
  resource_group_name = azurerm_resource_group.main.name
  parent_id           = azurerm_user_assigned_identity.deploy.id
  audience            = ["api://AzureADTokenExchange"]
  issuer              = "https://token.actions.githubusercontent.com"
  subject             = "repo:${var.github_repository}:environment:production"
}

resource "azurerm_role_assignment" "deploy" {
  scope                = azurerm_resource_group.main.id
  role_definition_name = "Contributor"
  principal_id         = azurerm_user_assigned_identity.deploy.principal_id
}

resource "azurerm_role_assignment" "deploy_push" {
  scope                = azurerm_container_registry.main.id
  role_definition_name = "AcrPush"
  principal_id         = azurerm_user_assigned_identity.deploy.principal_id
}

output "github_deploy_client_id" {
  value = azurerm_user_assigned_identity.deploy.client_id
}

output "azure_tenant_id" {
  value = azurerm_user_assigned_identity.deploy.tenant_id
}
