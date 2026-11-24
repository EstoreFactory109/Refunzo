import { CommonRepository } from '../db/commonRepository.js';
import { amazonRegions } from '../db/schema/tables.js';
import { tableMeta } from '../db/schema/meta.js';
import type { AmazonRegions } from '../db/schema/entities.js';
import { compareCulture, orderBy } from '../common/dotnetString.js';
import { toLowerNet } from '../common/titleCase.js';
import { newAmazonRegionViewModel, type AmazonRegionViewModel } from '../models/viewModels.js';
import type { RepoDeps } from './support.js';

/** AmazonRegionsDatabase */
export class AmazonRegionsRepository extends CommonRepository<AmazonRegions> {
  constructor(deps: RepoDeps) {
    super(deps.db, amazonRegions, tableMeta.amazonRegions, { now: deps.now });
  }

  private static toView(t: AmazonRegions): AmazonRegionViewModel {
    return newAmazonRegionViewModel({
      id: t.id, region: t.region, visibleName: t.visibleName, sellerCentralUrl: t.sellerCentralUrl,
      marketPlaceId: t.marketPlaceId, apiEndpoint: t.apiEndpoint, requestSignedBy: t.requestSignedBy,
    });
  }

  /** Get(r => r.IsActive == true).OrderBy(s => s.VisibleName): culture-sensitive string ordering (stable). */
  async getAllRegions(): Promise<AmazonRegionViewModel[]> {
    const rows = await this.get((r) => r.isActive === true);
    return orderBy(rows, (s) => s.visibleName, compareCulture).map(AmazonRegionsRepository.toView);
  }

  /** Empty view model (zero Guid, empty strings) when there is no match. `region` null throws like region.ToLower() does. */
  async getByRegion(region: string): Promise<AmazonRegionViewModel> {
    const wanted = toLowerNet(region);
    const entity = (await this.get((r) => r.isActive === true && toLowerNet(r.region) === wanted))[0];
    return entity ? AmazonRegionsRepository.toView(entity) : newAmazonRegionViewModel();
  }
}
