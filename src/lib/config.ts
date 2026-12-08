// All settings that change between environments come from environment variables
// (Function App settings in Azure, local.settings.json when running locally).

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing setting: ${name}`);
  return value;
}

export const config = {
  cosmosEndpoint: () => required("COSMOS_ENDPOINT"),
  cosmosDatabase: () => process.env.COSMOS_DATABASE ?? "loans",
  serviceBusNamespace: () => process.env.SERVICEBUS_NAMESPACE ?? "",
  serviceBusQueue: () => process.env.SERVICEBUS_QUEUE ?? "loan-events",
  auth0Domain: () => required("AUTH0_DOMAIN"),
  auth0Audience: () => required("AUTH0_AUDIENCE"),
  rolesClaim: () => process.env.ROLES_CLAIM ?? "https://deviceloan/roles",
  emailClaim: () => process.env.EMAIL_CLAIM ?? "https://deviceloan/email",
  loanDays: () => Number(process.env.LOAN_DAYS ?? "2"),
};
