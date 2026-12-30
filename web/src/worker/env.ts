import type { Notebook } from "./notebook";

export interface Env {
  ASSETS: Fetcher;
  NOTEBOOK: DurableObjectNamespace<Notebook>;
  /** `https://<team>.cloudflareaccess.com` */
  TEAM_DOMAIN?: string;
  /** The Application Audience (AUD) tag of the Access application */
  POLICY_AUD?: string;
}
