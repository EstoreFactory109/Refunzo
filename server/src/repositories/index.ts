import { BackendDamagedInventoryRepository } from './backendDamagedInventoryRepository.js';
import { BackendDisposedInventoryRepository, BackendMissingInventoryRepository } from './backendInventoryRepositories.js';
import { BackendFeesRepository } from './backendFeesRepository.js';
import { BackendLostInventoryRepository } from './backendLostInventoryRepository.js';
import { BackendShipmentItemsRepository } from './backendShipmentItemsRepository.js';
import { BackendShipmentsRepository } from './backendShipmentsRepository.js';
import { BackendUnderpaidRepository } from './backendUnderpaidRepository.js';
import { FeeProtectorRepository } from './feeProtectorRepository.js';
import { FetchRepository } from './fetchRepository.js';
import { EsfReportRowsRepository } from './esfReportRowsRepository.js';
import { EsfReimbursementsRepository } from './esfReimbursementsRepository.js';
import { ReportsRepository } from './reportsRepository.js';
import { MonthlyReportRepository } from './monthlyReportRepository.js';
import { ListingItemsRepository } from './listingItemsRepository.js';
import { AllShipmentsRepository } from './allShipmentsRepository.js';
import { AmazonRegionsRepository } from './amazonRegionsRepository.js';
import { BackendNotificationsRepository } from './backendNotificationsRepository.js';
import { NotificationsRepository } from './notificationsRepository.js';
import { PersonCreditCardsRepository } from './personCreditCardsRepository.js';
import { PersonsRepository } from './personsRepository.js';
import { PersonTokensRepository } from './personTokensRepository.js';
import { ShipmentAdjustmentsRepository } from './shipmentAdjustmentsRepository.js';
import { ShipmentItemsRepository } from './shipmentItemsRepository.js';
import { ShipmentUploadsRepository } from './shipmentUploadsRepository.js';
import { TicketDetailsRepository } from './ticketDetailsRepository.js';
import { TicketsRepository } from './ticketsRepository.js';
import type { RepoDeps } from './support.js';
import { ClaimsRepository } from '../claims/claimSweep.js';
import { ProductCostsRepository } from './productCostsRepository.js';
import { RemovalOrdersRepository } from './removalOrdersRepository.js';
import { RemovalProblemsRepository } from './removalProblemsRepository.js';
import { ReturnEventsRepository } from './returnEventsRepository.js';
import { BackendOtherClaimsRepository } from './backendOtherClaimsRepository.js';

export type { RepoDeps, ImageStore, StripeGateway, StripePaymentMethod } from './support.js';

/**
 * One instance of every repository, wired together. The .NET classes call each other through static `Instance` properties;
 * here the same cross-calls go through this container.
 */
export class Repositories {
  readonly amazonRegions: AmazonRegionsRepository;
  readonly backendNotifications: BackendNotificationsRepository;
  readonly notifications: NotificationsRepository;
  readonly persons: PersonsRepository;
  readonly personTokens: PersonTokensRepository;
  readonly personCreditCards: PersonCreditCardsRepository;
  readonly allShipments: AllShipmentsRepository;
  readonly shipmentItems: ShipmentItemsRepository;
  readonly shipmentAdjustments: ShipmentAdjustmentsRepository;
  readonly shipmentUploads: ShipmentUploadsRepository;
  readonly tickets: TicketsRepository;
  readonly ticketDetails: TicketDetailsRepository;
  readonly backendShipmentItems: BackendShipmentItemsRepository;
  readonly backendShipments: BackendShipmentsRepository;
  readonly backendLostInventory: BackendLostInventoryRepository;
  readonly backendDamagedInventory: BackendDamagedInventoryRepository;
  readonly backendDisposedInventory: BackendDisposedInventoryRepository;
  readonly backendMissingInventory: BackendMissingInventoryRepository;
  readonly backendUnderpaid: BackendUnderpaidRepository;
  readonly backendFees: BackendFeesRepository;
  readonly feeProtector: FeeProtectorRepository;
  readonly listingItems: ListingItemsRepository;
  readonly reports: ReportsRepository;
  readonly fetch: FetchRepository;
  readonly esfReportRows: EsfReportRowsRepository;
  readonly esfReimbursements: EsfReimbursementsRepository;
  readonly monthlyReport: MonthlyReportRepository;
  /** claim windows and statuses across the claim tables (src/claims) */
  readonly claims: ClaimsRepository;
  /** the seller's cost per product (claims for units lost before an order are valued at it) */
  readonly productCosts: ProductCostsRepository;
  /** the seller's removal / disposal orders (GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA) */
  readonly removalOrders: RemovalOrdersRepository;
  /** units of a removal order that came back damaged or wrongly graded, reported by the seller */
  readonly removalProblems: RemovalProblemsRepository;
  readonly returnEvents: ReturnEventsRepository;
  readonly backendOtherClaims: BackendOtherClaimsRepository;

  constructor(deps: RepoDeps) {
    this.amazonRegions = new AmazonRegionsRepository(deps);
    this.backendNotifications = new BackendNotificationsRepository(deps);
    this.notifications = new NotificationsRepository(deps);
    this.persons = new PersonsRepository(deps);
    this.personTokens = new PersonTokensRepository(deps);
    this.personCreditCards = new PersonCreditCardsRepository(deps, this);
    this.allShipments = new AllShipmentsRepository(deps, this);
    this.shipmentItems = new ShipmentItemsRepository(deps);
    this.shipmentAdjustments = new ShipmentAdjustmentsRepository(deps, this);
    this.shipmentUploads = new ShipmentUploadsRepository(deps, this);
    this.tickets = new TicketsRepository(deps, this);
    this.ticketDetails = new TicketDetailsRepository(deps, this);
    this.backendShipmentItems = new BackendShipmentItemsRepository(deps);
    this.backendShipments = new BackendShipmentsRepository(deps, this);
    this.backendLostInventory = new BackendLostInventoryRepository(deps, this);
    this.backendDamagedInventory = new BackendDamagedInventoryRepository(deps, this);
    this.backendDisposedInventory = new BackendDisposedInventoryRepository(deps);
    this.backendMissingInventory = new BackendMissingInventoryRepository(deps);
    this.backendUnderpaid = new BackendUnderpaidRepository(deps, this);
    this.backendFees = new BackendFeesRepository(deps, this);
    this.feeProtector = new FeeProtectorRepository(deps, this);
    this.listingItems = new ListingItemsRepository(deps);
    this.reports = new ReportsRepository(deps, this);
    this.fetch = new FetchRepository(deps);
    this.esfReportRows = new EsfReportRowsRepository(deps);
    this.esfReimbursements = new EsfReimbursementsRepository(deps);
    this.monthlyReport = new MonthlyReportRepository(deps, this);
    this.claims = new ClaimsRepository(deps);
    this.productCosts = new ProductCostsRepository(deps, this);
    this.removalOrders = new RemovalOrdersRepository(deps);
    this.removalProblems = new RemovalProblemsRepository(deps, this);
    this.returnEvents = new ReturnEventsRepository(deps);
    this.backendOtherClaims = new BackendOtherClaimsRepository(deps, this);
  }
}
