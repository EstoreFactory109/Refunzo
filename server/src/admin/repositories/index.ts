import type { Repositories } from '../../repositories/index.js';
import type { RepoDeps } from '../../repositories/support.js';
import { BackendPersonsRepository } from './backendPersonsRepository.js';
import { BackendPersonsTokenAccessRepository } from './backendPersonsTokenAccessRepository.js';
import { AdminPersonsRepository } from './adminPersonsRepository.js';
import { AdminTicketsRepository } from './adminTicketsRepository.js';
import { AdminNotificationsRepository } from './adminNotificationsRepository.js';
import { AdminReconciliationRepository } from './adminReconciliationRepository.js';
import { AdminShipmentsRepository } from './adminShipmentsRepository.js';
import { AdminDashboardRepository } from './adminDashboardRepository.js';

/** The two account repositories every other admin repository may need (to scope data by who is signed in). */
export interface AdminCoreRepos {
  backendPersons: BackendPersonsRepository;
  backendPersonsTokenAccess: BackendPersonsTokenAccessRepository;
}

/**
 * The admin tool's repositories. They sit next to the customer `Repositories` (which they reuse for the shared tables) and never change them.
 * Each admin repository is constructed as (deps, customerRepos, core).
 */
export class AdminRepositories implements AdminCoreRepos {
  readonly backendPersons: BackendPersonsRepository;
  readonly backendPersonsTokenAccess: BackendPersonsTokenAccessRepository;
  readonly persons: AdminPersonsRepository;
  readonly tickets: AdminTicketsRepository;
  readonly notifications: AdminNotificationsRepository;
  readonly reconciliation: AdminReconciliationRepository;
  readonly shipments: AdminShipmentsRepository;
  readonly dashboard: AdminDashboardRepository;

  constructor(deps: RepoDeps, repos: Repositories) {
    this.backendPersons = new BackendPersonsRepository(deps);
    this.backendPersonsTokenAccess = new BackendPersonsTokenAccessRepository(deps);
    const core: AdminCoreRepos = { backendPersons: this.backendPersons, backendPersonsTokenAccess: this.backendPersonsTokenAccess };
    this.persons = new AdminPersonsRepository(deps, repos, core);
    this.tickets = new AdminTicketsRepository(deps, repos, core);
    this.notifications = new AdminNotificationsRepository(deps, repos, core);
    this.reconciliation = new AdminReconciliationRepository(deps, repos, core);
    this.shipments = new AdminShipmentsRepository(deps, repos, core);
    this.dashboard = new AdminDashboardRepository(deps, repos, core);
  }
}
