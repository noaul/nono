import type { DeploymentOptions } from '../types.js';
import type { LinkRecord } from './repository.js';

export function requireVps(options: DeploymentOptions, feature: 'email' | 'link health checks') {
  if (options.deploymentTarget === 'cloudflare') {
    throw Object.assign(new Error('Cloudflare deployments do not support ' + feature), { statusCode: 403 });
  }
}

/** A restored VPS backup can contain active checks and old results. Keep them inert on Cloudflare. */
export function bookmarkForDeployment(options: DeploymentOptions, link: LinkRecord) {
  if (options.deploymentTarget !== 'cloudflare') return link;
  return {
    ...link, healthCheckEnabled: false, healthCheckUnavailable: true,
    healthStatus: null, healthStatusCode: null, healthReason: null, healthFinalUrl: null, healthCheckedAt: null,
  };
}
