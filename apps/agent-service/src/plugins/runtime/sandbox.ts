import { selfCheckSandbox, type RuntimeNetwork, type SandboxSelfCheck } from '@atd/app-kit/node';
import { CAPABILITY_ANY_HOST, errorMessage } from '@atd/agent-contracts';
import { NET_FETCH_OP } from '@atd/plugin-kit';
import type { CapabilityConsents } from '../../capabilities/consents.js';
import type { Logger } from '../../logging.js';
import { pluginHostPath } from '../host.js';
import { RuntimeFailure } from './errors.js';
import type { RuntimeInstance } from './instance.js';
import type { RuntimeSpec } from './source.js';

export interface RuntimeSandboxDeps {
  dataDir: string;
  consents: Pick<CapabilityConsents, 'find' | 'onChanged'>;
  log: Logger;
}

/**
 * The sandboxed tier's network, and the self-check each network's profile passes once before a
 * runtime uses it. Plugin runtimes have no network and reach hosts only through `net.fetch`
 * (D15). The one exception is a user app that became a plugin (C39): its backend reached the
 * internet directly before, so while its current revision declares `net.fetch` for any host (the
 * migration grant, C6) and the user's `net` grant covers any host, it runs with the legacy
 * backends' `internet` profile. Once either stops holding, its next start is offline; a change of
 * the grants stops every process that runs online without one (`enforce`).
 */
export class RuntimeSandbox {
  private readonly checks = new Map<RuntimeNetwork, Promise<SandboxSelfCheck>>();
  private readonly stopWatching: () => void;

  /** `running` answers the manager's processes, which grant changes are enforced on. */
  constructor(
    private readonly deps: RuntimeSandboxDeps,
    running: () => Iterable<RuntimeInstance>,
  ) {
    this.stopWatching = deps.consents.onChanged(() => this.enforce(running()));
  }

  /** The network a sandboxed process of `spec` gets now. */
  network(spec: RuntimeSpec): RuntimeNetwork {
    if (!spec.anyHost) return 'denied';
    const consent = this.deps.consents.find({ pluginId: spec.pluginId, module: 'net' });
    const granted =
      consent?.decision === 'granted' &&
      consent.scope.ops.includes(NET_FETCH_OP) &&
      (consent.scope.hosts ?? []).includes(CAPABILITY_ANY_HOST);
    return granted ? 'internet' : 'denied';
  }

  /**
   * Stops the sandboxed processes that run online while their grant no longer covers any host
   * (revoked, denied or narrowed); the next use starts them offline.
   */
  enforce(instances: Iterable<RuntimeInstance>): void {
    for (const instance of instances)
      if (
        instance.alive &&
        instance.tier === 'sandboxed' &&
        instance.network === 'internet' &&
        this.network(instance.spec) !== 'internet'
      )
        void instance.stop('restart');
  }

  /** Stops following grant changes (service stop). */
  close(): void {
    this.stopWatching();
  }

  /** Resolves once `network`'s profile passed its self-check; `runtime_unavailable` otherwise. */
  async ready(network: RuntimeNetwork): Promise<void> {
    let check = this.checks.get(network);
    if (!check) {
      const name = network === 'denied' ? 'selfcheck' : `selfcheck-${network}`;
      check = selfCheckSandbox({
        workDir: pluginHostPath(this.deps.dataDir, 'runtime', name),
        network,
      }).catch((error: unknown): SandboxSelfCheck => ({ ok: false, reason: errorMessage(error) }));
      this.checks.set(network, check);
    }
    const result = await check;
    if (result.ok) return;
    if (process.platform === 'win32' && this.checks.get(network) === check)
      this.checks.delete(network);
    this.deps.log.error('The plugin runtime sandbox self-check failed.', {
      network,
      reason: result.reason,
    });
    throw new RuntimeFailure(
      'runtime_unavailable',
      `Plugin runtimes cannot run safely on this system: ${result.reason}`,
    );
  }
}
